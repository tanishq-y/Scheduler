package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.handoff.HandoffCommands.fingerprint;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

import com.scheduler.kanban.handoff.Attachments.FileSummary;
import com.scheduler.kanban.handoff.HandoffAccess.Row;
import com.scheduler.kanban.handoff.HandoffModel.ProposalStatus;
import com.scheduler.kanban.handoff.HandoffModel.Side;
import com.scheduler.kanban.handoff.HandoffModel.Status;
import com.scheduler.kanban.notification.Outbox;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
class EvidenceWorkflow {
    private final JdbcClient jdbc;
    private final HandoffAccess access;
    private final HandoffCommands commands;
    private final Attachments files;
    private final HandoffWorkflow handoffs;
    private final Outbox outbox;

    EvidenceWorkflow(JdbcClient jdbc, HandoffAccess access, HandoffCommands commands, Attachments files,
            HandoffWorkflow handoffs, Outbox outbox) {
        this.jdbc = jdbc;
        this.access = access;
        this.commands = commands;
        this.files = files;
        this.handoffs = handoffs;
        this.outbox = outbox;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    Evidence evidence(UUID actor, UUID id) {
        Row handoff = access.find(id);
        Side side = access.sharedSide(actor, handoff);
        List<Revision> revisions = jdbc.sql("""
                SELECT d.id, d.revision_number, d.submitted_by, u.email_normalized AS submitter, d.description, d.created_at,
                    change.details AS change_reason
                FROM delivery_revisions d JOIN users u ON u.id = d.submitted_by
                LEFT JOIN LATERAL (
                    SELECT a.details FROM handoff_activity a WHERE a.handoff_id = d.handoff_id AND a.delivery_revision_id = d.id
                        AND a.action = 'EVIDENCE_CHANGES_REQUESTED' ORDER BY a.created_at DESC, a.id DESC LIMIT 1
                ) change ON true
                WHERE d.handoff_id = :handoff ORDER BY d.revision_number DESC
                """).param("handoff", id).query(Revision.class).list();
        Acceptance acceptance = jdbc.sql("""
                SELECT a.delivery_revision_id, u.email_normalized AS approver, a.created_at
                FROM handoff_acceptances a JOIN users u ON u.id = a.approved_by WHERE a.handoff_id = :handoff
                """).param("handoff", id).query(Acceptance.class).optional().orElse(null);
        boolean canApprove = handoff.status() == Status.IN_REVIEW && side == Side.REQUESTER
                && !revisions.getFirst().submittedBy().equals(actor);
        return new Evidence(handoff.currentDeliveryId(), acceptance, canApprove, revisions.stream()
                .map(revision -> new Delivery(revision.id(), revision.revisionNumber(), revision.submitter(),
                        revision.description(), revision.createdAt(), files.deliveryFiles(revision.id()), revision.changeReason())).toList());
    }

    Result submit(UUID actor, UUID id, UUID key, Submission input) {
        Row handoff = access.lock(id);
        if (access.sharedSide(actor, handoff) != Side.FULFILLER) throw forbidden();
        List<UUID> attachments = input.attachmentIds() == null ? List.of()
                : input.attachmentIds().stream().sorted(java.util.Comparator.comparing(UUID::toString)).toList();
        String fingerprint = fingerprint(id + "/" + input.expectedVersion() + "/" + attachments + "/" + input.description().strip());
        var replay = commands.replay(handoff, actor, "EVIDENCE_SUBMIT", key, fingerprint);
        if (replay.isPresent()) return new Result(replay.get());
        access.version(handoff, input.expectedVersion());
        if (!handoff.status().acceptsEvidence()) {
            throw conflict("EVIDENCE_NOT_OPEN", "Agree a deadline before submitting evidence. Closed handoffs keep their existing revisions.");
        }
        UUID delivery = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO delivery_revisions (id, handoff_id, revision_number, submitted_by, description)
                SELECT :id, :handoff, COALESCE(MAX(revision_number), 0) + 1, :actor, :description
                FROM delivery_revisions WHERE handoff_id = :handoff
                """).param("id", delivery).param("handoff", id).param("actor", actor)
                .param("description", input.description().strip()).update();
        files.pinEvidence(id, actor, delivery, attachments);
        jdbc.sql("""
                UPDATE handoffs SET current_delivery_id = :delivery, status = 'IN_REVIEW',
                    version = version + 1, updated_at = clock_timestamp() WHERE id = :handoff
                """).param("handoff", id).param("delivery", delivery).update();
        event(id, actor, delivery, "EVIDENCE_SUBMITTED", null);
        outbox.handoff(actor, id, delivery, "EVIDENCE_SUBMITTED", handoff.version() + 1);
        commands.record(handoff, actor, "EVIDENCE_SUBMIT", key, fingerprint, delivery);
        return new Result(delivery);
    }

    void requestChanges(UUID actor, UUID id, ChangeRequest input) {
        Row handoff = access.lock(id);
        requireRequester(actor, handoff);
        requireCurrent(handoff, input.deliveryId());
        jdbc.sql("""
                UPDATE handoffs SET status = 'IN_PROGRESS', version = version + 1, updated_at = clock_timestamp()
                WHERE id = :handoff
                """).param("handoff", id).update();
        event(id, actor, input.deliveryId(), "EVIDENCE_CHANGES_REQUESTED", input.reason().strip());
        outbox.handoff(actor, id, input.deliveryId(), "EVIDENCE_CHANGES_REQUESTED", handoff.version() + 1);
    }

    Result approve(UUID actor, UUID id, UUID key, Decision decision) {
        Row handoff = access.lock(id);
        requireRequester(actor, handoff);
        UUID delivery = decision.deliveryId();
        String fingerprint = id + "/" + delivery;
        if (decision.expectedProposalId() != null || decision.expectedVersion() != null) {
            fingerprint += "/" + decision.expectedProposalId() + "/" + decision.expectedVersion();
        }
        var replay = commands.replay(handoff, actor, "EVIDENCE_APPROVE", key, fingerprint);
        if (replay.isPresent()) return new Result(replay.get());
        requireCurrent(handoff, delivery);
        UUID submitter = jdbc.sql("SELECT submitted_by FROM delivery_revisions WHERE id = :id")
                .param("id", delivery).query(UUID.class).single();
        if (submitter.equals(actor)) throw forbidden();
        UUID pending = jdbc.sql("SELECT id FROM deadline_proposals WHERE handoff_id = :id AND status = 'PENDING'")
                .param("id", id).query(UUID.class).optional().orElse(null);
        if (!Objects.equals(decision.expectedProposalId(), pending)) {
            throw conflict("STALE_PROPOSAL", "The deadline proposal changed. Review it before confirming approval again.");
        }
        if (decision.expectedVersion() != null) access.version(handoff, decision.expectedVersion());
        jdbc.sql("""
                INSERT INTO handoff_acceptances (handoff_id, delivery_revision_id, approved_by)
                VALUES (:handoff, :delivery, :actor)
                """).param("handoff", id).param("delivery", delivery).param("actor", actor).update();
        handoffs.closePending(id, actor, ProposalStatus.CANCELLED);
        jdbc.sql("""
                UPDATE handoffs SET status = 'ACCEPTED', closed_at = clock_timestamp(),
                    version = version + 1, updated_at = clock_timestamp() WHERE id = :handoff
                """).param("handoff", id).update();
        event(id, actor, delivery, "EVIDENCE_APPROVED", null, pending);
        outbox.handoff(actor, id, delivery, "EVIDENCE_APPROVED", handoff.version() + 1);
        outbox.gatedCards(actor, id);
        commands.record(handoff, actor, "EVIDENCE_APPROVE", key, fingerprint, delivery);
        return new Result(delivery);
    }

    private void requireRequester(UUID actor, Row handoff) {
        if (access.sharedSide(actor, handoff) != Side.REQUESTER) throw forbidden();
    }

    private void requireCurrent(Row handoff, UUID delivery) {
        if (!delivery.equals(handoff.currentDeliveryId())) {
            throw conflict("STALE_DELIVERY", "This revision is no longer current. Reload the handoff.");
        }
        if (handoff.status() != Status.IN_REVIEW) {
            throw conflict("EVIDENCE_NOT_IN_REVIEW", "This handoff has no revision awaiting review.");
        }
    }

    private void event(UUID handoff, UUID actor, UUID delivery, String action, String details) {
        event(handoff, actor, delivery, action, details, null);
    }

    private void event(UUID handoff, UUID actor, UUID delivery, String action, String details, UUID proposal) {
        jdbc.sql("""
                INSERT INTO handoff_activity (id, handoff_id, actor_id, action, delivery_revision_id, details, proposal_id)
                VALUES (:id, :handoff, :actor, :action, :delivery, :details, :proposal)
                """).param("id", UUID.randomUUID()).param("handoff", handoff).param("actor", actor)
                .param("action", action).param("delivery", delivery).param("details", details).param("proposal", proposal).update();
    }

    record Submission(@NotBlank @Size(max = 5000) String description, @NotNull @PositiveOrZero Long expectedVersion,
            @Size(max = Attachments.MAX_BUNDLE) List<@NotNull UUID> attachmentIds) {}
    record Decision(@NotNull UUID deliveryId, UUID expectedProposalId, @PositiveOrZero Long expectedVersion) {}
    record ChangeRequest(@NotNull UUID deliveryId, @NotBlank @Size(max = 1000) String reason) {}
    record Result(UUID id) {}
    record Evidence(UUID currentDeliveryId, Acceptance acceptance, boolean canApprove, List<Delivery> revisions) {}
    record Delivery(UUID id, int revisionNumber, String submitter, String description, OffsetDateTime createdAt,
            List<FileSummary> files, String changeReason) {}
    record Acceptance(UUID deliveryRevisionId, String approver, OffsetDateTime createdAt) {}
    private record Revision(UUID id, int revisionNumber, UUID submittedBy, String submitter, String description,
            OffsetDateTime createdAt, String changeReason) {}
}

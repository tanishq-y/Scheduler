package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.OffsetDateTime;
import java.util.HexFormat;
import java.util.List;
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
                SELECT d.id, d.revision_number, d.submitted_by, u.email_normalized AS submitter, d.description, d.created_at
                FROM delivery_revisions d JOIN users u ON u.id = d.submitted_by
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
                        revision.description(), revision.createdAt(), files.deliveryFiles(revision.id()))).toList());
    }

    Result submit(UUID actor, UUID id, UUID key, Submission input) {
        Row handoff = access.lock(id);
        if (access.sharedSide(actor, handoff) != Side.FULFILLER) throw forbidden();
        List<UUID> attachments = input.attachmentIds() == null ? List.of() : input.attachmentIds().stream().sorted().toList();
        String fingerprint = fingerprint(id + "/" + input.expectedVersion() + "/" + attachments + "/" + input.description().strip());
        var replay = commands.replay(handoff, actor, "EVIDENCE_SUBMIT", key, fingerprint);
        if (replay.isPresent()) return new Result(replay.get());
        access.version(handoff, input.expectedVersion());
        if (handoff.status() != Status.IN_PROGRESS && handoff.status() != Status.IN_REVIEW) {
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
        var replay = commands.replay(handoff, actor, "EVIDENCE_APPROVE", key, fingerprint);
        if (replay.isPresent()) return new Result(replay.get());
        requireCurrent(handoff, delivery);
        UUID submitter = jdbc.sql("SELECT submitted_by FROM delivery_revisions WHERE id = :id")
                .param("id", delivery).query(UUID.class).single();
        if (submitter.equals(actor)) throw forbidden();
        jdbc.sql("""
                INSERT INTO handoff_acceptances (handoff_id, delivery_revision_id, approved_by)
                VALUES (:handoff, :delivery, :actor)
                """).param("handoff", id).param("delivery", delivery).param("actor", actor).update();
        handoffs.closePending(id, actor, ProposalStatus.CANCELLED);
        jdbc.sql("""
                UPDATE handoffs SET status = 'ACCEPTED', closed_at = clock_timestamp(),
                    version = version + 1, updated_at = clock_timestamp() WHERE id = :handoff
                """).param("handoff", id).update();
        event(id, actor, delivery, "EVIDENCE_APPROVED", null);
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
        jdbc.sql("""
                INSERT INTO handoff_activity (id, handoff_id, actor_id, action, delivery_revision_id, details)
                VALUES (:id, :handoff, :actor, :action, :delivery, :details)
                """).param("id", UUID.randomUUID()).param("handoff", handoff).param("actor", actor)
                .param("action", action).param("delivery", delivery).param("details", details).update();
    }

    private String fingerprint(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    record Submission(@NotBlank @Size(max = 5000) String description, @NotNull @PositiveOrZero Long expectedVersion,
            @Size(max = Attachments.MAX_BUNDLE) List<@NotNull UUID> attachmentIds) {}
    record Decision(@NotNull UUID deliveryId) {}
    record ChangeRequest(@NotNull UUID deliveryId, @NotBlank @Size(max = 1000) String reason) {}
    record Result(UUID id) {}
    record Evidence(UUID currentDeliveryId, Acceptance acceptance, boolean canApprove, List<Delivery> revisions) {}
    record Delivery(UUID id, int revisionNumber, String submitter, String description, OffsetDateTime createdAt,
            List<FileSummary> files) {}
    record Acceptance(UUID deliveryRevisionId, String approver, OffsetDateTime createdAt) {}
    private record Revision(UUID id, int revisionNumber, UUID submittedBy, String submitter, String description,
            OffsetDateTime createdAt) {}
}

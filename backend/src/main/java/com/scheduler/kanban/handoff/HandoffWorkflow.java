package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.handoff.HandoffAccess.Row;
import com.scheduler.kanban.handoff.HandoffModel.*;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
class HandoffWorkflow {
    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final HandoffAccess access;
    private final HandoffRoutes routes;
    private final HandoffViews views;
    private final HandoffCommands commands;
    private final Attachments files;
    private final CardGates gates;
    private final Outbox outbox;

    HandoffWorkflow(JdbcClient jdbc, AccessPolicy policy, HandoffAccess access, HandoffRoutes routes, HandoffViews views,
            HandoffCommands commands, Attachments files, CardGates gates, Outbox outbox) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.access = access;
        this.routes = routes;
        this.views = views;
        this.commands = commands;
        this.files = files;
        this.gates = gates;
        this.outbox = outbox;
    }

    Draft createDraft(UUID actor, UUID board, DraftInput input) {
        policy.lockWorkspace(policy.boardWorkspace(board));
        UUID workspace = policy.boardWriter(actor, board).workspaceId();
        RouteAdmin route = routes.sourceRoute(board, input.routeId());
        if (!route.enabled()) throw conflict("ROUTE_UNAVAILABLE", "Choose an enabled handoff route.");
        requireTimeZone(input.timeZone());
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO handoffs (id, workspace_id, route_id, source_board_id, target_board_id, title, brief,
                    initial_deadline, initial_time_zone, initial_reason, status)
                VALUES (:id, :workspace, :route, :source, :target, :title, :brief, :deadline, :zone, :reason, 'DRAFT')
                """).param("id", id).param("workspace", workspace).param("route", route.id()).param("source", board)
                .param("target", route.targetBoardId()).param("title", input.title().strip()).param("brief", input.brief().strip())
                .param("deadline", input.deadline()).param("zone", input.timeZone()).param("reason", input.reason().strip()).update();
        addParticipant(access.find(id), Side.REQUESTER, actor);
        return views.draft(actor, id);
    }

    Draft editDraft(UUID actor, UUID id, DraftEdit input) {
        Row handoff = access.lock(id);
        access.requireDraft(actor, handoff);
        access.version(handoff, input.expectedVersion());
        requireTimeZone(input.timeZone());
        jdbc.sql("""
                UPDATE handoffs SET title = :title, brief = :brief, initial_deadline = :deadline,
                    initial_time_zone = :zone, initial_reason = :reason, version = version + 1, updated_at = clock_timestamp()
                WHERE id = :id
                """).param("id", id).param("title", input.title().strip()).param("brief", input.brief().strip())
                .param("deadline", input.deadline()).param("zone", input.timeZone()).param("reason", input.reason().strip()).update();
        return views.draft(actor, id);
    }

    Published publish(UUID actor, UUID id, Publish input, UUID key) {
        Row handoff = access.lock(id);
        if (access.side(actor, handoff) != Side.REQUESTER) throw forbidden();
        List<UUID> attachments = input.attachmentIds() == null ? List.of()
                : input.attachmentIds().stream().sorted(java.util.Comparator.comparing(UUID::toString)).toList();
        String original = id + "/" + input.expectedVersion();
        String fingerprint = input.cardId() == null && attachments.isEmpty()
                ? original : original + "/" + input.cardId() + "/" + attachments;
        if (input.expectedRouteVersion() != null || input.standalone() != null) {
            fingerprint += "/route/" + input.expectedRouteVersion() + "/standalone/" + input.standalone();
        }
        var previous = commands.replay(handoff, actor, "HANDOFF_PUBLISH", key, fingerprint);
        if (previous.isPresent()) return new Published(previous.get());
        if (handoff.status() != Status.DRAFT) {
            throw conflict("HANDOFF_PUBLISHED", "This handoff has already been published.");
        }
        access.version(handoff, input.expectedVersion());
        RouteAdmin route = routes.sourceRoute(handoff.sourceBoardId(), handoff.routeId());
        Draft draft = views.draft(actor, id);
        if (!draft.routeReady()) {
            throw conflict("ROUTE_UNAVAILABLE", "This route is unavailable. Ask a workspace admin to repair it, then review the preview again.");
        }
        if (input.expectedRouteVersion() == null || route.version() != input.expectedRouteVersion()) {
            throw conflict("ROUTE_CHANGED", "The route changed. Review the updated route before publishing.");
        }
        if ((input.cardId() == null) != Boolean.TRUE.equals(input.standalone())) {
            throw invalid("CARD_REQUIREMENT_UNCONFIRMED", "Choose a card requirement or explicitly publish without one.");
        }
        files.pinBrief(id, actor, attachments);
        if (input.cardId() != null) gates.attachOnPublish(actor, input.cardId(), handoff);
        addParticipant(handoff, Side.FULFILLER, route.coordinatorId());
        UUID proposal = newProposal(id, Side.REQUESTER, actor, draft.deadline(), draft.timeZone(), draft.reason());
        jdbc.sql("""
                UPDATE handoffs SET status = 'AWAITING_AGREEMENT', published_at = clock_timestamp(),
                    updated_at = clock_timestamp(), version = version + 1 WHERE id = :id
                """).param("id", id).update();
        event(id, actor, "PUBLISHED", proposal, null);
        outbox.handoff(actor, id, id, "HANDOFF_PUBLISHED", handoff.version() + 1);
        commands.record(handoff, actor, "HANDOFF_PUBLISH", key, fingerprint, id);
        return new Published(id);
    }

    void propose(UUID actor, UUID id, DateInput input) {
        Row handoff = access.lock(id);
        Side side = access.sharedSide(actor, handoff);
        access.requireOpen(handoff);
        access.version(handoff, input.expectedVersion());
        requireTimeZone(input.timeZone());
        closePending(id, actor, ProposalStatus.SUPERSEDED).ifPresent(previous ->
                event(id, actor, "PROPOSAL_SUPERSEDED", previous, null));
        UUID proposal = newProposal(id, side, actor, input.deadline(), input.timeZone(), input.reason().strip());
        touch(id);
        event(id, actor, "DEADLINE_PROPOSED", proposal, null);
        outbox.handoff(actor, id, proposal, "DEADLINE_PROPOSED", handoff.version() + 1);
    }

    void resolve(UUID actor, UUID proposal, boolean accept) {
        UUID id = jdbc.sql("SELECT handoff_id FROM deadline_proposals WHERE id = :proposal")
                .param("proposal", proposal).query(UUID.class).optional().orElseThrow(() -> missing());
        Row handoff = access.lock(id);
        Side side = access.sharedSide(actor, handoff);
        access.requireOpen(handoff);
        Decision candidate = jdbc.sql("SELECT proposer_side, proposer_id, status FROM deadline_proposals WHERE id = :id")
                .param("id", proposal).query(Decision.class).single();
        if (candidate.status() != ProposalStatus.PENDING) {
            throw conflict("STALE_PROPOSAL", "This is no longer the pending proposal.");
        }
        if (candidate.proposerSide() == side || candidate.proposerId().equals(actor)) throw forbidden();
        jdbc.sql("""
                UPDATE deadline_proposals SET status = :status, decision_actor_id = :actor, decided_at = clock_timestamp()
                WHERE id = :proposal
                """).param("status", accept ? "ACCEPTED" : "DECLINED").param("actor", actor).param("proposal", proposal).update();
        if (accept) {
            jdbc.sql("""
                    UPDATE handoffs SET committed_proposal_id = :proposal,
                        status = :status,
                        updated_at = clock_timestamp(), version = version + 1 WHERE id = :id
                    """).param("proposal", proposal).param("id", id)
                    .param("status", handoff.status().afterDeadlineAgreement().name()).update();
        } else {
            touch(id);
        }
        String action = accept ? "DEADLINE_ACCEPTED" : "DEADLINE_DECLINED";
        event(id, actor, action, proposal, null);
        outbox.handoff(actor, id, proposal, action, handoff.version() + 1);
    }

    void cancel(UUID actor, UUID id, Cancellation input) {
        Row handoff = access.lock(id);
        if (access.sharedSide(actor, handoff) != Side.REQUESTER) throw forbidden();
        access.requireOpen(handoff);
        access.version(handoff, input.expectedVersion());
        var pending = closePending(id, actor, ProposalStatus.CANCELLED);
        jdbc.sql("""
                UPDATE handoffs SET status = 'CANCELLED', closed_at = clock_timestamp(),
                    updated_at = clock_timestamp(), version = version + 1 WHERE id = :id
                """).param("id", id).update();
        event(id, actor, "CANCELLED", pending.orElse(null), input.reason().strip());
        outbox.handoff(actor, id, id, "HANDOFF_CANCELLED", handoff.version() + 1);
        outbox.gatedCards(actor, id);
    }

    void message(UUID actor, UUID id, UUID key, MessageInput input) {
        Row handoff = access.lock(id);
        access.sharedSide(actor, handoff);
        String body = input.body().strip();
        String fingerprint = key == null ? null : HandoffCommands.fingerprint(id + "/" + body);
        if (key != null && commands.replay(handoff, actor, "HANDOFF_MESSAGE", key, fingerprint).isPresent()) return;
        access.requireOpen(handoff);
        UUID message = UUID.randomUUID();
        jdbc.sql("INSERT INTO handoff_messages (id, handoff_id, actor_id, body) VALUES (:id, :handoff, :actor, :body)")
                .param("id", message).param("handoff", id).param("actor", actor).param("body", body).update();
        jdbc.sql("UPDATE handoffs SET updated_at = clock_timestamp() WHERE id = :id").param("id", id).update();
        outbox.handoff(actor, id, message, "MESSAGE_POSTED", null);
        if (key != null) commands.record(handoff, actor, "HANDOFF_MESSAGE", key, fingerprint, message);
    }

    void reassign(UUID actor, UUID board, UUID id, Reassignment input) {
        Row handoff = access.lock(id);
        policy.boardAdmin(actor, board);
        Side side = handoff.sourceBoardId().equals(board) ? Side.REQUESTER
                : handoff.targetBoardId().equals(board) ? Side.FULFILLER : null;
        if (side == null || handoff.status() == Status.DRAFT) throw missing();
        access.requireOpen(handoff);
        access.version(handoff, input.expectedVersion());
        Person previous = participant(id, side);
        if (previous.id().equals(input.userId())) return;
        if (!routes.eligible(board, input.userId()) || participant(id, side.opposite()).id().equals(input.userId())) {
            throw invalid("INELIGIBLE_PARTICIPANT", "Choose a different active writer from your board.");
        }
        String email = jdbc.sql("SELECT email_normalized FROM users WHERE id = :user")
                .param("user", input.userId()).query(String.class).single();
        jdbc.sql("UPDATE handoff_participants SET user_id = :user WHERE handoff_id = :id AND side = :side")
                .param("user", input.userId()).param("id", id).param("side", side.name()).update();
        touch(id);
        jdbc.sql("""
                INSERT INTO handoff_activity (id, handoff_id, actor_id, action, details, previous_participant_id, replacement_participant_id)
                VALUES (:id, :handoff, :actor, 'PARTICIPANT_REASSIGNED', :details, :previous, :replacement)
                """).param("id", UUID.randomUUID()).param("handoff", id).param("actor", actor)
                .param("details", (side == Side.REQUESTER ? "Requester" : "Fulfiller") + " changed from " + previous.email() + " to " + email)
                .param("previous", previous.id()).param("replacement", input.userId()).update();
        outbox.accountAccess(actor, previous.id());
        outbox.handoff(actor, id, id, "PARTICIPANT_REASSIGNED", handoff.version() + 1);
    }

    private void addParticipant(Row handoff, Side side, UUID user) {
        jdbc.sql("""
                INSERT INTO handoff_participants (handoff_id, side, source_board_id, target_board_id, user_id)
                VALUES (:handoff, :side, :source, :target, :user)
                """).param("handoff", handoff.id()).param("side", side.name()).param("source", handoff.sourceBoardId())
                .param("target", handoff.targetBoardId()).param("user", user).update();
    }

    private Person participant(UUID handoff, Side side) {
        return jdbc.sql("""
                SELECT u.id, u.email_normalized AS email FROM handoff_participants p JOIN users u ON u.id = p.user_id
                WHERE p.handoff_id = :handoff AND p.side = :side
                """).param("handoff", handoff).param("side", side.name()).query(Person.class).single();
    }

    private UUID newProposal(UUID handoff, Side side, UUID actor, OffsetDateTime deadline, String timeZone, String reason) {
        UUID proposal = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO deadline_proposals (id, handoff_id, revision, proposer_side, proposer_id, deadline, time_zone, reason, status)
                SELECT :id, :handoff, COALESCE(MAX(revision), 0) + 1, :side, :actor, :deadline, :zone, :reason, 'PENDING'
                FROM deadline_proposals WHERE handoff_id = :handoff
                """).param("id", proposal).param("handoff", handoff).param("side", side.name()).param("actor", actor)
                .param("deadline", deadline).param("zone", timeZone).param("reason", reason).update();
        return proposal;
    }

    java.util.Optional<UUID> closePending(UUID handoff, UUID actor, ProposalStatus status) {
        return jdbc.sql("""
                UPDATE deadline_proposals SET status = :status, decision_actor_id = :actor, decided_at = clock_timestamp()
                WHERE handoff_id = :handoff AND status = 'PENDING' RETURNING id
                """).param("status", status.name()).param("actor", actor).param("handoff", handoff).query(UUID.class).optional();
    }

    private void touch(UUID id) {
        jdbc.sql("UPDATE handoffs SET version = version + 1, updated_at = clock_timestamp() WHERE id = :id").param("id", id).update();
    }

    private void event(UUID handoff, UUID actor, String action, UUID proposal, String details) {
        jdbc.sql("""
                INSERT INTO handoff_activity (id, handoff_id, actor_id, action, proposal_id, details)
                VALUES (:id, :handoff, :actor, :action, :proposal, :details)
                """).param("id", UUID.randomUUID()).param("handoff", handoff).param("actor", actor).param("action", action)
                .param("proposal", proposal).param("details", details).update();
    }

    private void requireTimeZone(String timeZone) {
        if (!ZoneId.getAvailableZoneIds().contains(timeZone)) {
            throw invalid("INVALID_TIME_ZONE", "Use a valid IANA time zone.");
        }
    }

    private record Decision(Side proposerSide, UUID proposerId, ProposalStatus status) {}
    private record Person(UUID id, String email) {}
}

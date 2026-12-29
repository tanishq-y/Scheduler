package com.scheduler.kanban.handoff;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

final class HandoffModel {
    private HandoffModel() {}

    enum Side {
        REQUESTER, FULFILLER;
        Side opposite() { return this == REQUESTER ? FULFILLER : REQUESTER; }
    }

    enum Status {
        DRAFT, AWAITING_AGREEMENT, IN_PROGRESS, IN_REVIEW, ACCEPTED, CANCELLED;
        boolean open() { return this == AWAITING_AGREEMENT || acceptsEvidence(); }
        boolean acceptsEvidence() { return this == IN_PROGRESS || this == IN_REVIEW; }
        Status afterDeadlineAgreement() { return this == AWAITING_AGREEMENT ? IN_PROGRESS : this; }
    }

    enum ProposalStatus { PENDING, ACCEPTED, DECLINED, SUPERSEDED, CANCELLED }
    enum InboxGroup { NEEDS_YOU, WAITING, CLOSED }

    record RouteInput(@NotNull UUID sourceBoardId, @NotNull UUID targetBoardId, @NotNull UUID coordinatorId,
            @NotBlank @Size(max = 120) String alias) {}
    record RouteChange(@NotNull UUID coordinatorId, @NotBlank @Size(max = 120) String alias, @NotNull Boolean enabled,
            @NotNull @PositiveOrZero Long expectedVersion) {}
    record RouteAdmin(UUID id, UUID sourceBoardId, UUID targetBoardId, String alias, UUID coordinatorId, boolean enabled, long version) {}
    record RouteReadiness(UUID id, UUID sourceBoardId, UUID targetBoardId, String alias, UUID coordinatorId, boolean enabled,
            long version, boolean sourceActive, boolean targetActive, String activeCoordinatorEmail) {}
    record RouteAlias(UUID id, String alias) {}
    record Candidate(UUID id, String email) {}

    record DraftInput(@NotNull UUID routeId, @NotBlank @Size(max = 160) String title,
            @NotBlank @Size(max = 10000) String brief, @NotNull OffsetDateTime deadline,
            @NotBlank @Size(max = 80) String timeZone, @NotNull @Size(max = 1000) String reason) {}
    record DraftEdit(@NotBlank @Size(max = 160) String title, @NotBlank @Size(max = 10000) String brief,
            @NotNull OffsetDateTime deadline, @NotBlank @Size(max = 80) String timeZone,
            @NotNull @Size(max = 1000) String reason, @NotNull @PositiveOrZero Long expectedVersion) {}
    record Draft(UUID id, UUID routeId, String routeAlias, String title, String brief, OffsetDateTime deadline,
            String timeZone, String reason, long version, long routeVersion, boolean routeReady) {}
    record Publish(@NotNull @PositiveOrZero Long expectedVersion, UUID cardId,
            @Size(max = Attachments.MAX_BUNDLE) List<@NotNull UUID> attachmentIds,
            @PositiveOrZero Long expectedRouteVersion, Boolean standalone) {}
    record Published(UUID id) {}
    record DateInput(@NotNull OffsetDateTime deadline, @NotBlank @Size(max = 80) String timeZone,
            @NotNull @Size(max = 1000) String reason, @NotNull @PositiveOrZero Long expectedVersion) {}
    record Cancellation(@NotBlank @Size(max = 1000) String reason, @NotNull @PositiveOrZero Long expectedVersion) {}
    record MessageInput(@NotBlank @Size(max = 5000) String body) {}
    record Reassignment(@NotNull UUID userId, @NotNull @PositiveOrZero Long expectedVersion) {}

    record Participant(Side side, String email) {}
    record Proposal(UUID id, int revision, Side proposerSide, String proposer, OffsetDateTime deadline,
            String timeZone, String reason, ProposalStatus status) {}
    record Shared(UUID id, UUID workspaceId, String title, String brief, Status status, Side yourSide, Side nextSide, long version,
            List<Participant> participants, Proposal pending, Proposal committed, boolean canDecide) {}
    record InboxItem(UUID id, String title, Status status, Side yourSide, OffsetDateTime updatedAt, String nextActor,
            OffsetDateTime agreedDeadline, String agreedTimeZone, OffsetDateTime proposedDeadline, String proposedTimeZone,
            String deadlineActor, String evidenceActor, boolean yourDeadlineAction, boolean yourEvidenceAction) {}
    record Recovery(UUID id, Side side, Status status, UUID userId, String email, long version,
            String sharedTitle, UUID otherCandidateId) {}
    record Event(UUID id, String actor, String action, String details, Integer proposalRevision, Integer deliveryRevision,
            OffsetDateTime deadline, String timeZone, String reason, OffsetDateTime createdAt) {}
    record Cursor(OffsetDateTime beforeAt, UUID beforeId) {}
    record Page<T>(List<T> items, Cursor next) {}
}

# Technical blueprint for the Java Kanban app

**Product.** A collaborative Kanban board with a shared handoff for teams whose work must remain private. The handoff lets teams share an explicit brief, agree to a deadline, review a specific evidence revision, and release a downstream card after acceptance.

**Release boundary.** A handoff connects two private boards in one workspace. The data model supports multiple isolated workspaces. An external collaborator uses a restricted membership in the workspace hosting the handoff. A first release includes the board, membership, handoff, activity, and live update flows described here. [Implementation workplan](java-kanban-workplan.md) · [Tradeoffs and decisions](java-kanban-tradeoffs-and-decisions.md)

## 1. Product scope and screens

| Screen | First-release behavior |
| --- | --- |
| Sign-in and invitations | Sign in, sign out, redeem an email invitation, and reset a password. New users enter through an invitation. |
| Workspace and board directory | List the user’s workspaces and boards. Workspace admins manage memberships and permitted routes between boards. Board admins manage their own board membership. |
| Board | Create and archive columns and cards, order cards, and move them by drag and drop or keyboard. Set assignee, due date, priority, and labels. Search card titles within the board and filter by assignee, status, label, and due date. |
| Card details | Show comments, attachments, activity, and local dependency status. Explain a blocked move and provide a handoff link to users who have handoff access. |
| Handoff inbox and details | Group the user's handoffs into **Needs you**, **Waiting**, and **Closed**. Show the next actor and deadlines on open rows. Display the shared brief, recipient, committed deadline, pending proposal, delivery timeline, exact current evidence, and next action in review. Preview what will be shared before publishing. |
| Notifications | Show unread activity relevant to the account. Refresh open views after a permitted board or handoff change. |

**Demo path.** Engineering requests QA evidence for Release v2.4. QA accepts Friday at 5 p.m. and later proposes Monday. Friday stays committed while the proposal is pending. QA submits report v1, then v2. A stale attempt to approve v1 fails. Approval of v2 allows Engineering to move Release v2.4 to In Progress. Neither team needs access to the other board.

## 2. Architecture and module ownership

```mermaid
flowchart LR
    UI[React and TypeScript browser] -->|HTTPS REST and event stream| APP[Java 21 and Spring Boot]
    APP -->|JDBC transactions| PG[(PostgreSQL 17)]
    APP -->|Authorized upload and download| FILES[Private object storage]
    APP -->|Invite and reset links| MAIL[SMTP]
```

Use Maven, Spring MVC, Spring Security, Spring Session JDBC, Flyway, and Spring `JdbcClient`. Package the static frontend with the Spring Boot application so the browser uses one origin. Run one app instance initially. PostgreSQL is authoritative for workflow state, permissions, and notifications. Object storage holds immutable file bytes. [Spring Boot system requirements](https://docs.spring.io/spring-boot/system-requirements.html)

| Java module | Responsibilities |
| --- | --- |
| Identity and access | Accounts, sessions, invitations, password reset, workspace membership, board membership, and authorization policies. |
| Boards and cards | Board and column settings, card order, assignments, labels, comments, private references, and permitted moves. |
| Handoffs | Approved routes, publication, participant changes, deadline proposals, submissions, approvals, cancellation, and shared message history. |
| Dependencies | Attaching a handoff to a local card, enforcing movement rules, waiving blockers, and replacing cancelled dependencies. |
| Files | Upload validation, immutable object references, authorization on download, and cleanup of unattached uploads. |
| Activity and delivery | Audience-scoped history, transaction outbox, durable notification inbox, and browser event delivery. |

Controllers validate request shape and delegate to application services. Services enforce authorization and domain rules inside the transaction. Repositories use named SQL and return scoped read models. One module owns writes to each table. Responses for the local board and shared handoff use distinct DTOs so private fields are excluded by construction.

## 3. Database and schema

Use UUID primary keys for resources, `timestamptz` for instants, and an IANA time zone on workspaces. Use a `version` counter on mutable aggregates. Keep security and workflow facts typed. Reserve JSON for a small set of allowlisted outbox or audit metadata. Abbreviated columns below omit routine creation metadata where the owner is already clear.

### Identity and boards

| Table | Key columns and constraints |
| --- | --- |
| `users` | `id`, `email_normalized` unique, `password_hash`, `status`, `created_at`. |
| `workspaces` | `id`, `name`, `time_zone`, `archived_at`. A workspace row is also the mutation lock for this release. |
| `workspace_memberships` | `(workspace_id, user_id)` composite key, `role`, `status`. Enforce at most one active owner per workspace with a partial unique index. Ownership transfer preserves an active owner within the transaction. |
| `board_memberships` | `(board_id, user_id)` composite key, `workspace_id`, `role`, `status`. Foreign keys require the board and the user’s workspace membership to share that workspace. |
| `invitations`, `password_reset_tokens` | `id`, token digest, expiry, consumed timestamp. An invitation identifies the email and intended workspace and board grants. A reset token identifies its user. |
| Spring Session tables | Server-side sessions and attributes. Index the authenticated principal so password reset can invalidate the user’s sessions. |
| `boards`, `board_columns` | Boards have an order within their workspace. Columns have an order within their board, a version, and an immutable category `TODO`, `ACTIVE`, or `DONE`. Current and new boards start with one column per category. A column with active cards cannot be archived. |
| `cards` | `id`, `board_id`, `column_id`, position, title, description, `assignee_id`, priority, due date, version, archive metadata. Composite FKs keep cards in columns of their own board. Assignee must be an active member of that board when assigned. |
| `labels`, `card_labels`, `card_comments` | Labels are board scoped. Card-label relation has a unique card and label pair with same-board FKs. Comments retain author, body, and timestamps. |
| `board_activity` | Board-scoped activity records the actor, action, timestamp, summary, and optional card. Card and board history share these rows. An activity write commits with the action it records. |

### Handoffs and notifications

| Table | Key columns and constraints |
| --- | --- |
| `handoff_routes` | `id`, `workspace_id`, `source_board_id`, `target_board_id`, route alias, designated receiving coordinator, enabled flag. Source and target differ, belong to the same workspace, and form a unique directional pair. |
| `handoffs` | `id`, `route_id`, `workspace_id`, source and target board IDs, status, shared brief, `committed_proposal_id`, `current_delivery_id`, version, publication and closure timestamps. Linked proposals and deliveries must belong to this handoff. |
| `handoff_participants` | `(handoff_id, side)` key, with `board_id` and `user_id`. One requester and one fulfiller, with a unique handoff and user pair. A draft initially has a requester. At publication both participants must have eligible memberships on their respective boards. |
| `deadline_proposals` | `id`, `handoff_id`, revision number, proposer side and actor, proposed instant, display time zone, reason, status, decision actor and timestamp. Unique revision number within a handoff. A partial unique index allows one pending proposal. |
| `delivery_revisions`, `handoff_messages` | Delivery has `(handoff_id, revision_number)` unique, submitter, description, timestamp. Shared messages have `handoff_id`, author, body, and timestamp. Submitted revision content is immutable. |
| `handoff_acceptances` | `handoff_id` primary key, `delivery_revision_id`, approving actor, timestamp. Composite FK ensures the exact delivery belongs to that handoff. |
| `card_handoff_gates` | `id`, `card_id`, `handoff_id`, disposition (`REQUIRED`, `WAIVED`, `REPLACED`), optional replacement gate, reason, and actor. Unique card and handoff pair. The card belongs to the handoff’s requester board. |
| `files` and attachment relations | `files` holds storage key, uploader, content type, size, checksum, validation state, and creation time. Separate board-card, published-brief, and delivery-revision attachment relations carry access scope and pin immutable objects. |
| `activity_events`, `outbox_events` | Activity rows record actor, audience scope, resource, action, time, and safe details. Outbox rows store event ID, audience reference, event type, resource/version, available time, attempts, and delivery state. |
| `notifications`, `idempotency_records` | Notifications are unique per recipient and outbox event, with read state. The inbox joins current audience membership on every read. Idempotency key is unique per workspace, actor, and operation, with a request fingerprint and recorded outcome. |

**Integrity.** Put keys, same-workspace and same-board relationships, uniqueness, and valid status values in the schema. Validate actor eligibility and allowed transitions in application transactions. For staged memberships and archives, retain stable reference IDs and change status. Preserve published handoff history and its evidence during the pilot.

**Query paths.** Index active memberships by user, cards by column and position, card comments by card and time, handoffs by participant and update time, gates in both directions, notifications by recipient and unread state, and outbox work by delivery status and next attempt. Use stable `(timestamp, id)` cursor pagination for history, handoffs, and notifications. Use integer card positions and normalize positions in the affected columns within a move transaction. [PostgreSQL partial indexes](https://www.postgresql.org/docs/current/indexes-partial.html)

## 4. Authentication, roles, and data isolation

| Role or relationship | Granted actions |
| --- | --- |
| Workspace Owner | Transfer ownership, administer workspace membership, and manage route and board metadata. Private board reads require board membership. |
| Workspace Admin | Invite or suspend workspace users, create boards, and configure route metadata. Private board reads require board membership. |
| Workspace Member | Work within assigned boards, subject to board permissions. External collaborators use this role with explicit board membership. |
| Workspace Viewer | Read the boards to which the user is admitted. A workspace Viewer stays read-only even if a stronger board role was previously present. |
| Board Admin | Manage that board’s membership and settings, reassign its side’s handoff participant, and waive or replace its own card dependencies with a reason. |
| Board Member / Viewer | Members edit local work. Viewers read local work. Both receive the local blocker status within their board access. |
| Requester / Fulfiller | Named participants with active write-capable memberships on their own boards. Both see shared details and can propose dates. The fulfiller submits evidence. The requester reviews, approves, or cancels. |

1. A workspace admin invites the user to the workspace. A board admin can grant access to an existing board. An invitation can bundle both grants when its issuer has both authorities. The creator of a new board becomes its initial board admin. Store a digest of the single-use expiring token and consume it in the transaction that applies the authorized grants. Send invite and reset secrets in a browser link fragment and submit them in the request body so they stay out of API paths.
2. Use a Spring Security password encoder and server-side sessions, with an `HttpOnly`, `Secure`, same-site session cookie over HTTPS. Expose a CSRF token for browser mutations and rotate the session when signing in. Rate-limit authentication, invite redemption, and reset attempts. Reset links expire, are single-use, and invalidate existing sessions when redeemed. [Spring Security CSRF protection](https://docs.spring.io/spring-security/reference/features/exploits/csrf.html)
3. Resolve the resource’s workspace and board on the server. Check active membership and required role for each action. A resource outside the caller’s visibility returns `404`. A visible resource with an action the user lacks returns `403`. Apply identical audience rules to filters, search, activity, downloads, and streams. [OWASP object-level authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html)
4. Route browsing shows only configured aliases to authorized source-board members. Board listings and local activity exclude unrelated boards. The receiver sees the shared brief, files, comments, and decisions but cannot navigate to the requester’s private release card. Workspace administration can manage routing metadata without access to either board’s content.
5. On revocation, remove future resource and event access. A board admin can appoint an eligible replacement participant and retain the earlier actor IDs in history. Protect the last active board admin when removing, downgrading, or suspending its membership by requiring an eligible successor. Previously downloaded copies remain with the recipient.

## 5. Workflow, dependencies, and critical transactions

| Current state | Action | New state or effect |
| --- | --- | --- |
| `DRAFT` | Requester publishes a prepared brief, initial date, and optional local card links through an active route. | `AWAITING_AGREEMENT`. The brief and its attachments become an immutable shared snapshot. The receiving coordinator gains shared access and required card gates activate. |
| `AWAITING_AGREEMENT` | Non-proposing side accepts the current pending proposal. | `IN_PROGRESS`. The proposed instant becomes the first commitment. A decline keeps the handoff awaiting agreement. |
| `AWAITING_AGREEMENT` | Either participant proposes or counterproposes a date, including after a decline. | `AWAITING_AGREEMENT`. A new proposal supersedes any pending one. The agreed deadline stays unset until first acceptance. |
| `IN_PROGRESS` or `IN_REVIEW` | Either side proposes a new date. The other side accepts or declines the current proposal. | The existing commitment remains until acceptance. A newer proposal supersedes the prior pending one. Workflow state stays the same. |
| `IN_PROGRESS` or `IN_REVIEW` | Fulfiller submits the next evidence revision. | `IN_REVIEW`. The new submission becomes the current delivery and prior submissions stay in history. |
| `IN_REVIEW` | Requester asks for changes on the current revision with a reason. | `IN_PROGRESS`. Another submission is required before approval. |
| `IN_REVIEW` | Requester approves the current revision. The approver must be a different account from the submitter, including after a participant reassignment. | `ACCEPTED`. Record acceptance against that exact revision and close any pending date proposal. |
| Any published nonterminal state | Requester cancels with a reason. | `CANCELLED`. Close pending proposals and preserve unresolved gates for explicit waiver or replacement. |

The requester and fulfiller must be distinct accounts. Date acceptance requires both the opposite side and a different account from the recorded proposer. These checks also apply after reassignment.

Week 4 publishes a text-only title and brief. Workspace administrators configure a directional route and a receiving writer. Source-board writers see the alias in their draft view. A published handoff exposes the shared brief, participants, deadlines, and shared timeline. A board admin’s recovery view exposes only the handoff reference, status, revision, and own-side participant.

A required gate can be attached only to an unarchived `TODO` card on the requester board. Publishing or attaching checks card eligibility again in the transaction. A move to any active or done column requires **all** required gates to reference accepted handoffs. Waivers and replacements are local overrides with audit entries. Replace a cancelled gate and add the new one in the same transaction. A blocked card stays in `TODO` until eligible. Archive only after its required gates are resolved, and restore a card into `TODO`. Column categories are fixed after creation so changing a column’s label cannot bypass the gate. The first release models card-to-handoff gates, with no recursive card dependency graph.

**Concurrency.** Use PostgreSQL `READ COMMITTED`. Workspace writes acquire the workspace row lock first. After taking it, reload membership, state, and revisions so concurrent revocation, approval, membership changes, and moves are evaluated against committed facts. Keep the lock scope inside the database. Prepare uploads and dispatch mail or events outside it. Reject stale writes with `409` and a safe conflict reason. Store accepted revision, updated handoff, activity, outbox, and command completion in one transaction. Dependency eligibility is derived from the same committed state. [PostgreSQL row locking](https://www.postgresql.org/docs/17/explicit-locking.html)

**Retries.** For publish, submit, approve, and other commands with retry-sensitive effects, accept an idempotency key scoped to actor, workspace, and operation. Re-check access before returning a stored outcome. Same key and same input replay the original outcome. Same key and different input returns `409`. A failed transaction leaves no partial audit, outbox entry, or recorded approval.

## 6. API contract and files

Use `/api/v1`, validated body DTOs, UTC timestamps in responses, and cursor pagination where there is an activity feed. Use `expectedVersion` for board and card edits and a specific proposal or delivery revision ID for decisions. Return error envelopes with a stable code, a readable message, and a request ID. Use `401` for missing authentication, `403` for forbidden actions on visible resources, `404` for invisible resources, `409` for state or version conflicts, and `422` for valid JSON with invalid domain inputs.

| Surface | Representative routes and actions |
| --- | --- |
| Auth and access | `/session`, `/invitations/accept`, `/password-resets`, `/password-resets/confirm`, `/workspaces/{id}/members`, `/boards/{id}/members`, and workspace handoff route management. |
| Boards and cards | `/boards/{id}/kanban` returns the ordered board with optional title, assignee, category, label, and due-by filters. `/boards/{id}/columns/{columnId}/cards` creates a card in a column. `/cards/{id}`, `/cards/{id}/move`, `/cards/{id}/comments`, `/cards/{id}/activity`, and `/boards/{id}/activity` expose card details, moves, and history. |
| Handoff inbox and routes | `GET /workspaces/{id}/handoffs` lists the participant inbox. Optional `group=NEEDS_YOU`, `WAITING`, or `CLOSED` filters before cursor pagination. Rows include the next actor when assigned and available agreed and proposed dates with their timezones. The workspace admin listing at `GET /workspaces/{id}/handoff-routes` includes source and target board availability and the active coordinator’s email when eligible. |
| Handoff commands | `/workspaces/{id}/handoff-routes` manages routes and `/boards/{id}/handoff-drafts` opens board-local drafts. `/handoffs/{id}` serves the published record with `/publish`, `/deadline-proposals`, `/messages`, `/history`, and `/cancel`. `/deadline-proposals/{id}/accept` and `/decline` target an exact proposal. `/boards/{id}/handoff-participants` provides own-side recovery. `/handoffs/{id}/evidence` lists and submits revisions. The `/request-changes` and `/approve` commands under that path take the exact `deliveryId`. |
| Dependencies | `/cards/{id}/handoff-gates` for attach and list, and gate `waive` and `replace` commands. Shared handoff responses exclude the other board’s card references. |
| Files | `/cards/{id}/attachments` lists and uploads private card files. `/handoff-drafts/{id}/attachments` copies named files into the draft preview. `/handoffs/{id}/attachments` lists the shared brief files. `/handoffs/{id}/evidence/attachments` stages revision files. `/files/{id}` authorizes the download against the file’s current scope. Oversized requests return `413`. |
| Updates | `GET /notifications` returns the current inbox, unread total, and a `beforeAt` and `beforeId` cursor. `POST /notifications/{eventId}/read` records read state. `GET /events` opens the authenticated, same-origin Server-Sent Events stream. |

Card moves send `columnId`, `expectedVersion`, and an optional `beforeId` identifying the next card. Omit `beforeId` to append to the destination column. The server normalizes positions under the workspace lock and returns a conflict when the expected version or destination neighbor is stale. Comments and activity return up to 25 newest entries and use `beforeAt` with `beforeId` to get the next page.

Publish sends the draft version, the reviewed attachment IDs, an optional local card ID, and a UUID `Idempotency-Key` header. Submit and approve also require a key. Reusing a key with different input returns `409`. A matching retry by a still-authorized participant returns the original result. Inbox and shared history use the same two-field cursor convention.

**File lifecycle.** Accept PDF and PNG, with pilot limits of five files per brief or submission and 10 MiB per file. Validate size and match the detected signature to the extension and supplied media type. Generate storage keys and serve authorized downloads with no-store caching. Use the upload owner’s staging grant until the file is attached. Prepare copies of explicitly shared board files under handoff scope before publication. Publish or submit only files ready to attach, and keep that attachment set immutable. Unattached objects expire after 24 hours and a sweep claims them every 15 minutes. Use synthetic attachments in the public demo. [OWASP file upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)

## 7. Events, testing, and operations

**Events.** Workflow transactions store typed audience and resource references in the PostgreSQL outbox. The worker leases one pending row at a time with `SKIP LOCKED` and persists attempts and retry time so a restart can recover the work. Receipt insertion and the delivery marker commit together. A unique event and recipient pair preserves read state on retry. Board and handoff receipts are checked against current memberships when listed or marked read. An access change can send a generic account update to the affected person.

After commit, the stream verifies the session and event audience before sending an opaque event ID and a `board`, `handoff`, `message`, or `access` refresh hint. Browsers deduplicate signals and fetch current authorized views through REST. Handoff signals skip the open Kanban snapshot and directory reads. A posted message refreshes shared history, notifications, and handoff lists ordered by recent activity. Access signals and reconnections reload the current views. The app checks sessions and writes heartbeat comments every five seconds. A stream reconnects after five minutes. The endpoint sends `Cache-Control: no-store` and `X-Accel-Buffering: no`. The staging proxy disables stream buffering and uses a 75-second upstream read timeout. [MDN Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

**Verification.** Use unit tests for transitions and role rules, Testcontainers with PostgreSQL for constraints and competing transactions, and browser tests with separate Engineering, QA, and Viewer sessions. Cover stale proposals, concurrent approvals, cancellation and replacement, multiple gates, direct resource reads, notification and file isolation, membership revocation, and a worker restart after commit.

**Deployment.** The loopback HTTPS staging overlay uses Nginx in front of the app with buffering disabled on the event stream. PostgreSQL, RustFS, and SMTP stay on the Compose network. The recovery tool pauses application writes, pairs the PostgreSQL dump with the evidence volume archive, and verifies hashes before restoring into a fresh project. Use separate staging credentials and monitor HTTP failures, stale conflicts, and due outbox work. [Week 7 release runbook](java-kanban-release-runbook.md)

**Pilot targets.** Seed two boards and three permissions profiles. Exercise a board with 200 cards and 20 live browser sessions. Use 500 ms p95 for a warm board read and two seconds to observe a live change as initial measurement targets, subject to revision once the hosting environment is chosen.

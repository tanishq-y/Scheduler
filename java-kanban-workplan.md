# Step-by-step implementation workplan

Build the app in working slices. Each slice ends with a scenario you can run and a gate you can verify. Start with the permission and data model, get one board working, then make the private handoff work across two boards before adding live updates and deployment polish. [Technical blueprint](java-kanban-blueprint.md) · [Tradeoffs and decisions](java-kanban-tradeoffs-and-decisions.md)

**Planning estimate.** Eight weeks at roughly 12–15 hours per week for one developer, with up to two additional buffer weeks if authentication, uploads, or deployment takes longer. Treat phase exits as the schedule checkpoints. Use simulated QA documents and seeded accounts until real pilot access is explicitly arranged.

## How to work through each phase

1. Write the expected behavior and one failure case before implementing each resource or command. Record any decision that changes the blueprint in the decision log.
2. Add the Flyway migration and database tests first where a schema constraint is involved. Then build the Java service and authorized REST endpoint. Add the UI path once the endpoint is stable.
3. Exercise the feature as the normal user, a viewer, and an unrelated member wherever their permissions differ. Use PostgreSQL integration tests for state, transactions, and retries.
4. Merge a slice after CI passes and its demo is repeatable. Keep experimental screens and unfinished actions out of the seeded demo flow until their phase gate passes.

## Week 1. Prepare the project and prove the runtime

1. Read the blueprint and settle the decisions that affect repository and schema setup. Write down the selected Java and Spring Boot versions, frontend build approach, PostgreSQL major version, and local storage and SMTP providers.
2. Draw the first schema from the blueprint. Mark which module owns each table, which keys enforce workspace and board boundaries, and the first six state-change actions you will test. Write the workspace and board access matrix using actual demo actors.
3. Create the project structure for the Spring Boot backend, React and TypeScript frontend, Compose configuration, and documentation. Add the Maven wrapper and lock the frontend package versions.
4. Configure local PostgreSQL and the first Flyway migration. Wire configuration through environment-specific values and keep real credentials out of version control. Start the backend against an empty database and serve a minimal frontend shell.
5. Add CI for the Java build, migration checks against PostgreSQL, frontend type checking and build, and test results. Make database connectivity visible through a readiness endpoint.
6. Document bootstrap and clean reset of the local database. Prepare a seed plan for Engineering, QA, a Viewer, and a workspace admin with no private board membership.

**Exit gate.** A clean checkout builds, starts, and applies migrations. CI can run the same checks. You can demonstrate the planned memberships and state transitions from the design before implementing feature screens.

## Week 2. Establish authentication and isolation

1. Add users, workspaces, workspace memberships, board records and board memberships, invite and reset tables, and Spring Session JDBC configuration. Seed only development identities.
2. Implement sessions, sign-in, sign-out, CSRF token handling, password hashing, and basic rate limits. Build the sign-in and invitation redemption screens and show actionable errors for expired or consumed links.
3. Add email invitations and reset links with token digests, expiry, and single-use redemption. Send through local SMTP in development. Verify an invitation’s intended grants and invalidate sessions on password reset.
4. Build authorization as reusable resource-level policies. Resolve workspace and board from the resource record, test owner/admin metadata access independently of content access, and apply the read-only workspace Viewer cap.
5. Add workspace/board directory, membership management, and role change and revocation paths. Preserve last-admin coverage and test reassignment before removing the final board admin.
6. Test active versus revoked memberships, a guessed resource ID, logged-out actions, an admin without board membership, a role downgrade, and concurrent invitation redemption. Inspect logs for leaked credentials or tokens.

**Exit gate.** Engineering and QA sign in separately and are each denied the other board’s content. The Viewer can read its permitted board and cannot mutate it. A revoked account loses access on its next request. Invite and reset links are consumed once.

## Week 3. Finish the Kanban foundation

1. Add columns, cards, labels, card comments, assignment, and board activity migrations. Enforce same-board references and define the three column categories. Build the simple workspace-to-board navigation.
2. Implement create, edit, reorder, and archive for boards, columns, and cards. Use version checks for mutable edits. On card reorder or move, send the target column and a neighbor ID, then calculate positions on the server.
3. Add assignment to active board members, labels, priority, due dates, comments, title search, and the board filters. Use an activity timeline for meaningful changes. Validate pagination for comment and activity history.
4. Build the board and card detail screens, including keyboard moves. Show move or version conflicts and restore the server’s current order when an optimistic drag fails.
5. Test two concurrent card moves, cross-board assignments and labels, moves into archived destinations, column archive rules, ordering after reload, and Viewer access. Check failed mutations leave activity and card state consistent.

**Exit gate.** One team can create, assign, discuss, filter, and move cards through the three board categories. Two members can make overlapping edits without duplicating a card or losing its valid position.

## Week 4. Publish private handoffs and agree to deadlines

1. Add routes, handoff participants, handoffs, shared messages, deadline proposals, and the shared activity audience. Add route administration with public-facing aliases visible only to authorized source-board members.
2. Implement draft, preview, and retry-safe publish for the requester. Validate the active route and receiving coordinator, snapshot the text-only brief, create the initial pending deadline, and give QA access to the shared handoff. Files and active card gates join the flow in Week 5.
3. Build the handoff inbox and details through separate DTOs for shared and local views. Show participant, pending proposal, agreed deadline, next actor, and shared history.
4. Implement propose, accept, decline, counterpropose, participant reassignment, and cancellation. Run each command under the workspace transaction lock. Either side can propose before the first agreement and after a decline. Validate actor side, current proposal revision, and transition. Mark superseded proposals and keep an earlier agreed date until the replacement is accepted.
5. Test the full Friday-to-Monday scenario. Add race tests for two proposals and a late acceptance, a publish retry, an inactive coordinator, and a participant removed while a handoff is open. Include a reassigned participant attempting to accept their own earlier proposal.
6. Run a two-browser review of the shared payload and activity. The QA session should see the brief and decisions and stay unable to open Engineering’s local release card or comments.

**Exit gate.** Both teams can reach the shared record from their own accounts. Friday remains agreed while Monday is pending. The proposing side and an actor using a superseded revision cannot accept the proposal.

## Week 5. Version evidence and enforce downstream gates

1. Set up private object storage and implement upload, validation, scoped download, and cleanup of abandoned staged objects. Test invalid type, oversized files, interrupted upload, and foreign-scope file IDs.
2. Extend draft preview to include explicitly selected attachments. Prepare handoff-scoped objects before publication. Pin each accepted file reference when the brief or evidence is submitted and preserve the original attachment set when a new report is posted.
3. Add evidence revision and acceptance migrations. Build submit, resubmit, request changes, and approve endpoints and screens. Require the exact current revision and intended actor. Add idempotency handling for publish, submit, and approve.
4. Add the gate relation and attach gates to eligible local cards. Compute card eligibility from accepted handoffs and audited dispositions. Update the existing card move service so the rule covers keyboard, drag, and direct API moves as well as moves to done columns.
5. Implement cancellation review, waiver, and atomic replacement. Keep the local card blocked after cancellation and show the board admin which action can resolve it.
6. Run the critical PostgreSQL races using independent connections. Test approval of v1 concurrent with v2 submission, duplicate approval, rollback during approval, a move before approval commits, and a card with two required handoffs. Confirm only the permitted transaction outcome appears in history. Verify a requester cannot approve evidence they submitted before reassignment.
7. Walk through the demo from private boards to approval and unlocked card movement. Check that evidence and local card access are separately scoped, and a local Viewer sees only the blocker status.

**Exit gate.** Engineering fails to approve stale v1, approves current v2 once, and can then move the release card. A direct API call cannot move a blocked card. A failed approval leaves no partial unlock, and retries do not duplicate decisions.

**Verification.** The Compose walkthrough and PostgreSQL integration suite exercised the exit gate. [Week 5 progress and results](java-kanban-progress.md#week-5--evidence-private-files-and-card-requirements)

## Week 6. Add live collaboration and durable notifications

1. Extend the Week 5 approval outbox to board, handoff, decision, and membership actions that need live updates. Store resource and audience references, and keep private text outside event envelopes.
2. Build the worker that reads committed events and enqueues notifications for eligible accounts. Deduplicate inserts by recipient and event, and capture retry count and next attempt so work can resume after a restart.
3. Add a same-origin Server-Sent Events endpoint with session and audience checks. Send lightweight refresh signals, check access before delivery, and periodically close expired sessions. Configure streaming and timeouts for the intended hosting path.
4. Add the browser event client and inbox. Refresh the currently visible authorized resource, refetch on reconnect, and handle duplicate signals without repeating UI effects.
5. Test after-commit delivery, application restart before dispatch, reconnect after interrupted history, and a permission change while an account is listening. Check that worker retries preserve one inbox notification and a foreign board change emits no protected data to that account.

**Exit gate.** Engineering and QA see handoff updates from separate browsers. Refresh reconstructs current state after a disconnect. Notification delivery resumes after restart and account revocation prevents further protected updates.

**Verification.** The Docker Compose walkthrough passed the exit gate, including history recovery, one receipt per queued event after restart, and participant revocation while connected. [Week 6 progress and results](java-kanban-progress.md#week-6--live-collaboration-and-durable-notifications)

## Week 7. Verify release behavior and deploy

1. Build the release test matrix. Run unit tests for state transitions, PostgreSQL integration tests for transactions and constraints, and browser tests for the cross-board workflow and access checks.
2. Exercise the failure paths on a seeded staging environment. Include reset and invite links, revoked participant, rejected files, worker retry, stale browser tabs, delayed events, cancellation, gate replacement, and two required gates.
3. Load the pilot dataset and measure board reads and event latency. Record the environment, data volume, and result. Fix the largest verified bottleneck if the pilot target misses.
4. Package the app and verify health probes, static assets, database migrations, TLS, session cookies, stream timeouts, SMTP, and private storage on the chosen host. Keep seeded demo files synthetic.
5. Verify database and evidence backup and restore together. Write a concise rollout and recovery guide covering restart, migration failure, reset of synthetic demo data, and how to identify a stalled outbox.
6. Run the acceptance scenario below against staging with separate browser profiles. Treat a privacy leak, inconsistent decision, bypassable gate, or failed restore as a release blocker.

**Exit gate.** The staging build passes the release checks and the demo runs over HTTPS. The backup and restore drill returns users, handoffs, and available evidence to a usable state.

See the [release runbook and test matrix](java-kanban-release-runbook.md) and the [Week 7 verification log](java-kanban-progress.md#week-7--release-staging-and-recovery).

## Week 8. Polish the demo and deliver the portfolio package

1. Rehearse with a new browser session and a fresh local checkout. Fix unreadable states, missing explanations, keyboard navigation issues, and setup steps that still need manual guessing.
2. Photograph or record the proof sequence using fictional data. Show the two private boards, deadline proposal, stale v1 rejection, exact v2 acceptance, blocked move, then successful move. Include a failed attempt to view a private card from the QA account.
3. Update the README with the product goal, architecture, local steps, account roles, database migration and seed instructions, how to run tests, and the verified deployment or demo location.
4. Summarize the three technical examples you can explain in an interview: resource-level authorization, transaction and revision handling, and post-commit notification delivery. Link the design and decision documents from the README.
5. Tag the release after a final run. Move candidate extensions into the backlog. If time runs short, defer extra filters, polish, and reminder email features before touching privacy, version checks, card gates, or the demo tests.

[Portfolio walkthrough](docs/demo/README.md) · [Week 8 verification log](java-kanban-progress.md#week-8--demo-and-portfolio-release)

## Release acceptance sequence

| Scenario | Proof to capture |
| --- | --- |
| Two boards stay private | The QA account receives the handoff and evidence through the shared view. Private Engineering cards, comments, and files remain inaccessible. |
| A deadline really requires agreement | Friday stays committed while Monday is pending. Acceptance of a superseded proposal fails. |
| Approval applies to the reviewed evidence | With v2 current, a stale v1 approval fails and history shows exactly one accepted revision after the valid decision. |
| Approval really controls movement | Before acceptance, a direct move request fails. After acceptance, a user can move the card. A second unresolved gate still blocks movement. |
| Events and permissions survive failure | The inbox recovers after a restart, replay creates one notification, and retired permissions stop protected delivery. |
| A reviewer can run the project | A fresh checkout follows the README to reach the same scenario with seeded accounts. |

## Backlog

- Test additional board filters with pilot users before adding them to the board toolbar.
- Define reminder recipients, quiet hours, and delivery limits before adding reminder emails.
- Consider configurable workflows or additional approval roles after the two-board pilot shows a concrete need.
- Review recursive card dependencies, cross-workspace handoffs, and broader reporting as separate feature proposals.

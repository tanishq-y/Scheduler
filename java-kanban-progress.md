# Java Kanban implementation progress

Updated 22 December 2026. The [technical blueprint](java-kanban-blueprint.md) defines release behavior, the [implementation workplan](java-kanban-workplan.md) defines the phase exit gates, and the [tradeoffs and decisions](java-kanban-tradeoffs-and-decisions.md) document records design defaults. Use this file to record completed work, verification, and the next open items after each slice.

## Week 1 · Project and runtime

| Status | Work |
| --- | --- |
| Done | Reviewed the three source documents and identified sequencing and permission questions. |
| Done | Chose the local stack and recorded the initial schema, access matrix, and state-change cases below. |
| Done | Added the backend, frontend, initial Flyway migration, Maven Wrapper, [Compose services](compose.yaml), and [CI workflow](.github/workflows/ci.yml). |
| Verified locally | Dependency installation from the lockfile, frontend type-check, production build, and Maven `clean verify` with the [PostgreSQL integration test](backend/src/test/java/com/scheduler/kanban/KanbanRuntimeTest.java). Flyway applied version 1 to an empty PostgreSQL 17.12 database. |
| Verified in Compose | Built the app image from source and started the full local stack. Confirmed Flyway V1 in the Compose database, readiness `UP`, HTTP `200` for the page and its JavaScript, a Mailpit SMTP greeting, and RustFS access with valid credentials. An anonymous RustFS request returned HTTP `403`. |
| Open | A GitHub remote is configured. The available unauthenticated Actions query returned HTTP `404`, so the hosted run is unverified. |

The first container-backed run exposed a PostgreSQL connection failure when the JVM used the Windows time-zone alias `Asia/Calcutta`. The application now starts with UTC as its default, and the integration test passed with that same host alias explicitly set. Workspace time zones remain explicit data.

### Local implementation decisions

- Java 21, Spring Boot 4.2.0, Maven 3.9.12 via Maven Wrapper 3.3.4, and PostgreSQL 17. Flyway creates the workspace table in Week 1. Week 2 adds identity and membership migrations.
- Node.js 22 for CI and container builds. The frontend pins React 19.3.1, TypeScript 7.0.2, and Vite 8.4.4. Maven copies the Vite output into the Spring Boot JAR so the browser uses one origin.
- Docker Compose runs the app, PostgreSQL, RustFS 1.0.0 for local S3-compatible storage, and Mailpit 1.35.1 for local SMTP. The SeaweedFS image used in the first attempt contained an empty entry point after the interrupted pull, so the local configuration uses RustFS. The Java file and mail integrations belong to their planned phases. [RustFS Docker setup](https://docs.rustfs.com/en/installation/container/docker)

### Initial schema and ownership

| Module | Tables and constraints to carry into the next migrations |
| --- | --- |
| Identity and access | Owns workspaces, users, workspace and board memberships, invitation and reset tokens, and session integration. Board membership must reference a board and a workspace membership from the same workspace. Enforce one active owner at most in PostgreSQL and preserve an active owner transactionally. A workspace row will provide the write lock. |
| Boards and cards | Owns boards, columns, cards, labels, and comments. Composite foreign keys keep a card in its own board’s column and link only same-board labels. Validate active assignee eligibility in the write transaction. |
| Handoffs | Owns routes, handoffs, participants, proposals, messages, revisions, and acceptances. Keep both boards in the route’s workspace. Enforce one participant per side, one pending proposal per handoff, and same-handoff references for committed dates and accepted evidence. |
| Dependencies | Owns `card_handoff_gates`. A gate connects a card to a handoff from the card’s requester board. A card and handoff pair is unique. Replacement keeps the old gate, the new gate, and the audit record consistent in one transaction. |
| Files | Owns file metadata and scoped attachment records. Explicitly shared brief and delivery attachments pin immutable object references. |
| Activity and delivery | Owns audience-scoped activity, outbox, and notifications. Idempotency records are written within the command transaction. Deduplicate notifications by event and recipient. |

### Proposed development access matrix

| Fictional actor | Workspace access | Private board access | Planned proof |
| --- | --- | --- | --- |
| Asha | Member | Engineering Admin | Request QA evidence, approve the current revision, and move the Engineering card after all gates resolve. |
| Ravi | Member | QA Admin | Agree to a date and submit evidence. Read the shared handoff and QA board. |
| Meera | Viewer | Engineering Viewer | Read Engineering and its local blocker status. Private handoff details and mutations are denied. |
| Dev | Admin | None | Manage workspace membership and route metadata. Private board content is denied. |
| Nila | Owner | None | Provide the initial owner for development. Private board content requires a separate board grant. |
| Ishan | Member of another workspace | Separate test board | Verify workspace isolation and exercise denied reads and writes. |

Use this seed plan for synthetic development accounts. The first six state-change checks are single-use invite redemption, card move, handoff publish, deadline acceptance, evidence submission, and exact-revision approval. Test failures for a consumed token, stale move, inactive coordinator, superseded proposal, ineligible submitter, and stale delivery respectively.

### Local bootstrap and reset

From the project root, create `.env` once with `Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` in a POSIX shell. The example values are for local development.

```sh
docker compose up --build -d
docker compose logs app
```

The app runs at `http://127.0.0.1:8080/`, database-backed readiness at `http://127.0.0.1:8080/actuator/health/readiness`, object storage at `http://127.0.0.1:8333/`, and Mailpit at `http://127.0.0.1:8025/`. Use `docker compose down` to stop the stack and retain data. For a clean, disposable database, run `docker compose -p kanban-fresh up --build -d` after stopping the regular stack. Once finished, `docker compose -p kanban-fresh down -v` deletes that temporary project’s database and object volumes.

Run these checks with Java 21, compatible Node.js, and a running Docker engine. The integration test starts its own disposable PostgreSQL 17 container.

```sh
npm --prefix frontend ci
npm --prefix frontend run typecheck
npm --prefix frontend run build
sh ./mvnw -B -f backend/pom.xml verify
```

On Windows, use `npm.cmd` in PowerShell and `.\mvnw.cmd -B -f backend/pom.xml verify` for the last command.

## Week 2 · Authentication and isolation

| Status | Work |
| --- | --- |
| Done | Added Flyway migrations for users, same-workspace memberships, boards, token digests, and Spring Session JDBC. |
| Done | Added session sign-in and sign-out, CSRF, bounded rate limits, emailed invitations, password reset, and session revocation. |
| Done | Added the workspace and board directory, membership management, ownership transfer, and access rules that preserve an eligible admin on each board. |
| Verified locally | The frontend type-check and production build passed. All four Maven integration scenarios passed against PostgreSQL 17 and Mailpit. Verified session ID rotation, CSRF rejection, private boards and workspaces, viewer limits, revocation, last-admin protection, concurrent single-use invitation redemption, expiration, password reset across two sessions, and rate limiting. The final run log contained no generated password, test password, or emailed link. |
| Verified in Compose and the browser | The packaged app started with the demo profile. Engineering and QA each saw only their own board in separate sign-ins. The workspace Viewer could open Engineering without membership controls. The reset request screen rendered, and the bootstrap profile provisioned exactly one owner in a separate empty database. |

### Week 2 access and bootstrap decisions

- Workspace owners can appoint administrators and transfer ownership. Workspace administrators can manage members and viewers. Private board access requires active membership on that board, and a workspace viewer remains read-only regardless of their board role.
- Appoint a second eligible board admin before downgrading or suspending the last one through either membership level. Invitations add missing grants and preserve existing memberships. Existing accounts sign in with the invited email before redeeming a link.
- For local development, set `KANBAN_PROFILE=demo` and `KANBAN_DEMO_PASSWORD` in `.env` before starting Compose. Choose a password of at least 12 characters. Sign in with `asha@example.test` for Engineering, `ravi@example.test` for QA, `meera@example.test` for read-only Engineering, `dev@example.test` for workspace administration, `nila@example.test` for ownership, or `ishan@example.test` for the independent workspace. Mailpit captures email locally. The demo seed applies once and preserves later membership changes.
- To provision the first owner outside development, an operator can run the packaged application on an empty database with `SPRING_PROFILES_ACTIVE=bootstrap`, `KANBAN_BOOTSTRAP_EMAIL`, `KANBAN_BOOTSTRAP_PASSWORD`, `KANBAN_BOOTSTRAP_WORKSPACE`, and optionally `KANBAN_BOOTSTRAP_TIME_ZONE`. Remove the profile and provisioning credentials after startup. Provision subsequent accounts by invitation. HTTPS session cookies are secure by default. Local Compose permits HTTP cookies for the loopback development stack.

## Week 3 · Kanban foundation

| Status | Work |
| --- | --- |
| Implemented | Added Flyway V4 for board and column order, cards, board-scoped labels, comments, and activity. Existing boards receive the three starter columns and keep their memberships. |
| Implemented | Added board and column settings, card details and archive, assignment to active members, title search and filters, and paginated comments and activity. The drag-and-drop and keyboard controls use the same move endpoint. |
| Verified locally | Frontend type-check and production build passed. All six integration tests passed against temporary native PostgreSQL 17.12 and Mailpit, including the V3 upgrade, private-board and viewer access, archive rules, cross-board validation, concurrent moves, and history pagination. |
| Verified in the browser | Created and assigned a card, posted a comment, moved the card by keyboard to **In progress**, then dragged it to **Done**. Checked the persisted move in the activity timeline and confirmed that title search filters and restores the card. |
| Environment | Docker Desktop did not finish starting. Ran the same integration cases in a temporary copy wired to local PostgreSQL and Mailpit. The repository retains its usual Testcontainers setup. |

### Try the board locally

Start Compose with the demo profile described above and sign in as Asha. Open **Engineering**, add a card in **To do**, and open the card to set priority, assignee, due date, or labels. Add labels from **Board settings**. Drag the card to another column or choose a column and position in the **Move card** form. Use **Board activity** to see the recorded changes.

## Week 4 · Private handoffs and deadlines

| Status | Work |
| --- | --- |
| Implemented | Added Flyway V5, workspace-admin route setup, board-local drafts, explicit preview, and retry-safe publication. |
| Implemented | Added the participant inbox, shared brief and messages, deadline proposals and decisions, cancellation, and board-admin recovery for their own side. |
| Verified locally | Frontend type-check and production build passed. All seven integration tests passed against disposable native PostgreSQL and Mailpit, including private card isolation, publish replay, competing proposals and late acceptance, an inactive coordinator, revocation and reassignment, and cancellation. |
| Verified in the browser | Configured the route as Dev, published as Asha, and opened the brief from Ravi’s QA inbox. Friday stayed agreed while Monday was pending. After Asha accepted, both sessions showed Monday. A shared message appeared in both views. |
| Environment | Docker Desktop timed out. The integration suite used a temporary copy wired to native PostgreSQL and Mailpit. |

### Try a private handoff locally

1. Sign in as Dev and open **Manage handoff routes**. Set Engineering as the source, QA as the destination, and Ravi as the receiving coordinator. Give the source-facing route a clear alias such as **QA evidence**.
2. Sign in as Asha, open Engineering, and use **Draft a handoff**. Save the explicitly shared brief, read **Shared preview**, and publish.
3. Sign in separately as Ravi and open the request in **Handoff inbox**. Agree to Friday, then propose Monday. The inbox shows Friday as agreed while Monday awaits Asha’s decision. Use **Refresh handoffs** to pick up the other side’s changes.

### Docker Compose verification · 17 December 2026

- Upgraded Docker Desktop from 4.77.0 to 4.103.0 in place after backing up its WSL data disk. The new backend moved the stale `dockerInference` socket aside. Docker Engine 29.10.2 responded on both the initial start and a subsequent stop/start. [Docker issue](https://github.com/docker/desktop-feedback/issues/460)
- Ran `docker compose --env-file .env.example --parallel 1 up --build --detach --wait` with the default local profile. The app served the built frontend and returned `UP` from its database-backed readiness endpoint. PostgreSQL applied Flyway V1–V5, RustFS passed its HTTP health check, and Mailpit answered on HTTP and SMTP.

## Week 5 · Evidence, private files, and card requirements

| Status | Work |
| --- | --- |
| Implemented | Flyway V6 adds scoped files, immutable delivery revisions, exact-revision acceptance, card gates, and a transactional approval outbox. |
| Implemented | Card files stay under board access. A draft can copy selected PDF or PNG files into the shared preview. Published briefs and submitted evidence retain their attachment sets. Unattached uploads expire after 24 hours and are swept every 15 minutes. |
| Implemented | A requester can ask for changes or approve the current revision. A card requires all of its gates to clear before it can enter an active or done column or be archived. Board admins can waive a cancelled requirement or atomically replace it with a published handoff. |
| Verified in Docker | The regular Compose stack applied V6 to its Week 4 PostgreSQL volume and returned readiness `UP`. Frontend type checking and the production build passed. |
| Verified with Testcontainers | All ten integration tests passed against PostgreSQL, RustFS, and Mailpit. Week 5 covers invalid and interrupted uploads, private downloads and explicit copies, expired staging, stale and duplicate decisions, approval versus resubmission, rollback, two required gates, cancellation recovery, and self-approval after reassignment. |
| Verified in a Compose browser walkthrough | Engineering uploaded a private file and published a copy from the preview. QA downloaded the copy and submitted v1 and v2. A Viewer saw the local blocker count. Engineering’s move and stale v1 approval failed, then approval of v2 let the card move to In progress. |

### Try evidence and a card requirement locally

1. Start Compose with the demo profile described under Week 2. As Asha, create a To do card and upload a synthetic PDF or PNG in **Card attachments**.
2. Draft a handoff on Engineering. From **Shared preview**, copy a selected attachment and choose the To do card as a requirement before publishing.
3. As Ravi, accept the deadline and submit evidence. Add a second revision after submitting v1. As Asha, refresh the handoff and approve the current revision, then move the card. To review cancellation separately, open **Handoff requirements** as the local board admin and record a reason for a waiver or replacement.

## Week 6 · Live collaboration and durable notifications

| Status | Work |
| --- | --- |
| Implemented | Flyway V7 extends the approval outbox to board and card edits, shared handoff changes, decisions, and membership changes. PostgreSQL leases pending work, persists retry timing, and inserts one receipt per account and event. |
| Implemented | The inbox supports cursor pagination, unread counts, and read state. A current permission check controls listings and acknowledgements. An access change can give an affected account a generic refresh signal without exposing the protected resource. |
| Implemented | The same-origin stream sends refresh signals and checks session validity and current audience access before delivery. The frontend deduplicates events and reloads open views after reconnecting. Shared history renders each event’s details once. |
| Verified with Testcontainers | All 12 Maven integration tests passed. Coverage includes after-commit delivery, a forced delivery failure and retry, duplicate prevention and read-state preservation, cross-board isolation, participant revocation, and logout of an active stream. |
| Verified with Docker Compose | The regular stack upgraded its Week 5 PostgreSQL volume to Flyway V7. The app returned readiness `UP`, and RustFS and Mailpit responded on their local ports. |
| Verified in separate Compose browser sessions | Engineering and QA saw handoff updates without a manual refresh. Inbox navigation and marking read worked. After a restart, QA recovered an interrupted history view and received exactly one inbox entry for each of two queued events. Revoking QA access hid existing protected entries and prevented a new handoff event from reaching QA. |

### Try live updates locally

Start Compose with the demo profile described under Week 2. Open a published handoff as Asha and Ravi in separate browser profiles. Post a shared message or decide a pending deadline. The open handoff and **Notifications** panel update in both profiles. Open a notification to revisit its board or handoff, and use **Mark read** to clear it from the unread count.

The dispatcher runs by default. For an isolated restart check, start the app with `KANBAN_NOTIFICATIONS_ENABLED=false`, commit a message, then recreate the app with the dispatcher enabled. Use the same PostgreSQL volume for both runs. Browser sessions reconnect and fetch their current authorized views.

## Week 7 · Release staging and recovery

| Status | Work |
| --- | --- |
| Implemented | Added the loopback HTTPS Compose overlay, a paired PostgreSQL and RustFS recovery tool, and the [release runbook and test matrix](java-kanban-release-runbook.md). |
| Verified with Maven | All 14 tests passed, including 2 handoff state tests and 12 PostgreSQL-backed integration tests. The frontend type check and production build passed. |
| Verified through the HTTPS proxy | The client verified the staging CA and negotiated TLS 1.3. Readiness returned `UP`. The app issued secure session cookies and delivered HTTPS invite and reset links to Mailpit. |
| Verified in separate browser profiles | The source stage and the restored release image both passed the two-board walkthrough. Private card, comment, and file access stayed scoped. Friday stayed committed during negotiation. A superseded proposal and stale v1 approval failed. One v2 acceptance plus explicit resolution of the second gate cleared the move. The stage rejected invalid and oversized files, retried delayed delivery, and removed protected access after revocation. |
| Pilot baseline and fix | With 200 cards and 20 live Chrome sessions on Docker Desktop, p95 board reads were 327 ms over 128 samples and the slowest of eight handoff messages took 2.94 seconds to appear in all four QA browsers. The diagnostic found 10 full Engineering board reloads per message. Outbox delivery for the baseline messages took 130–652 ms from the stored message timestamp. Scoped refreshes now avoid board snapshot and directory reads on handoff-only changes. |
| Verified paired restore | Backed up PostgreSQL and the RustFS volume from the image with message-specific refresh while staging writes were paused, then restarted the source. Recovered both archives in a fresh Compose project over HTTPS. Verified all seven migrations, restored sessions cleared, unused links invalidated, three original synthetic accounts able to sign in, 200 cards, the moved release card, the agreed deadline and v2 acceptance, and matching hashes for the shared brief and accepted evidence. The original Engineering file and card still returned 404 to QA. A new message appeared live in the restored QA browser. |

The Windows test host ran Chrome and Docker Desktop together with 16 logical CPUs and about 8 GB of host RAM. Docker Desktop reported about 3.7 GiB of memory. Each pilot ran with 20 authenticated streams, 16 browsers with Engineering open, and 200 active cards on that board. It timed 128 warm board responses through browser JSON parsing and timed new shared messages until they appeared in all four QA browsers.

| Pilot run | Board read p95 | Slowest live update | Observation |
| --- | ---: | ---: | --- |
| Baseline | 327 ms | 2.94 s | Eight messages. Each diagnostic message triggered 10 Kanban snapshot reads. |
| Scoped refresh | 438 ms | 5.19 s | Eight messages and zero message-triggered Kanban snapshot reads. An idle stream stayed open for 92 seconds through Nginx. |
| Instrumented rerun | 2,913 ms | 16.13 s | Five messages. The slowest POST took 9.93 seconds to return, and its refresh frame reached all four QA browsers after 10.74 seconds. The outbox recorded delivery 207–580 ms after message creation. |
| Scoped refresh with browser timings | 292 ms | 4.87 s | Eight messages and zero message-triggered Kanban snapshot reads. Three messages exceeded two seconds. The Windows host reported 41–128 MiB of free physical memory during the message samples. |
| Message-specific refresh | 314 ms | 2.41 s | Eight messages, zero message-triggered Kanban snapshot reads, and three requests per QA browser per message. Seven updates arrived in 0.76–1.09 seconds. Windows reported 55 MiB of free physical memory during the first sample and 916–1,034 MiB during the other seven. |
| Final pilot with separate measurement phases | 119 ms | 1.974 s | With all 20 sessions connected, timed eight messages before the 128 warm board reads. All eight met the two-second target. Each QA browser made three requests per message and no browser reloaded the Kanban snapshot during the message phase. Windows reported 860–1,026 MiB of free physical memory during those samples. |

The first scope change left seven requests per QA browser after each message. The message-specific hint limits the refresh to views affected by a post, including the handoff lists whose order depends on recent activity. Session and audience checks still run before sending each hint.

The paired archives remain in `release-backup-message-refresh` under the rehearsal directory, with `scheduler-staging:week7-recovery` retained locally. The temporary Compose recovery project was removed. The source staging and regular development readiness endpoints both returned `200 UP` after cleanup.

**Week 7 exit.** The final image passed HTTPS staging, the two-board browser walkthrough, and paired recovery. Both performance targets passed in the final pilot. The previous message-specific run measured a 2.41-second update immediately after the board-read burst.

## Week 8 · Demo and portfolio release

| Check | Result |
| --- | --- |
| Demo polish | Opening card details sends keyboard focus to the heading, and closing the panel returns focus to the card. A blocked keyboard move shows the gate explanation beside the move controls. At a 390 px touch viewport, the card opens and horizontal scrolling stays within the columns. |
| Fresh checkout | Installed the frontend dependencies and ran type checking and the production build from a fresh release checkout. All 14 Maven tests passed, including 12 PostgreSQL-backed integration tests. Built the isolated HTTPS stack from the same checkout with new Compose volumes. |
| Two-board walkthrough | Verified private card, comment, and file access, Friday and Monday negotiation, stale v1 rejection, exact v2 acceptance, a blocked keyboard move with a second gate, and a successful move after cancellation recovery. Connected revocation hid the shared view and stopped protected delivery. HTTPS invitations, password reset links, and secure session cookies passed. |
| Restart and replay | Committed a message while the notification worker was paused. QA reconnected after Compose recreated the app, and replay left exactly one inbox entry. The release database recorded all seven migrations and [HTTPS readiness](https://127.0.0.1:18643/actuator/health/readiness) returned `200 UP`. |
| Portfolio package | The [README](README.md) explains setup, roles, migrations, seeding, tests, and three implementation examples. The [demo walkthrough](docs/demo/README.md) contains eight screenshots of the fictional proof sequence. Candidate extensions are in the [backlog](java-kanban-workplan.md#backlog). |

**Week 8 exit.** The `v0.1.0` release passed the final run on [local HTTPS staging](https://127.0.0.1:18643/). The walkthrough and screenshots use fictional accounts and evidence from the Compose demo.

## Hosted invitations and password resets

Added Resend HTTPS delivery for the Railway backend. Local SMTP and Mailpit remain available through the existing configuration. Tests cover invitation and reset requests, the public links they carry, and how the app handles a provider rejection. Live delivery requires a sending key and sender address in Railway. The [Resend setup](java-kanban-release-runbook.md#set-up-resend-on-railway) covers the first owner transfer and invitations for additional users.

The demo profile supports a distinct password for each test account so the hosted demo can provision role-testing logins without email. The [hosted test login procedure](java-kanban-release-runbook.md#create-hosted-test-logins-without-email) covers seeding, verification, and removing the temporary password variable.

## QA review and Paper & Iris workplan

The December 20 QA review puts hosted evidence storage first. The implementation workplan separates the storage diagnosis, frontend reliability fixes, and redesign so each can be checked independently. The board still moves only when a user chooses Move after every required review clears. The design will make the next actor, agreed deadline, and exact revision visible together.

| Ticket | Status | Evidence or next step |
| --- | --- | --- |
| QA-00 | Baseline captured | Frontend dependency install, TypeScript check, Vite build and Maven verification passed on `997cd270039499a8965068958782bfc6c973ba4a`. Maven reported 19 passing tests. The isolated Compose baseline used image `a153e6a7ad4e`, HTTPS on port `18843`, and Mailpit on `18825`. |
| QA-01 | Upload and download verified in production | Railway deployment `fa2bcd4f-c44a-4fc3-8bea-5926d1e29321` ran commit `7601b6c` with the private bucket configured. The backend readiness check returned `UP`. Ravi uploaded and submitted a synthetic PNG and PDF on the live site. Asha downloaded both with matching bytes from a fresh session. The viewer received `404` and a signed-out request received `401` for each file. |
| WF-01 | Revision and two-gate workflow passed in staging and production | The current v2 was accepted exactly once. The second gate blocked movement both before and after cancellation. A board-admin waiver cleared it, and a separate Move card action persisted. |
| QA-02 | Verified in isolation and on the live site | Six regression tests passed. Vercel served the verified build from `a01a943`. A live synthetic card retained one comment and one move to In progress after refresh and a fresh sign-in. |
| QA-03 | Verified in isolation and on the live site | A hosted board event reached both open editors, and both retained their unsaved values. Compared and reapplied edits saved at the reviewed versions while preserving the second session's changes to untouched fields. |
| QA-04 | Verified in isolation and on the live site | The live test opened two notification pages with 26 rows. An incoming event and a reconnect brought the total to 28 without losing or duplicating a row. The open board refreshed and both unsaved editors retained their text. |
| UX-01 | Prototype verified · viewer sessions pending | The existing Stitch desktop and mobile artboards passed the blocked card, v2 approval, and explicit move walkthrough. The [verification and handoff](#ux-01--stitch-prototype-click-through) include scenario results, captures, and the viewer-session script. |
| UX-02A | Verified locally | Paper & Iris theme and shared components passed the Compose smoke, browser checks, and 21 frontend tests. See [tokens and checks](#ux-02a--apply-paper--iris-tokens). |
| UX-02B | Verified with Docker Compose | The board and inbox open the same review sheet. Browser checks confirmed exact v2 approval, focus return, a separate move, a remaining gate, viewer privacy, and QA upload recovery. See [workflow verification](#ux-02b--open-handoff-review-from-the-board). |
| UX-02C | Verified with Docker Compose | Verified the grouped inbox, route readiness and repair, read-only viewer board, responsive review, keyboard focus, Chrome zoom, and touch emulation. See [verification details](#ux-02c--group-the-inbox-and-support-mobile-review). |
| REL-01 | Released and verified on the live site | The hosted redesign passed upload, authorized download, exact v2 approval, the independent gate, and the explicit move. Three first-time viewer sessions remain deferred. See [production evidence](#hosted-redesign-verification) and the [post-release baseline](#post-release-pilot-baseline). |

The [hosted frontend](https://scheduler-vv2f.vercel.app/) served `index-Da6Oqu-1.js`, which matched the SHA-256 of the local baseline build. All four hosted accounts signed in, saw their expected board scope, and signed out. Vercel deployment identity remains unverified separately from the bundle match. These checks used normal application API requests with separate test sessions.

The staging diagnostics candidate `47d4409e6dc4` returned `503` during an isolated RustFS outage. Both the response and the backend warning carried request ID `72a50f23-06a6-45dc-90d3-1f880ec1e924`, with zero staged files and zero submitted revisions. After restarting RustFS, the PNG and PDF workflow passed on the same candidate.

The original hosted failure occurred on `QA audit 20 Dec: Synthetic handoff` at `2026-12-20T17:36:47Z`. The API returned `503 STORAGE_UNAVAILABLE` and the staged attachment count stayed at zero. App request ID `cec0e5c6-f20d-41af-a6bc-b91de1093abf` and Railway request ID `iwibAitYQYeWNaGEjUJq2g` identify the failure. Deployment `c5fccc27-83d3-4337-8415-ad50f762ab65` logged `Private object storage write failed (SdkClientException)` with no storage endpoint, bucket, or credentials configured.

Created the private `scheduler-evidence` bucket in Railway EU West using the existing trial. The backend gets the bucket connection and credentials through Railway service variable references and uses virtual-hosted S3 addressing. All 19 backend tests passed with the bucket adapter change. [Railway setup in the release runbook](java-kanban-release-runbook.md#connect-a-private-railway-bucket)

On `2026-12-20` at `18:30 UTC`, the same synthetic handoff received an 80-byte PNG and a 1,424-byte PDF through the live Vercel site's API. Both uploads and the evidence submission returned `201`. Asha opened revision `dc05a765-bcca-4197-b0bc-d0e1008a7233` from a fresh sign-in and downloaded both files with `200` responses and byte-for-byte matches.

At `18:36 UTC`, Asha exercised the same approval and move requests that the [live board](https://scheduler-vv2f.vercel.app/) sends. The linked `QA audit 20 Dec: Release check` card had one required handoff. A move from To do to In progress returned `409 CARD_BLOCKED` before approval. Approving the current revision returned `200`, set the handoff to Accepted, and reduced the blocker count to zero. The card stayed in To do at version `0` until a separate move returned `204`. A fresh sign-in showed the card in In progress at version `1` with one new `CARD_MOVED` history entry (`18e17393-416b-4db4-9af0-64279cad5b00`).

### QA-02 · Separate saves from board refreshes

The isolated frontend tests reproduced two false failure paths on `7601b6c`. A move had committed but a failed board read returned the displayed card to To do. A posted comment also appeared to fail after a board read error and left its text in the form. The original build failed four of six cases. The fixed build passed all six cases, covering a successful write followed by a failed read, an explicit rejection, and a lost response for each action. The tests also check that a confirmed comment appears once, that an unsuccessful recovery read leaves an uncertain comment locked, and that duplicate submit events produce only one write. TypeScript and the Vite production build passed.

Use **Refresh board** after a confirmed save with a refresh warning. After a lost comment response, **Refresh comments** reads the visible record before another post is offered. Review the refreshed list before posting the retained text as a new comment. [Release verification steps](java-kanban-release-runbook.md#verify-board-saves-and-refreshes)

The live smoke used the application bundle from Vercel with real production API requests. The deployed `index-BWV8Rckn.js` matched the local build for `a01a9437ebf40b89782b289c4ea1aaf8af6d1a01` by SHA-256 (`008fcc698347a4f4abcd64e911c4f74be9c44176d65411dfeb9131d353bf7e01`). At `18:52 UTC` on `2026-12-20`, Asha posted a comment (`201`) and moved `QA-02: save and refresh 2026-12-20 18:51:56 UTC` from To do to In progress (`204`). A fresh sign-in confirmed the column, exactly one comment (`c5ad04ba-6c59-4c81-83c0-9c8519923b34`), and exactly one move (`72b676f7-e96c-4d03-9475-4d1f57130ad7`). The final signed-out session probe briefly returned `502`. The follow-up found Railway readiness `UP`, reproduced the same saved state without repeating either write, and confirmed sign-out (`204`) followed by a signed-out session response (`401`). The production check used ordinary saves and refreshes. Fault cases ran locally.

### QA-03 · Preserve edits during incoming updates

The isolated tests reproduced two failures on `a01a943`. A card version change produced duplicate editor controls, and a refreshed handoff draft replaced the typed brief and reason. Both editors now preserve their local values and original version until the user saves, discards, or confirms leaving. A newer server version disables Save until the user compares the values and reapplies their changes or discards them. Reapplication keeps the newest saved values for untouched fields, and the eventual save checks the reviewed version. Private handoff drafts also offer **Reload draft** to check a second requester session's changes directly.

All 12 frontend tests passed, including six QA-03 cases for incoming updates, clean forms, explicit reapplication and save, navigation, stale writes, and temporary refresh failures. TypeScript and the Vite production build also passed. [Draft verification steps](java-kanban-release-runbook.md#verify-unsaved-edits-during-updates)

On `2026-12-21`, Vercel served `index-CwumT8kS.js`, matching the local build for `ea59bade4254315e5b6aafaa544b6ae4547a862e` by SHA-256 (`c11b61b5d6aa3af268254127aef492ffc55f0d5b5dc1baa885f00ce45203e4c5`). Two authorized requester sessions exercised synthetic Engineering card `5e01ba6e-33a0-4733-b67d-49d1db9f6781` and private draft `9add0675-0f7a-4584-87f8-442fe93ddb51`. A real production board event refreshed both editors while they were dirty. Both kept the local text, showed the second session's saved values, and blocked Save until review. The card saved at version `2` with the reapplied title and the second session's description. The initial draft save did not commit during the combined exercise. The separate draft check completed at `06:05 UTC` with HTTP `200` and saved version `3`, preserving the second session's reason and the original deadline and time zone.

A gateway response interrupted the first smoke attempt after the card was created. After readiness and the API recovered, verification reused that same card. The completed checks signed out both test sessions. [Live Scheduler](https://scheduler-vv2f.vercel.app/)

### QA-04 · Preserve history and drafts through reconnect

The old build lost loaded board activity on a new event and discarded older notification rows after marking them read. It also provided no connection status. The corrected frontend keeps the first page and opened older range separate. Refresh walks the current server cursors to cover that range, merges by record ID, and takes unread counts from the server. An unavailable cursor keeps the existing rows visible until the user explicitly refreshes the history.

The app announces **Live**, **Reconnecting**, or **Updates paused**. **Refresh** checks the current views when the API is reachable. Reconnect revalidates the open views while their card and handoff editors retain local text. Superseded reads are canceled and an expired session returns to sign-in.

All 21 frontend tests passed, including nine QA-04 cases covering page retention and ordering, authoritative unread counts, inbox access changes, invalid cursors, in-flight requests, board switching, manual refresh, and reconnect with unsaved edits. TypeScript and the Vite build passed. [Reconnect verification steps](java-kanban-release-runbook.md#verify-live-refresh-and-reconnect)

At `06:52 UTC` on `2026-12-21`, the [live frontend](https://scheduler-vv2f.vercel.app/) served `index-CXfgt9RU.js` from commit `92747f07a3917bce6c1962e82a0fea86c166c6c1`, matching the local SHA-256 `0848864b2eb5870df5924deaa0c1f92828002ab570287416eeaa94eef333fd04`. The hosted test used two requester sessions, synthetic card `f5385461-30c7-4a1c-aae3-38498e9afddf`, and the existing private QA-03 handoff draft. The synthetic card and eight labeled comments provided the second notification page.

The displayed notification count went from 26 loaded rows to 27 after a real board event. The test client then disconnected, showed **Updates paused**, and transitioned through **Reconnecting** to **Live** on a second production event stream. It loaded the missed card update and displayed 28 unique notification rows in order. The open card and private handoff drafts both retained their unsaved text. The manual refresh check agreed with the server's four unread notifications. A test that marks an older row read ran in isolation. Both hosted sessions signed out successfully.

### WF-01 · Verify the full handoff with two required gates

The HTTPS Compose rehearsal passed at `08:17:57 UTC` on `2026-12-21` using image `47d4409e6dc4` and the existing `QA00 baseline route`. The production repeat passed at `08:19:27 UTC` on the Vercel frontend for commit `92747f07a3917bce6c1962e82a0fea86c166c6c1`. The check used Dev for route inspection, Asha for Engineering and decisions, Ravi for fulfillment, and Meera for read-only scope. The test exercised the published UI for requesting changes, stale and current approvals, the waiver, and card moves. Fixture setup and persisted-state checks used the site's application API. [Live Scheduler](https://scheduler-vv2f.vercel.app/)

The disposable Engineering card was `WF-01 synthetic release 2026-12-21 08:18:21 UTC` (`18d63dcf-309a-40cc-92c4-f64f524b3ac0`). Both reviews used the existing `QA audit 20 Dec` route. The first handoff was `dbf01236-3ef5-4d85-8274-9935ee126abc` and the second was `4cf178ba-5731-45be-9a28-bbafcf54ecd6`.

| Check | Expected | Observed on the live site |
| --- | --- | --- |
| Published brief and board scope | Ravi can read the agreed brief and selected copy. Engineering-only records stay scoped. | The shared PNG matched the source bytes. Ravi received `404` for the private card, comment list, and original file. Meera could read Engineering and see the blocker count. Shared evidence and gate details stayed private. Dev could inspect the route. |
| Initial move and negotiated deadline | Two open requirements block the card. A proposed date becomes committed on acceptance. | The move returned `409 CARD_BLOCKED` and left column, position, and version unchanged. The January 4 date remained committed through the January 6 decline. The old proposal returned `409 STALE_PROPOSAL`. The January 7 date became committed on acceptance in `Asia/Kolkata`. |
| Requested changes and v2 | The updated evidence becomes current. Stale v1 cannot be approved. | Asha's v1 changes request returned `204` and Ravi saw its reason in history. Both revisions remained visible. The PNG v1 and PDF v2 downloads matched byte for byte. An open v1 review returned `409 STALE_DELIVERY`. Approving v2 returned `200` and recorded one acceptance event (`18793858-91f4-4062-8fde-c610412c2c85`). |
| Second gate and cancellation | The first approval clears one requirement. Cancellation alone leaves the remaining requirement blocking. | Each move returned `409 CARD_BLOCKED` with one blocker. The card stayed in To do after v2 approval and after the second handoff was cancelled. |
| Waiver and manual move | The waiver records its actor and reason. The card moves only when the user selects Move card. | Asha's waiver returned `204` and left the card in To do with zero blockers. The explicit move returned `204`. A fresh sign-in confirmed **In progress**, the exact v2 acceptance, one waiver (`9e643715-29b7-4176-80b7-3a16aac8e540`), and one move (`7996f0b5-8f16-4c3c-9f03-fca2fd0e5593`). |

Both runs signed out all six sessions. [Verification steps](java-kanban-release-runbook.md#verify-evidence-revisions-and-two-required-handoffs)

### UX-01 · Stitch prototype click-through

The original Paper & Iris canvas put the blocked Release v2.4 card in **In progress** on both artboards. The baseline ZIP preserves the original desktop and mobile screens and design system. The updated ZIP contains the interactive HTML for both screens and `paper_iris_design_system.md`. [Existing Stitch project](https://stitch.google.com/projects/12370188924504600666?pli=1) · [Baseline export](<C:/Users/niket/Downloads/stitch_paper_iris_scheduler.zip>) · [Updated export](<C:/Users/niket/Downloads/stitch_paper_iris_scheduler (1).zip>)

The prototype uses the fictional **Release v2.4** card, the agreed December 18 date, and `qa-smoke-v2.pdf`. Select either artboard in Stitch and choose **Interact**. **Requester**, **QA coordinator**, and **Viewer** open separate synthetic scenarios. Reload before each participant to clear any notes edited during the previous session.

| Starting point | Link map |
| --- | --- |
| Requester | **To do → Blocked · 1 approval → Review v2 → Approve v2 → Confirm approval → Ready to move in To do → Move card → In progress**. Cancel returns to review. |
| v1 branch and QA coordinator | **v1 evidence → Request changes → Send to QA coordinator → Submit `qa-smoke-v2.pdf` → Upload unavailable → Retry upload → Current v2 review**. |
| Two-gate alternate | **Blocked · 2 approvals → Approve v2 → Confirm approval → Blocked · 1 approval (Security) in To do**. |
| Date proposal | **Review → Agreed Dec 18 and proposed Dec 22 → Accept proposed date → Agreed Dec 22**. |
| Mobile requester | **To do → Blocked → Full-screen v2 review → Back to grouped list**, or **Approve v2 → Confirm approval → Move card**. |
| Viewer | **1 pending gate → View evidence → Read-only review → Back**. |

| Starting state and action | Expected Play result | Verification |
| --- | --- | --- |
| Engineering board, **Blocked** on Release v2.4 | Review opens on the exact current v2. The reviewer, committed date, and filename are visible. | Passed in Stitch Interact. The card started in **To do**. Review showed Devon Brooks, December 18, 2026, and `qa-smoke-v2.pdf`. |
| Review v2, **Approve v2**, then **Cancel** | The confirmation names v2. Cancel returns to the review with the card and decision state intact. | Passed on desktop and mobile. The confirmation named `qa-smoke-v2.pdf` and Cancel returned to the current revision with **Approve v2** still available. |
| Review v2, confirm approval | The card shows **Ready to move** in **To do**. | Passed on desktop and mobile. The v2 accepted card remained in **To do** with counts of 2 / 2 and the separate **Move card** control. |
| **Ready to move**, then **Move card** | The card appears under **In progress** only after the explicit move. | Passed on both artboards. Counts changed to 1 / 3 and the move control disappeared. A follow-up corrected the stale badge. Both moved cards now show **v2 Accepted**. |
| v1 review, **Request changes**, then QA submits v2 | The request reaches the QA evidence screen. The reviewer can return to current v2 and still see v1 in history. | Passed on desktop and mobile. The entered reason appeared on Devon's QA screen. The successful retry returned to v2 with collapsed v1 history and an available approval action. |
| Approve v2 while a second requirement remains | The remaining requirement is visible and the card stays in **To do** with its move blocked. | Passed on both artboards. **Blocked · 2 approvals** became **Blocked · 1 approval (Security)**. The card remained in **To do** without a move control. |
| Mobile review, **Back** | The grouped board returns to the original card action with its prior state intact. | Passed in Stitch. After opening the blocked card, Enter activated **Back** and returned to the grouped list. A second Enter, with no pointer or Tab input between presses, reopened the same Release v2.4 review for `qa-smoke-v2.pdf`. |
| QA upload unavailable | The local evidence draft remains visible with a retry path. | Passed on desktop and mobile. Customized notes survived the unavailable state. The retry submitted `qa-smoke-v2.pdf` and reopened current v2. |
| Pending deadline, then accept | The committed date stays visible while the proposed date is pending. The date changes after acceptance. | Passed on desktop and mobile. December 18 remained agreed while December 22 was proposed. Accepting the proposal updated the agreed date to December 22. |
| Viewer entry point | The board shows a neutral blocker count. **View evidence** opens a read-only review. | Passed after adding the missing entry point to both artboards. The board showed **1 pending gate**. The review showed the actor, dates, v2 file, and collapsed history. Write actions were absent. |

The user’s desktop recording shows the proposed date becoming agreed by 0:12, the QA draft surviving an unavailable upload at 0:26, and the retry returning to current v2 by 0:31. The card still shows **Blocked · 1 approval** after the upload.

The mobile recording shows the draft surviving the upload error at 0:17 and `qa-smoke-v2.pdf` back in review by 0:20. At 0:21.5, the approved release is still in **To do** with **Move card** available. After that separate click, the card appears in **In progress** by 0:23.3 with **v2 Accepted** and counts of 1 / 3. The keyboard return was verified separately in Stitch.

Both exported artboards preserve oat `#F8F6F1`, white `#FFFFFF`, ink `#171B2E`, and iris `#4936B8`. The outline changed from `#C8C6C2` to `#828398`. The exported design system and HTML include UX-02A's waiting amber `#784409` on `#FFF0D6`, changes berry `#902746` on `#FBEAF0`, and approval pine `#17573D` on `#E5F5ED`. The prototype retains IBM Plex Serif headings, JetBrains Mono filenames and revision labels, and Inter Tight body and controls. Inter Tight is the intentional variation from UX-02A's suggested Inter.

#### Annotated captures

**Desktop after approval.** Release v2.4 is still in **To do** and the separate **Move card** button is available. The two visible columns still show counts of 2 / 2. [Desktop capture](docs/ux-01-desktop-ready-to-move.png)

**Mobile before confirmation.** The screen names Devon Brooks and `qa-smoke-v2.pdf`. December 18 is agreed, December 22 is proposed, and the confirmation describes the separate move. [Mobile capture](docs/ux-01-mobile-v2-confirmation.png)

#### First-time viewer sessions

The project owner deferred the three first-time viewer sessions until after production promotion. Start each participant at the Requester entry point without explaining the interface. Ask why the card is blocked and who acts next, which date is committed, which file Approve v2 applies to, and what action moves the card after approval. On mobile, ask what to do after the upload error. Record elapsed seconds, answers, wrong clicks, and whether each participant can identify the blocker, next actor, and v2 file within ten seconds. A Chrome dry run verified both artboards and the mobile retry. First-time viewer results remain unmeasured, including how viewers interpret Devon being labelled the next actor while the requester has the approval control.

### UX-02A · Apply Paper & Iris tokens

The frontend theme sets oat `#F8F6F1` for the canvas, white `#FFFFFF` for surfaces, ink `#171B2E` for text, iris `#4936B8` for actions and focus, and `#828398` for control outlines. `#DFDFE9` is used for decorative borders and dividers. Inter serves card and control text, IBM Plex Serif serves major headings, and JetBrains Mono serves filenames and revision labels. The frontend serves the packaged fonts and their [license notices](frontend/public/assets/font-licenses.txt).

| State | Treatment | Text contrast |
| --- | --- | --- |
| Waiting or blocked | Amber `#784409` on `#FFF0D6` with a status label and clock mark | 7.11:1 |
| Changes requested or error | Berry `#902746` on `#FBEAF0` with a status label or alert text | 7.07:1 |
| Approved or saved | Pine `#17573D` on `#E5F5ED` with a status label or confirmation text | 7.55:1 |

The handoff detail shows the agreed and proposed deadlines together, with the timezone on each date. Evidence labels distinguish current from accepted revisions, and long attachment filenames can wrap. Empty history and evidence states use the same presentation. Status badges include text and a decorative mark. The shared styles introduce no animation.

TypeScript, the production Vite build, and all 21 existing frontend tests passed. The selected navigation text measured 9.66:1 on its tint. The control outline measured 3.72:1 against white and 3.44:1 against oat. These checks compare the selected color pairs against the WCAG text and control thresholds. [Text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) · [Control contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

The isolated `scheduler-ux02a` Compose stack reported readiness `UP`. Maven Central interrupted dependency downloads during the initial Docker build. The local Maven package then succeeded, and a temporary Compose override ran the newly packaged JAR with the same Java 21 runtime, PostgreSQL, RustFS, and Mailpit. The synthetic API smoke verified the blocking gate, agreed and proposed dates in different timezones, a long revision filename, approval, and empty evidence.

The browser loaded all three self-hosted fonts. At desktop width the dates appeared side by side. At 320 and 390 pixels the dates stacked, a 154-character filename stayed inside its row, and the handoff view had no horizontal page overflow. Keyboard Tab reached **Decline deadline** with the iris focus outline, the enabled hover state used dark iris, and the selected workspace had an iris marker. The browser also showed the waiting, changes, accepted, and empty states against the synthetic Compose data.

### UX-02B · Open handoff review from the board

The workspace rail provides **Boards**, **Handoffs**, and **Settings** with workspace-scoped URLs. Boards opens the last authorized board or shows the picker. Opening a review keeps the board mounted with its filters and scroll position. The Spring Boot board snapshot returns the blocker counts in one query and includes review links only for authorized participants. The modal shows the next actor, agreed and pending dates, current file, and history. A pinned action area offers evidence decisions to the requester and upload controls to QA. Approval checks the current revision ID again before writing.

The isolated `scheduler-ux02b` Compose project ran the current production bundle at [the local verification site](http://127.0.0.1:18080/). A temporary override used the locally packaged Java 21 application with PostgreSQL, RustFS, and Mailpit. Readiness returned `UP` before the walkthrough and after storage recovery.

| Check | Observed result |
| --- | --- |
| Board and inbox entry | One click from the card opened **Release v2.4 evidence review**, including the next actor, separate agreed and pending dates, and `qa-smoke-v2.png`. The inbox opened the same handoff. Close restored focus to the board’s review button and preserved the filter. The actions stayed pinned while the sheet body could scroll. |
| Exact v2 and manual move | Cancel returned to review. Confirming v2 showed **Revision 2 approved** and left the card in **To do** with **Ready to move**. The non-drag **Move card** action moved it to **In progress**. A fresh read confirmed the accepted revision ID, one approval event, and the final column. |
| Independent requirement | Approving the primary handoff left the alternate card in **To do** with one pending handoff. Its move returned the required-handoff error. The direct review button offered the remaining Security handoff. |
| Viewer privacy | Meera saw the neutral blocker count without a review button. Opening the same review URL showed an unavailable message, and the handoff API returned `404`. |
| QA recovery and change request | QA saw upload controls. A stopped RustFS container caused the browser to show the storage-unavailable alert while preserving the evidence summary. After restart, retry staged `qa-storage-retry.png` and QA submitted the draft. Asha requested changes on that file and saw the reason in history and a saved announcement. |
| Refresh and stale decisions | Frontend regression checks retained the visible file and dates through a failed refresh, rejected a superseded revision with the same filename, and checked a lost approval receipt without repeating the write. |

TypeScript, the production Vite build, all 23 frontend tests, and the targeted backend Testcontainers test passed. [Repeat the Compose walkthrough](java-kanban-release-runbook.md#verify-the-board-to-handoff-review)

### UX-02C · Group the inbox and support mobile review

**Needs you**, **Waiting**, and **Closed** are filtered by participant and group before pagination. Open rows show the next actor along with the agreed and pending dates, when available. Each group keeps its own loaded pages through live refresh. A review stays open if its handoff changes groups. When the original row disappears, closing review returns focus to the group control.

**Settings → Routes** shows whether a receiving coordinator can act on an enabled route. An unavailable coordinator produces **No active coordinator**. The admin can select an eligible writer to restore the route. A viewer sees a persistent **Read-only** label and the board’s authorized content.

The isolated `scheduler-ux02c` Compose project ran at `http://127.0.0.1:18081/` and returned `UP` from readiness before and after the walkthrough. A temporary Compose override ran the locally packaged frontend and backend in the Java 21 runtime with PostgreSQL, RustFS, and Mailpit. TypeScript, the production Vite build, all 23 frontend tests, and the targeted backend Testcontainers integration test passed.

| Check | Observed result |
| --- | --- |
| Grouping and refresh | **Needs you** showed the pending review, its next actor, and both dates with timezones. **Waiting** loaded 25 of 27 rows, then both older entries. Refresh kept the selected group, the open older handoff, and the loaded pages. |
| Approval and empty state | Approving `mobile-current.png` kept the review open and moved the handoff to **Closed**. **View Waiting** on the empty **Needs you** state reopened the loaded Waiting results. A fresh API session confirmed the exact accepted revision. |
| Admin and viewer | A ready route and **No active coordinator** appeared together in Settings. Saving an eligible coordinator changed the unavailable route to **Ready**, including after reload. The viewer’s board showed **Read-only** without edit controls, the Settings link, or access to the private review. |
| Responsive layout | At 1440 px, the board used side-by-side columns. At 768 px, it grouped cards under the configured column labels and opened the review over the board. At 390 and 320 px, **Back** and the pinned actions fit in a full-page review without horizontal overflow. At 320 × 330, the request-changes textarea stayed visible on focus and the required-field validation ran. |
| Keyboard and accessibility | Tab reached **Back** with a visible outline. Closing returned focus to the original board action or inbox row, or to the group control after its row moved. Board filters survived the round trip. The browser accessibility tree exposed the group selection, dialog name, headings, and action names. |
| Zoom and touch | At actual 200% Chrome zoom, the inbox row opened a named review with the evidence actions available. Chrome’s iPhone 16 preset opened the full-page review, approved the exact revision, and returned with **Back** using emulated taps. [Chrome Device Mode](https://developer.chrome.com/docs/devtools/device-mode) |

The phone keyboard was simulated by reducing viewport height. Physical-device and spoken screen-reader checks remain open. [Repeat the Compose walkthrough](java-kanban-release-runbook.md#verify-the-grouped-inbox-route-settings-and-mobile-review)

### REL-01 · Stage and verify the redesign

The final application candidate is `f513d3164d00622309405356c790631447031d74` on `codex/scheduler-rel-01`. The root Dockerfile produced `scheduler-rel01:f513d31` with image ID `sha256:b5bc46823c9bcc9e65a7a17a80a294c3fcced7d1784f929c768efecea64b9985`. The isolated `scheduler-rel01` Compose project runs at `https://127.0.0.1:18943/`. Readiness returned `UP` over TLS with the staging CA. The image serves `/assets/index-4C5KguuY.js` with SHA-256 `eb8bcedb1c98ea20d7359928f0ecf387b41cc80250b4ae690cc0c39475d204d8`, matching the local build. The redesign adds no migration or change to evidence storage configuration. Schema version remains 7.

On 21 December 2026, local checks passed TypeScript, the production Vite build, 23 frontend tests, and all 19 backend tests. The initial full backend run caught an obsolete `Kanban` title assertion, which now checks `Scheduler`. A run concurrent with Docker image compilation timed out waiting for one notification. The full serial rerun and the final image’s HTTPS reconnect check passed.

| Check | Observed in HTTPS Compose staging |
| --- | --- |
| Accounts and empty states | Mailpit captured a viewer invitation and password reset pointing to the staging HTTPS origin. Tokens worked once, the password reset revoked the old session, and the new password opened the intended viewer workspace. An empty board and a populated board’s no-results query both returned their columns with zero visible cards. |
| Four-role workflow | Dev configured the route, Asha requested changes on v1, Ravi submitted v2, and Meera retained read-only access to the board without handoff access. The stale v1 approval returned `409 STALE_DELIVERY`. Exactly one v2 approval persisted. The remaining gate blocked movement after both v2 approval and cancellation, and only the board-admin waiver followed by a separate move placed the card in **In progress**. |
| Evidence and persistence | The 80-byte PNG and 1,424-byte PDF matched their originals on authorized downloads. The replacement image returned both original files byte for byte, the accepted v2, and the previously moved card. |
| Save, drafts, and live recovery | The frontend tests passed the saved-write, unknown-outcome, unsaved draft, and older-history cases. The HTTPS event stream sent refresh events before and after reconnect. A fresh board read included the card created while disconnected exactly once. |
| Device and keyboard | The build matches the frontend exercised at 320, 390, 768, and 1440 px, at Chrome 200% zoom, and with keyboard and emulated taps. The HTTPS client trusted the staging CA. The in-app browser rejected that CA, so its interaction evidence comes from the earlier local Compose walkthrough. [UX-02C checks](#ux-02c--group-the-inbox-and-support-mobile-review) |

The final staging workflow finished at `18:21:34 UTC`. The synthetic card `c01798a4-d6ed-4cfa-af8b-74256f76095f` ended in **In progress**, with blocker counts `2 → 1 → 1 → 0`. The accepted revision is `7f072507-c61a-4de8-a9a0-e2f15dd2f449`, the approval event is `ec709b01-0a21-4fcc-9c38-a91139c3f462`, and the separate move event is `aa954078-cded-4786-b36a-347374be2147`. Seven workflow sessions signed out.

**Hosted baseline.** Vercel’s `scheduler-vv2f` project listed deployment `91a22q2TnZBcUaiSX2Gpth69xVit`. The public page served `index-CXfgt9RU.js`, the previously verified bundle for `92747f0`, and its signed-out API returned `401 SIGN_IN_REQUIRED`. Railway listed deployment `bad1b444-ae65-49fa-8db4-69cc2e5dff61` as active for **Preserve loaded history and drafts through live reconnects**. Its public readiness endpoint returned `200 UP`. These are the compatible pre-redesign rollback targets, subject to provider retention. [Vercel project](https://vercel.com/personal-3d59/scheduler-vv2f) · [Railway deployment](https://railway.com/project/08a4ced3-2caf-44f2-a29d-9884a9bae74a/service/39765d35-b6e1-4341-8a7d-5b3ee404cae3?environmentId=b4e424d4-c6c3-4363-b685-857cfa6ccf1e&id=bad1b444-ae65-49fa-8db4-69cc2e5dff61)

**Release decision.** Staging and the hosted smoke passed. Keep the production deployment. The project owner approved deferring the three first-time viewer sessions. The annotated prototype and verified walkthrough document the flow while those usability observations remain open. [Promotion and rollback steps](java-kanban-release-runbook.md#stage-and-promote-the-redesign) · [Viewer session script](#first-time-viewer-sessions)

#### Hosted redesign verification

Production commit `1902e24f5038327a729835f7835b66dab357276c` passed GitHub CI. The canonical Vercel site and Railway both served the staged `index-4C5KguuY.js` bytes. Railway readiness returned `200 UP`, and a signed-out request forwarded from Vercel returned `401 SIGN_IN_REQUIRED`. [Live Scheduler](https://scheduler-vv2f.vercel.app/) · [GitHub CI](https://github.com/tanishq-y/Scheduler/actions/runs/50959215228/job/157317268555) · [Vercel deployment](https://vercel.com/personal-3d59/scheduler-vv2f/5HekdmsUPzpb6wP4hjyFka45dsNP) · [Railway deployment](https://railway.com/project/08a4ced3-2caf-44f2-a29d-9884a9bae74a/service/39765d35-b6e1-4341-8a7d-5b3ee404cae3?id=a86f947b-8894-4fbc-b560-4073ba2a21c5&environmentId=b4e424d4-c6c3-4363-b685-857cfa6ccf1e)

| Check | Observed on 22 December 2026 |
| --- | --- |
| Upload, changes, and download | Ravi submitted an 80-byte PNG as v1. Asha requested changes. Ravi submitted a 1,424-byte PDF as v2. Both files matched the originals in a fresh reviewer session. The read-only viewer could see the board’s blocker count and received `404` for the private evidence. |
| Exact v2 approval | A stale v1 request returned `409 STALE_DELIVERY`. V2 `bd185177-1249-4b28-8dce-eb60d95cc5c5` was accepted once, with event `fb928f1e-fdb8-4625-96e5-d42ac296a09c`. The handoff moved from **Needs you** to **Closed**. |
| Separate manual move | The card stayed in **To do** when v2 was approved and when the second gate was cancelled. After waiver `ffc0bdf6-09f7-4c09-8994-f4319280085f`, the card still stayed in **To do** with zero blockers. A separate move request returned `204`. A fresh session confirmed **In progress**, version `1`, and exactly one move event `e81615df-0bcd-42a9-b812-c2d5e5d1f58c`. |

The hosted smoke used ordinary application requests through the public Vercel origin, the existing test route, and one synthetic card `4ce33029-3798-4a89-9245-c81862d142b3`. The move committed at `03:03:59 UTC`. The initial script’s timing assertion looked for the outbox event name in shared history. A read-back used the correct history event and verified the same fixture without repeating any writes. All test sessions signed out.

#### Post-release pilot baseline

The first synthetic production sample measured **4.913 s** from v2 submission to approval, **46.355 s** from handoff publish to clearing the last required gate, and **0 failures in 2 evidence uploads**. These timings reflect a scripted smoke with one card. The [Week 7 pilot](#week-7--release-staging-and-recovery) remains the local board and live-update baseline.

For the next pilot sample, record the environment and observation window, count approved and unresolved handoffs separately, and divide failed uploads by all upload attempts. Record time to identify the next action only after the first-time viewer sessions resume. The [synthetic walkthrough](docs/demo/README.md) and [post-release checks](java-kanban-release-runbook.md#post-release-checks) cover how to reproduce the functional measurements.

## Iris Relay V4 follow-up

On 27 December 2026, the three fixes passed in the in-app Chromium browser against the isolated Docker Compose project `scheduler-iris-review`. Readiness reported `UP`. The rebuilt Iris frontend served `index-CGhGRWtq.js` with the existing Spring Boot image `scheduler-rel01:f513d31` and local PostgreSQL and RustFS. Frontend type checking, the production build, and all 27 frontend tests passed.

| Check | Browser result |
| --- | --- |
| Upload recovery | The local proxy returned a lost receipt after the backend saved an 80-byte PNG with HTTP 201. Retry stayed disabled while the attachment check was delayed. The checked list showed exactly one PNG, the matching upload cleared the old file selection, and the evidence summary stayed intact. The browser download matched the original byte for byte. |
| Review keyboard navigation | Enter on the blocked card's **Open handoff review** action focused the review heading. Tab reached **Back**, then **Refresh handoff**. Enter on **Back** restored focus to the card's review action. |
| Notification keyboard navigation | Enter on **Open board** focused the **Engineering** heading. Tab reached **Refresh board**. Browser Back returned focus to the original **Open board** action. |

[Repeat the Iris Relay checks](java-kanban-release-runbook.md#verify-iris-relay-upload-recovery-and-keyboard-navigation)

### Live verification

On 27 December 2026 UTC, GitHub merged Iris Relay V4 into `main` at `ad68f7e`. The canonical Vercel site and Railway both served `index-CGhGRWtq.js`. The Vercel asset matched the locally verified build byte for byte. GitHub CI passed, Railway readiness returned `200 UP`, and the signed-out Vercel API returned `401 SIGN_IN_REQUIRED`. [Merge](https://github.com/tanishq-y/Scheduler/pull/1) · [GitHub CI](https://github.com/tanishq-y/Scheduler/actions/runs/52153726765/job/161270417806) · [Vercel deployment](https://vercel.com/personal-3d59/scheduler-vv2f/3eANxvDjDgn8Q7LpUmLnZTEGRjwR) · [Railway deployment](https://railway.com/project/08a4ced3-2caf-44f2-a29d-9884a9bae74a/service/39765d35-b6e1-4341-8a7d-5b3ee404cae3?id=e13c79bb-b317-46bb-b8c7-baf494f1ca7d&environmentId=b4e424d4-c6c3-4363-b685-857cfa6ccf1e)

| Check | Live browser result |
| --- | --- |
| Upload recovery | Railway saved the synthetic 80-byte PNG with HTTP 201. A loopback test proxy dropped the receipt and delayed the attachment check for that browser session. Retry stayed disabled until the check finished. The list showed one file, the old selection cleared, and the evidence summary stayed intact. The browser download matched the original bytes. |
| Review keyboard navigation | Enter on the blocked card's **Open handoff review** action focused the review heading. Tab reached **Back**, then **Refresh handoff**. Activating **Back** restored focus to the card's review action. |
| Notification keyboard navigation | Enter on **Open board** focused the **Engineering** heading. Tab reached **Refresh board**, and browser Back restored focus to the original notification action. |

The authenticated Chromium checks used the published frontend and production API through a temporary loopback proxy with synthetic requester and coordinator accounts. [Live Scheduler](https://scheduler-vv2f.vercel.app/)

## First UI and UX audit fixes

On 28 December 2026, **Add card** gained the same discard confirmation as selecting another card. Changes made while a create request is pending stay in the original editor. The evidence summary now uses the unsaved-edit guard when leaving review, and **Mark read** moves keyboard focus to its notification row before the button is replaced.

All 29 frontend tests passed, along with type checking and the production build. The full Dockerfile built through Compose. The isolated `scheduler-iris-review` project served `index-BLAUuELf.js` and returned `UP` on the readiness endpoint. [Audit implementation tracker](docs/iris-relay-ui-ux-review.md#implementation-progress) · [Frontend regressions](frontend/tests/save-refresh.test.mjs)

| Check | Chromium result against Docker Compose |
| --- | --- |
| Card creation | With an unsaved title in the open card, **Add card** prompted before creating. **Cancel** kept both typed values and created no card. Accepting the prompt created one synthetic card, opened its editor, and left the original card's saved title intact. The automated regression also covered edits made while creation was pending. |
| Evidence summary | In-app **Back**, Escape, and browser Back each showed the discard prompt. Canceling the prompt kept the exact summary and staged PNG. Confirming browser Back returned to the inbox. Reopening showed a blank summary and the same staged file. Escape then closed the clean review without a prompt. |
| Notification focus | Enter on **Mark read** moved focus to the same notification row and the unread count dropped from six to five. The next Tab reached that row's **Open handoff** action. The automated regression covered an older page as well. |

## Remaining P1 audit fixes

On 28 December 2026, the isolated Docker Compose project `scheduler-iris-review` served `index-B2iWDvtj.js` and returned `UP` on readiness. All browser changes used local synthetic data. All 19 backend tests passed. [Audit implementation tracker](docs/iris-relay-ui-ux-review.md#implementation-progress)

| Check | Result |
| --- | --- |
| Unsaved drafts | Private card comments and shared messages survived refresh with their text intact. A pending board-member status change remained selected after refresh. The corresponding database integration test rejected a stale membership update with `STALE_MEMBERSHIP`. |
| Handoff requirements and manual movement | The blocked card explained the restriction and focused **Handoff requirements** on request. In progress and Done were disabled while To do remained available. The searchable picker attached the eligible second handoff. Approving primary v2 cleared one gate and still blocked movement. Approving the second requirement cleared the remaining gate and left the card in To do until **Move card** moved it to In progress. The integration test also covered picker access and private titles in the replacement list. |
| Concurrent decisions | The primary review named Ravi for the deadline decision and Asha for the evidence decision. It showed the agreed date, pending proposal, and the current `p1-primary-v2.png` together. Approval was for v2. |
| Administrative actions | Settings showed **Board administration · Engineering** and **Members on Engineering**. Archive, owner transfer, suspension, demotion, and reassignment now name the target and effect before submission. A follow-up browser pass completed ownership transfer and participant reassignment. [Admin verification](#ownership-transfer-and-participant-reassignment) |

## P2 focus and progress feedback

The same Compose stack served `index-BSmB4AzK.js` for the upload recovery checks and `index-CCZTiZLA.js` for the final board-focus check. Both used a local frontend overlay on the verified application image. Frontend type checking, the production build, and all 29 frontend tests passed on the final changes. [Frontend regressions](frontend/tests/save-refresh.test.mjs)

| Check | Chromium result |
| --- | --- |
| Interrupted upload | When the first upload never reached storage, **Check uploaded files** enabled and focused **Retry upload**. The selected PNG and evidence summary remained intact. |
| Lost upload receipt | After the retry reached storage and its receipt was replaced, checking focused the matching-upload result. The list contained exactly one copy of the PNG, the old file selection cleared, and the evidence summary remained intact. |
| Notifications and board focus | Enter on **Mark read** kept focus on the affected row as the unread count fell from ten to nine. **Open board** focused the **Engineering** heading after the board finished loading. The next Tab reached **Refresh board**, and browser Back restored focus to **Open board**. An automated regression held back the new board response to test the focus change from the **Boards** heading. |
| Review and refresh | Opening review focused the title. Tab reached **Back**, then **Refresh handoff**. Back restored focus to the originating inbox action. **Refresh** showed **Checking for updates…** while retaining focus. The delayed attachment-check regression also verified in-progress feedback. |

The board results and card navigation work was verified in the [P2 board and card layout pass](#p2-board-and-card-layout).

## Ownership transfer and participant reassignment

On 28 December 2026, Chromium ran both workflows on the local Compose stack with synthetic accounts and application asset `index-CBN5UFo3.js`. Both forms show the confirmation in the page, focus its text, and return to the original action when canceled.

| Check | Result |
| --- | --- |
| Ownership transfer | The confirmation named Release Pilot and Dev and explained that Nila would become Admin. Cancel kept the successor selected. Confirm showed Dev as Owner and Nila as Admin, and the former owner lost the transfer control. Fresh sessions independently returned the matching roles. The original test-workspace roles were restored after verification. |
| Participant reassignment | The confirmation named the handoff, Engineering, the requester role, and both accounts. Cancel kept Asha as requester. Confirm showed Nila as requester and redacted the shared title from Asha's board-admin list. Fresh sessions verified Nila could open the shared review, Asha received `404`, Ravi remained the fulfiller, and the reassignment was recorded in shared history. |

## P2 board and card layout

On 28 December 2026, the full Dockerfile built through Compose. The isolated `scheduler-iris-review` stack served `index-DA_pfi7P.js` and returned `UP` on readiness. Frontend type checking, the production build, and all 31 frontend tests passed. [Audit tracker](docs/iris-relay-ui-ux-review.md#implementation-progress)

| Check | Chromium result |
| --- | --- |
| Board filters and reset | A search combined with status and a due date returned zero cards and announced **No cards match your filters.** **Clear filters** restored the board, reset all five inputs, and returned focus to Search titles. A search for the disposable release card announced **1 matching card**. A regression test held a filtered response until after reset and checked that it could not replace the restored results. |
| Desktop keyboard and move | Enter on the blocked card focused its title. The three header controls moved focus to **Move card**, **Handoff requirements**, and **Card activity**. In progress and Done stayed disabled for the blocked card. A cleared test card moved to Done through the new layout and was returned to In progress. **Close card** restored focus to the card's board entry. |
| Phone-width layout | At a 390 × 844 Chromium viewport, the board and card fit without horizontal scrolling. The three header controls were each 44 pixels high, wrapped as needed, and focused their sections when clicked. The browser viewport was restored after the check. |

## P2 action hierarchy

Verified on 29 December 2026 in Chromium against the isolated `scheduler-iris-review` Compose stack. The full Docker image built, served `index-BEts4Fvc.js`, and reported `UP` on readiness. Frontend type checking and all 32 frontend tests passed. [Audit tracker](docs/iris-relay-ui-ux-review.md#implementation-progress)

| Check | Browser result |
| --- | --- |
| Notifications | **Open handoff** used the filled primary style and **Mark read** used the outlined secondary style. Marking a row read reduced the unread count from 11 to 10 and kept focus on that row. The next Tab reached **Open handoff**, which opened the correct review. At 390 pixels the actions fit without horizontal scrolling. |
| Invitations | **Email a board invitation** was prominent and **Grant access directly** had a separate disclosure and outlined action. A rejected board invitation retained the typed address and displayed the server error beside the form. In workspace invitations, choosing a board showed its role field and clearing the selection hid it. The synthetic invitation arrived in the local Mailpit inbox. Its acceptance screen emphasized **Accept invitation** and **Sign in** in their respective forms, with the account switch as a secondary action. |
| Editors and access settings | **Save card** activated after an edit. **Discard edits** and **Reload card** were secondary, and archive used a separate destructive treatment. The archive confirmation named the card, board, and unsaved edits. Cancel preserved the draft and returned focus. Saving showed **Card saved.** and the disposable card was restored afterward. A pending suspension named the member, board, and access change, and cancel returned focus to that row's save action. |
| Archive and long filenames | The named column confirmation appeared before submission. The server rejected archiving a column with active cards, and the column stayed visible. At 320 pixels, a staged file with a 163-character name and its confirmation fit without horizontal scrolling. The remove and confirmation buttons were 44 pixels tall, and cancel kept the file and returned focus. |

## Visual refinements

On 29 December 2026, the full image built through Compose. A local frontend overlay on that image served the final toolbar correction as `index-RvEpcQqS.js` and `index-PSdsDW6Z.css`. The isolated stack returned `UP`, frontend type checking and the production build passed, and all 32 frontend tests passed. [Audit tracker](docs/iris-relay-ui-ux-review.md#implementation-progress)

| Check | Chromium result |
| --- | --- |
| Typography and sign-in | At 1280 pixels, the board used 40-pixel workspace titles, 28-pixel board titles, 18-pixel section headings, 16-pixel card titles and form controls, and 14-pixel metadata. The measured weights were 400 and 700. Card and notification dates used tabular numerals. The artwork caption was readable in the rendered 1280-pixel and 390-pixel crops. |
| Review spacing and keyboard focus | The current v2 evidence occupied the wider desktop column with no nested revision border. Revision history and the labeled approval path used lighter separators. The agreed date and pending proposal remained distinct, both file revisions were reachable, and Tab reached **Back** and **Refresh handoff** with visible focus. |
| Phone width and short review | A 155-character filename wrapped in the single-column review at 390 pixels. Resizing after opening history had clipped **Back**. Restricting scrolling to the review body and actions kept the header and footer visible on the final build. At 320 × 420, the reason field, **Cancel**, and **Send change request** were reachable by keyboard, with no horizontal overflow. The test reason was cleared before leaving the review. |
| Touch targets | **Back**, **Refresh handoff**, the earlier-revisions disclosure, a card-label checkbox and its label, the settings board selector, and notification actions each measured at least 44 pixels high for their interactive area. Clicking the card label toggled the checkbox and returned it to its original value without saving. |

The short-height check used a simulated browser viewport. Physical touch, the native on-screen keyboard, and spoken screen-reader output remain part of the separate device and accessibility checks.

## Second UI and UX audit

On 29 December 2026, five specialists and a senior product manager reviewed the current Iris Relay candidate. Chromium checks used synthetic records in the isolated `scheduler-iris-review` Docker Compose stack. Readiness reported `UP`, frontend type checking passed, and all 32 frontend tests passed. [Second audit report](docs/iris-relay-second-audit.md)

The browser reproduced a v2 approval hidden in **Waiting**, an approval prompt that omitted the effect on a pending deadline proposal, unsent text lost when closing the new handoff form, and evidence submission enabled before a selected file was uploaded. It also reproduced Escape closing the whole review during a file-removal confirmation, focus loss in account recovery, and the **Notifications** label wrapping to five lines near 402 pixels.

The audit also identified two risks for runtime verification. Publication could lose the selected card or use a changed route, and archiving a board could strand open handoffs. The senior product recommendation was to clear all six P1 acceptance checks before wider rollout for real approvals. [P1 acceptance checks](docs/iris-relay-second-audit.md#p1-fixes-before-wider-rollout)

### Second audit P1 fixes

All six P1 issues were fixed and verified on 29 December 2026 in Chrome against the isolated `scheduler-iris-review` Docker Compose stack. The rebuilt image served `index-D-47YYjN.js` and readiness returned `UP`. Frontend type checking and all 32 frontend tests passed. All 19 backend tests passed in separate disposable containers. [Verification results](docs/iris-relay-second-audit.md#p1-verification-in-docker-compose)

The checks covered the exact evidence bundle and lost receipts, a failed board read and changed publication route, simultaneous inbox actions, stale approval and its proposal history, same-tab draft recovery, and a handoff opened after archive confirmation. The shared review retained v1 and one downloadable v2. The requester moved the card manually after approval. The hosted app and first-time viewer sessions are outside this local verification.

### Second audit P2 fixes

Verified in Chrome on 29 December 2026 against the isolated `scheduler-iris-review` Docker Compose stack. The rebuild served `index-ufG5H2O2.js` and `index-B7eBK818.css`, and readiness returned `UP`. Frontend type checking, all 32 frontend tests, and all 19 backend tests passed. [P2 verification results](docs/iris-relay-second-audit.md#p2-verification-in-docker-compose)

The checks covered invitation account switching and grants, mobile and tablet reflow from 320 to 1025 pixels, private requirements and their explicit resolutions, nested confirmation focus, evidence revision history, lost or offline message recovery, notification destinations and focus, admin eligibility, and a successful maintenance write followed by a failed refresh. Mobile taps, reduced motion, and the layout equivalent of 200% zoom were tested in Chrome. Physical device and spoken screen-reader checks remain separate.

### Second audit production deployment

On 30 December 2026 IST, `f70b2d6` was pushed to `main`. GitHub CI passed. Vercel and Railway both deployed the release, served byte-identical JavaScript and CSS, and passed the readiness and API-forwarding checks. The public Chrome checks passed for sign-in and password-reset focus and invalid-invitation guidance. The authenticated live smoke passed with synthetic accounts and records. [Release verification](docs/iris-relay-second-audit.md#hosted-release-verification) · [Live Scheduler](https://scheduler-vv2f.vercel.app/)

| Asset | Production SHA-256 from Vercel and Railway |
| --- | --- |
| `index-ufG5H2O2.js` | `78720a7891d34e39b3870df9d989612f6446c9f0751f2cca6ab27b9a9afac429` |
| `index-B7eBK818.css` | `5fab219181691b3a427999d1f756bab1dde36db8a75bc9c89b180fdbf5a7ffc2` |

Chrome verified draft protection, the selected card and reviewed route, an archive blocked by open work, v2 upload and authorized download, the proposal effect in approval, manual movement, read-only notification navigation, and the responsive layout. A retried shared message appeared once. A second card remained blocked by a private requirement after approval and cleared only after an explicit waiver. The main verified handoff and card were `0be4489a-12a8-4299-a300-89a0aa188353` and `f2321151-895b-473e-8aab-f66628e4d16f`. [Live smoke details](docs/iris-relay-second-audit.md#hosted-release-verification)

The commit status includes a failed check from the separate `schedulernew` Vercel project. Its build log pointed to `SCHEDULER_BACKEND_URL`. The canonical project and Railway both reported successful deployments. [GitHub CI](https://github.com/tanishq-y/Scheduler/actions/runs/52586301526/job/162715961022) · [Separate Vercel build](https://vercel.com/personal-3d59/schedulernew/7tr6ynS1ekHLxip221cg7oqyVtsF)

### Second audit live accessibility follow-up

On 30 December 2026 IST, live Chrome confirmed review focus, named evidence links and date labels in the accessibility tree, nested file-removal Escape behavior, notification focus restoration, and emulated mobile taps. The review fit at 320 × 420, and the tested touch targets measured 44 pixels at 390 × 844. A labeled synthetic handoff is ready for hands-on testing. [Live fixture and test steps](docs/iris-relay-second-audit.md#live-accessibility-follow-up)

Physical touch, the real phone keyboard, and spoken screen-reader output are pending. The initial live check found a mismatch between the visual and keyboard order of the change-request buttons. The fix and its verification are recorded below.

#### Change request keyboard order

On 30 December 2026 IST, Chrome verified the fix against the rebuilt `scheduler-iris-review` Docker Compose stack. At 320 × 420 and 1280 × 900, Tab reached **Send change request** before **Cancel** and Shift+Tab reversed the sequence. Cancelling preserved the draft when discard was declined and restored focus when the editor closed. The local stack returned `UP`. Frontend type checking, the build, and all 33 frontend tests passed. [Audit evidence](docs/iris-relay-second-audit.md#live-accessibility-follow-up)

The same day, `5aac490` reached GitHub `main`. The canonical Vercel site and Railway both served `index-CsZ27TAI.js` and `index-B6wwuPzq.css`. Railway readiness returned HTTP 200 with `UP`. Pressing Tab in live Chrome at both viewport sizes moved focus from **Reason for changes** to **Send change request** and then **Cancel**. Shift+Tab, the visual order, draft protection, and focus restoration also passed. The synthetic handoff retained its version and in-review status. [Live verification](docs/iris-relay-second-audit.md#live-accessibility-follow-up)

### Workspace onboarding and test administration

On 31 December 2026 IST, the live Release Pilot workspace gained one synthetic workspace administrator without sending email. Chrome verified sign-in and access to workspace administration. The account has no private-board grants. Its verified login was appended to the existing test-login file on the user's computer.

Workspace owners can now create isolated workspaces from the sidebar and issue single-use invitation links from **Workspace members**. The new workspace starts with the creator as its owner. Existing members can still be promoted in settings. Chrome on the isolated `scheduler-onboarding-qa` Docker Compose stack created and reopened a workspace, created a private board, and copied an Admin invitation. A 390-pixel browser session accepted the link, signed in, and opened the new workspace settings. The new admin could only list their own workspace. Private-board access, workspace creation, and a second use of the link were refused.

Frontend type checking, the production build, all 33 frontend tests, and all 20 backend tests passed. The backend suite exercised retrying workspace creation, role checks, and invitation single use. [Workspace setup](java-kanban-release-runbook.md#create-a-workspace-and-invite-an-admin)

**Production rollout, 31 December 2026 IST.** `882283b` reached GitHub `main`. Vercel and Railway served `index-CqkHg0u1.js` and `index-BfaBCzOo.css`, and Railway readiness returned `UP`. Live Chrome verified sign-in and settings access for the synthetic workspace admin. A signed-out workspace creation request returned HTTP 401, and the admin-only session received HTTP 403 for workspace creation and for private invite creation. At that release, the owner-side walkthrough was pending because none of the five saved synthetic accounts held the Owner role. [Release commit](https://github.com/tanishq-y/Scheduler/commit/882283b341b4e1649a4111e2ec833a423666af4a) · [Live Scheduler](https://scheduler-vv2f.vercel.app/)

### Public username signup

The sign-in page now offers **Create account**. A visitor chooses a username and password and starts their own workspace as Owner. Email accounts continue to sign in and accept invitations through their existing flows. Workspace owners can issue private admin invitations to an existing Scheduler username or to an email address. Email password reset applies to email accounts.

On 31 December 2026 IST, Chrome verified two signups and isolated first workspaces with Docker Compose. One Owner created an additional workspace and sent a private Admin link to the other username. The invitee gained administration in that workspace, could not open its private board, and could not reuse the link. Frontend type checking, the production build, 33 frontend tests, and 21 backend tests passed. The backend suite also checked duplicate registration, signup throttling, rollback on invalid input, and an invitation addressed to a different user. [Onboarding runbook](java-kanban-release-runbook.md#create-a-workspace-and-invite-an-admin)

**Live verification, 31 December 2026 IST.** `993f248` reached GitHub `main`. Vercel and Railway served `index-BxYv9zmH.js` and `index-By93hej8.css`, and Railway readiness returned `UP`. In Chrome, two new users created accounts and each landed in their own workspace as Owner. One user created a second workspace, generated and copied a private Admin invitation for the other username, and kept the workspace's private board separate. The invitee accepted the link in a separate session and opened administration settings. The server refused the invitee's private-board access and a second use of the invitation. An earlier browser navigation timed out after creating test records. The completed check used a fresh tab for invitation acceptance. [Signup release](https://github.com/tanishq-y/Scheduler/commit/993f248c253a76dc361eff2d5f5aede31a57c099)

### Username recovery and board invitations

Username signup shows a recovery code once. Existing username users can generate a replacement by confirming their password. A successful reset returns a fresh code, changes the password, and revokes the account's earlier sessions. Board invitations explain the workspace membership prerequisite and offer a shortcut to the workspace invitation with the board already selected. Workspace owners start that invitation in private-link mode. [Setup and recovery steps](java-kanban-release-runbook.md#recover-a-username-account)

On 31 December 2026 IST, Docker Compose and Chrome verified the missing-membership error, the shortcut and its focus and board selection, private invitation acceptance, and read-only board access. The browser also verified initial recovery code display, rotation, password reset, a replacement code, revoked sessions, and sign-in with the new password. All 33 frontend tests and 21 backend tests passed, including concurrent redemption of one code. The restore SQL cleared recovery codes on the current schema and also ran against the pre-migration schema shape in rollback-only checks.

**Live verification, 31 December 2026 IST.** `73776d3` reached GitHub `main`. Vercel and Railway served `index-Du_dvjsZ.js` and `index-_1xWPcaF.css`, and Railway readiness returned `UP`. Chrome reproduced the board invite prerequisite in a synthetic workspace, followed the shortcut to a private link with the board preselected, and verified that the invited username could open the board as a Viewer. A separate Chrome session accepted a valid recovery code, received a replacement, and signed in with the new password. The previous owner session was no longer authorized, and the viewer session stayed signed in. [Release commit](https://github.com/tanishq-y/Scheduler/commit/73776d3ab6ff4efd5b89fc6f54a24e2ea2cf24d8) · [Live Scheduler](https://scheduler-vv2f.vercel.app/)

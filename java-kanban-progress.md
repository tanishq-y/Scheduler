# Java Kanban implementation progress

Updated 21 December 2026. The [technical blueprint](java-kanban-blueprint.md) defines release behavior, the [implementation workplan](java-kanban-workplan.md) defines the phase exit gates, and the [tradeoffs and decisions](java-kanban-tradeoffs-and-decisions.md) document records design defaults. Use this file to record completed work, verification, and the next open items after each slice.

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
| WF-01 | Main workflow passed in staging | Separate authenticated sessions exercised all four roles, the initial move block, deadline negotiation, PNG v1, changes requested, PDF v2, rejection of a stale v1 decision, and a manual move after v2 was approved. The authorized downloads matched the source bytes. A fresh session could see both revisions, and the viewer could not read the shared evidence. |
| QA-02 | Verified in isolation and on the live site | Six regression tests passed. Vercel served the verified build from `a01a943`. A live synthetic card retained one comment and one move to In progress after refresh and a fresh sign-in. |
| QA-03 | Verified in isolation and on the live site | A hosted board event reached both open editors, and both retained their unsaved values. Compared and reapplied edits saved at the reviewed versions while preserving the second session's changes to untouched fields. |
| QA-04 | Regression tests passed, hosted check pending | Opened history and notification ranges are revalidated by cursor and merged by ID. The app shows Live, Reconnecting, or Updates paused and refreshes the current view when the stream is restored. |
| UX-01 | Prototype path mapped | Test blocked card → current v2 review → confirmation → ready to move → manual Move. Branch through v1 changes requested, QA resubmission, a second remaining gate, and mobile Back. Verify the edges in the [existing Stitch project](https://stitch.google.com/projects/12370188924504600666?hl=en_US) when it is accessible. |
| UX-02 | Pending | Implement the review panel and responsive board after workflow and reliability checks. |
| REL-01 | Hosted evidence and movement check passed | The linked Engineering card rejected a move to In progress before approval. Approving the current evidence cleared the required handoff while the card stayed in To do. A separate move put it in In progress, and a fresh session confirmed the column, accepted revision, and move history. |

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

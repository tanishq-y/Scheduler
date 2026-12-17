# Java Kanban implementation progress

Updated 17 December 2026. The [technical blueprint](java-kanban-blueprint.md) defines release behavior, the [implementation workplan](java-kanban-workplan.md) defines the phase exit gates, and the [tradeoffs and decisions](java-kanban-tradeoffs-and-decisions.md) document records design defaults. Use this file to record completed work, verification, and the next open items after each slice.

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

## Next decisions by phase

- **Week 3** Build the Kanban board, columns and cards, server-side moves and ordering, and the card detail experience using the Week 2 permission checks.
- **Week 4** Specify who can counterpropose while awaiting the first date agreement, including after a decline. Implement publish idempotency alongside publish. Define the limited information a nonparticipant board admin needs to reassign a participant, and verify participants can post and read shared messages.
- **Week 5** Verify private card attachments and explicitly shared copies. Add the approval outbox write and verify rollback alongside approval. Add file scopes, evidence revisions, and movement gates.
- **Week 6** Implement notification dispatch and live refresh. Verify that revocation prevents new protected events and hides protected details when existing inbox entries are read.
- **Weeks 7–8** Stage the release, verify restore and performance, and capture the demo once the earlier exit gates pass.

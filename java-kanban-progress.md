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
| Open | The first hosted GitHub Actions run is pending a repository connection. |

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

## Next decisions by phase

- **Week 2** Define initial owner provisioning outside development and what happens when suspending or downgrading a workspace member would remove a board’s last eligible admin. Then build sign-in, invitations, reset, membership, and isolation checks.
- **Week 4** Specify who can counterpropose while awaiting the first date agreement, including after a decline. Implement publish idempotency alongside publish. Define the limited information a nonparticipant board admin needs to reassign a participant, and verify participants can post and read shared messages.
- **Week 5** Verify private card attachments and explicitly shared copies. Add the approval outbox write and verify rollback alongside approval. Add file scopes, evidence revisions, and movement gates.
- **Week 6** Implement notification dispatch and live refresh. Verify that revocation prevents new protected events and hides protected details when existing inbox entries are read.
- **Weeks 7–8** Stage the release, verify restore and performance, and capture the demo once the earlier exit gates pass.

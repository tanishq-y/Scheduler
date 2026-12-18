# Scheduler

Scheduler is a private Kanban app for teams that need a review from another team before work can proceed. Engineering and QA keep separate boards. They share a handoff brief, negotiate a deadline, submit versioned evidence, and approve the exact revision that can release a card requirement.

[Walk through the fictional release demo](docs/demo/README.md) · [Technical blueprint](java-kanban-blueprint.md) · [Design decisions](java-kanban-tradeoffs-and-decisions.md) · [Progress and verification](java-kanban-progress.md)

## Run locally

Install Docker with Compose, then copy `.env.example` to `.env` at the root of a fresh checkout. In PowerShell, use `Copy-Item .env.example .env`. Add these lines to `.env` and choose a local demo passphrase of at least 12 characters.

```dotenv
KANBAN_PROFILE=demo
KANBAN_DEMO_PASSWORD=replace-with-your-local-demo-passphrase
```

```sh
docker compose up --build --detach --wait
```

Open the app at [http://127.0.0.1:8080](http://127.0.0.1:8080) and use [Mailpit](http://127.0.0.1:8025) to inspect captured invitation and reset emails. The image build compiles the React frontend and Java 21 backend. Flyway applies the PostgreSQL migrations automatically at startup. The `demo` profile seeds the fictional workspaces, boards, and accounts on their first creation. Sign in with the passphrase from `.env`.

| Demo account | Use in the walkthrough |
| --- | --- |
| `asha@example.test` | Engineering board admin and handoff requester. |
| `ravi@example.test` | QA board admin, receiving coordinator, and evidence submitter. |
| `dev@example.test` | Workspace admin who configures the route between boards. |
| `meera@example.test` | Read-only Engineering board viewer. |
| `nila@example.test` | Release Pilot workspace owner. |
| `ishan@example.test` | Owner of the separate Independent Workspace. |

Start with **Dev** in **Release Pilot** and create an Engineering-to-QA handoff route with **Ravi** as its receiving coordinator. Open separate browser profiles for **Asha** and **Ravi**. The [demo walkthrough](docs/demo/README.md) gives the remaining steps and the expected outcomes.

Use `docker compose down` to stop the app and retain local data. For a fresh seed, `docker compose down --volumes` deletes the current project's demo database and evidence. Run the start command again to recreate them. The [release runbook](java-kanban-release-runbook.md) covers the isolated HTTPS Compose setup, alternate loopback ports, local certificate trust, and paired recovery.

The Week 8 portfolio demo was verified on [local HTTPS staging](https://127.0.0.1:18643/). The screenshots are available in the [demo walkthrough](docs/demo/README.md).

## Architecture

Spring Boot serves the React UI and same-origin JSON API. Spring Security and JDBC sessions handle sign-in, session invalidation, and CSRF. PostgreSQL holds board access, handoff state, audit history, and the notification outbox. RustFS keeps evidence in private object storage. The browser receives Server-Sent Events and fetches the latest authorized views over REST. Nginx terminates TLS in the staging overlay, while Mailpit captures demo mail.

## Run the tests

Use Java 21, Node.js 22.12+ or 24, and a running Docker engine for the PostgreSQL, RustFS, and Mailpit integration tests.

```sh
cd frontend
npm ci
npm run typecheck
npm run build
cd ..
./mvnw -B -ntp -f backend/pom.xml verify
```

In Windows PowerShell, use `npm.cmd` for the frontend commands and `./mvnw.cmd -B -ntp -f backend/pom.xml verify` for Maven. The [release test matrix](java-kanban-release-runbook.md#release-test-matrix) describes the Compose and browser checks.

## Three implementation examples

- **Resource-level authorization.** A workspace admin can configure a route without inheriting board-content access. A published handoff gives the two participants access to its shared brief and files. Board and handoff permissions are checked separately on cards, downloads, notification reads, and live delivery. [Access policy](backend/src/main/java/com/scheduler/kanban/access/AccessPolicy.java) · [Handoff access](backend/src/main/java/com/scheduler/kanban/handoff/HandoffAccess.java)
- **Transactions and revision handling.** Evidence approval checks the current revision under the workspace lock. A replay of the same command returns its recorded result. Card movement checks all required handoffs under that lock, so a second outstanding gate still blocks the move. [Evidence workflow](backend/src/main/java/com/scheduler/kanban/handoff/EvidenceWorkflow.java) · [Card requirements](backend/src/main/java/com/scheduler/kanban/handoff/CardGates.java)
- **Post-commit notification delivery.** The change and its outbox event commit together. A polling worker retries due events and deduplicates receipts by event and recipient. The live stream checks the active session and current audience before sending an opaque refresh hint. [Outbox dispatcher](backend/src/main/java/com/scheduler/kanban/notification/OutboxDispatcher.java) · [Live streams](backend/src/main/java/com/scheduler/kanban/notification/LiveStreams.java)

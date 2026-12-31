# Scheduler

**Scheduler is a Kanban application for work that depends on another team’s approval.**

A team tracks its work on a private board and sends a **handoff** when it needs another team to review something. The handoff records what was shared, when it was due, which evidence revision was accepted, and who approved it. A **card requirement** connects that decision to the board by blocking movement until the review is resolved.

[Architecture](#architecture) · [Demo walkthrough](docs/demo/README.md) · [Release verification](#release-verification) · [Run locally](#run-locally)

## How it works

Consider an Engineering release card that needs a QA smoke test. Asha manages the release on **Engineering**, and Ravi runs the tests on **QA**. Both can open the shared handoff. Access to each team’s cards, comments, and private attachments follows that board’s membership.

| Step | What happens |
| --- | --- |
| **Request a review** | Asha sends Ravi a brief and any explicitly shared files through an admin-configured Engineering-to-QA route. She attaches the handoff as a requirement on the release card. |
| **Agree on a deadline** | Ravi accepts Friday, then proposes Monday. Friday governs until Asha accepts the Monday proposal. |
| **Approve the evidence** | Ravi submits v1 and then v2. Scheduler records approval against the exact delivery ID. An attempt to approve superseded v1 returns HTTP `409`. |
| **Move the card** | Asha can move the release card into **In progress** once every required handoff is resolved. A board admin can waive or replace a cancelled requirement and record the reason. |

Open **Handoffs** to see what needs your action, what is waiting on another participant, and what has closed. Each open item shows the next actor and its agreed or proposed deadline. You can open the same review from the blocked card or the inbox. Shared history traces the release from the original proposal through the accepted evidence.

## What Scheduler does

| Capability | What the release includes |
| --- | --- |
| Private Kanban boards | Workspace and board roles, configurable columns, assignees, priorities, due dates, labels, filters, comments, attachments, and activity. On narrow screens, cards group by column and **Move card** is available from the card detail. Viewers see **Read-only**. |
| Workspace onboarding | A new user can sign up with a username and password and own their first workspace. Each workspace has its own members and boards. Owners can issue an email invitation or copy a single-use link to onboard an administrator. |
| Shared handoffs | Routes connect boards in the same workspace. Admins check coordinator readiness in **Settings → Routes**. Requesters preview the brief and attachments before publishing. |
| Deadline negotiation | Either participant can propose or counterpropose a date. The other side accepts the current proposal. The agreed deadline governs until a new one is accepted. |
| Evidence review | The fulfiller submits numbered revisions with PDF or PNG attachments. The requester approves an exact revision or asks for changes. Earlier revisions and decisions remain in history. On phones, review opens full-page with **Back** and a pinned action area. |
| Card requirements | A card can have multiple required handoffs. Every requirement must be resolved before the card moves to an active or done column or is archived. A board admin can waive or replace a cancelled requirement and record the reason. |
| Accounts and live collaboration | Invitation-based access, password reset, server-side sessions, shared messages, and notifications with unread counts. Live updates respect current permissions and recover after a reconnect. |

## Architecture

Scheduler ships as a single Spring Boot application. A multi-stage Docker build compiles the React and TypeScript frontend with Vite and packages it with the Java 21 backend. The browser loads the UI, REST API, and Server-Sent Events stream from the same origin.

```mermaid
flowchart LR
    Browser["Browser · React and TypeScript"] -->|"Local HTTP"| App["Spring Boot · REST API and event stream"]
    Browser -->|"Staging HTTPS"| Proxy["Nginx"]
    Proxy --> App
    App -->|"JDBC · Flyway migrations"| DB[("PostgreSQL 17")]
    App -->|"S3 API · private file bytes"| Storage["RustFS"]
    App -->|"SMTP · invitation and reset emails"| Mail["Mailpit"]
```

| Backend area | Responsibility |
| --- | --- |
| [Identity and access](backend/src/main/java/com/scheduler/kanban/access/) | Invitations, password resets, JDBC sessions, CSRF, and workspace and board permissions. Workspace admins can manage route metadata. Private board reads require board membership. |
| [Boards and cards](backend/src/main/java/com/scheduler/kanban/board/) | Columns, ordering, assignments, filters, comments, activity, and move validation. |
| [Handoffs and evidence](backend/src/main/java/com/scheduler/kanban/handoff/) | Routes, deadlines, shared history, evidence revisions, approvals, and card requirements. The server authorizes each file download. |
| [Notifications](backend/src/main/java/com/scheduler/kanban/notification/) | A PostgreSQL outbox, a retrying delivery worker, a durable inbox, and a live stream with current audience checks. |

PostgreSQL is the source of truth for permissions, workflow state, audit history, and the outbox. RustFS holds private file bytes. The application validates PDF and PNG uploads and allows up to five files of 10 MiB each per brief or submission. [Schema and full API contract](java-kanban-blueprint.md)

### What happens when Asha approves v2

1. The browser sends the exact delivery ID and an idempotency key to `POST /api/v1/handoffs/{id}/evidence/approve`.
2. The backend takes a short workspace row lock and rechecks participation and the current revision. Approval, resubmission, and card movement use that lock to evaluate committed state.
3. PostgreSQL commits the acceptance, audit entry, and outbox event together. An authorized retry with the same key and input returns the recorded outcome.
4. The worker delivers one inbox receipt per recipient and event. The authenticated stream sends an opaque event ID and a refresh hint. The browser fetches the latest authorized view over REST, including after a reconnect.

[Approval transaction](backend/src/main/java/com/scheduler/kanban/handoff/EvidenceWorkflow.java) · [Card requirements](backend/src/main/java/com/scheduler/kanban/handoff/CardGates.java) · [Outbox dispatcher](backend/src/main/java/com/scheduler/kanban/notification/OutboxDispatcher.java) · [Design tradeoffs](java-kanban-tradeoffs-and-decisions.md)

## See the demo

The fictional **Release Pilot** workspace demonstrates two private boards, deadline negotiation, a stale approval that fails, and a release card that moves after its requirements clear. [Live Scheduler](https://scheduler-vv2f.vercel.app/) · [Eight-screen walkthrough](docs/demo/README.md)

![A QA handoff showing an agreed Friday deadline and a pending Monday proposal](docs/demo/04-deadline.jpg)

## Release verification

| Check | Recorded result for `v0.1.0` |
| --- | --- |
| Build and automated tests | Frontend type check and production build passed. All 14 Maven tests passed, including 12 PostgreSQL-backed integration tests. |
| Fresh Compose checkout | All seven migrations applied and HTTPS readiness returned `200 UP`. The two-board walkthrough verified privacy, deadline negotiation, stale v1 rejection, exact v2 acceptance, and the blocked and successful moves. |
| Restart and recovery | The QA browser reconnected after the app restarted. Replaying a queued event produced one inbox receipt. PostgreSQL and evidence were also restored together in the staging recovery drill. |
| Local pilot | With 200 cards and 20 live sessions, the final pilot measured **119 ms p95** for warm board reads and **1.974 s** for the slowest live update when timed in separate phases. An earlier update immediately after a board-read burst took **2.41 s**. |

The hosted redesign passed the evidence, exact v2 approval, and explicit card move smoke on 22 December 2026. The viewer sessions remain deferred. [Hosted evidence](java-kanban-progress.md#hosted-redesign-verification) · [Release test matrix](java-kanban-release-runbook.md#release-test-matrix) · [Post-release pilot baseline](java-kanban-progress.md#post-release-pilot-baseline)

## Run locally

You need Git and Docker with Compose. The image build compiles the frontend and backend inside Docker.

```sh
git clone https://github.com/tanishq-y/Scheduler.git
cd Scheduler
```

In the repository root, copy `.env.example` to `.env` with `cp .env.example .env` on macOS or Linux, or `Copy-Item .env.example .env` in PowerShell. Add the two settings below and choose a demo passphrase of at least 12 characters and at most 72 UTF-8 bytes.

```dotenv
KANBAN_PROFILE=demo
KANBAN_DEMO_PASSWORD=replace-with-your-local-demo-passphrase
```

```sh
docker compose up --build --detach --wait
```

When startup completes, the readiness endpoint reports `UP`. Flyway applies the database migrations, and the `demo` profile seeds the fictional workspaces, boards, and accounts on first creation. Sign in with the demo passphrase from `.env`. Changing that setting affects the first seed of a fresh demo. Use `docker compose logs --tail 100 app` to check startup progress.

| Local endpoint | Purpose |
| --- | --- |
| [Scheduler](http://127.0.0.1:8080/) | Open the app and sign in. |
| [Readiness](http://127.0.0.1:8080/actuator/health/readiness) | Check application and database readiness. |
| [Mailpit](http://127.0.0.1:8025/) | View captured invitations and password-reset emails. |

### Demo accounts

| Account | Role in the demo |
| --- | --- |
| `asha@example.test` | Engineering board admin and handoff requester. |
| `ravi@example.test` | QA board admin, receiving coordinator, and evidence submitter. |
| `dev@example.test` | Release Pilot workspace admin who configures the handoff route. |
| `meera@example.test` | Read-only Engineering board viewer. |
| `nila@example.test` | Owner of the Release Pilot workspace. |
| `ishan@example.test` | Owner of the separate Independent Workspace. |

Sign in as Dev to create the Engineering-to-QA route, then open separate browser profiles for Asha and Ravi. [Full demo instructions](docs/demo/README.md)

## Deployment and recovery

To publish the frontend on Vercel, import this repository with `frontend` as the root directory and set `SCHEDULER_BACKEND_URL` to the public HTTPS origin of a running Spring Boot backend. The Vercel configuration forwards `/api/v1` requests to that backend. [Vercel configuration](frontend/vercel.json) · [Vercel setup and smoke tests](java-kanban-release-runbook.md#publish-the-frontend-on-vercel)

On Railway, use Resend's HTTPS API to deliver invitations and password resets. Point `KANBAN_PUBLIC_URL` to the Vercel site so emailed links open the hosted app. [Railway and Resend setup](java-kanban-release-runbook.md#set-up-resend-on-railway)

Choose **Create account** on the sign-in page to start a workspace with a username and password. Workspace owners can create additional workspaces from the sidebar. To invite an administrator, go to **Settings → Workspace members**, choose **Admin** and **Create a private link**, and share it privately with the intended recipient. [Workspace and admin setup](java-kanban-release-runbook.md#create-a-workspace-and-invite-an-admin)

Username accounts can reset a forgotten password with a saved recovery code. Save the code shown after signup, or generate a new one from **Manage recovery code** while signed in. From the sign-in page, choose **Forgot your password? → Use a recovery code** to reset the password. [Recovery steps](java-kanban-release-runbook.md#recover-a-username-account)

The base Compose stack runs the app, PostgreSQL, RustFS, and Mailpit. The staging overlay adds Nginx for HTTPS and keeps PostgreSQL, RustFS, and SMTP on the Compose network. The release rehearsal used `https://127.0.0.1:18643/` with a locally trusted CA. The runbook explains how to reproduce that setup with your own credentials and available loopback ports. [HTTPS staging setup](java-kanban-release-runbook.md#staging-environment)

Use `docker compose ps` to inspect the local stack and `docker compose down` to stop it while retaining its data. For a disposable demo, `docker compose down --volumes` deletes the selected project’s database and evidence volumes. Start the stack again to reseed it.

Staging recovery pairs a PostgreSQL dump with an archive of the RustFS evidence volume. The recovery tool verifies both checksums and restores the pair into a fresh Compose project. The restore drill recovered the accepted revision and matching evidence bytes and confirmed that QA still received `404` for the private Engineering file. [Paired backup and restore](java-kanban-release-runbook.md#paired-backup-and-restore)

## Run the tests

Use Java 21, Node.js 22.x (22.12 or later) or 24.x, and a running Docker engine. The integration suite uses Testcontainers with PostgreSQL, RustFS, and Mailpit.

```sh
cd frontend
npm ci
npm run typecheck
npm run build
cd ..
./mvnw -B -ntp -f backend/pom.xml verify
```

In PowerShell, use `npm.cmd` for the frontend commands and `.\mvnw.cmd -B -ntp -f backend/pom.xml verify` for Maven. GitHub Actions runs the frontend build and Maven verification on pushes and pull requests and uploads the Java test reports. [CI workflow](.github/workflows/ci.yml)

## Repository guide

| Path | What it contains |
| --- | --- |
| [`frontend/`](frontend/) | React screens, board and handoff interactions, and the live refresh client. |
| [`backend/`](backend/) | The Spring Boot API, access rules, board and handoff transactions, and integration tests. |
| [`db/migration/`](backend/src/main/resources/db/migration/) | Flyway migrations for workspaces, sessions, boards, handoffs, evidence, and notifications. |
| [`deploy/`](deploy/) | Nginx staging config and the paired backup and restore tool. |
| [`docs/demo/`](docs/demo/) | The fictional release walkthrough and eight browser screenshots. |

[Technical blueprint](java-kanban-blueprint.md) · [Design tradeoffs](java-kanban-tradeoffs-and-decisions.md) · [Implementation workplan and backlog](java-kanban-workplan.md) · [Release runbook](java-kanban-release-runbook.md)

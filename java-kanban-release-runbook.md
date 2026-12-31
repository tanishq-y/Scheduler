# Scheduler Week 7 release runbook

## Staging environment

The release checks use a separate Docker Compose project on Docker Desktop. Nginx serves the app at `https://127.0.0.1:18443` with TLS and secure session cookies. PostgreSQL, RustFS, the application HTTP listener, and Mailpit SMTP stay on the Compose network. Mailpit’s capture UI listens on loopback port 18025. The staging stack uses synthetic accounts and data. This setup has no additional hosting cost.

Use Docker Compose 2.24.4 or newer for the staging overlay and Node.js 22 for the recovery commands. Keep the staging environment file, CA signing key, and backup archives in a local directory outside the repository. Give the app its own database, storage, and demo passwords. A future hosted rollout needs a selected host, domain and TLS certificate, production SMTP, backup retention, and an owner for recovery. [Compose merge and override rules](https://docs.docker.com/reference/compose-file/merge/)

### Start or update staging

From the repository root in PowerShell, point to the local staging directory. The existing Week 7 rehearsal directory is `$env:TEMP\Scheduler-Week7-Release`.

```powershell
$releaseDir = Join-Path $env:TEMP 'Scheduler-Week7-Release'
$stageEnv = Join-Path $releaseDir 'staging.env'
$stage = @('-p', 'scheduler-week7', '--env-file', $stageEnv, '-f', 'compose.yaml', '-f', 'compose.staging.yaml')
docker compose @stage config --quiet
docker compose @stage up --build --detach --wait
```

For a fresh setup, create an environment file from `.env.example` with new local database and storage passwords. Add `KANBAN_PROFILE=demo`, your chosen `KANBAN_DEMO_PASSWORD`, and `KANBAN_STAGING_TLS_DIR` pointing to a directory containing `server.crt` and `server.key`. Use a local CA to sign a server certificate with the IP SAN `127.0.0.1` and the server-authentication usage. Keep the CA key separate from the mounted server certificate directory. The default staging ports are 18443 for HTTPS and 18025 for the mail capture UI.

Verify the chain and readiness using the rehearsal CA file. This example scopes certificate trust to the Node process.

```powershell
$env:NODE_EXTRA_CA_CERTS = Join-Path $releaseDir 'ca\ca.crt'
node -e "fetch('https://127.0.0.1:18443/actuator/health/readiness').then(async r=>{const b=await r.json(); console.log(r.status,b.status); if(!r.ok||b.status!=='UP') process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1})"
docker compose @stage ps
```

Sign in with the demo password from the staging environment file. Use separate browser profiles for Asha and Ravi, and trust the rehearsal CA for the profile you use. Dev configures routes and Meera exercises read-only Engineering access. The generated email links target the HTTPS staging origin.

The Week 8 portfolio rehearsal used Compose project `scheduler-week8-release`, HTTPS port `18643`, and Mailpit port `18225`. Its local settings are in `$env:TEMP\Scheduler-Week8-Release\release.env`. The [portfolio walkthrough](docs/demo/README.md) records the demo flow.

### Restart and diagnose

- Use `docker compose @stage up --detach --wait app proxy` to bring back the app and proxy with the staged image. Use `docker compose @stage restart app` to rehearse an application restart. Verify external HTTPS readiness and a live event in an already-open browser.
- On a migration failure, capture `docker compose @stage logs --tail 100 app db` and inspect the Flyway migration history. Keep the paired backup and the application image from the same release. Restore into a fresh project if the migration leaves the data volume in a state that requires recovery.
- For notification delays, inspect the app log for failed dispatch attempts and compare successive results of this database query. Due work that keeps growing or whose attempt count keeps increasing needs investigation.

```powershell
docker compose @stage exec -T db psql -U kanban -d kanban -c 'SELECT count(*) FILTER (WHERE available_at <= clock_timestamp()) AS due, min(available_at) AS next_attempt, max(attempts) AS largest_attempt_count FROM outbox_events WHERE delivered_at IS NULL'
```

### Trace an evidence storage failure

For `STORAGE_UNAVAILABLE`, match the response `requestId` to the `Private object storage` warning in the backend logs. The warning identifies the operation, SDK exception and cause classes, provider HTTP status when available, and whether the app uses an explicit endpoint or credentials. Use these fields to choose which provider setting to verify. For a build with the earlier log format, find the warning by operation and timestamp.

## Publish the frontend on Vercel

Vercel builds and serves the Vite frontend. The existing Spring Boot app runs as a long-lived service on a separate host so its scheduled notification worker and live streams can use the same instance. The static Vercel configuration reads the backend URL from the deployment environment to forward `/api/v1` requests and disables caching for API responses. [Vercel route destinations](https://vercel.com/docs/project-configuration/vercel-json#in-route-destinations) · [External rewrites](https://vercel.com/docs/routing/rewrites#rewrites-to-external-origins)

### Prepare the backend

Deploy the root `Dockerfile` to a container host and route its public HTTPS origin to port `8080` in the container. Verify that the backend's `/actuator/health/readiness` returns `UP`. Set these variables on the backend host.

| Settings | Value |
| --- | --- |
| `SERVER_ADDRESS`, `SERVER_SERVLET_SESSION_COOKIE_SECURE` | `0.0.0.0` inside the container and `true` for secure browser sessions. |
| `KANBAN_PUBLIC_URL` | The Vercel frontend origin, such as `https://your-scheduler.vercel.app`. Invitation and reset links use this origin. |
| `KANBAN_DB_URL`, `KANBAN_DB_USER`, `KANBAN_DB_PASSWORD` | JDBC connection and credentials for persistent PostgreSQL. Flyway runs at startup. |
| `KANBAN_STORAGE_ENDPOINT`, `KANBAN_STORAGE_ACCESS_KEY`, `KANBAN_STORAGE_SECRET_KEY`, `KANBAN_STORAGE_BUCKET`, `KANBAN_STORAGE_REGION` | Connection and credentials for a private, persistent S3-compatible bucket. The default bucket and region are `kanban-files` and `us-east-1`. |
| `KANBAN_STORAGE_PATH_STYLE` | Defaults to `true` for custom endpoints such as local RustFS. Set it to `false` for a bucket that uses virtual-hosted URLs. |
| `KANBAN_MAIL_FROM` | The sender address for invitation and password-reset emails. |
| `KANBAN_RESEND_API_KEY` | A Resend sending key. Setting it selects HTTPS delivery for invitation and reset mail. |
| `KANBAN_SMTP_HOST`, `KANBAN_SMTP_PORT` | The SMTP relay when the Resend key is unset. Configure any required SMTP authentication and TLS on the backend. |

On an empty database, start with `SPRING_PROFILES_ACTIVE=bootstrap` and set `KANBAN_BOOTSTRAP_EMAIL`, `KANBAN_BOOTSTRAP_PASSWORD`, and `KANBAN_BOOTSTRAP_WORKSPACE` to provision the first owner. Clear the profile and provisioning credentials after the owner is created. Store database, object storage, and mail credentials on the backend host.

### Connect a private Railway bucket

Use Railway variable references on the **Scheduler** service so the backend reads the bucket settings directly. Reference the bucket's `ENDPOINT`, `BUCKET`, `REGION`, `ACCESS_KEY_ID`, and `SECRET_ACCESS_KEY` as `KANBAN_STORAGE_ENDPOINT`, `KANBAN_STORAGE_BUCKET`, `KANBAN_STORAGE_REGION`, `KANBAN_STORAGE_ACCESS_KEY`, and `KANBAN_STORAGE_SECRET_KEY` respectively. Set `KANBAN_STORAGE_PATH_STYLE=false` when the bucket credentials show virtual-hosted addressing. Railway creates and keeps the bucket private. [Railway bucket variables and URL style](https://docs.railway.com/storage-buckets#connecting-to-your-bucket)

After deploying, use a synthetic handoff to upload and submit a small PNG and PDF, retrieve them as an authorized participant, and compare the bytes. Check visibility again from a fresh session.

Use a linked synthetic card in To do to verify the approval and move sequence. As the requester, open the card and try **Move card** to In progress while the required handoff is awaiting review. Confirm the move is blocked. Approve the current revision under **Delivery evidence**, reopen the card, and confirm the blocker is cleared while the card is still in To do. Choose In progress under **Move to column**, select **Move card**, and check the destination and card activity from a fresh sign-in. [Hosted verification results](java-kanban-progress.md#qa-review-and-paper--iris-workplan)

### Verify evidence revisions and two required handoffs

1. As Asha, publish two synthetic handoffs through the existing Engineering-to-QA route and require both on one new To do card. Confirm the card shows two blockers and Ravi can open the shared brief.
2. As Ravi, submit v1. As Asha, open the v1 review in two sessions and request changes in one. As Ravi, submit v2 with the revised file. In the older review, try to approve v1 and confirm the stale-revision message. Refresh the other review, confirm both revisions appear, and approve v2.
3. Check that the card shows one remaining blocker. Try **Move card** to In progress and confirm the card stays in To do. Cancel the disposable second handoff and check that its requirement still blocks the move.
4. As Engineering board admin, waive the cancelled synthetic requirement with a reason. Confirm the card stays in To do until you choose **Move card**. From a fresh sign-in, confirm the destination, one v2 acceptance, the waiver actor and reason, and one successful move in history. [WF-01 verification](java-kanban-progress.md#wf-01--verify-the-full-handoff-with-two-required-gates)

### Verify the board-to-handoff review

1. In an isolated Compose demo, use a synthetic To do card with a required handoff. As requester, filter the board and choose **Open handoff review** on the card. Verify the next actor, agreed and proposed dates, current filename, and revision. Close the sheet and check focus and filters. Open the same item from **Handoffs** and verify the same details.
2. Approve the current revision, then confirm the exact file. Verify **Ready to move** on the card in **To do**. Open the card and use **Move card** to send it to **In progress**. With a second pending requirement on a separate fixture, confirm the move is rejected and the card stays in **To do**.
3. Sign in as the board viewer. Check the neutral count and open the requester’s review URL. The detail should report that the handoff is unavailable. Sign in as QA and check that **Upload or submit evidence** opens the upload form.
4. For the storage check, pause only the isolated stack’s RustFS service after typing a synthetic QA draft. Attempt the upload and verify the storage message and unchanged draft. Restart the service, retry the upload, and submit the evidence. As requester, check that a change request appears in shared history. [UX-02B verification](java-kanban-progress.md#ux-02b--open-handoff-review-from-the-board)

### Verify the grouped inbox, route settings, and mobile review

1. Start an isolated Compose project and check `/actuator/health/readiness`. Use a requester, a coordinator, an admin, and a viewer. Set up a linked card in a renamed column, a handoff awaiting evidence review, a closed handoff, and more than 25 handoffs waiting on the coordinator.
2. As requester, verify **Needs you**, **Waiting**, and **Closed** in **Handoffs**. Check the title, next actor, and timezone on the date. In **Waiting**, choose **Load older entries**, open the oldest result, and choose **Refresh handoff**. Confirm the review stays open and that both loaded pages are still available after returning. Approve the reviewable evidence and check the numbered approval confirmation, the entry in **Closed**, and the **View Waiting** shortcut from empty **Needs you**.
3. As admin, check **Ready** under **Settings → Routes**. Suspend the synthetic coordinator’s membership on one receiving board and refresh. The affected route should show **No active coordinator**. Select an eligible writer, save, and reload to confirm **Ready**. Sign in as a viewer and verify the **Read-only** label and the absence of write and private review controls.
4. Check the desktop board, the grouped board and overlay at 768 px, and the full-page review at 390 and 320 px. Open review by keyboard from both the card and the inbox. Check visible focus, then return to the original trigger or its group if the row moved. Confirm the board filter and loaded inbox pages survive. Reduce the viewport height with the change-request form open and tab through the field and pinned actions, including the required-field error.
5. Repeat a review at 200% browser zoom and with touch emulation. Check the accessible names and reading order for the group controls, next actor, dates, dialog, and decisions. Record the browser, widths, and whether touch, the phone keyboard, and screen-reader output were tested on a real device. [UX-02C verification](java-kanban-progress.md#ux-02c--group-the-inbox-and-support-mobile-review)

### Verify Iris Relay upload recovery and keyboard navigation

1. Start the Iris Relay frontend in an isolated Compose stack with demo accounts. Check readiness and use a disposable card with a required handoff. Open its review with Enter. Focus should start on the heading, then Tab should reach **Back** and **Refresh handoff**. Return with **Back** and check that focus returns to the card's review action.
2. In **Notifications**, activate **Open board** with Enter. Verify focus lands on the selected board's heading when it is loaded, or on the **Boards** heading while it opens. Verify that browser Back restores focus to the original notification action.
3. As coordinator, open **Prepare evidence revision** on an active synthetic handoff and type a draft summary. Use a loopback-only test proxy to return a failed response for one attachment upload after the application returns HTTP 201. Delay the next attachment list response. Verify **Retry upload** stays disabled until **Check uploaded files** finishes. The matching file should appear once, the previous file selection should clear, and the summary should remain intact.
4. Download the recovered file and compare it with the original. In a separate attempt where no file was saved, check that the refreshed list permits an explicit retry and keeps the file selection and summary. [Recorded browser and automated checks](java-kanban-progress.md#iris-relay-v4-follow-up)

### Stage and promote the redesign

1. Record the candidate commit, image ID, frontend bundle, and schema version. Run the checks in `.github/workflows/ci.yml` against that source and build the root Dockerfile. Run the image in an isolated HTTPS Compose project with fresh synthetic credentials and Mailpit. Use the staging CA to verify the HTTPS endpoint and wait for `UP` after replacing the app container.
2. Verify invite, reset, and sign-out through the test mailbox. Run the evidence and two-gate walkthrough, the grouped inbox and mobile walkthrough, and the save, draft, and reconnect checks. Verify the PNG and PDF downloads from a separate authorized session. Record the actual candidate and environment for each result.
3. Before promotion, record the live frontend and backend deployment IDs and confirm both are available as compatible rollback targets. The redesign keeps the seven database migrations and the existing evidence bucket configuration. If a release changes either, rehearse the paired restore in an isolated project first.
4. After promotion, verify the public HTTPS origin, backend readiness, the new bundle, and API forwarding. With a synthetic reviewer and fulfiller, run an ordinary upload, download, exact-revision approval, and manual card move. Stop promotion or roll back if the storage, workflow, permissions, or draft checks fail.
5. To restore the previous release, use the eligible Vercel production rollback and Railway deployment rollback recorded for the compatible pair. Verify the Railway variables still reference the private evidence bucket. Recheck readiness, sign-in, authorized file retrieval, and the approval and move sequence. [Vercel rollback](https://vercel.com/docs/instant-rollback) · [Railway deployment actions](https://docs.railway.com/deployments/deployment-actions)

[Candidate status and release decision](java-kanban-progress.md#rel-01--stage-and-verify-the-redesign)

### Post-release checks

Record the deployment under test, the observation window, and whether the sample came from a synthetic smoke or pilot use. Read the accepted revision and card activity from a fresh session. Measure approval turnaround from current evidence submission to acceptance, blocked-card age from the first required gate to its clearance, and upload failures against all upload attempts. Measure time to identify the next action with first-time viewers. [First hosted sample](java-kanban-progress.md#post-release-pilot-baseline)

### Verify board saves and refreshes

Run `npm --prefix frontend test` to exercise a failed refresh after a committed write, a server rejection, and a lost response in isolation. For the hosted smoke check, use a synthetic card. Post one comment, move the card from To do to In progress, and refresh the board. A fresh sign-in should show the same destination, one copy of the comment, and one move in the card history. Keep fault injection in the local tests.

If a confirmed write displays **Saved. Couldn’t refresh the board.**, choose **Refresh board**. If the result of posting a comment is unclear, choose **Refresh comments** and check the list for the comment before posting again.

### Verify unsaved edits during updates

Open the same synthetic Engineering card in two authorized sessions. Type a change in the first session and save an overlapping change plus a separate field in the second. In the first session, verify the typed value survives the update and **Save card** is disabled while the conflict is open. Open **Compare with saved values**, check both sets of values, and choose **Reapply my edits**. Verify that fields you did not edit take their latest saved values before saving.

Repeat with an unpublished handoff in two sessions for its requester. Use **Reload draft** to fetch the saved values if needed. Confirm the preview displays the saved revision while the editor retains the typed values and publishing waits for the edit to be saved or discarded. To exit an edited card or switch items, verify that canceling the discard prompt keeps the editor open.

### Verify live refresh and reconnect

Open a second page of notifications or history in a synthetic session. Trigger a new event from another authorized session. Confirm the new row appears above the previously loaded rows and each row appears once. For notifications, mark an older test entry read and compare the unread count with the latest server result.

Leave unsaved text in an open card and handoff editor. Disconnect only the test client, save a synthetic update from the other session, and reconnect. Confirm the status goes from **Updates paused** through **Reconnecting** to **Live**, the missed update appears, and the older rows and typed text stay visible. Use **Refresh** as a manual check. An invalid cursor offers **Refresh history** or **Refresh notifications** to restart from the newest page.

### Set up Resend on Railway

1. Add a domain or subdomain you control in Resend. Add the DNS records Resend provides and wait for the domain to verify. For a personal test or initial owner transfer, `onboarding@resend.dev` can send to the email address on your Resend account. Use a verified domain to invite other users. [Resend domain verification](https://resend.com/docs/dashboard/domains/introduction) · [Resend test sender](https://resend.com/docs/guides/neon-integration)
2. Create a **Sending access** key in Resend. Scope it to your verified sending domain when using one. [Resend API keys](https://resend.com/docs/dashboard/api-keys/introduction)
3. In Railway, open the **Scheduler** service and add `KANBAN_RESEND_API_KEY` under **Variables**. Set `KANBAN_MAIL_FROM` to a sender on the verified domain, such as `Scheduler <no-reply@mail.example.com>`, or to `onboarding@resend.dev` for the personal test. Set `KANBAN_PUBLIC_URL` to the live Vercel origin. Review the staged changes and deploy the Scheduler service. [Railway variables](https://docs.railway.com/variables) · [Railway email delivery](https://docs.railway.com/networking/outbound-networking#email-delivery)
4. Sign in with the existing owner and send an invitation to your own email under **Workspace members**. Open the emailed link in a separate browser session and choose a password. From the old owner session, use **Transfer ownership** to promote the new account. Verify the new owner can sign in before suspending the old membership. Invite each additional user from **Send workspace invitation** with their workspace role and optional board access.

### Create hosted test logins without email

For a role-testing deployment with an existing workspace, temporarily add `demo` to `SPRING_PROFILES_ACTIVE` and set `KANBAN_DEMO_ACCOUNT_PASSWORDS` to a JSON object keyed by `nila`, `dev`, `asha`, `ravi`, `meera`, and `ishan`. Generate a distinct password for each login with at least 12 characters. Deploy the Scheduler service to create the two synthetic demo workspaces. Sign in as `dev@example.test` to test workspace administration, `asha@example.test` and `ravi@example.test` to test the two boards, and `meera@example.test` to test read-only access. Give each tester only their assigned password.

After verifying the test sessions, remove the demo profile and the temporary password variable from the service and redeploy. The accounts and their password hashes are stored in PostgreSQL. Re-enabling the seed on an existing demo workspace leaves its accounts intact.

### Create a workspace and invite an admin

1. From the sign-in page, select **Create account** and enter a username, a password, and a workspace name. Save the recovery code before continuing to your first workspace as Owner.
2. In the **Workspaces** sidebar, an active workspace owner can choose **Create workspace** to start an additional workspace. The workspace opens with an empty board list and the creator as its Owner.
3. Open **Settings → Workspace members** in the workspace you want the other person to administer. Choose **Create a private link** under **Delivery**, enter their email address or existing Scheduler username, and choose **Admin**. Leave **Include a board** on **No board** for workspace administration only.
4. Select **Create invitation link** and **Copy invitation link**, then share it privately with the intended person. An existing user signs in as the invited email address or username to accept. A new email invitee sets their password using the link. Each link can be used once within 24 hours.
5. Verify in a separate session that the new administrator can open the workspace settings and that their workspace list and board access match the grants you issued. For someone who already belongs to the workspace, change their role from **Workspace members**.

Set `KANBAN_PUBLIC_URL` to the frontend origin before issuing either kind of invitation. The private-link option works without email delivery or a sending domain.

The Owner role can be transferred to an existing active member from **Workspace members → Workspace ownership**. A user with only the Admin role can manage their assigned workspace and needs an Owner role to create another workspace or issue private invitation links.

The board email form requires the recipient to be an active member of the selected workspace. From that form, **Invite a new workspace member** opens the workspace invitation with the current board included. Workspace owners can use the preselected private-link delivery and share that link without email. For view-only access, choose **Viewer** as the board role before creating the link.

### Recover a username account

1. Save the recovery code shown after signup somewhere private that you can reach when signed out. For an existing username account, select **Manage recovery code** in the header while signed in and confirm your current password. Generating a code replaces the previous one.
2. If you forget your password, select **Forgot your password? → Use a recovery code**. Enter your username, the saved code, and a new password.
3. Save the replacement code and sign in again. Scheduler consumes the code used for recovery and signs the account out of its other sessions.

Username accounts without a saved code have no self-service password reset. After restoring a staging backup, generate fresh codes for the restored username accounts because the restore clears saved codes with the other authentication links.

### Import and verify

1. Import the Scheduler GitHub repository in Vercel. Set **Root Directory** to `frontend` and use Node.js 22.x or 24.x. The build installs from `package-lock.json`, type-checks the frontend, and publishes `dist`.
2. Set `SCHEDULER_BACKEND_URL` in the Vercel production environment to the backend's HTTPS origin, such as `https://api.scheduler.example.com`. Enter the origin without a path or trailing slash. For previews, set a separate preview backend backed by test data. Redeploy after changing either environment setting.
3. Open the Vercel URL and sign in. Check that `/api/v1/session` returns the signed-in account and that a protected card stays unavailable to an account outside its board. Confirm a shared message appears in a second signed-in browser and the stream reconnects after an app restart. Test an evidence upload and download near the configured file size limit and confirm invitation and reset emails link back to the Vercel frontend.

## Paired backup and restore

Schedule a short maintenance window on the staging app. The recovery tool stops application writes before stopping storage, takes a PostgreSQL custom-format dump and an offline RustFS data-volume archive, records their SHA-256 hashes and the app image ID, then restarts the source project. The archive contains personal and authentication data in any environment with real users. Store and transfer it as you would the underlying database and files. [PostgreSQL custom dumps](https://www.postgresql.org/docs/17/app-pgdump.html)

```powershell
$backupDir = Join-Path $releaseDir ("backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
node deploy/staging-recovery.mjs backup scheduler-week7 $stageEnv $backupDir
```

Prepare a second environment file for recovery. Keep the matching staging image available and choose unused loopback ports. For example, the rehearsal uses port 18543 for restored HTTPS and 18125 for restored Mailpit. The tool checks the archive hashes, checks the image ID, and requires a fresh Compose project. It restores the database and object volume before starting the app. The restore revokes saved sessions, unused invite and reset links, and saved username recovery codes. [PostgreSQL pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)

```powershell
$restoreEnv = Join-Path $releaseDir 'restore.env'
(Get-Content -LiteralPath $stageEnv) -replace '^KANBAN_STAGING_HTTPS_PORT=.*','KANBAN_STAGING_HTTPS_PORT=18543' -replace '^KANBAN_STAGING_MAIL_PORT=.*','KANBAN_STAGING_MAIL_PORT=18125' | Set-Content -LiteralPath $restoreEnv -Encoding ascii
node deploy/staging-recovery.mjs restore scheduler-week7-restore $restoreEnv $backupDir
```

Sign in to the restored project as the original synthetic users. Confirm that the handoff retains its agreed deadline and accepted revision, the release card remains in its moved column, and the published brief copy and accepted evidence download with their original hashes. From QA, confirm that the original Engineering file remains private. Keep the database and object archives together throughout recovery.

The verified rehearsal archives are in `release-backup-message-refresh` under `$releaseDir`. The matching local image is retained as `scheduler-staging:week7-recovery`. If a later build changes `scheduler-staging:local`, use `docker image tag scheduler-staging:week7-recovery scheduler-staging:local` before restoring these archives.

### Reset a disposable demo

Check the project and its volumes with `docker compose @stage ps` before resetting. For a synthetic staging reset, `docker compose @stage down --volumes` deletes that project’s database and object store. Start the project again with the demo profile to seed the accounts. Keep a paired backup if you want to recover the recorded scenario. The regular development project has its own Compose name and volumes.

## Release test matrix

| Release check | Verification |
| --- | --- |
| State and constraints | Run `./mvnw -B -f backend/pom.xml verify` after the frontend build. Handoff unit tests exercise first and later deadline agreement and the evidence submission states. The PostgreSQL suite checks migration, concurrent decisions, gate rollback, permissions, retries, and session revocation. |
| HTTPS deployment | Build the two Compose manifests. Verify TLS with the explicit local CA, HTTPS readiness and static assets, Flyway history, secure session cookies, the event stream, private storage, and Mailpit. |
| Two-board browser review | Use Asha, Ravi, Dev, and Meera. Check wrong-scope card, comment, file and notification access. Negotiate Friday and Monday, reject a superseded proposal and stale v1 approval, approve v2 once, and clear the second gate before moving the card. |
| Failure paths | Exercise a rejected and oversized attachment, single-use invitation and password reset, cancelled gate replacement and waiver, delayed delivery with a forced retry, and participant revocation while connected. |
| Pilot load | Populate Engineering with 200 cards and keep 20 browser sessions live. Time eight messages from submission to visible history in all four QA browsers. Measure 128 warm board reads through JSON parsing. Record the order of the phases and available host memory. Targets are two seconds per live update and 500 ms p95 per board read. |
| Restore drill | Validate both archive hashes, restore into a fresh Compose project, and verify users, the approved revision, the moved card, and the authorized file bytes over HTTPS. |

The [Week 7 verification log](java-kanban-progress.md#week-7--release-staging-and-recovery) records the rehearsal results.

# Scheduler release demo

Release v2.4 needs a QA smoke test before Engineering can move it to **In progress**. Follow the [setup instructions](../../README.md#run-locally) to seed the synthetic **Release Pilot** workspace. The eight screenshots below record the earlier HTTPS staging walkthrough. The current steps use the Paper & Iris interface. The [desktop and mobile prototype captures](../../java-kanban-progress.md#annotated-captures) show how the review looks in the redesigned flow.

## 1. Open both private boards

As Dev, open **Settings → Routes** in **Release Pilot**. Create a route from **Engineering** to **QA**, choose Ravi as the coordinator, and give the route a name such as **QA release review**. Check that it shows **Ready**. Sign in as Asha and Ravi in separate browser profiles. Asha sees Engineering and Ravi sees QA.

![Asha’s Engineering board shows the fictional Release v2.4 card.](01-engineering.jpg)

![Ravi’s QA board shows a separate fictional checklist card.](02-qa.jpg)

Create **Release v2.4** in Engineering’s **To do** column. As Asha, use **Draft a handoff** on that board, choose the QA route, and write the shared smoke-test brief. Select **Release v2.4** as the local card requirement when publishing. In Ravi’s profile, the published request appears in **Handoffs → Needs you**.

## 2. Try the Engineering card from QA

While signed in as Asha, open the card and copy its `/api/v1/cards/<id>` request URL from the browser’s Network panel. Open that URL in Ravi’s signed-in profile. The browser shows the unavailable-resource response and the server returns HTTP 404. Ravi can still open the shared handoff from the inbox.

![The QA browser receives the unavailable-resource response when opening the private Engineering card.](03-private-access.jpg)

## 3. Negotiate the deadline

As Ravi, accept the initial Friday proposal. Then propose Monday. The captured dates are 4 January 2030 at 5 p.m. and 7 January 2030 at 6 p.m. in Asia/Kolkata. Enter the equivalent times in the timezone shown beside the deadline field. Friday stays committed until Asha accepts Monday. If Ravi supersedes an earlier proposal, trying to accept it returns HTTP 409.

![The handoff shows the agreed Friday deadline and a separate pending Monday proposal.](04-deadline.jpg)

## 4. Review the exact evidence revision

As Ravi, open **Upload or submit evidence**, upload a small fictional PDF or PNG, and submit revision 1. As Asha, use **Open handoff review** on the Engineering card and select **Request changes** on v1. Submit revision 2 in Ravi’s profile with a second file and summary. An approval request for the old revision returns HTTP 409. In Asha’s review, confirm the current filename, select **Approve v2**, then **Confirm approval**. The review records the accepted revision and shared history contains one approval.

![Asha’s stale revision 1 approval is rejected.](05-stale-v1.jpg)

![Asha refreshes the handoff and the evidence view marks revision 2 accepted.](06-accepted-v2.jpg)

## 5. Verify the gate and move the card

Publish a second required handoff for the same Engineering card before approving the first. In the card details, choose **In progress** under **Move to column** and press **Move card**. The pending second requirement blocks the move. Cancel it from the shared handoff, then record a reason and waive it from **Handoff requirements** as the Engineering board admin. You can also attach an open replacement and then approve its evidence. Submit the move again and verify the release card appears under **In progress**.

![The move action shows the reason the outstanding handoff blocks the card.](07-blocked-move.jpg)

![Release v2.4 appears in the In progress column after the remaining gate is resolved.](08-active-card.jpg)

For a short demo, start with the blocked card and v2 ready for review. Show the next actor, agreed deadline, and current filename, approve v2, then return to the card and move it explicitly. Use a second synthetic card to show that one remaining gate still blocks movement. [Release verification and measured baseline](../../java-kanban-progress.md#qa-review-and-paper--iris-workplan)

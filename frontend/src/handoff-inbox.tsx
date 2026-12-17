import { send } from './api';
import { AttachmentList, type Attachment } from './attachments';
import { BoardHistory, HistoryAuthor } from './board-history';
import { ActionForm, field } from './forms';
import { deadlineText, sideLabel, statusLabels, type Event, type InboxItem, type Proposal, type Shared } from './handoff-data';
import { DeadlineFields, readDeadline } from './handoff-deadline';
import { HandoffEvidence } from './handoff-evidence';
import { useData } from './use-data';

export function HandoffInbox({ workspaceId, selection, select, version, refresh }: {
  workspaceId: string; selection: string; select: (id: string) => void; version: number; refresh: () => void;
}) {
  return <section className="panel" aria-label="Handoff inbox">
    <div className="board-heading">
      <h2>Handoff inbox</h2>
      <button type="button" className="text-button" onClick={refresh}>Refresh handoffs</button>
    </div>
    <BoardHistory<InboxItem> path={'/workspaces/' + workspaceId + '/handoffs'} version={version} empty="No shared handoffs yet." render={(item) => <>
      <button type="button" className="nav-button" onClick={() => select(item.id)}>{item.title}</button>
      <p className="muted">{statusLabels[item.status]} · {sideLabel(item.yourSide)}</p>
    </>} />
    {selection && <SharedHandoff key={selection} id={selection} version={version} refresh={refresh} close={() => select('')} />}
  </section>;
}

function SharedHandoff({ id, version, refresh, close }: { id: string; version: number; refresh: () => void; close: () => void }) {
  const path = '/handoffs/' + id;
  const result = useData<Shared>(path, version);
  const handoff = result?.data;
  return <section className="panel" aria-label="Shared handoff">
    <div className="board-heading">
      <h3>{handoff?.title ?? 'Shared handoff'}</h3>
      <button type="button" className="text-button" onClick={close}>Close handoff</button>
    </div>
    {result?.error && <p role="alert" className="error">{result.error}</p>}
    {!result && <p role="status">Loading handoff…</p>}
    {handoff && <HandoffContent handoff={handoff} path={path} version={version} refresh={refresh} />}
  </section>;
}

function HandoffContent({ handoff, path, version, refresh }: {
  handoff: Shared; path: string; version: number; refresh: () => void;
}) {
  const open = handoff.status !== 'CANCELLED' && handoff.status !== 'ACCEPTED';
  const pending = handoff.pending;
  const files = useData<Attachment[]>(path + '/attachments', version);
  return <>
    <p>{statusLabels[handoff.status]}</p>
    <p className="muted handoff-reference">Handoff {handoff.id}</p>
    <h4>Shared brief</h4>
    <p className="shared-brief">{handoff.brief}</p>
    {files?.error && <p className="error" role="alert">{files.error}</p>}
    {!!files?.data?.length && <AttachmentList files={files.data} />}
    <dl className="handoff-facts">
      {handoff.participants.map((person) => <div key={person.side}><dt>{sideLabel(person.side)}</dt><dd>{person.email}</dd></div>)}
      <div><dt>Agreed deadline</dt><dd>{handoff.committed
        ? deadlineText(handoff.committed.deadline, handoff.committed.timeZone) : 'Awaiting agreement'}</dd></div>
      {open && <div><dt>Next action</dt><dd>{handoff.nextSide
        ? handoff.canDecide ? 'Review the pending proposal.' : sideLabel(handoff.nextSide) + ' review is pending.'
        : handoff.status === 'IN_PROGRESS' ? 'Fulfiller can submit evidence.'
        : handoff.status === 'IN_REVIEW' ? 'Requester can review the current revision.'
        : 'Either participant can propose a deadline.'}</dd></div>}
    </dl>
    {pending && <section className="handoff-setting">
      <h4>Pending deadline proposal</h4>
      <ProposalDetails proposal={pending} />
      {handoff.canDecide && <div className="handoff-actions">
        <ActionForm label="Accept deadline" action={async () => {
          await send('/deadline-proposals/' + pending.id + '/accept');
          refresh();
        }} />
        <ActionForm label="Decline deadline" action={async () => {
          await send('/deadline-proposals/' + pending.id + '/decline');
          refresh();
        }} />
      </div>}
    </section>}
    {open && <>
      <details className="handoff-setting">
        <summary>{pending ? 'Counterpropose deadline' : 'Propose deadline'}</summary>
        <ActionForm className="handoff-form" label="Send deadline proposal" resetOnSuccess action={async (data) => {
          await send(path + '/deadline-proposals', { ...readDeadline(data), expectedVersion: handoff.version });
          refresh();
        }}><DeadlineFields /></ActionForm>
      </details>
      <ActionForm className="handoff-form" label="Post shared message" resetOnSuccess action={async (data) => {
        await send(path + '/messages', { body: field(data, 'body') });
        refresh();
      }}><label>Message<textarea name="body" maxLength={5000} required /></label></ActionForm>
      {handoff.yourSide === 'REQUESTER' && <details className="handoff-setting">
        <summary>Cancel handoff</summary>
        <ActionForm className="handoff-form" label="Confirm cancellation" action={async (data) => {
          await send(path + '/cancel', { reason: field(data, 'reason'), expectedVersion: handoff.version });
          refresh();
        }}><label>Cancellation reason<textarea name="reason" maxLength={1000} required /></label></ActionForm>
      </details>}
    </>}
    <HandoffEvidence handoff={handoff} version={version} refresh={refresh} />
    <h4>Shared history</h4>
    <BoardHistory<Event> path={path + '/history'} version={version} empty="No shared activity yet." render={(item) => <HistoryEvent event={item} />} />
  </>;
}

function ProposalDetails({ proposal }: { proposal: Proposal }) {
  return <>
    <p>{deadlineText(proposal.deadline, proposal.timeZone)}</p>
    <p className="muted">Proposal {proposal.revision} · {proposal.proposer}</p>
    {proposal.reason && <p className="shared-brief">{proposal.reason}</p>}
  </>;
}

const eventLabels: Record<string, string> = {
  PUBLISHED: 'Published the handoff', DEADLINE_PROPOSED: 'Proposed a deadline',
  DEADLINE_ACCEPTED: 'Accepted the deadline', DEADLINE_DECLINED: 'Declined the deadline',
  PROPOSAL_SUPERSEDED: 'Superseded the previous proposal', PARTICIPANT_REASSIGNED: 'Reassigned a participant',
  MESSAGE_POSTED: 'Posted a message', CANCELLED: 'Cancelled the handoff',
  EVIDENCE_SUBMITTED: 'Submitted evidence', EVIDENCE_CHANGES_REQUESTED: 'Requested changes', EVIDENCE_APPROVED: 'Approved evidence',
};

function HistoryEvent({ event }: { event: Event }) {
  return <>
    <p><strong>{eventLabels[event.action] ?? event.action}</strong></p>
    <HistoryAuthor name={event.actor} at={event.createdAt} />
    {event.deadline && event.timeZone && <p>Proposal {event.proposalRevision} · {deadlineText(event.deadline, event.timeZone)}</p>}
    {event.reason && <p className="shared-brief">{event.reason}</p>}
    {event.deliveryRevision && <p>Evidence revision {event.deliveryRevision}</p>}
    {event.details && <p className="shared-brief">{event.details}</p>}
    {event.details && <p className="shared-brief">{event.details}</p>}
  </>;
}

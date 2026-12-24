import { useEffect, useRef, useState } from 'react';
import { errorMessage, send } from './api';
import { AttachmentList, type Attachment } from './attachments';
import { BoardHistory, HistoryAuthor } from './board-history';
import { ActionForm, field } from './forms';
import { deadlineText, sideLabel, statusLabels, type Event, type InboxItem, type Shared } from './handoff-data';
import { DeadlineFields, HandoffDates, readDeadline } from './handoff-deadline';
import { canSubmitEvidence, EvidenceReviewActions, EvidenceHistory, HandoffEvidence, SubmitEvidence, type Evidence } from './handoff-evidence';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';
import { usePagedHistory } from './paged-history';
import { useMediaQuery } from './responsive';

const handoffTones = {
  AWAITING_AGREEMENT: 'waiting', IN_PROGRESS: 'neutral', IN_REVIEW: 'waiting', ACCEPTED: 'approved', CANCELLED: 'neutral',
} as const;

const inboxGroups = { NEEDS_YOU: 'Needs you', WAITING: 'Waiting', CLOSED: 'Closed' } as const;
type InboxGroup = keyof typeof inboxGroups;
const groups = Object.keys(inboxGroups) as InboxGroup[];

export function HandoffInbox({ workspaceId, select, selected, version, refresh }: {
  workspaceId: string; select: (id: string, trigger: HTMLElement) => void; selected?: string; version: number; refresh: () => void;
}) {
  const [active, setActive] = useState<InboxGroup>('NEEDS_YOU');
  return <section className="panel" aria-label="Handoff inbox">
    <div className="board-heading">
      <h2>Handoff inbox</h2>
      <button type="button" className="text-button" onClick={refresh}>Refresh handoffs</button>
    </div>
    <div className="inbox-groups" role="group" aria-label="Handoff groups">
      {groups.map((group) => <button key={group} id={'inbox-group-' + group} type="button" className="group-button"
        aria-pressed={active === group} aria-controls={'inbox-results-' + group} onClick={() => setActive(group)}>{inboxGroups[group]}</button>)}
    </div>
    {groups.map((group) => <InboxResults key={group} group={group} active={active === group} path={'/workspaces/' + workspaceId + '/handoffs'}
      version={version} selected={selected} select={select} showWaiting={() => {
        setActive('WAITING');
        document.getElementById('inbox-group-WAITING')?.focus();
      }} />)}
  </section>;
}

function InboxResults({ group, active, path, version, selected, select, showWaiting }: {
  group: InboxGroup; active: boolean; path: string; version: number; selected?: string;
  select: (id: string, trigger: HTMLElement) => void; showWaiting: () => void;
}) {
  const { first, items, error, cursorInvalid, next, loading, loadOlder, refresh } =
    usePagedHistory<InboxItem>(path + '?group=' + group, version, 'activity');
  return <section id={'inbox-results-' + group} aria-labelledby={'inbox-group-' + group} hidden={!active}>
    {error !== undefined && <p className="error" role="alert">{cursorInvalid
      ? 'The older handoff position is unavailable. Refresh this group to start from the latest entries.' : errorMessage(error)}</p>}
    {!first && !error && <p role="status">Loading handoffs…</p>}
    {first && !items.length && !error && <div className="empty-state">
      <p>{group === 'NEEDS_YOU' ? 'No handoffs need your action right now.'
        : group === 'WAITING' ? 'No handoffs are waiting on another participant.' : 'No closed handoffs yet.'}</p>
      {group === 'NEEDS_YOU' && <button type="button" className="text-button" onClick={showWaiting}>View Waiting</button>}
    </div>}
    {items.length > 0 && <ul className="history-list inbox-list" role="list">
      {items.map((item) => <li key={item.id}>
        <button type="button" className="nav-button" data-review-fallback={'inbox-group-' + group}
          aria-current={item.id === selected ? 'true' : undefined}
          onClick={(event) => select(item.id, event.currentTarget)}>{item.title}</button>
        <p className="muted"><StatusBadge tone={handoffTones[item.status]}>{statusLabels[item.status]}</StatusBadge>
          {' · '}{sideLabel(item.yourSide)}
          {group !== 'CLOSED' && <> {' · Next: '}{item.nextActor ?? 'Either participant'}</>}</p>
        <InboxDates item={item} />
      </li>)}
    </ul>}
    {error !== undefined && <button type="button" className="text-button" disabled={loading} onClick={refresh}>Refresh group</button>}
    {next && <button type="button" className="text-button" disabled={loading} onClick={loadOlder}>Load older entries</button>}
  </section>;
}

function InboxDates({ item }: { item: InboxItem }) {
  const { agreedDeadline, agreedTimeZone, proposedDeadline, proposedTimeZone } = item;
  return <p className="muted">
    {agreedDeadline && agreedTimeZone && <>Agreed <time dateTime={agreedDeadline}>{deadlineText(agreedDeadline, agreedTimeZone)}</time></>}
    {proposedDeadline && proposedTimeZone && <>{agreedDeadline && ' · '}Proposed <time dateTime={proposedDeadline}>
      {deadlineText(proposedDeadline, proposedTimeZone)}</time></>}
    {(!agreedDeadline && !proposedDeadline || item.status === 'ACCEPTED' || item.status === 'CANCELLED') && <>
      {(agreedDeadline || proposedDeadline) && ' · '}Updated <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>
    </>}
  </p>;
}

export function HandoffReview({ id, workspaceId, version, refresh, close }: {
  id: string; workspaceId: string; version: number; refresh: () => void; close: () => void;
}) {
  const path = '/handoffs/' + id;
  const result = useData<Shared>(path, version, 'state', true);
  const handoff = result?.data && (!result.data.workspaceId || result.data.workspaceId === workspaceId) ? result.data : undefined;
  const sheet = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const mobile = useMediaQuery('(max-width: 40rem)');
  useEffect(() => {
    const dialog = sheet.current;
    dialog?.showModal();
    title.current?.focus();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    const dialog = sheet.current;
    const viewport = window.visualViewport;
    if (!mobile || !dialog || !viewport) return;
    const adjust = () => {
      if (viewport.scale === 1) {
        dialog.style.setProperty('--review-height', `${viewport.height}px`);
        dialog.style.setProperty('--review-top', `${viewport.offsetTop}px`);
      } else {
        dialog.style.removeProperty('--review-height');
        dialog.style.removeProperty('--review-top');
      }
    };
    adjust();
    viewport.addEventListener('resize', adjust);
    viewport.addEventListener('scroll', adjust);
    return () => {
      viewport.removeEventListener('resize', adjust);
      viewport.removeEventListener('scroll', adjust);
      dialog.style.removeProperty('--review-height');
      dialog.style.removeProperty('--review-top');
    };
  }, [mobile]);

  return <dialog ref={sheet} className="review-sheet" aria-labelledby="review-sheet-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className="review-sheet-header">
      <div className="review-page-navigation">
        <button type="button" className="review-back" onClick={close}><span aria-hidden="true">←</span> Back</button>
        <button type="button" className="text-button" onClick={refresh}>Refresh handoff</button>
      </div>
      <p className="eyebrow">Handoff review</p>
      <h2 id="review-sheet-title" ref={title} tabIndex={-1}>{handoff?.title ?? 'Handoff review'}</h2>
    </header>
    {handoff ? <HandoffContent handoff={handoff} path={path} version={version} refresh={refresh} failure={result?.error} />
      : <div className="review-sheet-body">{result
        ? <p role="alert" className="error">This handoff is unavailable in this workspace. {result.error}</p>
        : <p role="status">Loading handoff…</p>}</div>}
  </dialog>;
}

function HandoffContent({ handoff, path, version, refresh, failure }: {
  handoff: Shared; path: string; version: number; refresh: () => void; failure?: string;
}) {
  const open = handoff.status !== 'CANCELLED' && handoff.status !== 'ACCEPTED';
  const pending = handoff.pending;
  const canSubmit = canSubmitEvidence(handoff);
  const nextSide = handoff.nextSide ?? (handoff.status === 'IN_PROGRESS' ? 'FULFILLER' : handoff.status === 'IN_REVIEW' ? 'REQUESTER' : null);
  const actor = handoff.participants.find(({ side }) => side === nextSide);
  const evidence = useData<Evidence>(path + '/evidence', version, 'state', true);
  const current = evidence?.data?.revisions.find((revision) => revision.id === evidence.data?.currentDeliveryId);
  const files = useData<Attachment[]>(path + '/attachments', version);
  const uploads = useRef<HTMLDetailsElement>(null);
  return <>
    <div className="review-sheet-body">
      {failure && <p role="alert" className="error">Couldn’t refresh the handoff. {failure}</p>}
      <section className="review-overview" aria-label="Handoff status">
        <div><p className="eyebrow">Current status</p><StatusBadge tone={handoffTones[handoff.status]}>{statusLabels[handoff.status]}</StatusBadge>
          <p className="review-status-copy">{handoff.status === 'IN_REVIEW' ? 'Waiting for the current evidence revision to be reviewed.' : handoff.status === 'ACCEPTED'
            ? 'Evidence accepted. Card movement remains a separate action.' : handoff.status === 'CANCELLED' ? 'This handoff has been cancelled.' :
            handoff.status === 'AWAITING_AGREEMENT' ? 'A deadline needs to be agreed.' : 'Delivery evidence is needed.'}</p></div>
        {open && <dl className="handoff-facts"><div><dt>Next actor</dt><dd>{actor?.email ?? 'Either participant'}</dd>
          <dd className="muted">{pending && handoff.nextSide ? 'Review the pending deadline proposal.' : handoff.status === 'IN_PROGRESS'
            ? 'Submit delivery evidence.' : handoff.status === 'IN_REVIEW' ? 'Review the current revision.' : 'Propose a deadline.'}</dd></div></dl>}
      </section>
      <div className="review-grid">
        <HandoffEvidence evidence={evidence?.data} current={current} error={evidence?.error} />
        <section className="review-panel review-dates" aria-label="Deadline status"><h3>Dates</h3>
          <HandoffDates committed={handoff.committed} pending={pending} />
          {pending && <p className="muted">The proposed deadline does not change the agreed date until accepted.</p>}
        </section>
        <EvidenceHistory evidence={evidence?.data} current={current} />
        <section className="review-panel review-requirement" aria-label="Handoff requirement"><h3>Approval path</h3>
          <ol className="approval-path">
            <li><strong>Requester</strong><span className="muted">{handoff.participants.find(person => person.side === 'REQUESTER')?.email ?? 'Not assigned'}</span></li>
            <li><strong>Delivery evidence</strong><span className="muted">{current ? 'Revision ' + current.revisionNumber : 'Awaiting evidence'}</span></li>
            <li><strong>Evidence decision</strong><span className="muted">{handoff.status === 'ACCEPTED' ? 'Accepted' : handoff.status === 'CANCELLED' ? 'Cancelled' : 'Pending acceptance'}</span></li>
          </ol>
          <p className="muted">Approving evidence does not move a board card automatically. Any other requirements must also be met before moving it.</p>
        </section>
      </div>
      {canSubmit && <SubmitEvidence handoff={handoff} version={version} refresh={refresh} detailsRef={uploads} />}
      {pending && <section className="handoff-setting" aria-label="Pending deadline proposal actions">
        <p className="muted">Proposal {pending.revision} · {pending.proposer}</p>
        {pending.reason && <p className="shared-brief">{pending.reason}</p>}
        {handoff.canDecide && <div className="handoff-actions">
          <ActionForm label="Accept deadline" action={async () => {
            await send('/deadline-proposals/' + pending.id + '/accept');
            refresh();
            return 'Deadline accepted.';
          }} />
          <ActionForm label="Decline deadline" action={async () => {
            await send('/deadline-proposals/' + pending.id + '/decline');
            refresh();
          }} />
        </div>}
      </section>}
      <details className="handoff-setting">
        <summary>Shared brief</summary>
        <p className="muted handoff-reference">Handoff {handoff.id}</p>
        <p className="shared-brief">{handoff.brief}</p>
        <dl className="handoff-facts">{handoff.participants.map((person) =>
          <div key={person.side}><dt>{sideLabel(person.side)}</dt><dd>{person.email}</dd></div>)}</dl>
        {files?.error && <p className="error" role="alert">{files.error}</p>}
        {!!files?.data?.length && <AttachmentList files={files.data} />}
      </details>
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
      <details className="review-activity">
        <summary>Show full activity <span className="muted">Newest first</span></summary>
        <BoardHistory<Event> path={path + '/history'} version={version} liveScope="activity" empty="No shared activity yet." render={(item) => <HistoryEvent event={item} />} />
      </details>
    </div>
    {handoff.yourSide === 'REQUESTER' && <EvidenceReviewActions handoff={handoff} evidence={evidence?.data}
      current={current} unavailable={!!failure || !!evidence?.error} refresh={refresh} />}
    {canSubmit && <footer className="review-actions">
      <button type="button" onClick={() => {
        if (uploads.current) {
          uploads.current.open = true;
          uploads.current.querySelector('summary')?.focus();
        }
      }}>Upload or submit evidence</button>
    </footer>}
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
    <p>{event.action === 'EVIDENCE_CHANGES_REQUESTED'
      ? <StatusBadge tone="changes">{eventLabels[event.action]}</StatusBadge>
      : <strong>{eventLabels[event.action] ?? event.action}</strong>}</p>
    <HistoryAuthor name={event.actor} at={event.createdAt} />
    {event.deadline && event.timeZone && <p>Proposal {event.proposalRevision} · {deadlineText(event.deadline, event.timeZone)}</p>}
    {event.reason && <p className="shared-brief">{event.reason}</p>}
    {event.deliveryRevision && <p>Evidence revision {event.deliveryRevision}</p>}
    {event.details && <p className="shared-brief">{event.details}</p>}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import { accessLost, ApiError, errorMessage, send, writeRejected } from './api';
import { AttachmentList, type Attachment } from './attachments';
import { BoardHistory, HistoryAuthor } from './board-history';
import { ActionForm } from './forms';
import { deadlineText, sideLabel, statusLabels, type Event, type InboxItem, type Shared } from './handoff-data';
import { DeadlineFields, HandoffDates, readDeadline } from './handoff-deadline';
import { canSubmitEvidence, EvidenceReviewActions, EvidenceHistory, HandoffEvidence, SubmitEvidence, type Evidence } from './handoff-evidence';
import { StatusBadge } from './status-badge';
import { useData, useRefreshableData } from './use-data';
import { usePagedHistory } from './paged-history';
import { useMediaQuery } from './responsive';
import { confirmDiscardEdits, EditConflict, useNavigationGuard, useRetainedInput, useVersionedEdit } from './versioned-edit';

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
          {' · '}{sideLabel(item.yourSide)}</p>
        {group !== 'CLOSED' && <ul aria-label="Outstanding actions">
          {(item.proposedDeadline || item.status === 'AWAITING_AGREEMENT') && <li>
            {item.proposedDeadline ? 'Review deadline proposal' : 'Propose a deadline'} · {item.yourDeadlineAction ? 'You'
              : item.deadlineActor ?? 'Participant unavailable'}
          </li>}
          {(item.status === 'IN_PROGRESS' || item.status === 'IN_REVIEW') && <li>
            {item.status === 'IN_REVIEW' ? 'Review evidence' : 'Submit evidence'} · {item.yourEvidenceAction ? 'You'
              : item.evidenceActor ?? 'Participant unavailable'}
          </li>}
        </ul>}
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
  const { result, loading } = useRefreshableData<Shared>(path, version, 'state', true);
  const handoff = result?.data && (!result.data.workspaceId || result.data.workspaceId === workspaceId) ? result.data : undefined;
  const unavailable = result?.failure instanceof ApiError && result.failure.status === 401
    ? 'Sign in again to open this handoff.'
    : accessLost(result?.failure) || result?.data ? 'This handoff is unavailable to your current account in this workspace.'
      : 'Couldn’t open the handoff. ' + (result?.error ?? 'Refresh to try again.');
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
      <p className="eyebrow">Handoff review</p>
      <h2 id="review-sheet-title" ref={title} tabIndex={-1}>{handoff?.title ?? 'Handoff review'}</h2>
      <div className="review-page-navigation">
        <button type="button" className="review-back" onClick={close}><span aria-hidden="true">←</span> Back</button>
        <button type="button" className="text-button" aria-disabled={loading || undefined}
          onClick={() => { if (!loading) refresh(); }}>Refresh handoff</button>
        <span role="status" className={loading && handoff ? 'muted' : 'visually-hidden'}>
          {loading && handoff ? 'Refreshing handoff…' : ''}
        </span>
      </div>
    </header>
    {handoff ? <HandoffContent handoff={handoff} path={path} version={version} refresh={refresh} failure={result?.error} />
      : <div className="review-sheet-body">{result
        ? <p role="alert" className="error">{unavailable}</p>
        : <p role="status">Loading handoff…</p>}</div>}
  </dialog>;
}

function HandoffContent({ handoff, path, version, refresh, failure }: {
  handoff: Shared; path: string; version: number; refresh: () => void; failure?: string;
}) {
  const open = handoff.status !== 'CANCELLED' && handoff.status !== 'ACCEPTED';
  const pending = handoff.pending;
  const canSubmit = canSubmitEvidence(handoff);
  const requester = handoff.participants.find(({ side }) => side === 'REQUESTER');
  const fulfiller = handoff.participants.find(({ side }) => side === 'FULFILLER');
  const deadlineActor = pending?.proposerSide === 'REQUESTER' ? fulfiller : requester;
  const evidence = useData<Evidence>(path + '/evidence', version, 'state', true);
  const current = evidence?.data?.revisions.find((revision) => revision.id === evidence.data?.currentDeliveryId);
  const files = useData<Attachment[]>(path + '/attachments', version);
  const uploads = useRef<HTMLDetailsElement>(null);
  const cancelPath = path + '/cancel';
  const proposalPath = path + '/deadline-proposals';
  const [cancelReason, setCancelReason, resetCancel] = useRetainedInput(cancelPath, '');
  const proposal = useVersionedEdit(proposalPath, handoff, () => ({ deadline: '', reason: '' }), true);
  useNavigationGuard(cancelPath, cancelReason || undefined, resetCancel);
  return <>
    <div className="review-sheet-body">
      {failure && <p role="alert" className="error">Couldn’t refresh the handoff. {failure}</p>}
      <section className="review-overview" aria-label="Handoff status">
        <div><p className="eyebrow">Current status</p><StatusBadge tone={handoffTones[handoff.status]}>{statusLabels[handoff.status]}</StatusBadge>
          <p className="review-status-copy">{handoff.status === 'IN_REVIEW' ? 'Waiting for the current evidence revision to be reviewed.' : handoff.status === 'ACCEPTED'
            ? 'Evidence accepted. Card movement remains a separate action.' : handoff.status === 'CANCELLED' ? 'This handoff has been cancelled.' :
            handoff.status === 'AWAITING_AGREEMENT' ? 'A deadline needs to be agreed.' : 'Delivery evidence is needed.'}</p></div>
        {open && <dl className="handoff-facts" aria-label="Next actions">
          {pending && <div><dt>Deadline decision</dt><dd>{deadlineActor?.email ?? 'Receiving participant'}</dd>
            <dd className="muted">Review proposal {pending.revision}.</dd></div>}
          {!pending && handoff.status === 'AWAITING_AGREEMENT' && <div><dt>Deadline proposal</dt><dd>Either participant</dd>
            <dd className="muted">Propose a deadline.</dd></div>}
          {handoff.status === 'IN_PROGRESS' && <div><dt>Evidence submission</dt><dd>{fulfiller?.email ?? 'Fulfiller'}</dd>
            <dd className="muted">Submit delivery evidence.</dd></div>}
          {handoff.status === 'IN_REVIEW' && <div><dt>Evidence decision</dt><dd>{requester?.email ?? 'Requester'}</dd>
            <dd className="muted">{current ? 'Review v' + current.revisionNumber : 'Review the current revision'}.
              {!!current?.files.length && <> <span className="attachment-name">{current.files.map(({ filename }) => filename).join(', ')}</span></>}</dd></div>}
        </dl>}
        <section className="review-deadlines" aria-label="Deadline status"><h3>Dates</h3>
          <HandoffDates committed={handoff.committed} pending={pending} cancelled={handoff.status === 'CANCELLED'} />
          {pending && <p className="muted">{handoff.committed ? 'Work follows the agreed deadline until a new proposal is accepted.'
            : 'Accept a proposal to set the agreed deadline.'}</p>}
        </section>
      </section>
      <div className="review-grid">
        <HandoffEvidence evidence={evidence?.data} current={current} error={evidence?.error} />
        <EvidenceHistory evidence={evidence?.data} current={current} />
        <section className="review-panel review-requirement" aria-label="Handoff requirement"><h3>Approval path</h3>
          <ol className="approval-path">
            <li><strong>Requester</strong><span className="muted">{requester?.email ?? 'Not assigned'}</span></li>
            <li><strong>Delivery evidence</strong><span className="muted">{current ? 'Revision ' + current.revisionNumber : 'Awaiting evidence'}</span></li>
            <li><strong>Evidence decision</strong><span className="muted">{handoff.status === 'ACCEPTED' ? 'Accepted' : handoff.status === 'CANCELLED' ? 'Cancelled' : 'Pending acceptance'}</span></li>
          </ol>
          <p className="muted">Approving evidence does not move a board card automatically. Any other requirements must also be met before moving it.</p>
        </section>
      </div>
      {handoff.yourSide === 'FULFILLER' && <SubmitEvidence handoff={handoff} version={version} refresh={refresh} detailsRef={uploads} />}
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
          <DeadlineProposal edit={proposal} path={proposalPath} refresh={refresh} />
        </details>
        {handoff.yourSide === 'REQUESTER' && <details className="handoff-setting">
          <summary>Cancel handoff</summary>
          <ActionForm className="handoff-form" label="Confirm cancellation"
            confirmSubmit={() => window.confirm('Cancel “' + handoff.title + '”? Linked required handoffs will need review by a board admin.')}
            action={async () => {
            await send(path + '/cancel', { reason: cancelReason, expectedVersion: handoff.version });
            resetCancel();
            refresh();
          }}><label>Cancellation reason<textarea name="reason" maxLength={1000} value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)} required /></label></ActionForm>
        </details>}
      </>}
      <SharedMessage path={path + '/messages'} open={open} refresh={refresh} />
      {!open && <>
        {cancelReason && <label>Unsent cancellation reason<textarea readOnly value={cancelReason} /></label>}
        {proposal.dirty && <section aria-label="Unsent deadline proposal">
          <p>Copy your unsent proposal from this closed handoff.</p>
          {proposal.values.deadline && <label>Unsent proposed date<input readOnly value={proposal.values.deadline} /></label>}
          {proposal.values.reason && <label>Unsent proposal reason<textarea readOnly value={proposal.values.reason} /></label>}
        </section>}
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

function SharedMessage({ path, open, refresh }: { path: string; open: boolean; refresh: () => void }) {
  const [message, setMessage, resetMessage] = useRetainedInput(path, '');
  const [pending, setPending, resetPending] = useRetainedInput<{ body: string; key: string } | undefined>(path + '/receipt', undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  useNavigationGuard(path, message || undefined, resetMessage);

  async function post(attempt: NonNullable<typeof pending>) {
    setNotice('');
    setSaving(true);
    setPending(attempt);
    try {
      await send(path, { body: attempt.body }, 'POST', { 'Idempotency-Key': attempt.key });
      resetPending();
      resetMessage();
      setNotice('Shared message posted.');
      refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setNotice('Sign in again in this tab to recover the message.');
      } else if (error instanceof ApiError && [403, 404].includes(error.status)) {
        setNotice('Your current account no longer has access to post or check this message.');
        refresh();
      } else if (writeRejected(error)) {
        resetPending();
        setNotice(errorMessage(error));
        refresh();
      } else {
        setNotice(navigator.onLine ? 'Couldn’t confirm the message. Checking again reuses the same submission.'
          : 'You are offline. Reconnect to check the same message.');
      }
    } finally {
      setSaving(false);
    }
  }

  return <>
    {open ? <ActionForm className="handoff-form" label="Post shared message" disabled={!!pending}
      action={() => post({ body: message, key: crypto.randomUUID() })}>
      <label>Message<textarea name="body" maxLength={5000} value={message} onChange={(event) => setMessage(event.target.value)} required /></label>
    </ActionForm> : message && <label>Unsent shared message<textarea readOnly value={message} /></label>}
    {pending && !saving && <ActionForm label="Check or retry message" action={() => post(pending)} />}
    {notice && <p role="status">{notice}</p>}
  </>;
}

function DeadlineProposal({ edit, path, refresh }: {
  edit: ReturnType<typeof useVersionedEdit<Shared, { deadline: string; reason: string }>>; path: string; refresh: () => void;
}) {
  return <ActionForm className="handoff-form" label="Send deadline proposal" submitDisabled={edit.conflict} action={async (data) => {
    try {
      await send(path, { ...readDeadline(data), expectedVersion: edit.base.version });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') refresh();
      throw error;
    }
    edit.discard();
    refresh();
  }}>
    <DeadlineFields edit={edit} />
    {edit.conflict && <EditConflict rows={edit.differences({ deadline: 'Proposed date', reason: 'Reason' })} reapply={edit.reapply} />}
  </ActionForm>;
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
    {event.deadline && event.timeZone && <p>{event.action === 'EVIDENCE_APPROVED' ? 'Cancelled proposal ' : 'Proposal '}
      {event.proposalRevision} · {deadlineText(event.deadline, event.timeZone)}</p>}
    {event.reason && <p className="shared-brief">{event.reason}</p>}
    {event.deliveryRevision && <p>Evidence revision {event.deliveryRevision}</p>}
    {event.details && <p className="shared-brief">{event.details}</p>}
  </>;
}

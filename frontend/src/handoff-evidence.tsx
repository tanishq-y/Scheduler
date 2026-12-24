import { useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError, errorMessage, get, send, writeRejected } from './api';
import { AttachmentList, UploadAttachment, useCommandKey, type Attachment } from './attachments';
import { HistoryAuthor } from './board-history';
import { ActionForm, field } from './forms';
import type { Event, Shared } from './handoff-data';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';

export type Delivery = { id: string; revisionNumber: number; submitter: string; description: string; createdAt: string; files: Attachment[] };
type Acceptance = { deliveryRevisionId: string; approver: string; createdAt: string };
export type Evidence = { currentDeliveryId: string | null; acceptance: Acceptance | null; canApprove: boolean; revisions: Delivery[] };

export function canSubmitEvidence(handoff: Shared) {
  return handoff.yourSide === 'FULFILLER' && (handoff.status === 'IN_PROGRESS' || handoff.status === 'IN_REVIEW');
}

export function HandoffEvidence({ evidence, current, error }: { evidence?: Evidence; current?: Delivery; error?: string }) {
  return <section className="review-panel review-evidence" aria-label="Current delivery evidence">
    <h3>Current delivery evidence</h3>
    {error && <p className="error" role="alert">Couldn’t refresh delivery evidence. {error}</p>}
    {!evidence && !error && <p role="status">Loading delivery evidence…</p>}
    {evidence?.revisions.length === 0 && <p className="empty-state">No evidence submitted.</p>}
    {current && <EvidenceRevision revision={current} current acceptance={evidence?.acceptance} />}
  </section>;
}

export function EvidenceHistory({ evidence, current }: { evidence?: Evidence; current?: Delivery }) {
  const older = evidence?.revisions.filter((revision) => revision.id !== current?.id) ?? [];
  return <section className="review-panel review-revisions" aria-label="Evidence revisions">
    <h3>Revision history</h3>
    {!evidence ? <p className="muted">Revision history will appear when evidence loads.</p>
      : older.length ? <details>
        <summary>Earlier evidence revisions ({older.length})</summary>
        {older.map((revision) => <EvidenceRevision key={revision.id} revision={revision} acceptance={evidence.acceptance} />)}
      </details> : <p className="muted">No earlier evidence revisions.</p>}
  </section>;
}

function EvidenceRevision({ revision, current, acceptance }: { revision: Delivery; current?: boolean; acceptance?: Acceptance | null }) {
  const accepted = acceptance?.deliveryRevisionId === revision.id;
  return <article className="panel evidence-revision">
    <header className="evidence-heading">
      <h4 className="revision-label">Revision {revision.revisionNumber}</h4>
      {accepted ? <StatusBadge tone="approved">Accepted</StatusBadge> : current && <StatusBadge>Current</StatusBadge>}
    </header>
    <AttachmentList files={revision.files} />
    <p className="shared-brief">{revision.description}</p>
    <HistoryAuthor name={revision.submitter} at={revision.createdAt} />
    {accepted && <p>Approved by {acceptance.approver}</p>}
  </article>;
}

type Decision = { kind: 'approve' | 'request-changes'; revision: Delivery };

export function EvidenceReviewActions({ handoff, evidence, current, unavailable, refresh }: {
  handoff: Shared; evidence?: Evidence; current?: Delivery; unavailable: boolean; refresh: () => void;
}) {
  const path = '/handoffs/' + handoff.id + '/evidence';
  const approveKey = useCommandKey();
  const [decision, setDecision] = useState<Decision>();
  const [unknown, setUnknown] = useState<Decision>();
  const [finished, setFinished] = useState('');
  const [notice, setNotice] = useState<{ text: string; saved: boolean }>();
  const [reason, setReason] = useState('');
  const prompt = useRef<HTMLParagraphElement>(null);
  const approve = useRef<HTMLButtonElement>(null);
  const requestChanges = useRef<HTMLButtonElement>(null);
  const cancelled = useRef<Decision['kind'] | null>(null);
  const reviewing = current && current.id !== finished && handoff.status === 'IN_REVIEW';
  const stale = decision && decision.revision.id !== current?.id;

  useEffect(() => {
    if (decision) prompt.current?.focus();
    else if (cancelled.current) {
      const original = cancelled.current === 'approve' ? approve : requestChanges;
      cancelled.current = null;
      (original.current ?? requestChanges.current)?.focus();
    }
  }, [decision]);

  function begin(kind: Decision['kind'], revision: Delivery) {
    setNotice(undefined);
    setDecision({ kind, revision });
  }

  function confirmed(attempt: Decision) {
    setFinished(attempt.revision.id);
    setNotice({ saved: true, text: attempt.kind === 'approve' ? `Revision ${attempt.revision.revisionNumber} approved.` : 'Changes requested.' });
    setDecision(undefined);
    setReason('');
  }

  async function decide(attempt: Decision) {
    let sent = false;
    try {
      const latest = await get<Evidence>(path);
      if (latest.currentDeliveryId !== attempt.revision.id || (attempt.kind === 'approve' && !latest.canApprove)) {
        throw new ApiError(409, 'STALE_DELIVERY', 'This review changed. Refresh the handoff and review the current revision.');
      }
      sent = true;
      if (attempt.kind === 'approve') {
        await send(path + '/approve', { deliveryId: attempt.revision.id }, 'POST', approveKey(attempt.revision.id));
      } else {
        await send(path + '/request-changes', { deliveryId: attempt.revision.id, reason });
      }
      confirmed(attempt);
      refresh();
    } catch (failure) {
      if (sent && !writeRejected(failure)) {
        setUnknown(attempt);
        setDecision(undefined);
        return;
      }
      refresh();
      throw failure;
    }
  }

  if (!reviewing && !notice && !decision && !unknown) return null;
  return <footer className="review-actions" aria-label="Evidence review actions">
    {notice && <p className={notice.saved ? 'success' : 'empty-state'} role="status">{notice.text}</p>}
    {unknown ? <>
      <p className="error" role="alert">The save outcome is unknown. Check the latest handoff before retrying.</p>
      <ActionForm label="Check save status" action={async () => {
        const saved = unknown.kind === 'approve'
          ? (await get<Evidence>(path)).acceptance?.deliveryRevisionId === unknown.revision.id
          : (await get<{ items: Event[] }>(`/handoffs/${handoff.id}/history`)).items.some((event) =>
            event.action === 'EVIDENCE_CHANGES_REQUESTED' && event.deliveryRevision === unknown.revision.revisionNumber);
        setUnknown(undefined);
        if (saved) confirmed(unknown);
        else setNotice({ saved: false, text: 'This check did not confirm the decision. Review the current evidence before trying again.' });
        refresh();
      }} />
    </> : decision ? <>
      <p ref={prompt} tabIndex={-1}>Revision {decision.revision.revisionNumber}{decision.revision.files.length > 0 && <>
        {' · '}<span className="attachment-name">{decision.revision.files.map((file) => file.filename).join(', ')}</span>
      </>}</p>
      {stale && <p className="error" role="alert">A newer revision is available. Cancel and review the current evidence.</p>}
      <ActionForm label={decision.kind === 'approve' ? 'Confirm approval' : 'Send change request'}
        submitDisabled={!reviewing || unavailable || !!stale} action={() => decide(decision)}>
        {decision.kind === 'request-changes' && <label>Reason for changes<textarea value={reason} name="reason" required
          maxLength={1000} onChange={(event) => setReason(event.target.value)} /></label>}
        <button className="text-button" type="button" onClick={() => {
          cancelled.current = decision.kind;
          setDecision(undefined);
        }}>Cancel</button>
      </ActionForm>
    </> : reviewing && <div className="handoff-actions">
      {evidence?.canApprove && <button ref={approve} type="button" disabled={unavailable} onClick={() => begin('approve', current)}>
        Approve v{current.revisionNumber}
      </button>}
      <button ref={requestChanges} className="text-button" type="button"
        disabled={unavailable} onClick={() => begin('request-changes', current)}>
        Request changes
      </button>
    </div>}
  </footer>;
}

export function SubmitEvidence({ handoff, version, refresh, detailsRef }: {
  handoff: Shared; version: number; refresh: () => void; detailsRef: RefObject<HTMLDetailsElement | null>;
}) {
  const path = '/handoffs/' + handoff.id + '/evidence';
  const [changes, setChanges] = useState(0);
  const [description, setDescription] = useState('');
  const staged = useData<Attachment[]>(path + '/attachments', version + changes, 'state', true);
  const commandKey = useCommandKey();
  const reload = () => setChanges((value) => value + 1);
  return <details ref={detailsRef} className="handoff-setting">
    <summary>Prepare evidence revision</summary>
    {staged?.error && <p className="error" role="alert">{staged.error}</p>}
    {staged?.data && <>
      <AttachmentList files={staged.data} discard={async (id) => {
        await send('/handoffs/' + handoff.id + '/staged-files/' + id, undefined, 'DELETE');
        reload();
      }} />
      {staged.data.length < 5 && <UploadAttachment path={path + '/attachments'} refresh={reload} />}
      <ActionForm label="Submit evidence revision" submitDisabled={!!staged.error} resetOnSuccess action={async (data) => {
        const body = { expectedVersion: handoff.version, description: field(data, 'description'),
          attachmentIds: staged.data?.map((file) => file.id) ?? [] };
        try {
          await send(path, body, 'POST', commandKey(JSON.stringify(body)));
        } catch (failure) {
          if (writeRejected(failure)) throw failure;
          throw new ApiError(503, 'SAVE_UNKNOWN', 'Couldn’t confirm the submission. Your draft is still here. Refresh the handoff and check the latest evidence before retrying. ' + errorMessage(failure));
        }
        setDescription('');
        refresh();
        reload();
        return 'Evidence revision submitted.';
      }}><label>Evidence summary<textarea name="description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={5000} required /></label></ActionForm>
    </>}
  </details>;
}

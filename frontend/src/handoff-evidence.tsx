import { useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError, errorMessage, get, send, writeRejected } from './api';
import { AttachmentList, UploadAttachment, useCommandKey, type Attachment } from './attachments';
import { HistoryAuthor } from './board-history';
import { ActionForm, field } from './forms';
import { deadlineText, type Event, type Proposal, type Shared } from './handoff-data';
import { StatusBadge } from './status-badge';
import { useData, useRefreshableData } from './use-data';
import { confirmDiscardEdits, useNavigationGuard, useRetainedInput } from './versioned-edit';

export type Delivery = { id: string; revisionNumber: number; submitter: string; description: string; createdAt: string; files: Attachment[];
  changeReason?: string | null };
type Acceptance = { deliveryRevisionId: string; approver: string; createdAt: string };
export type Evidence = { currentDeliveryId: string | null; acceptance: Acceptance | null; canApprove: boolean; revisions: Delivery[] };
type EvidenceSubmission = { expectedVersion: number; description: string; attachmentIds: string[] };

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
  return <article className="evidence-revision">
    <header className="evidence-heading">
      <h4 className="revision-label">Revision {revision.revisionNumber}</h4>
      {accepted ? <StatusBadge tone="approved">Accepted</StatusBadge> : current && <StatusBadge>Current</StatusBadge>}
    </header>
    <AttachmentList files={revision.files} downloadContext={'Revision ' + revision.revisionNumber} />
    <p className="shared-brief">{revision.description}</p>
    <HistoryAuthor name={revision.submitter} at={revision.createdAt} />
    {revision.changeReason && <div className="evidence-change-request">
      <StatusBadge tone="changes">Changes requested</StatusBadge>
      <p className="shared-brief">{revision.changeReason}</p>
    </div>}
    {accepted && <p>Approved by {acceptance.approver}</p>}
  </article>;
}

type Decision = { kind: 'approve' | 'request-changes'; revision: Delivery;
  pending: Proposal | null; committed: Proposal | null; version: number };

export function EvidenceReviewActions({ handoff, evidence, current, unavailable, refresh }: {
  handoff: Shared; evidence?: Evidence; current?: Delivery; unavailable: boolean; refresh: () => void;
}) {
  const path = '/handoffs/' + handoff.id + '/evidence';
  const approveKey = useCommandKey();
  const [decision, setDecision] = useState<Decision>();
  const [unknown, setUnknown] = useState<Decision>();
  const [finished, setFinished] = useState('');
  const [notice, setNotice] = useState<{ text: string; saved: boolean }>();
  const changeDraft = path + '/request-changes';
  const [reason, setReason, resetReason] = useRetainedInput(changeDraft, '');
  useNavigationGuard(changeDraft, reason || undefined, resetReason);
  const prompt = useRef<HTMLParagraphElement>(null);
  const approve = useRef<HTMLButtonElement>(null);
  const requestChanges = useRef<HTMLButtonElement>(null);
  const cancelled = useRef<Decision['kind'] | null>(null);
  const reviewing = current && current.id !== finished && handoff.status === 'IN_REVIEW';
  const stale = decision && decision.revision.id !== current?.id;
  const reviewChanged = decision?.kind === 'approve' && decision.version !== handoff.version;
  const [approvalRejected, setApprovalRejected] = useState(false);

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
    setApprovalRejected(false);
    setDecision({ kind, revision, pending: handoff.pending, committed: handoff.committed, version: handoff.version });
  }

  function confirmed(attempt: Decision) {
    setFinished(attempt.revision.id);
    setNotice({ saved: true, text: attempt.kind === 'approve' ? `Revision ${attempt.revision.revisionNumber} approved.` : 'Changes requested.' });
    setDecision(undefined);
    resetReason();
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
        const input = { deliveryId: attempt.revision.id, expectedProposalId: attempt.pending?.id ?? null, expectedVersion: attempt.version };
        await send(path + '/approve', input, 'POST', approveKey(JSON.stringify(input)));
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
      if (attempt.kind === 'approve') setApprovalRejected(true);
      throw failure;
    }
  }

  if (!reviewing && !notice && !decision && !unknown && !reason) return null;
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
      {decision.kind === 'approve' && <div>
        <p>{decision.committed ? 'The agreed deadline remains ' + deadlineText(decision.committed.deadline, decision.committed.timeZone) + '.'
          : 'There is no agreed deadline.'}</p>
        <p>{decision.pending ? 'Approval cancels proposal ' + decision.pending.revision + ' for '
          + deadlineText(decision.pending.deadline, decision.pending.timeZone) + '.' : 'There is no pending proposal to cancel.'}</p>
        <p>Move the card separately after all its requirements are cleared.</p>
      </div>}
      {stale && <p className="error" role="alert">A newer revision is available. Cancel and review the current evidence.</p>}
      {(reviewChanged || approvalRejected) && <p className="error" role="alert">The approval needs a fresh review. Cancel and check the current evidence and dates.</p>}
      <ActionForm label={decision.kind === 'approve' ? 'Confirm approval' : 'Send change request'}
        submitDisabled={!reviewing || unavailable || !!stale || reviewChanged || approvalRejected} action={() => decide(decision)}
        secondaryAction={<button className="text-button" type="button" onClick={() => {
          if (!confirmDiscardEdits(changeDraft)) return;
          cancelled.current = decision.kind;
          setDecision(undefined);
          resetReason();
        }}>Cancel</button>}>
        {decision.kind === 'request-changes' && reviewing && <label>Reason for changes<textarea value={reason} name="reason" required
          maxLength={1000} onChange={(event) => setReason(event.target.value)} /></label>}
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
    {reason && (!reviewing || !decision) && <label>Unsent reason for changes<textarea readOnly value={reason} /></label>}
  </footer>;
}

export function SubmitEvidence({ handoff, version, refresh, detailsRef }: {
  handoff: Shared; version: number; refresh: () => void; detailsRef: RefObject<HTMLDetailsElement | null>;
}) {
  const path = '/handoffs/' + handoff.id + '/evidence';
  const [description, setDescription, resetDescription] = useRetainedInput(path, '');
  const [selectedFile, setSelectedFile] = useState(false);
  const [changingFiles, setChangingFiles] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [unknown, setUnknown] = useRetainedInput<{ body: EvidenceSubmission; key: string } | undefined>(path + '/submission', undefined);
  const canSubmit = canSubmitEvidence(handoff);
  useNavigationGuard(path, description || (selectedFile ? 'Selected evidence file' : undefined), resetDescription);
  const { result: staged, loading, reload } = useRefreshableData<Attachment[]>(canSubmit ? path + '/attachments' : null, version, 'state', true);
  async function submit(attempt: NonNullable<typeof unknown>) {
    setSubmitting(true);
    setUnknown(attempt);
    try {
      await send(path, attempt.body, 'POST', { 'Idempotency-Key': attempt.key });
    } catch (failure) {
      if (!writeRejected(failure)) {
        throw new ApiError(503, 'SAVE_UNKNOWN', 'Couldn’t confirm the submission. Check or retry the same submission to avoid creating an extra revision. ' + errorMessage(failure));
      }
      setUnknown(undefined);
      refresh();
      throw failure;
    } finally {
      setSubmitting(false);
    }
    setUnknown(undefined);
    resetDescription();
    refresh();
    return 'Evidence revision submitted.';
  }

  if (!canSubmit && !description && !unknown) return null;
  if (!canSubmit && !unknown) return <label>Unsent evidence summary<textarea value={description} readOnly /></label>;
  return <details ref={detailsRef} className="handoff-setting">
    <summary>Prepare evidence revision</summary>
    {staged?.error && <p className="error" role="alert">{staged.error}</p>}
    {unknown && !submitting && <div role="alert"><p>Submission could not be confirmed. The revision and its file list will stay the same when you retry.</p>
      <ActionForm label="Check or retry submission" action={() => submit(unknown)} /></div>}
    <p>{staged?.data?.length ? 'Files included in the next revision' : staged?.data ? 'This will be a text-only revision.' : 'Checking staged files…'}</p>
    {staged?.data && <>
      <AttachmentList files={staged.data} disabled={!!unknown || submitting} discard={async (id) => {
        if (changingFiles) return;
        setChangingFiles(true);
        try {
          await send('/handoffs/' + handoff.id + '/staged-files/' + id, undefined, 'DELETE');
          await reload();
        } finally {
          setChangingFiles(false);
        }
      }} />
      <UploadAttachment path={path + '/attachments'} files={staged.data} reload={reload} limit={5}
        onPendingChange={setSelectedFile} disabled={!!unknown || submitting || changingFiles} />
    </>}
    {selectedFile && <p role="status">Upload or clear the selected file before submitting this revision.</p>}
    {canSubmit && <ActionForm label="Submit evidence revision" disabled={!!unknown}
      submitDisabled={!staged?.data || !!staged.error || selectedFile || changingFiles || loading}
      action={(data) => submit({ key: crypto.randomUUID(), body: { expectedVersion: handoff.version, description: field(data, 'description'),
        attachmentIds: staged?.data?.map((file) => file.id) ?? [] } })}>
      <label>Evidence summary<textarea name="description" value={description} onChange={(event) => setDescription(event.target.value)}
        maxLength={5000} required /></label>
    </ActionForm>}
  </details>;
}

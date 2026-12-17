import { useState } from 'react';
import { send } from './api';
import { AttachmentList, UploadAttachment, useCommandKey, type Attachment } from './attachments';
import { HistoryAuthor } from './board-history';
import { ActionForm, field } from './forms';
import type { Shared } from './handoff-data';
import { useData } from './use-data';

type Delivery = { id: string; revisionNumber: number; submitter: string; description: string; createdAt: string; files: Attachment[] };
type Acceptance = { deliveryRevisionId: string; approver: string; createdAt: string };
type Evidence = { currentDeliveryId: string | null; acceptance: Acceptance | null; canApprove: boolean; revisions: Delivery[] };

export function HandoffEvidence({ handoff, version, refresh }: { handoff: Shared; version: number; refresh: () => void }) {
  const path = '/handoffs/' + handoff.id + '/evidence';
  const evidence = useData<Evidence>(path, version);
  const approveKey = useCommandKey();
  const canSubmit = handoff.yourSide === 'FULFILLER' && (handoff.status === 'IN_PROGRESS' || handoff.status === 'IN_REVIEW');
  const canReview = handoff.yourSide === 'REQUESTER' && handoff.status === 'IN_REVIEW';
  const current = evidence?.data?.revisions.find((revision) => revision.id === evidence.data?.currentDeliveryId);

  return <section className="handoff-setting">
    <h4>Delivery evidence</h4>
    {evidence?.error && <p className="error" role="alert">{evidence.error}</p>}
    {evidence?.data?.revisions.length === 0 && <p className="muted">No evidence submitted.</p>}
    {evidence?.data?.revisions.map((revision) => <article className="panel" key={revision.id}>
      <h5>Revision {revision.revisionNumber}{evidence.data?.acceptance?.deliveryRevisionId === revision.id
        ? ' · Accepted' : revision.id === current?.id ? ' · Current' : ''}</h5>
      <HistoryAuthor name={revision.submitter} at={revision.createdAt} />
      <p className="shared-brief">{revision.description}</p>
      <AttachmentList files={revision.files} />
      {evidence.data?.acceptance?.deliveryRevisionId === revision.id &&
        <p>Approved by {evidence.data.acceptance.approver}</p>}
    </article>)}
    {current && canReview && <div>
      {evidence?.data?.canApprove && <ActionForm label={'Approve revision ' + current.revisionNumber} action={async () => {
        await send(path + '/approve', { deliveryId: current.id }, 'POST', approveKey(current.id));
        refresh();
      }} />}
      <ActionForm label={'Request changes to revision ' + current.revisionNumber} resetOnSuccess action={async (data) => {
        await send(path + '/request-changes', { deliveryId: current.id, reason: field(data, 'reason') });
        refresh();
      }}><label>Changes requested<textarea name="reason" maxLength={1000} required /></label></ActionForm>
    </div>}
    {canSubmit && <SubmitEvidence path={path} handoff={handoff} version={version} refresh={refresh} />}
  </section>;
}

function SubmitEvidence({ path, handoff, version, refresh }: { path: string; handoff: Shared; version: number; refresh: () => void }) {
  const [changes, setChanges] = useState(0);
  const staged = useData<Attachment[]>(path + '/attachments', version + changes);
  const commandKey = useCommandKey();
  const reload = () => setChanges((value) => value + 1);
  return <details>
    <summary>Prepare evidence revision</summary>
    {staged?.error && <p className="error" role="alert">{staged.error}</p>}
    {staged?.data && <>
      <AttachmentList files={staged.data} discard={async (id) => {
        await send('/handoffs/' + handoff.id + '/staged-files/' + id, undefined, 'DELETE');
        reload();
      }} />
      {staged.data.length < 5 && <UploadAttachment path={path + '/attachments'} refresh={reload} />}
      <ActionForm label="Submit evidence revision" resetOnSuccess action={async (data) => {
        const body = { expectedVersion: handoff.version, description: field(data, 'description'),
          attachmentIds: staged.data?.map((file) => file.id) ?? [] };
        await send(path, body, 'POST', commandKey(JSON.stringify(body)));
        refresh();
        reload();
      }}><label>Evidence summary<textarea name="description" maxLength={5000} required /></label></ActionForm>
    </>}
  </details>;
}

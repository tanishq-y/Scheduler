import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, errorMessage, send, writeRejected } from './api';
import { ActionForm } from './forms';
import { useRefreshableData } from './use-data';

export type Attachment = { id: string; filename: string; contentType: string; byteSize: number };

export function useCommandKey() {
  const current = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  return (fingerprint: string) => {
    if (current.current?.fingerprint !== fingerprint) {
      current.current = { fingerprint, key: crypto.randomUUID() };
    }
    return { 'Idempotency-Key': current.current.key };
  };
}

export function AttachmentList({ files, discard, disabled, downloadContext }: {
  files: Attachment[]; discard?: (id: string) => Promise<void>; disabled?: boolean; downloadContext?: string;
}) {
  if (!files.length) return <p className="muted">No attachments.</p>;
  return <ul className="board-list">
    {files.map((file) => <li key={file.id} className="attachment-row">
      <div className="attachment-info">
        <a className="attachment-name" href={'/api/v1/files/' + file.id} download
          aria-label={downloadContext && file.filename + ' · ' + downloadContext}>{file.filename}</a>
        <span className="muted"> {Math.ceil(file.byteSize / 1024)} KiB</span>
      </div>
      {discard && <ActionForm label="Remove file" accessibleLabel={'Remove ' + file.filename} emphasis="danger" disabled={disabled}
        describeConfirmation={() => 'Remove “' + file.filename + '” from the staged files? It will be excluded from the next submission.'}
        action={() => discard(file.id)} />}
    </li>)}
  </ul>;
}

export function UploadAttachment({ path, files, reload, limit, onPendingChange, disabled }: {
  path: string; files: Attachment[]; reload: () => Promise<Attachment[] | undefined>; limit?: number;
  onPendingChange?: (pending: boolean) => void; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const recoveryResult = useRef<HTMLParagraphElement>(null);
  const returnFocus = useRef<HTMLFormElement | null>(null);
  const [retry, setRetry] = useState(false);
  const [unknown, setUnknown] = useState<{ id?: string; filename: string; size: number; before: Set<string> }>();
  const identity = useRef<string | undefined>(undefined);
  const [filename, setFilename] = useState('');
  const [notice, setNotice] = useState('');
  const [formVersion, setFormVersion] = useState(0);
  const atLimit = limit !== undefined && files.length >= limit;

  function clearSelection() {
    identity.current = undefined;
    if (input.current) input.current.value = '';
    setFilename('');
    setRetry(false);
    setUnknown(undefined);
    onPendingChange?.(false);
  }

  useLayoutEffect(() => {
    if (unknown || !notice) return;
    const source = returnFocus.current;
    returnFocus.current = null;
    if (!source || (document.activeElement !== document.body && !source.contains(document.activeElement))) return;
    if (retry && !atLimit) input.current?.form?.querySelector<HTMLButtonElement>('button[type=submit]')?.focus();
    else recoveryResult.current?.focus();
  }, [atLimit, notice, retry, unknown]);
  return <>
    {unknown && <div className="error upload-recovery" role="alert">
      <strong>Upload unavailable</strong>
      <p>Your file selection is still here. Check the current attachment list before retrying to avoid uploading it twice.</p>
      <ActionForm label="Check uploaded files" action={async (_data, form) => {
        const restoreFocus = form.contains(document.activeElement);
        const current = await reload();
        if (!current) throw new Error('The attachment check was interrupted.');
        const found = current.some((file) => unknown.id ? file.id === unknown.id
          : !unknown.before.has(file.id) && file.filename === unknown.filename && file.byteSize === unknown.size);
        if (restoreFocus) returnFocus.current = form;
        if (found) clearSelection();
        else {
          setUnknown(undefined);
          setRetry(true);
        }
        setNotice(found ? 'A matching upload is already in the attachment list.'
          : limit !== undefined && current.length >= limit ? 'Attachment list refreshed. Remove an attachment before retrying.'
            : 'Attachment list refreshed. Retry only if your intended file is missing.');
        if (found) setFormVersion((value) => value + 1);
      }} />
    </div>}
    <p ref={recoveryResult} tabIndex={notice ? -1 : undefined} role="status" className={notice ? 'muted' : 'visually-hidden'}>{notice}</p>
    {atLimit && <p className="muted">{limit} attachments staged.</p>}
    <div hidden={atLimit && !unknown && !filename}><ActionForm key={formVersion} className="inline-form" label={retry ? 'Retry upload' : 'Upload file'}
      resetOnSuccess disabled={disabled} submitDisabled={!!unknown || atLimit || !filename} action={async (data) => {
        const selected = input.current?.files?.[0];
        if (!selected) return;
        const before = new Set(files.map((file) => file.id));
        const id = onPendingChange ? (identity.current ??= crypto.randomUUID()) : undefined;
        if (id) data.set('uploadId', id);
        setNotice('');
        try {
          const uploaded = await send<Attachment>(path, data);
          if (id && !(await reload().catch(() => undefined))?.some((file) => file.id === uploaded.id)) {
            throw new ApiError(503, 'UPLOAD_LIST_UNCONFIRMED', 'The upload receipt arrived, but the staged list could not be verified. Check uploaded files.');
          }
          clearSelection();
          if (!id) void reload().catch(() => {});
        } catch (failure) {
          setRetry(true);
          if (!writeRejected(failure) || (id && failure instanceof ApiError && failure.code === 'EVIDENCE_UPLOAD_IN_PROGRESS')) {
            const filename = (selected.name.replaceAll('\\', '/').split('/').pop() ?? '').trim();
            setUnknown({ id, filename, size: selected.size, before });
            throw new ApiError(503, 'UPLOAD_UNKNOWN', 'Upload unavailable. Your file selection is retained. ' + errorMessage(failure));
          }
          identity.current = undefined;
          throw failure;
        }
      }}>
      <label>PDF or PNG, up to 10 MiB<input ref={input} type="file" name="file" accept=".pdf,.png" required disabled={!!unknown}
        onChange={(event) => {
          const selected = event.target.files?.[0];
          identity.current = undefined;
          setFilename(selected?.name ?? '');
          setRetry(false);
          onPendingChange?.(!!selected);
        }} /></label>
      {onPendingChange && filename && !unknown && <button className="text-button" type="button" onClick={clearSelection}>Clear file selection</button>}
    </ActionForm></div>
  </>;
}

export function CardAttachments({ path, canWrite, revision }: { path: string; canWrite: boolean; revision: number }) {
  const attachments = path + '/attachments';
  const { result, reload } = useRefreshableData<Attachment[]>(attachments, revision, 'state', true);
  return <section>
    <h3>Card attachments</h3>
    {result?.error && <p className="error" role="alert">{result.error}</p>}
    {result?.data && <>
      <AttachmentList files={result.data} />
      {canWrite && <UploadAttachment path={attachments} files={result.data} reload={reload} />}
    </>}
  </section>;
}

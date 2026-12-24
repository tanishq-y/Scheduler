import { useRef, useState } from 'react';
import { ApiError, errorMessage, get, send, writeRejected } from './api';
import { ActionForm } from './forms';
import { useData } from './use-data';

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

export function AttachmentList({ files, discard }: { files: Attachment[]; discard?: (id: string) => Promise<void> }) {
  if (!files.length) return <p className="muted">No attachments.</p>;
  return <ul className="board-list">
    {files.map((file) => <li key={file.id}>
      <a className="attachment-name" href={'/api/v1/files/' + file.id} download>{file.filename}</a>
      <span className="muted"> {Math.ceil(file.byteSize / 1024)} KiB</span>
      {discard && <ActionForm className="inline-form" label={'Remove ' + file.filename}
        action={() => discard(file.id)} />}
    </li>)}
  </ul>;
}

export function UploadAttachment({ path, refresh }: { path: string; refresh: () => void }) {
  const [retry, setRetry] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [checked, setChecked] = useState(false);
  return <>
    {unknown && <div className="error upload-recovery" role="alert">
      <strong>Upload unavailable</strong>
      <p>Your file selection is still here. Check the current attachment list before retrying to avoid uploading it twice.</p>
      <ActionForm label="Check uploaded files" action={async () => {
        await get<Attachment[]>(path);
        refresh();
        setUnknown(false);
        setChecked(true);
        setRetry(true);
      }} />
    </div>}
    {checked && <p role="status" className="muted">Attachment list refreshed. Retry only if your intended file is missing.</p>}
    <ActionForm className="inline-form" label={retry ? 'Retry upload' : 'Upload file'} resetOnSuccess submitDisabled={unknown} action={async (data) => {
      try {
        await send<Attachment>(path, data);
        setRetry(false);
        setUnknown(false);
        setChecked(false);
        refresh();
      } catch (failure) {
        setRetry(true);
        setChecked(false);
        if (!writeRejected(failure)) {
          setUnknown(true);
          throw new ApiError(503, 'UPLOAD_UNKNOWN', 'Upload unavailable. Your file selection is retained. ' + errorMessage(failure));
        }
        throw failure;
      }
    }}>
      <label>PDF or PNG, up to 10 MiB<input type="file" name="file" accept=".pdf,.png" required /></label>
    </ActionForm>
  </>;
}

export function CardAttachments({ path, canWrite, revision }: { path: string; canWrite: boolean; revision: number }) {
  const [changes, setChanges] = useState(0);
  const attachments = path + '/attachments';
  const result = useData<Attachment[]>(attachments, revision + changes);
  return <section>
    <h3>Card attachments</h3>
    {result?.error && <p className="error" role="alert">{result.error}</p>}
    {result?.data && <AttachmentList files={result.data} />}
    {canWrite && <UploadAttachment path={attachments} refresh={() => setChanges((value) => value + 1)} />}
  </section>;
}

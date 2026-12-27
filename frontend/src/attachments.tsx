import { useRef, useState } from 'react';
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

export function UploadAttachment({ path, files, reload }: {
  path: string; files: Attachment[]; reload: () => Promise<Attachment[] | undefined>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [retry, setRetry] = useState(false);
  const [unknown, setUnknown] = useState<{ filename: string; size: number; before: Set<string> }>();
  const [notice, setNotice] = useState('');
  const [formVersion, setFormVersion] = useState(0);
  return <>
    {unknown && <div className="error upload-recovery" role="alert">
      <strong>Upload unavailable</strong>
      <p>Your file selection is still here. Check the current attachment list before retrying to avoid uploading it twice.</p>
      <ActionForm label="Check uploaded files" action={async () => {
        const current = await reload();
        if (!current) throw new Error('The attachment check was interrupted.');
        const found = current.some((file) => !unknown.before.has(file.id)
          && file.filename === unknown.filename && file.byteSize === unknown.size);
        setUnknown(undefined);
        setRetry(!found);
        setNotice(found ? 'A matching upload is already in the attachment list.'
          : 'Attachment list refreshed. Retry only if your intended file is missing.');
        if (found) setFormVersion((value) => value + 1);
      }} />
    </div>}
    {notice && <p role="status" className="muted">{notice}</p>}
    <ActionForm key={formVersion} className="inline-form" label={retry ? 'Retry upload' : 'Upload file'}
      resetOnSuccess submitDisabled={!!unknown} action={async (data) => {
        const selected = input.current?.files?.[0];
        if (!selected) return;
        const before = new Set(files.map((file) => file.id));
        setNotice('');
        try {
          await send<Attachment>(path, data);
          setRetry(false);
          void reload().catch(() => {});
        } catch (failure) {
          setRetry(true);
          if (!writeRejected(failure)) {
            const filename = (selected.name.replaceAll('\\', '/').split('/').pop() ?? '').trim();
            setUnknown({ filename, size: selected.size, before });
            throw new ApiError(503, 'UPLOAD_UNKNOWN', 'Upload unavailable. Your file selection is retained. ' + errorMessage(failure));
          }
          throw failure;
        }
      }}>
      <label>PDF or PNG, up to 10 MiB<input ref={input} type="file" name="file" accept=".pdf,.png" required disabled={!!unknown} /></label>
    </ActionForm>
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

import { useState } from 'react';
import { ApiError, send } from './api';
import { AttachmentList, useCommandKey, type Attachment } from './attachments';
import type { Snapshot } from './board-data';
import { ActionForm, field } from './forms';
import { deadlineText, type Draft, type RouteAlias } from './handoff-data';
import { DeadlineFields, localDeadline, readDeadline } from './handoff-deadline';
import { useLiveVersion } from './live-updates';
import { useData } from './use-data';
import { confirmDiscardEdits, EditConflict, useEditableRecord, useVersionedEdit } from './versioned-edit';

export function HandoffDrafts({ boardId, onPublished }: { boardId: string; onPublished: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [version, setVersion] = useState(0);
  const live = useLiveVersion();
  const path = '/boards/' + boardId;
  const draftPath = '/handoff-drafts/' + selected;
  const routes = useData<RouteAlias[]>(open ? path + '/handoff-routes' : null, version);
  const drafts = useData<Draft[]>(open ? path + '/handoff-drafts' : null, version);
  const draft = useEditableRecord<Draft>(open && selected ? draftPath : null, version + live);
  const refresh = () => setVersion((value) => value + 1);

  return <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary onClick={(event) => {
      if (open && !confirmDiscardEdits(draftPath)) event.preventDefault();
    }}>Draft a handoff</summary>
    {open && <>
      {routes?.error && <p role="alert" className="error">{routes.error}</p>}
      {drafts?.error && <p role="alert" className="error">{drafts.error}</p>}
      {drafts?.data && drafts.data.length > 0 && <ul className="board-list">
        {drafts.data.map((entry) => <li key={entry.id}>
          <button className="nav-button" type="button" onClick={() => {
            if (entry.id !== selected && confirmDiscardEdits(draftPath)) setSelected(entry.id);
          }}>Preview {entry.title}</button>
        </li>)}
      </ul>}
      {routes?.data?.length === 0 && <p className="muted">A workspace admin can enable a route from this board.</p>}
      {!!routes?.data?.length && <ActionForm className="handoff-form" label="Save handoff draft" resetOnSuccess
        confirmSubmit={() => confirmDiscardEdits(draftPath)} action={async (data) => {
        const saved = await send<Draft>(path + '/handoff-drafts', {
          routeId: field(data, 'routeId'), title: field(data, 'title'), brief: field(data, 'brief'), ...readDeadline(data),
        });
        setSelected(saved.id);
        refresh();
      }}>
        <label>Handoff route<select name="routeId" required defaultValue="">
          <option value="" disabled>Choose a route</option>
          {routes.data.map((route) => <option key={route.id} value={route.id}>{route.alias}</option>)}
        </select></label>
        <label>Handoff title<input name="title" maxLength={160} required /></label>
        <label>Shared brief<textarea name="brief" maxLength={10000} required /></label>
        <DeadlineFields />
      </ActionForm>}
      {draft.error && <p role="alert" className="error">{draft.error}</p>}
      {selected && <button type="button" className="text-button" onClick={refresh}>Reload draft</button>}
      {draft.data && <Preview key={draft.data.id} boardId={boardId} draft={draft.data} version={version}
        refresh={refresh} acceptSaved={draft.acceptSaved} onPublished={(id) => {
        setSelected('');
        refresh();
        onPublished(id);
      }} />}
    </>}
  </details>;
}

function draftFields(draft: Draft) {
  return { title: draft.title, brief: draft.brief, deadline: localDeadline(draft.deadline), reason: draft.reason };
}

function Preview({ boardId, draft, version, refresh, acceptSaved, onPublished }: {
  boardId: string; draft: Draft; version: number; refresh: () => void;
  acceptSaved: (draft: Draft) => void; onPublished: (id: string) => void;
}) {
  const [sourceCard, setSourceCard] = useState('');
  const publishKey = useCommandKey();
  const draftPath = '/handoff-drafts/' + draft.id;
  const edit = useVersionedEdit(draftPath, draft, draftFields);
  const { values, change } = edit;
  const path = draftPath + '/attachments';
  const files = useData<Attachment[]>(path, version);
  const board = useData<Snapshot>('/boards/' + boardId + '/kanban', version);
  const sourceFiles = useData<Attachment[]>(sourceCard ? '/cards/' + sourceCard + '/attachments' : null, version);
  const cards = board?.data?.cards ?? [];
  const todo = cards.filter((card) => board?.data?.columns.some((column) => column.id === card.columnId && column.category === 'TODO'));

  return <section className="panel">
    <h3>Shared preview</h3>
    <p>Via {draft.routeAlias}</p>
    <h4>{draft.title}</h4>
    <p className="shared-brief">{draft.brief}</p>
    <p>Proposed deadline {deadlineText(draft.deadline, draft.timeZone)}</p>
    {draft.reason && <p className="shared-brief">{draft.reason}</p>}
    <h4>Shared attachments</h4>
    {files?.error && <p className="error" role="alert">{files.error}</p>}
    {board?.error && <p className="error" role="alert">{board.error}</p>}
    {files?.data && <AttachmentList files={files.data} discard={async (id) => {
      await send('/handoffs/' + draft.id + '/staged-files/' + id, undefined, 'DELETE');
      refresh();
    }} />}
    {cards.length > 0 && (files?.data?.length ?? 0) < 5 && <details>
      <summary>Copy a private card attachment into the brief</summary>
      <label>Source card<select value={sourceCard} onChange={(event) => setSourceCard(event.target.value)}>
        <option value="">Choose a card</option>
        {cards.map((card) => <option key={card.id} value={card.id}>{card.title}</option>)}
      </select></label>
      {sourceFiles?.error && <p className="error" role="alert">{sourceFiles.error}</p>}
      {sourceFiles?.data?.length === 0 && <p className="muted">This card has no attachments.</p>}
      {!!sourceFiles?.data?.length && <ActionForm key={sourceCard} label="Copy selected file" action={async (data) => {
        await send(path, { fileId: field(data, 'fileId') });
        refresh();
      }}><label>File<select name="fileId" required>
        {sourceFiles.data.map((file) => <option key={file.id} value={file.id}>{file.filename}</option>)}
      </select></label></ActionForm>}
    </details>}
    {edit.dirty && <p className="muted">Save or discard your edits before publishing.</p>}
    {files?.data && <ActionForm label="Publish handoff" submitDisabled={edit.dirty} action={async (data) => {
      const input = { expectedVersion: draft.version, cardId: field(data, 'cardId') || null,
        attachmentIds: files.data?.map((file) => file.id) ?? [] };
      const result = await send<{ id: string }>('/handoffs/' + draft.id + '/publish',
        input, 'POST', publishKey(JSON.stringify(input)));
      onPublished(result.id);
    }}>
      {todo.length > 0 && <label>Require this handoff before moving a local card<select name="cardId" defaultValue="">
        <option value="">No card requirement</option>
        {todo.map((card) => <option key={card.id} value={card.id}>{card.title}</option>)}
      </select></label>}
    </ActionForm>}
    <details className="handoff-setting">
      <summary>Edit draft</summary>
      <ActionForm label="Update preview" className="handoff-form" submitDisabled={edit.conflict} action={async (data) => {
        try {
          const saved = await send<Draft>(draftPath, {
            title: values.title, brief: values.brief, ...readDeadline(data, edit.base), expectedVersion: edit.base.version,
          }, 'PATCH');
          acceptSaved(saved);
          edit.discard();
          refresh();
          return 'Draft saved.';
        } catch (error) {
          if (error instanceof ApiError && error.code === 'STALE_VERSION') refresh();
          throw error;
        }
      }}>
        <label>Handoff title<input name="title" maxLength={160} required value={values.title}
          onChange={(event) => change('title', event.target.value)} /></label>
        <label>Shared brief<textarea name="brief" maxLength={10000} required value={values.brief}
          onChange={(event) => change('brief', event.target.value)} /></label>
        <DeadlineFields edit={edit} />
        {edit.conflict && <EditConflict reapply={edit.reapply} rows={edit.differences({
          title: 'Handoff title', brief: 'Shared brief', deadline: 'Deadline (local time)', reason: 'Reason',
        })} />}
        {edit.dirty && <button type="button" className="text-button" onClick={edit.discard}>Discard edits</button>}
      </ActionForm>
    </details>
  </section>;
}

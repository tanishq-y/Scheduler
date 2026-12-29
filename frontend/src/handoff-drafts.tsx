import { useEffect, useState } from 'react';
import { ApiError, send } from './api';
import { AttachmentList, useCommandKey, type Attachment } from './attachments';
import type { Snapshot } from './board-data';
import { ActionForm, field } from './forms';
import { deadlineText, type Draft, type RouteAlias } from './handoff-data';
import { DeadlineFields, localDeadline, readDeadline } from './handoff-deadline';
import { useLiveVersion } from './live-updates';
import { useData } from './use-data';
import { confirmDiscardEdits, EditConflict, useEditableRecord, useNavigationGuard, useRetainedInput, useVersionedEdit } from './versioned-edit';

const emptyComposer = { routeId: '', title: '', brief: '', deadline: '', reason: '' };

export function HandoffDrafts({ boardId, onPublished }: { boardId: string; onPublished: (id: string) => void }) {
  const path = '/boards/' + boardId;
  const composerKey = path + '/handoff-drafts/new';
  const [composer, setComposer, resetComposer] = useRetainedInput(composerKey, emptyComposer);
  const [selected, setSelected] = useRetainedInput(path + '/handoff-drafts/selected', '');
  const dirty = Object.values(composer).some(Boolean);
  const [open, setOpen] = useState(dirty || !!selected);
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState(0);
  const live = useLiveVersion();
  const draftPath = '/handoff-drafts/' + selected;
  const routes = useData<RouteAlias[]>(open ? path + '/handoff-routes' : null, version, 'state', true);
  const drafts = useData<Draft[]>(open ? path + '/handoff-drafts' : null, version);
  const draft = useEditableRecord<Draft>(open && selected ? draftPath : null, version + live);
  const refresh = () => setVersion((value) => value + 1);
  const change = (key: keyof typeof emptyComposer, value: string) => setComposer((current) => ({ ...current, [key]: value }));
  const routeAvailable = routes?.data?.some((route) => route.id === composer.routeId);
  useNavigationGuard(composerKey, dirty ? composer : undefined, resetComposer);

  return <details className="panel" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary onClick={(event) => {
      if (open && (creating || !confirmDiscardEdits([composerKey, draftPath]))) event.preventDefault();
    }}>Draft a handoff</summary>
    {open && <>
      {routes?.error && <p role="alert" className="error">{routes.error}</p>}
      {routes?.error && <button className="text-button" type="button" onClick={refresh}>Reload routes</button>}
      {drafts?.error && <p role="alert" className="error">{drafts.error}</p>}
      {drafts?.data && drafts.data.length > 0 && <ul className="board-list">
        {drafts.data.map((entry) => <li key={entry.id}>
          <button className="nav-button" type="button" onClick={() => {
            if (entry.id !== selected && confirmDiscardEdits(draftPath)) setSelected(entry.id);
          }}>Preview {entry.title}</button>
        </li>)}
      </ul>}
      {routes?.data?.length === 0 && <p className="muted">A workspace admin can enable a route from this board.</p>}
      {(!!routes?.data?.length || dirty) && <ActionForm className="handoff-form" label="Save handoff draft"
        submitDisabled={!!routes?.error || !routeAvailable}
        confirmSubmit={() => confirmDiscardEdits(draftPath)} action={async (data) => {
        setCreating(true);
        try {
          const saved = await send<Draft>(path + '/handoff-drafts', {
            routeId: composer.routeId, title: composer.title, brief: composer.brief, ...readDeadline(data),
          });
          setSelected(saved.id);
          resetComposer();
          refresh();
        } finally {
          setCreating(false);
        }
      }}>
        <label>Handoff route<select name="routeId" required value={composer.routeId}
          onChange={(event) => change('routeId', event.target.value)}>
          <option value="" disabled>Choose a route</option>
          {composer.routeId && !routeAvailable && <option value={composer.routeId} disabled>Selected route unavailable</option>}
          {routes?.data?.map((route) => <option key={route.id} value={route.id}>{route.alias}</option>)}
        </select></label>
        <label>Handoff title<input name="title" maxLength={160} required value={composer.title}
          onChange={(event) => change('title', event.target.value)} /></label>
        <label>Shared brief<textarea name="brief" maxLength={10000} required value={composer.brief}
          onChange={(event) => change('brief', event.target.value)} /></label>
        <DeadlineFields edit={{ values: composer, change }} />
      </ActionForm>}
      {draft.error && <p role="alert" className="error">{draft.error}</p>}
      {selected && <button type="button" className="text-button" onClick={refresh}>Reload draft</button>}
      {draft.data && <Preview key={draft.data.id} boardId={boardId} draft={draft.data} version={version} draftError={draft.error}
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

function Preview({ boardId, draft, version, draftError, refresh, acceptSaved, onPublished }: {
  boardId: string; draft: Draft; version: number; draftError?: string; refresh: () => void;
  acceptSaved: (draft: Draft) => void; onPublished: (id: string) => void;
}) {
  const [sourceCard, setSourceCard] = useState('');
  const publishKey = useCommandKey();
  const draftPath = '/handoff-drafts/' + draft.id;
  const edit = useVersionedEdit(draftPath, draft, draftFields, true);
  const [requirement, setRequirement] = useRetainedInput(draftPath + '/publication-card', '');
  const [reviewedRoute, setReviewedRoute] = useState<number>();
  const { values, change } = edit;
  const path = draftPath + '/attachments';
  const files = useData<Attachment[]>(path, version);
  const board = useData<Snapshot>('/boards/' + boardId + '/kanban', version, 'state', true);
  const sourceFiles = useData<Attachment[]>(sourceCard ? '/cards/' + sourceCard + '/attachments' : null, version);
  const cards = board?.data?.cards ?? [];
  const todo = cards.filter((card) => board?.data?.columns.some((column) => column.id === card.columnId && column.category === 'TODO'));
  const standalone = requirement === 'standalone';
  const cardAvailable = !!board?.data && !board.error && todo.some((card) => card.id === requirement);
  const routeReviewed = draft.routeReady && reviewedRoute === draft.routeVersion;
  useEffect(() => { if (!draft.routeReady) setReviewedRoute(undefined); }, [draft.routeReady]);

  return <section className="panel">
    <h3>Shared preview</h3>
    <p>Via {draft.routeAlias}</p>
    {!draft.routeReady && <p className="error" role="alert">This route is unavailable. Ask a workspace admin to repair it, then reload this draft.</p>}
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
      {!!sourceFiles?.data?.length && <ActionForm key={sourceCard} label="Copy selected file" emphasis="secondary" action={async (data) => {
        await send(path, { fileId: field(data, 'fileId') });
        refresh();
      }}><label>File<select name="fileId" required>
        {sourceFiles.data.map((file) => <option key={file.id} value={file.id}>{file.filename}</option>)}
      </select></label></ActionForm>}
    </details>}
    {edit.dirty && <p className="muted">Save or discard your edits before publishing.</p>}
    {files?.data && <ActionForm label="Publish handoff" submitDisabled={edit.dirty || !!draftError || !routeReviewed || (!standalone && !cardAvailable)} action={async () => {
      const input = { expectedVersion: draft.version, expectedRouteVersion: reviewedRoute, standalone,
        cardId: standalone ? null : requirement, attachmentIds: files.data?.map((file) => file.id) ?? [] };
      try {
        const result = await send<{ id: string }>('/handoffs/' + draft.id + '/publish',
          input, 'POST', publishKey(JSON.stringify(input)));
        setRequirement('');
        onPublished(result.id);
      } catch (error) {
        if (error instanceof ApiError && ['ROUTE_CHANGED', 'ROUTE_UNAVAILABLE', 'STALE_VERSION', 'BRIEF_FILES_CHANGED'].includes(error.code)) {
          setReviewedRoute(undefined);
          refresh();
        }
        throw error;
      }
    }}>
      <label>Require this handoff before moving a local card<select name="cardId" value={requirement}
        onChange={(event) => setRequirement(event.target.value)} required>
        <option value="" disabled>Choose a card or publish without a requirement</option>
        <option value="standalone">Publish without a card requirement</option>
        {requirement && !standalone && !todo.some((card) => card.id === requirement) &&
          <option value={requirement} disabled>Selected card unavailable</option>}
        {todo.map((card) => <option key={card.id} value={card.id}>{card.title}</option>)}
      </select></label>
      {requirement && !standalone && !cardAvailable && <p role="status">Your card selection is retained. Reload this draft and verify the card before publishing.</p>}
      {draft.routeReady && <label><input type="checkbox" checked={routeReviewed} disabled={!!draftError}
        onChange={(event) => setReviewedRoute(event.target.checked ? draft.routeVersion : undefined)} />
        I reviewed the route to {draft.routeAlias}</label>}
    </ActionForm>}
    <details className="handoff-setting">
      <summary>Edit draft</summary>
      <ActionForm label="Update preview" className="handoff-form" submitDisabled={edit.conflict || !edit.dirty}
        secondaryAction={edit.dirty && <button type="button" className="action-control action-secondary" onClick={edit.discard}>Discard edits</button>}
        action={async (data) => {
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
      </ActionForm>
    </details>
  </section>;
}

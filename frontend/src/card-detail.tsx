import { useEffect, useRef, useState } from 'react';
import { ApiError, send, writeRejected } from './api';
import { ActionForm, field } from './forms';
import { CardAttachments } from './attachments';
import { CardGates } from './card-gates';
import { BoardHistory, HistoryAuthor } from './board-history';
import { priorityText, type Activity, type Card, type Comment, type MoveCard, type Priority, type Snapshot } from './board-data';
import { confirmDiscardEdits, EditConflict, useEditableRecord, useVersionedEdit } from './versioned-edit';

export const priorities: Priority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

export function CardDetail({ id, snapshot, revision, onClose, onSave, refreshAfterSave, move, moving, openHandoff }: {
  id: string;
  snapshot: Snapshot;
  revision: number;
  onClose: () => void;
  onSave: () => Promise<void>;
  refreshAfterSave: () => Promise<void>;
  move: MoveCard;
  moving: boolean;
  openHandoff: (id: string, trigger: HTMLElement) => void;
}) {
  const path = '/cards/' + id;
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh((value) => value + 1);
  const { data: card, error, acceptSaved } = useEditableRecord<Card>(path, revision + refresh);
  const [history, setHistory] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);

  return <section className="panel card-detail" aria-label="Card detail">
    <div className="board-heading">
      <h2 ref={heading} tabIndex={-1}>{card?.title ?? snapshot.cards.find((entry) => entry.id === id)?.title ?? 'Card detail'}</h2>
      <button type="button" className="text-button" onClick={() => {
        if (confirmDiscardEdits(path)) onClose();
      }}>Close card</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {!card && !error && <p role="status">Loading card…</p>}
    {card && <>
      {snapshot.canWrite && !card.archived
        ? <>
          <CardEditor path={path} card={card} snapshot={snapshot} reload={reload}
            acceptSaved={acceptSaved} refreshAfterSave={refreshAfterSave} />
          <button type="button" className="text-button" onClick={reload}>Reload card</button>
          <KeyboardMove key={card.version} card={card} snapshot={snapshot} move={move} moving={moving} />
          <ActionForm className="inline-form" label="Archive card" confirmSubmit={() => confirmDiscardEdits(path)} action={async () => {
            await send(path + '/archive', { expectedVersion: card.version });
            onClose();
            await onSave();
          }} />
        </>
        : <div className="card-readonly">
          {card.archived && <p className="muted">Archived</p>}
          {card.description && <p>{card.description}</p>}
          <p>{priorityText(card.priority)} priority{card.dueDate ? ' · Due ' + card.dueDate : ''}</p>
          {card.assigneeId && <p>{snapshot.assignees.find((member) => member.id === card.assigneeId)?.email ?? 'Previous assignee'}</p>}
          <p>{snapshot.labels.filter((label) => card.labelIds.includes(label.id)).map((label) => label.name).join(', ')}</p>
        </div>}
      <section className="card-discussion">
        <CardAttachments path={path} canWrite={snapshot.canWrite && !card.archived} revision={revision} />
        <CardGates path={path} revision={revision} canManage={snapshot.canManage}
          canAttach={snapshot.canWrite && !card.archived && snapshot.columns.some((column) =>
            column.id === card.columnId && column.category === 'TODO')} openHandoff={openHandoff} />
        <CardComments path={path + '/comments'} canPost={snapshot.canWrite && !card.archived}
          version={revision + history} onChange={() => setHistory((value) => value + 1)} refreshAfterSave={refreshAfterSave} />
        <h3>Card activity</h3>
        <BoardHistory<Activity> path={path + '/activity'} version={revision + history} empty="No card activity yet." render={(entry) => <>
          <p>{entry.summary}</p><HistoryAuthor name={entry.actor} at={entry.createdAt} />
        </>} />
      </section>
    </>}
  </section>;
}

function cardFields(card: Card) {
  return { title: card.title, description: card.description, assigneeId: card.assigneeId ?? '',
    priority: card.priority, dueDate: card.dueDate ?? '', labelIds: card.labelIds };
}

function CardEditor({ path, card, snapshot, reload, acceptSaved, refreshAfterSave }: {
  path: string; card: Card; snapshot: Snapshot; reload: () => void;
  acceptSaved: (card: Card) => void; refreshAfterSave: () => Promise<void>;
}) {
  const edit = useVersionedEdit(path, card, cardFields);
  const { values, change } = edit;
  return <ActionForm label="Save card" submitDisabled={edit.conflict} action={async () => {
    try {
      const saved = await send<Card>(path, {
        ...values, assigneeId: values.assigneeId || null, dueDate: values.dueDate || null,
        expectedVersion: edit.base.version,
      }, 'PATCH');
      acceptSaved(saved);
      edit.discard();
      await refreshAfterSave();
      return 'Card saved.';
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') reload();
      throw error;
    }
  }}>
    <label>Title<input name="title" value={values.title} onChange={(event) => change('title', event.target.value)} maxLength={160} required /></label>
    <label>Description<textarea name="description" value={values.description} onChange={(event) => change('description', event.target.value)} maxLength={10000} /></label>
    <div className="card-fields">
      <label>Assignee<select name="assigneeId" value={values.assigneeId} onChange={(event) => change('assigneeId', event.target.value)}>
        <option value="">Unassigned</option>
        {values.assigneeId && !snapshot.assignees.some(({ id }) => id === values.assigneeId)
          && <option value={values.assigneeId}>Previous assignee</option>}
        {snapshot.assignees.map((member) => <option key={member.id} value={member.id}>{member.email}</option>)}
      </select></label>
      <label>Priority<select name="priority" value={values.priority} onChange={(event) => change('priority', event.target.value as Priority)}>
        {priorities.map((priority) => <option key={priority} value={priority}>{priorityText(priority)}</option>)}
      </select></label>
      <label>Due date<input name="dueDate" type="date" value={values.dueDate} onChange={(event) => change('dueDate', event.target.value)} /></label>
    </div>
    {snapshot.labels.length > 0 && <fieldset className="card-label-options">
      <legend>Labels</legend>
      {snapshot.labels.map((label) => <label key={label.id}>
        <input type="checkbox" name="labels" value={label.id} checked={values.labelIds.includes(label.id)}
          onChange={(event) => change('labelIds', event.target.checked
            ? [...values.labelIds, label.id] : values.labelIds.filter((id) => id !== label.id))} /> {label.name}
      </label>)}
    </fieldset>}
    {edit.conflict && <EditConflict reapply={edit.reapply} rows={edit.differences({
      title: 'Title', description: 'Description', assigneeId: 'Assignee', priority: 'Priority',
      dueDate: 'Due date', labelIds: 'Labels',
    }, (field, value) => {
      if (Array.isArray(value)) return value.map((id) => snapshot.labels.find((label) => label.id === id)?.name ?? 'Previous label').join(', ');
      if (field === 'assigneeId') return value ? snapshot.assignees.find((member) => member.id === value)?.email ?? 'Previous assignee' : 'Unassigned';
      return field === 'priority' ? priorityText(value as Priority) : value;
    })} />}
    {edit.dirty && <button type="button" className="text-button" onClick={edit.discard}>Discard edits</button>}
  </ActionForm>;
}

function CardComments({ path, canPost, version, onChange, refreshAfterSave }: {
  path: string; canPost: boolean; version: number; onChange: () => void; refreshAfterSave: () => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [recent, setRecent] = useState<Comment[]>([]);
  const [check, setCheck] = useState<'needed' | 'checking' | 'review'>();
  const needsCheck = check === 'needed' || check === 'checking';

  function didReload(loadedVersion: number, items?: Comment[]) {
    if (items) setRecent((current) => current.length
      ? current.filter((comment) => !items.some((item) => item.id === comment.id)) : current);
    if (check === 'checking' && loadedVersion === version) setCheck(items ? 'review' : 'needed');
  }

  async function post(data: FormData) {
    setCheck(undefined);
    let comment: Comment;
    try {
      comment = await send<Comment>(path, { body: field(data, 'body') });
    } catch (failure) {
      if (writeRejected(failure)) throw failure;
      setCheck('needed');
      return;
    }
    setDraft('');
    setRecent((current) => [comment, ...current]);
    onChange();
    await refreshAfterSave();
    return 'Comment posted.';
  }

  return <>
    <h3>Comments</h3>
    <BoardHistory<Comment> path={path} version={version} empty="No comments yet." recent={recent} onReload={didReload} render={(comment) => <>
      <HistoryAuthor name={comment.author} at={comment.createdAt} />
      <p className="comment-body">{comment.body}</p>
    </>} />
    {canPost && <>
      {needsCheck && <>
        <p role="status" className="muted">Checking whether this comment saved. Refresh the comments to see whether it appears.</p>
        <button type="button" className="text-button" disabled={check === 'checking'} onClick={() => {
          setCheck('checking');
          onChange();
        }}>Refresh comments</button>
      </>}
      {check === 'review' && <p role="status" className="muted">Comments refreshed. Check whether your message appears before posting it again.</p>}
      <ActionForm label={needsCheck ? 'Comment save unconfirmed' : check === 'review' ? 'Post as new comment' : 'Post comment'}
        disabled={needsCheck} action={post}>
        <label>Comment<textarea name="body" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={5000} required /></label>
      </ActionForm>
    </>}
  </>;
}

function KeyboardMove({ card, snapshot, move, moving }: { card: Card; snapshot: Snapshot; move: MoveCard; moving: boolean }) {
  const [destination, setDestination] = useState(card.columnId);
  return <ActionForm className="inline-form" label="Move card" disabled={moving} action={async (data) => {
    await move(card, destination, field(data, 'before') || null);
  }}>
    <label>Move to column<select value={destination} disabled={moving} onChange={(event) => setDestination(event.target.value)}>
      {snapshot.columns.map((column) => <option key={column.id} value={column.id}>{column.title}</option>)}
    </select></label>
    <label>Position<select key={destination} name="before" defaultValue="" disabled={moving}>
      <option value="">End of column</option>
      {snapshot.cards.filter((entry) => entry.columnId === destination && entry.id !== card.id).map((entry) =>
        <option key={entry.id} value={entry.id}>Before {entry.title}</option>)}
    </select></label>
  </ActionForm>;
}

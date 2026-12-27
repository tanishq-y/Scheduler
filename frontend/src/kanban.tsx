import { useEffect, useRef, useState, type DragEvent } from 'react';
import { accessLost, errorMessage, get, send, writeRejected } from './api';
import { categories, priorityText, type Activity, type Card, type Column, type Snapshot } from './board-data';
import { BoardHistory, HistoryAuthor } from './board-history';
import { CardDetail } from './card-detail';
import { ActionForm, field } from './forms';
import { useLiveVersion } from './live-updates';
import { confirmDiscardEdits } from './versioned-edit';
import { StatusBadge } from './status-badge';
import { useMediaQuery } from './responsive';

type BoardChoice = { id: string; title: string };
type MovePreview = {
  card: Card; columnId: string; beforeId: string | null; query: string;
  outcome: 'saving' | 'saved' | 'unknown';
};

function previewMove(snapshot: Snapshot, move: MovePreview) {
  const visible = snapshot.cards.find((card) => card.id === move.card.id);
  if (!visible || visible.version !== move.card.version) return snapshot;
  const cards = snapshot.cards.filter((card) => card.id !== visible.id);
  const index = move.beforeId ? cards.findIndex((card) => card.id === move.beforeId) : -1;
  cards.splice(index < 0 ? cards.length : index, 0, { ...visible, columnId: move.columnId });
  return { ...snapshot, cards };
}

export function Kanban({ boardId, boards, onDirectoryChange, openHandoff, handoffRevision }: {
  boardId: string;
  boards: BoardChoice[];
  onDirectoryChange: () => void;
  openHandoff: (id: string, trigger: HTMLElement) => void;
  handoffRevision: number;
}) {
  const path = '/boards/' + boardId;
  const live = useLiveVersion('board');
  const compact = useMediaQuery('(max-width: 48rem)');
  const [filters, setFilters] = useState('');
  const [loaded, setSnapshot] = useState<Snapshot>();
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const [movePreview, setMovePreview] = useState<MovePreview>();
  const [savedRefreshFailed, setSavedRefreshFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const dragged = useRef('');
  const pending = useRef<MovePreview | undefined>(undefined);
  const query = useRef('');
  const requestCount = useRef(0);
  query.current = path + '/kanban' + (filters ? '?' + filters : '');
  const moving = movePreview !== undefined;
  const snapshot = loaded && movePreview && movePreview.query === query.current && movePreview.outcome !== 'unknown'
    ? previewMove(loaded, movePreview) : loaded;

  function showMove(preview: MovePreview | undefined) {
    pending.current = preview;
    setMovePreview(preview);
  }

  async function load() {
    const request = ++requestCount.current;
    const move = pending.current;
    let result: Snapshot;
    try {
      result = await get<Snapshot>(query.current);
    } catch (failure) {
      if (request === requestCount.current) {
        if (accessLost(failure)) setSnapshot(undefined);
        throw failure;
      }
      return;
    }
    if (request === requestCount.current) {
      setSnapshot(result);
      setRevision((value) => value + 1);
      setSavedRefreshFailed(false);
      if (move && move.outcome !== 'saving' && move === pending.current) showMove(undefined);
    }
  }

  async function refreshAfterSave() {
    setError('');
    try {
      await load();
    } catch (failure) {
      setSavedRefreshFailed(true);
      if (accessLost(failure)) setError(errorMessage(failure));
    }
  }

  useEffect(() => {
    setError('');
    load().catch((failure: unknown) => setError(errorMessage(failure)));
    return () => { requestCount.current++; };
  }, [path, filters, live, handoffRevision]);

  function refreshBoard() {
    setError('');
    void load().catch((failure) => setError(errorMessage(failure)));
  }

  const savedNotice = savedRefreshFailed && <p role="status" className="muted">Saved. Couldn’t refresh the board.</p>;
  if (!snapshot) return <>
    {savedNotice}
    <p role={error ? 'alert' : 'status'}>{error || 'Loading board…'}</p>
    {error && <button type="button" className="text-button" onClick={refreshBoard}>Refresh board</button>}
  </>;

  async function move(card: Card, columnId: string, beforeId: string | null) {
    if (pending.current || !snapshot || beforeId === card.id) return;
    setError('');
    const preview: MovePreview = { card, columnId, beforeId, query: query.current, outcome: 'saving' };
    showMove(preview);
    try {
      await send('/cards/' + card.id + '/move', { columnId, beforeId, expectedVersion: card.version });
    } catch (failure) {
      if (writeRejected(failure)) {
        showMove(undefined);
        if (accessLost(failure)) {
          requestCount.current++;
          setSnapshot(undefined);
          setError(errorMessage(failure));
        }
        throw failure;
      }
      showMove({ ...preview, outcome: 'unknown' });
      await load().catch((error: unknown) => {
        if (accessLost(error)) setError(errorMessage(error));
      });
      return;
    }
    showMove({ ...preview, outcome: 'saved' });
    await refreshAfterSave();
  }

  function drop(event: DragEvent, column: Column, before: string | null) {
    event.preventDefault();
    event.stopPropagation();
    const card = snapshot?.cards.find((entry) => entry.id === dragged.current);
    dragged.current = '';
    if (card) void move(card, column.id, before).catch((failure: unknown) => setError(errorMessage(failure)));
  }

  function closeCard() {
    setSelected('');
    const trigger = document.getElementById('open-card-' + selected) ?? heading.current;
    trigger?.focus();
  }

  return <section className="panel kanban">
    <div className="board-heading">
      <h2 id="kanban-board-heading" ref={heading} tabIndex={-1}>{snapshot.board.title}</h2>
      <button type="button" className="text-button" onClick={refreshBoard}>Refresh board</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {movePreview?.outcome === 'saving' && <p role="status" className="muted">Saving card position…</p>}
    {movePreview?.outcome === 'unknown' && <p role="status" className="muted">
      Checking whether the move saved. Use Refresh board to check the current position.
    </p>}
    {savedNotice}
    <ActionForm label="Apply filters" className="inline-form board-filter" action={async (data) => {
      const params = new URLSearchParams();
      for (const key of ['q', 'assignee', 'status', 'label', 'dueBefore']) {
        const value = field(data, key).trim();
        if (value) params.set(key, value);
      }
      setFilters(params.toString());
    }}>
      <label>Search titles<input name="q" type="search" maxLength={160} /></label>
      <label>Assignee<select name="assignee"><option value="">Anyone</option>
        {snapshot.assignees.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}
      </select></label>
      <label>Status<select name="status"><option value="">Any status</option>
        {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Label<select name="label"><option value="">Any label</option>
        {snapshot.labels.map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
      </select></label>
      <label>Due by<input name="dueBefore" type="date" /></label>
      {filters && <button type="reset" className="text-button" onClick={() => setFilters('')}>Clear filters</button>}
    </ActionForm>
    <div className="kanban-columns">
      {snapshot.columns.map((column) => <section className="kanban-column" key={column.id} aria-labelledby={'column-' + column.id}
        onDragOver={snapshot.canWrite && !compact ? (event) => { if (dragged.current) event.preventDefault(); } : undefined}
        onDrop={snapshot.canWrite && !compact ? (event) => drop(event, column, null) : undefined}>
        <div className="column-heading">
          <h3 id={'column-' + column.id}>{column.title}</h3>
          <span className="column-count" aria-label={snapshot.cards.filter(card => card.columnId === column.id).length + ' visible cards'}>{snapshot.cards.filter(card => card.columnId === column.id).length}</span>
          {column.title !== categories[column.category] && <span className="muted">{categories[column.category]}</span>}
        </div>
        {snapshot.cards.filter((card) => card.columnId === column.id).map((card) => <article className="kanban-card" key={card.id}
          draggable={snapshot.canWrite && !moving && !compact}
          onDragStart={(event) => {
            dragged.current = card.id;
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', card.id);
          }}
          onDragEnd={() => { dragged.current = ''; }}
          onDrop={snapshot.canWrite && !compact ? (event) => drop(event, column, card.id) : undefined}>
          <button id={'open-card-' + card.id} type="button" className="nav-button" aria-expanded={selected === card.id}
            onClick={() => {
              if (card.id !== selected && confirmDiscardEdits('/cards/' + selected)) setSelected(card.id);
            }}>{card.title}</button>
          <div className="card-meta">
            <p className="muted">{priorityText(card.priority)}{card.dueDate ? ' · Due ' + card.dueDate : ''}</p>
            <CardHandoff summary={snapshot.gateSummaries?.[card.id]} canMove={snapshot.canWrite && column.category === 'TODO'}
              title={card.title} openHandoff={openHandoff} />
          </div>
          {card.assigneeId && <p className="muted">{snapshot.assignees.find((user) => user.id === card.assigneeId)?.email ?? 'Previous assignee'}</p>}
          {card.labelIds.length > 0 && <div className="card-tags">{snapshot.labels.filter((label) => card.labelIds.includes(label.id))
            .map((label) => <span key={label.id}>{label.name}</span>)}</div>}
        </article>)}
        {snapshot.canWrite && <ActionForm label="Add card" resetOnSuccess action={async (data) => {
          const card = await send<Card>(path + '/columns/' + column.id + '/cards', {
            title: field(data, 'title'), description: '', priority: 'NORMAL', labelIds: [],
          });
          setSelected(card.id);
          await load();
        }}><label>Card title<input name="title" maxLength={160} required /></label></ActionForm>}
        {snapshot.canManage && <ColumnSettings base={path} column={column} columns={snapshot.columns} refresh={load} />}
      </section>)}
    </div>
    {selected && <CardDetail key={selected} id={selected} snapshot={snapshot} revision={revision + handoffRevision}
      onClose={closeCard} onSave={load} refreshAfterSave={refreshAfterSave} move={move} moving={moving} openHandoff={openHandoff} />}
    {snapshot.canManage && <BoardSettings path={path} snapshot={snapshot} boards={boards}
      refresh={load} onDirectoryChange={onDirectoryChange} />}
    <button type="button" className="text-button" aria-expanded={history} onClick={() => setHistory(!history)}>Board activity</button>
    {history && <BoardHistory<Activity> path={path + '/activity'} version={revision} empty="No board activity yet." render={(entry) => <>
      <p>{entry.summary}</p><HistoryAuthor name={entry.actor} at={entry.createdAt} />
    </>} />}
  </section>;
}

function CardHandoff({ summary, canMove, title, openHandoff }: {
  summary?: NonNullable<Snapshot['gateSummaries']>[string]; canMove: boolean; title: string;
  openHandoff: (id: string, trigger: HTMLElement) => void;
}) {
  if (!summary) return null;
  const { blockingCount, reviewHandoffId } = summary;
  const pending = blockingCount + (blockingCount === 1 ? ' required handoff pending' : ' required handoffs pending');
  return <div className="card-handoff">
    {blockingCount > 0 ? <StatusBadge tone={reviewHandoffId ? 'waiting' : 'neutral'}>
      {reviewHandoffId ? 'Blocked · ' + pending : pending}
    </StatusBadge> : canMove && <StatusBadge tone="approved">Ready to move</StatusBadge>}
    {reviewHandoffId && <button className="text-button" type="button" aria-label={'Open handoff review for ' + title}
      onClick={(event) => openHandoff(reviewHandoffId, event.currentTarget)}>Open handoff review</button>}
  </div>;
}

function ColumnSettings({ base, column, columns, refresh }: {
  base: string;
  column: Column;
  columns: Column[];
  refresh: () => Promise<void>;
}) {
  const path = base + '/columns/' + column.id;
  const expectedVersion = column.version;
  return <details className="column-settings">
    <summary>Column settings</summary>
    <ActionForm key={expectedVersion} label="Rename column" action={async (data) => {
      await send(path, { title: field(data, 'title'), expectedVersion }, 'PATCH');
      await refresh();
    }}><label>Column name<input name="title" defaultValue={column.title} maxLength={120} required /></label></ActionForm>
    <ActionForm label="Reorder column" action={async (data) => {
      await send(path + '/reorder', { beforeId: field(data, 'before') || null, expectedVersion });
      await refresh();
    }}><OrderPicker input={columns.filter((item) => item.id !== column.id)} label="Place column before" /></ActionForm>
    <ActionForm label="Archive column" action={async () => {
      await send(path + '/archive', { expectedVersion });
      await refresh();
    }} />
  </details>;
}

function BoardSettings({ path, snapshot, boards, refresh, onDirectoryChange }: {
  path: string;
  snapshot: Snapshot;
  boards: BoardChoice[];
  refresh: () => Promise<void>;
  onDirectoryChange: () => void;
}) {
  const expectedVersion = snapshot.board.version;
  return <details className="board-settings">
    <summary>Board settings</summary>
    <ActionForm key={expectedVersion} className="inline-form" label="Rename board" action={async (data) => {
      await send(path, { title: field(data, 'title'), expectedVersion }, 'PATCH');
      onDirectoryChange();
      await refresh();
    }}><label>Board name<input name="title" defaultValue={snapshot.board.title} maxLength={120} required /></label></ActionForm>
    <ActionForm className="inline-form" label="Reorder board" action={async (data) => {
      await send(path + '/reorder', { beforeId: field(data, 'before') || null, expectedVersion });
      onDirectoryChange();
      await refresh();
    }}><OrderPicker input={boards.filter((board) => board.id !== snapshot.board.id)} label="Place board before" /></ActionForm>
    <ActionForm className="inline-form" label="Add column" resetOnSuccess action={async (data) => {
      await send(path + '/columns', { title: field(data, 'title'), category: field(data, 'category') });
      await refresh();
    }}>
      <label>Column name<input name="title" maxLength={120} required /></label>
      <label>Category<select name="category">{Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    </ActionForm>
    <ActionForm className="inline-form" label="Add label" resetOnSuccess action={async (data) => {
      await send(path + '/labels', { name: field(data, 'name') });
      await refresh();
    }}><label>Label name<input name="name" maxLength={50} required /></label></ActionForm>
    <ActionForm className="inline-form" label="Archive board" action={async () => {
      await send(path + '/archive', { expectedVersion });
      onDirectoryChange();
    }} />
  </details>;
}

function OrderPicker({ input, label }: { input: BoardChoice[]; label: string }) {
  return <label>{label}<select name="before">
    <option value="">End of list</option>
    {input.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
  </select></label>;
}

import { useEffect, useRef, useState, type DragEvent } from 'react';
import { accessLost, ApiError, errorMessage, get, send, writeRejected } from './api';
import { blockerText, categories, priorityText, type Activity, type Card, type Column, type Snapshot } from './board-data';
import { BoardHistory, HistoryAuthor } from './board-history';
import { CardDetail } from './card-detail';
import { ActionForm, field } from './forms';
import { useLiveVersion } from './live-updates';
import { confirmDiscardEdits, describeDiscardEdits, EditConflict, unsavedEdits, useVersionedEdit } from './versioned-edit';
import { StatusBadge } from './status-badge';
import { useMediaQuery } from './responsive';
import { useRefreshableData } from './use-data';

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

export function Kanban({ boardId, targetCard, boards, onDirectoryChange, openHandoff, handoffRevision }: {
  boardId: string;
  targetCard?: string;
  boards: BoardChoice[];
  onDirectoryChange: (message?: string) => void;
  openHandoff: (id: string, trigger: HTMLElement) => void;
  handoffRevision: number;
}) {
  const path = '/boards/' + boardId;
  const live = useLiveVersion('board');
  const compact = useMediaQuery('(max-width: 48rem)');
  const [filters, setFilters] = useState('');
  const [loaded, setSnapshot] = useState<{ data: Snapshot; query: string }>();
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [focusRequirements, setFocusRequirements] = useState(0);
  const [unavailableCard, setUnavailableCard] = useState('');
  const openedTarget = useRef<string | undefined>(undefined);
  const selectedPath = '/cards/' + selected;
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const [movePreview, setMovePreview] = useState<MovePreview>();
  const [savedRefreshFailed, setSavedRefreshFailed] = useState(false);
  const [maintenanceStatus, setMaintenanceStatus] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const dragged = useRef('');
  const pending = useRef<MovePreview | undefined>(undefined);
  const query = useRef('');
  const requestCount = useRef(0);
  query.current = path + '/kanban' + (filters ? '?' + filters : '');
  const moving = movePreview !== undefined;
  const snapshot = loaded && movePreview && movePreview.query === loaded.query && movePreview.query === query.current
    && movePreview.outcome !== 'unknown' ? previewMove(loaded.data, movePreview) : loaded?.data;
  const changingFilters = loaded !== undefined && loaded.query !== query.current;

  function showMove(preview: MovePreview | undefined) {
    pending.current = preview;
    setMovePreview(preview);
  }

  async function load() {
    const request = ++requestCount.current;
    const requestedQuery = query.current;
    const move = pending.current;
    let result: Snapshot;
    try {
      result = await get<Snapshot>(requestedQuery);
    } catch (failure) {
      if (request === requestCount.current && requestedQuery === query.current) {
        if (accessLost(failure)) setSnapshot(undefined);
        throw failure;
      }
      return;
    }
    if (request === requestCount.current && requestedQuery === query.current) {
      setSnapshot({ data: result, query: requestedQuery });
      setRevision((value) => value + 1);
      setSavedRefreshFailed(false);
      if (move && move.outcome !== 'saving' && move === pending.current) showMove(undefined);
    }
  }

  async function refreshAfterSave(message?: string) {
    setError('');
    if (message) setMaintenanceStatus(message);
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

  useEffect(() => {
    if (!targetCard) {
      openedTarget.current = undefined;
      setUnavailableCard('');
      return;
    }
    if (openedTarget.current === targetCard) return;
    if (filters) {
      setFilters('');
      return;
    }
    if (!loaded || loaded.query !== path + '/kanban') return;
    openedTarget.current = targetCard;
    setUnavailableCard('');
    if (loaded.data.cards.some((card) => card.id === targetCard)) {
      setFocusRequirements(0);
      setSelected(targetCard);
    } else {
      setSelected('');
      setUnavailableCard(targetCard);
      heading.current?.focus();
    }
  }, [targetCard, loaded, filters, path]);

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
    if (!card) return;
    const blockers = snapshot?.gateSummaries?.[card.id]?.blockingCount ?? 0;
    if (blockers && column.category !== 'TODO') {
      setError(card.title + '. ' + blockerText(blockers));
      return;
    }
    void move(card, column.id, before).catch((failure: unknown) => setError(errorMessage(failure)));
  }

  function closeCard() {
    setSelected('');
    const trigger = document.getElementById('open-card-' + selected) ?? heading.current;
    trigger?.focus();
  }

  function selectCard(id: string, requirements = false) {
    if (id !== selected && !confirmDiscardEdits(selectedPath)) return;
    setSelected(id);
    setFocusRequirements((current) => requirements ? current + 1 : 0);
  }

  return <section className="panel kanban">
    <div className="board-heading">
      <h2 id="kanban-board-heading" ref={heading} tabIndex={-1}>{snapshot.board.title}</h2>
      <button type="button" className="text-button" onClick={refreshBoard}>Refresh board</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {unavailableCard && <p role="status">The card from this notification is unavailable. You are viewing its board.</p>}
    {movePreview?.outcome === 'saving' && <p role="status" className="muted">Saving card position…</p>}
    {movePreview?.outcome === 'unknown' && <p role="status" className="muted">
      Checking whether the move saved. Use Refresh board to check the current position.
    </p>}
    {savedNotice}
    {maintenanceStatus && <p role="status">{maintenanceStatus}</p>}
    <BoardFilters key={targetCard ?? ''} snapshot={snapshot} filters={filters} apply={setFilters} />
    <BoardResults filtered={!!filters} count={snapshot.cards.length} changing={changingFilters} failed={!!error} />
    {selected && <CardDetail key={selected} id={selected} snapshot={snapshot} revision={revision + handoffRevision}
      focusRequirements={focusRequirements} onClose={closeCard}
      onUnavailable={selected === targetCard ? () => {
        setSelected('');
        setUnavailableCard(selected);
        heading.current?.focus();
      } : undefined} refreshAfterSave={refreshAfterSave}
      move={move} moving={moving} openHandoff={openHandoff} />}
    <div className="kanban-columns" aria-busy={changingFilters && !error}>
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
            onClick={() => selectCard(card.id)}>{card.title}</button>
          <div className="card-meta">
            <p className="muted">{priorityText(card.priority)}{card.dueDate && <> · Due <time dateTime={card.dueDate}>{card.dueDate}</time></>}</p>
            <CardHandoff summary={snapshot.gateSummaries?.[card.id]} canMove={snapshot.canWrite && column.category === 'TODO'}
              title={card.title} openHandoff={openHandoff} openRequirements={() => selectCard(card.id, true)} />
          </div>
          {card.assigneeId && <p className="muted">{snapshot.assignees.find((user) => user.id === card.assigneeId)?.email ?? 'Previous assignee'}</p>}
          {card.labelIds.length > 0 && <div className="card-tags">{snapshot.labels.filter((label) => card.labelIds.includes(label.id))
            .map((label) => <span key={label.id}>{label.name}</span>)}</div>}
        </article>)}
        {snapshot.canWrite && <ActionForm label="Add card" resetOnSuccess confirmSubmit={() => confirmDiscardEdits(selectedPath)}
          action={async (data) => {
            const confirmedDrafts = new Map(unsavedEdits(selectedPath));
            const card = await send<Card>(path + '/columns/' + column.id + '/cards', {
              title: field(data, 'title'), description: '', priority: 'NORMAL', labelIds: [],
            });
            if (!unsavedEdits(selectedPath).some(([key, draft]) => confirmedDrafts.get(key) !== draft)) {
              setSelected((current) => current === selected ? card.id : current);
              setFocusRequirements(0);
            }
            await refreshAfterSave();
            return 'Card added.';
          }}><label>Card title<input name="title" maxLength={160} required /></label></ActionForm>}
        {snapshot.canManage && <ColumnSettings base={path} boardTitle={snapshot.board.title} column={column} columns={snapshot.columns} refresh={refreshAfterSave} />}
      </section>)}
    </div>
    {snapshot.canManage && <BoardSettings path={path} snapshot={snapshot} boards={boards}
      refresh={refreshAfterSave} onDirectoryChange={onDirectoryChange} />}
    <button type="button" className="text-button" aria-expanded={history} onClick={() => setHistory(!history)}>Board activity</button>
    {history && <BoardHistory<Activity> path={path + '/activity'} version={revision} empty="No board activity yet." render={(entry) => <>
      <p>{entry.summary}</p><HistoryAuthor name={entry.actor} at={entry.createdAt} />
    </>} />}
  </section>;
}

function BoardFilters({ snapshot, filters, apply }: { snapshot: Snapshot; filters: string; apply: (filters: string) => void }) {
  const search = useRef<HTMLInputElement>(null);
  const [hasInput, setHasInput] = useState(false);
  return <form className="board-filter" aria-label="Board filters" onChange={(event) => {
    setHasInput([...new FormData(event.currentTarget).values()].some(Boolean));
  }} onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const params = new URLSearchParams();
    for (const [key, entry] of data) {
      const value = String(entry).trim();
      if (value) params.set(key, value);
    }
    apply(params.toString());
  }}>
    <label>Search titles<input ref={search} name="q" type="search" maxLength={160} /></label>
    <div className="board-filter-fields">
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
    </div>
    <div className="board-filter-actions">
      <button type="submit">Apply filters</button>
      {(hasInput || !!filters) && <button type="button" className="text-button" onClick={(event) => {
        event.currentTarget.form?.reset();
        setHasInput(false);
        apply('');
        search.current?.focus();
      }}>Clear filters</button>}
    </div>
  </form>;
}

function BoardResults({ filtered, count, changing, failed }: { filtered: boolean; count: number; changing: boolean; failed: boolean }) {
  let status = filtered ? (count === 0 ? 'No cards match your filters.' : count + (count === 1 ? ' matching card' : ' matching cards'))
    : count === 0 ? 'No cards on this board yet.' : '';
  if (changing) status = failed ? 'Showing the previous results. Use Refresh board to retry.' : 'Updating board results…';
  return <p role="status" className={status ? !changing && count === 0 ? 'empty-state' : 'muted board-results' : 'visually-hidden'}>{status}</p>;
}

function CardHandoff({ summary, canMove, title, openHandoff, openRequirements }: {
  summary?: NonNullable<Snapshot['gateSummaries']>[string]; canMove: boolean; title: string;
  openHandoff: (id: string, trigger: HTMLElement) => void;
  openRequirements: () => void;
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
    {!reviewHandoffId && blockingCount > 0 && <button className="text-button" type="button"
      aria-label={'View requirements for ' + title} onClick={openRequirements}>View requirements</button>}
  </div>;
}

function ColumnSettings({ base, boardTitle, column, columns, refresh }: {
  base: string;
  boardTitle: string;
  column: Column;
  columns: Column[];
  refresh: (message?: string) => Promise<void>;
}) {
  const path = base + '/columns/' + column.id;
  const expectedVersion = column.version;
  return <details className="column-settings">
    <summary>Column settings</summary>
    <Rename path={path} item={column} subject="column" refresh={refresh} />
    <ActionForm className="inline-form" label="Reorder column" emphasis="secondary" action={async (data) => {
      await send(path + '/reorder', { beforeId: field(data, 'before') || null, expectedVersion });
      await refresh();
      return 'Column reordered.';
    }}><OrderPicker input={columns.filter((item) => item.id !== column.id)} label="Place column before" /></ActionForm>
    <div className="settings-actions settings-consequential">
      <p className="muted">Move or archive all cards in this column before archiving it.</p>
      <ActionForm label="Archive column" emphasis="danger" describeConfirmation={() => describeDiscardEdits(
        'Archive “' + column.title + '” on “' + boardTitle + '”? The empty column will disappear from the board.', path)} action={async (data) => {
        await send(path + '/archive', { expectedVersion: Number(field(data, 'expectedVersion')) });
        await refresh('Column archived.');
      }}><input type="hidden" name="expectedVersion" value={expectedVersion} /></ActionForm>
    </div>
  </details>;
}

function BoardSettings({ path, snapshot, boards, refresh, onDirectoryChange }: {
  path: string;
  snapshot: Snapshot;
  boards: BoardChoice[];
  refresh: () => Promise<void>;
  onDirectoryChange: (message?: string) => void;
}) {
  const expectedVersion = snapshot.board.version;
  const [open, setOpen] = useState(false);
  const impact = useRefreshableData<{ openHandoffs: number; message: string | null }>(open ? path + '/archive-impact' : null, expectedVersion);
  return <details className="board-settings" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Board settings</summary>
    <Rename path={path} item={snapshot.board} subject="board" refresh={async () => {
      onDirectoryChange();
      await refresh();
    }} />
    <ActionForm className="inline-form" label="Reorder board" emphasis="secondary" action={async (data) => {
      await send(path + '/reorder', { beforeId: field(data, 'before') || null, expectedVersion });
      onDirectoryChange();
      await refresh();
      return 'Board reordered.';
    }}><OrderPicker input={boards.filter((board) => board.id !== snapshot.board.id)} label="Place board before" /></ActionForm>
    <ActionForm className="inline-form" label="Add column" emphasis="secondary" resetOnSuccess action={async (data) => {
      await send(path + '/columns', { title: field(data, 'title'), category: field(data, 'category') });
      await refresh();
      return 'Column added.';
    }}>
      <label>Column name<input name="title" maxLength={120} required /></label>
      <label>Category<select name="category">{Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    </ActionForm>
    <ActionForm className="inline-form" label="Add label" emphasis="secondary" resetOnSuccess action={async (data) => {
      await send(path + '/labels', { name: field(data, 'name') });
      await refresh();
      return 'Label added.';
    }}><label>Label name<input name="name" maxLength={50} required /></label></ActionForm>
    <div className="settings-actions settings-consequential">
      {impact.result?.data?.message && <p role="status">{impact.result.data.message}</p>}
      {impact.result?.error && <p role="alert" className="error">Couldn’t check open handoffs. {impact.result.error}</p>}
      {impact.result?.error && <button type="button" className="text-button" onClick={() => void impact.reload().catch(() => {})}>Check archive impact</button>}
      <ActionForm label="Archive board" emphasis="danger" submitDisabled={impact.loading || impact.result?.data?.openHandoffs !== 0}
        describeConfirmation={() => describeDiscardEdits(
        'Archive “' + snapshot.board.title + '”? It will disappear from the workspace’s active boards.')} action={async (data) => {
        try {
          await send(path + '/archive', { expectedVersion: Number(field(data, 'expectedVersion')) });
        } catch (error) {
          if (error instanceof ApiError && error.code === 'BOARD_HAS_OPEN_HANDOFFS') void impact.reload().catch(() => {});
          throw error;
        }
        onDirectoryChange('Board archived.');
      }}><input type="hidden" name="expectedVersion" value={expectedVersion} /></ActionForm>
    </div>
  </details>;
}

function Rename({ path, item, subject, refresh }: {
  path: string; item: { title: string; version: number }; subject: 'board' | 'column'; refresh: () => Promise<void>;
}) {
  const edit = useVersionedEdit(path, item, (saved) => ({ title: saved.title }));
  return <ActionForm className="inline-form" label={'Rename ' + subject} submitDisabled={edit.conflict || !edit.dirty} action={async () => {
    try {
      await send(path, { title: edit.values.title, expectedVersion: edit.base.version }, 'PATCH');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') await refresh().catch(() => {});
      throw error;
    }
    await refresh();
    edit.discard();
    return subject === 'board' ? 'Board renamed.' : 'Column renamed.';
  }}>
    <label>{subject === 'board' ? 'Board name' : 'Column name'}<input name="title" value={edit.values.title}
      onChange={(event) => edit.change('title', event.target.value)} maxLength={120} required /></label>
    {edit.conflict && <EditConflict rows={edit.differences({ title: 'Name' })} reapply={edit.reapply} />}
  </ActionForm>;
}

function OrderPicker({ input, label }: { input: BoardChoice[]; label: string }) {
  return <label>{label}<select name="before">
    <option value="">End of list</option>
    {input.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
  </select></label>;
}

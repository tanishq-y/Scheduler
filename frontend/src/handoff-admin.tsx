import { useState } from 'react';
import { send } from './api';
import { ActionForm, field } from './forms';
import { sideLabel, statusLabels, type BoardChoice, type Candidate, type Recovery, type Route } from './handoff-data';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';

export function HandoffRouteAdmin({ workspaceId, boards }: { workspaceId: string; boards: BoardChoice[] }) {
  const [version, setVersion] = useState(0);
  const [target, setTarget] = useState('');
  const path = '/workspaces/' + workspaceId + '/handoff-routes';
  const routes = useData<Route[]>(path, version, 'state', true);
  const candidates = useData<Candidate[]>(target ? path + '/candidates?boardId=' + target : null, version);
  const refresh = () => setVersion((value) => value + 1);

  return <section className="panel" aria-labelledby="settings-routes">
    <div className="board-heading">
      <h2 id="settings-routes">Routes</h2>
      <button type="button" className="text-button" onClick={refresh}>Refresh routes</button>
    </div>
      {routes?.error && <p className="error" role="alert">{routes.error}</p>}
      {!routes && <p role="status">Loading routes…</p>}
      {routes?.data?.length === 0 && <p className="empty-state">No handoff routes configured.</p>}
      {routes?.data?.map((route) =>
        <EditRoute key={route.id + '/' + route.version} route={route} path={path} boards={boards} refresh={refresh} />)}
      {boards.length < 2 ? <p className="muted">Create a second board to configure a route.</p> : <ActionForm label="Create handoff route"
        className="inline-form" submitDisabled={!target || !candidates?.data?.length || !!candidates.error} action={async (data) => {
          await send(path, { sourceBoardId: field(data, 'sourceBoardId'), targetBoardId: target,
            alias: field(data, 'alias'), coordinatorId: field(data, 'coordinatorId') });
          refresh();
          return 'Route created.';
        }}>
        <label>Source board<select name="sourceBoardId" defaultValue="" required>
          <option value="" disabled>Choose a source</option>
          {boards.map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
        </select></label>
        <label>Destination board<select value={target} onChange={(event) => setTarget(event.target.value)} required>
          <option value="" disabled>Choose a destination</option>
          {boards.map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
        </select></label>
        <label>Route alias<input name="alias" maxLength={120} required /></label>
        <CandidatePicker key={target} label="Receiving coordinator" candidates={candidates?.data ?? []} />
      </ActionForm>}
      {candidates?.data?.length === 0 && <p className="empty-state">No active coordinator on the selected destination board.</p>}
      {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
  </section>;
}

function EditRoute({ route, path, boards, refresh }: {
  route: Route; path: string; boards: BoardChoice[]; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(route.enabled);
  const [coordinator, setCoordinator] = useState(route.coordinatorId);
  const target = boards.find(({ id }) => id === route.targetBoardId);
  const source = boards.find(({ id }) => id === route.sourceBoardId);
  const candidates = useData<Candidate[]>(open && target ? path + '/candidates?boardId=' + target.id : null, route.version);
  const boardsActive = route.sourceActive && route.targetActive;
  const eligible = coordinator === route.coordinatorId && !!route.activeCoordinatorEmail
    || candidates?.data?.some(({ id }) => id === coordinator);

  return <details className="handoff-setting" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{route.alias}{' · '}
      {route.enabled && boardsActive && route.activeCoordinatorEmail && <StatusBadge tone="approved">Ready</StatusBadge>}
      {!route.enabled && <StatusBadge>Disabled</StatusBadge>}
      {!boardsActive && <StatusBadge tone="waiting">Board unavailable</StatusBadge>}
      {!route.activeCoordinatorEmail && <StatusBadge tone="waiting">No active coordinator</StatusBadge>}
    </summary>
    <p className="muted">{source?.title ?? 'Archived source'} → {target?.title ?? 'Archived destination'}</p>
    {route.activeCoordinatorEmail && <p className="muted">Coordinator {route.activeCoordinatorEmail}</p>}
    {!route.activeCoordinatorEmail && <p>Choose an active writer on the destination board to make this route ready.</p>}
    <ActionForm label="Save route" className="inline-form" submitDisabled={enabled && (!boardsActive || !eligible)} action={async (data) => {
      await send(path + '/' + route.id, {
        coordinatorId: field(data, 'coordinatorId'), alias: field(data, 'alias'),
        enabled: data.has('enabled'), expectedVersion: route.version,
      }, 'PATCH');
      refresh();
    }}>
      <label>Route alias<input name="alias" defaultValue={route.alias} maxLength={120} required /></label>
      <CandidatePicker label="Receiving coordinator" candidates={candidates?.data ?? []} current={route.coordinatorId}
        currentLabel={route.activeCoordinatorEmail ?? 'Unavailable coordinator'} onChange={setCoordinator} />
      <label className="checkbox-label"><input type="checkbox" name="enabled" checked={enabled}
        onChange={(event) => setEnabled(event.target.checked)} /> Enabled</label>
    </ActionForm>
    {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
  </details>;
}

export function HandoffRecovery({ boardId, onChange }: { boardId: string; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const path = '/boards/' + boardId + '/handoff-participants';
  const records = useData<Recovery[]>(open ? path : null, version, 'activity');
  const candidates = useData<Candidate[]>(open ? path + '/candidates' : null, version);

  return <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Reassign handoff participants</summary>
    {records?.error && <p className="error" role="alert">{records.error}</p>}
    {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
    {records?.data?.length === 0 && <p className="muted">No open handoffs to reassign.</p>}
    {records?.data?.map((record) => <div className="handoff-setting" key={record.id + '/' + record.version}>
      <p>{sideLabel(record.side)} · {record.email} · {statusLabels[record.status]}</p>
      <p className="muted handoff-reference">Handoff {record.id}</p>
      <ActionForm className="inline-form" label="Reassign participant" action={async (data) => {
        await send(path + '/' + record.id, { userId: field(data, 'coordinatorId'), expectedVersion: record.version }, 'PATCH');
        setVersion((value) => value + 1);
        onChange();
      }}>
        <CandidatePicker label="Replacement" candidates={(candidates?.data ?? []).filter((user) => user.id !== record.userId)} />
      </ActionForm>
    </div>)}
  </details>;
}

function CandidatePicker({ label, candidates, current, currentLabel, onChange }: {
  label: string; candidates: Candidate[]; current?: string; currentLabel?: string; onChange?: (id: string) => void;
}) {
  const [selected, setSelected] = useState(current ?? '');
  return <label>{label}<select name="coordinatorId" value={selected} onChange={(event) => {
    const id = event.target.value;
    setSelected(id);
    onChange?.(id);
  }} required>
    <option value="" disabled>Choose an active board writer</option>
    {current && !candidates.some(({ id }) => id === current) && <option value={current}>{currentLabel ?? 'Current coordinator'}</option>}
    {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.email}</option>)}
  </select></label>;
}

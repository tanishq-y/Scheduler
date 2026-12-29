import { useState } from 'react';
import { ApiError, send } from './api';
import { ActionForm, field } from './forms';
import { sideLabel, statusLabels, type BoardChoice, type Candidate, type Recovery, type Route } from './handoff-data';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';
import { EditConflict, useNavigationGuard, useVersionedEdit } from './versioned-edit';

export function HandoffRouteAdmin({ workspaceId, boards }: { workspaceId: string; boards: BoardChoice[] }) {
  const [version, setVersion] = useState(0);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [alias, setAlias] = useState('');
  const [coordinator, setCoordinator] = useState('');
  const path = '/workspaces/' + workspaceId + '/handoff-routes';
  useNavigationGuard('/settings' + path, alias || source || target || undefined);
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
        <EditRoute key={route.id} route={route} path={path} boards={boards} refresh={refresh} />)}
      {boards.length < 2 ? <p className="muted">Create a second board to configure a route.</p> : <ActionForm label="Create handoff route"
        className="inline-form" submitDisabled={!source || !target || !candidates?.data?.some(({ id }) => id === coordinator)
          || !!candidates.error} action={async () => {
          await send(path, { sourceBoardId: source, targetBoardId: target, alias, coordinatorId: coordinator });
          setSource('');
          setTarget('');
          setAlias('');
          setCoordinator('');
          refresh();
          return 'Route created.';
        }}>
        <label>Source board<select name="sourceBoardId" value={source} onChange={(event) => setSource(event.target.value)} required>
          <option value="" disabled>Choose a source</option>
          {boards.filter(({ id }) => id !== target).map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
        </select></label>
        <label>Destination board<select value={target} onChange={(event) => {
          setTarget(event.target.value);
          setCoordinator('');
        }} required>
          <option value="" disabled>Choose a destination</option>
          {boards.filter(({ id }) => id !== source).map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
        </select></label>
        <label>Route alias<input name="alias" value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={120} required /></label>
        <CandidatePicker label="Receiving coordinator" candidates={candidates?.data ?? []}
          value={coordinator} onChange={setCoordinator} />
        {target && !candidates && <p role="status">Loading receiving coordinators…</p>}
      </ActionForm>}
      {candidates?.data?.length === 0 && <p className="empty-state">No active coordinator on the selected destination board.</p>}
      {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
  </section>;
}

function EditRoute({ route, path, boards, refresh }: {
  route: Route; path: string; boards: BoardChoice[]; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const routePath = path + '/' + route.id;
  const edit = useVersionedEdit('/settings' + routePath, route, (saved) => ({
    alias: saved.alias, coordinator: saved.coordinatorId, enabled: String(saved.enabled),
  }));
  const { alias, coordinator } = edit.values;
  const enabled = edit.values.enabled === 'true';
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
    <ActionForm label="Save route" className="inline-form"
      submitDisabled={edit.conflict || !edit.dirty || (enabled && (!boardsActive || !eligible))} action={async () => {
        try {
          await send(routePath, { coordinatorId: coordinator, alias, enabled, expectedVersion: edit.base.version }, 'PATCH');
        } catch (error) {
          if (error instanceof ApiError && error.code === 'STALE_VERSION') refresh();
          throw error;
        }
        edit.discard();
        refresh();
        return 'Route saved.';
      }}>
      <label>Route alias<input name="alias" value={alias} onChange={(event) => edit.change('alias', event.target.value)}
        maxLength={120} required /></label>
      <CandidatePicker label="Receiving coordinator" candidates={candidates?.data ?? []} value={coordinator}
        currentLabel={route.activeCoordinatorEmail ?? 'Unavailable coordinator'} onChange={(id) => edit.change('coordinator', id)} />
      <label className="checkbox-label"><input type="checkbox" name="enabled" checked={enabled}
        onChange={(event) => edit.change('enabled', String(event.target.checked))} /> Enabled</label>
      {edit.conflict && <EditConflict rows={edit.differences({ alias: 'Alias', coordinator: 'Receiving coordinator', enabled: 'Enabled' },
        (field, value) => field === 'coordinator' ? candidates?.data?.find(({ id }) => id === value)?.email ?? 'Unavailable coordinator'
          : field === 'enabled' ? value === 'true' ? 'Enabled' : 'Disabled' : value)} reapply={edit.reapply} />}
    </ActionForm>
    {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
  </details>;
}

export function HandoffRecovery({ boardId, boardTitle, onChange }: { boardId: string; boardTitle: string; onChange: () => void }) {
  const [visited, setVisited] = useState(false);
  const [version, setVersion] = useState(0);
  const path = '/boards/' + boardId + '/handoff-participants';
  const records = useData<Recovery[]>(visited ? path : null, version, 'activity', true);
  const candidates = useData<Candidate[]>(visited ? path + '/candidates' : null, version, 'access');
  const refresh = () => { setVersion((value) => value + 1); onChange(); };

  return <details className="panel" onToggle={(event) => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>Reassign handoff participants on {boardTitle}</summary>
    <p className="muted">Transfer access to an existing handoff here. Set the receiving coordinator in workspace routes for future handoffs.</p>
    {visited && (!records || !candidates) && <p role="status">Loading handoffs and eligible replacements…</p>}
    {records?.error && <p className="error" role="alert">{records.error}</p>}
    {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
    {records?.data?.length === 0 && <p className="muted">No open handoffs to reassign.</p>}
    {records?.data?.map((record) => <RecoveryEditor key={record.id} path={path + '/' + record.id} record={record}
      boardTitle={boardTitle} candidates={candidates?.data} refresh={refresh} />)}
  </details>;
}

function RecoveryEditor({ path, record, boardTitle, candidates, refresh }: {
  path: string; record: Recovery; boardTitle: string; candidates?: Candidate[]; refresh: () => void;
}) {
  const edit = useVersionedEdit('/settings' + path, record, () => ({ replacement: '' }));
  const choices = candidates?.filter(({ id }) => id !== record.userId && id !== record.otherCandidateId);
  const selected = choices?.find(({ id }) => id === edit.values.replacement);
  const handoffName = record.sharedTitle ?? 'Handoff ending ' + record.id.slice(-8);
  return <div className="handoff-setting">
    <p><strong>{handoffName}</strong></p>
    <p>{sideLabel(record.side)} · {record.email} · {statusLabels[record.status]}</p>
    {choices?.length === 0 && <p className="muted">No eligible replacement on {boardTitle}. Add or reactivate a writer on this board.</p>}
    <ActionForm className="inline-form" label="Reassign participant" emphasis="danger" submitDisabled={edit.conflict || !selected}
      describeConfirmation={(data) => selected && selected.id === field(data, 'coordinatorId')
        ? 'Reassign the ' + sideLabel(record.side).toLowerCase() + ' of “' + handoffName + '” on “' + boardTitle + '” from '
          + record.email + ' to ' + selected.email + '? Shared handoff access will transfer to the replacement.' : undefined}
      action={async (data) => {
        try {
          await send(path, { userId: field(data, 'coordinatorId'), expectedVersion: edit.base.version }, 'PATCH');
        } catch (error) {
          if (error instanceof ApiError && error.code === 'STALE_VERSION') refresh();
          throw error;
        }
        edit.discard();
        refresh();
        return 'Participant reassigned.';
      }}>
      <CandidatePicker label={'Replacement for ' + record.email + ' on ' + handoffName} candidates={choices ?? []} value={edit.values.replacement}
        onChange={(id) => edit.change('replacement', id)} />
      {edit.conflict && <EditConflict rows={edit.differences({ replacement: 'Replacement' },
        (_, value) => choices?.find(({ id }) => id === value)?.email ?? 'Choose an eligible writer')} reapply={edit.reapply} />}
    </ActionForm>
  </div>;
}

function CandidatePicker({ label, candidates, value, currentLabel, onChange }: {
  label: string; candidates: Candidate[]; value: string; currentLabel?: string; onChange: (id: string) => void;
}) {
  return <label>{label}<select name="coordinatorId" value={value} onChange={(event) => onChange(event.target.value)} required>
    <option value="" disabled>Choose an active board writer</option>
    {value && !candidates.some(({ id }) => id === value) && <option value={value}>{currentLabel ?? 'Unavailable writer'}</option>}
    {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.email}</option>)}
  </select></label>;
}

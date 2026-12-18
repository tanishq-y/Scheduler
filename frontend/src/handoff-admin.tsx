import { useState } from 'react';
import { send } from './api';
import { ActionForm, field } from './forms';
import { sideLabel, statusLabels, type BoardChoice, type Candidate, type Recovery, type Route } from './handoff-data';
import { useData } from './use-data';

export function HandoffRouteAdmin({ workspaceId, boards }: { workspaceId: string; boards: BoardChoice[] }) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [target, setTarget] = useState('');
  const path = '/workspaces/' + workspaceId + '/handoff-routes';
  const routes = useData<Route[]>(open ? path : null, version);
  const candidates = useData<Candidate[]>(open && target ? path + '/candidates?boardId=' + target : null, version);
  const refresh = () => setVersion((value) => value + 1);

  return <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Manage handoff routes</summary>
    {open && <>
      {routes?.error && <p className="error" role="alert">{routes.error}</p>}
      {routes?.data?.map((route) =>
        <EditRoute key={route.id + '/' + route.version} route={route} path={path} boards={boards} refresh={refresh} />)}
      {boards.length < 2 ? <p className="muted">Create a second board to configure a route.</p> : <ActionForm label="Create handoff route"
        className="inline-form" action={async (data) => {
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
      {candidates?.error && <p className="error" role="alert">{candidates.error}</p>}
    </>}
  </details>;
}

function EditRoute({ route, path, boards, refresh }: {
  route: Route; path: string; boards: BoardChoice[]; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const target = boards.find(({ id }) => id === route.targetBoardId);
  const source = boards.find(({ id }) => id === route.sourceBoardId);
  const candidates = useData<Candidate[]>(open && target ? path + '/candidates?boardId=' + target.id : null, route.version);

  return <details className="handoff-setting" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{route.alias} · {route.enabled ? 'Enabled' : 'Disabled'}</summary>
    <p className="muted">{source?.title ?? 'Archived source'} → {target?.title ?? 'Archived destination'}</p>
    <ActionForm label="Save route" className="inline-form" action={async (data) => {
      await send(path + '/' + route.id, {
        coordinatorId: field(data, 'coordinatorId'), alias: field(data, 'alias'),
        enabled: data.has('enabled'), expectedVersion: route.version,
      }, 'PATCH');
      refresh();
    }}>
      <label>Route alias<input name="alias" defaultValue={route.alias} maxLength={120} required /></label>
      <CandidatePicker label="Receiving coordinator" candidates={candidates?.data ?? []} current={route.coordinatorId} />
      <label className="checkbox-label"><input type="checkbox" name="enabled" defaultChecked={route.enabled} /> Enabled</label>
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

function CandidatePicker({ label, candidates, current }: { label: string; candidates: Candidate[]; current?: string }) {
  const [selected, setSelected] = useState(current ?? '');
  return <label>{label}<select name="coordinatorId" value={selected} onChange={(event) => setSelected(event.target.value)} required>
    <option value="" disabled>Choose an active board writer</option>
    {current && !candidates.some(({ id }) => id === current) && <option value={current}>Current coordinator</option>}
    {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.email}</option>)}
  </select></label>;
}

import { useState } from 'react';
import { send } from './api';
import { ActionForm, field } from './forms';
import { statusLabels, type Status } from './handoff-data';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';
import { useNavigationGuard } from './versioned-edit';

type Gate = {
  id: string; disposition: 'REQUIRED' | 'WAIVED' | 'REPLACED'; blocking: boolean;
  cancellationReview: boolean; sharedHandoffId: string | null; sharedTitle?: string | null;
};
export type GateList = { blockingCount: number; gates: Gate[] };
type Candidate = { id: string; status: Status; title: string | null };

function gateState(gate: Gate) {
  if (gate.cancellationReview) return 'Cancelled handoff needs board admin review';
  if (gate.disposition === 'WAIVED') return 'Waived requirement';
  if (gate.disposition === 'REPLACED') return 'Replaced requirement';
  return gate.blocking ? 'Required handoff pending' : 'Required handoff accepted';
}

function candidateName(candidate: Candidate) {
  return candidate.title ?? 'Handoff ending ' + candidate.id.slice(-8);
}

export function CardGates({ path, cardTitle, revision, result, canAttach, canManage, refresh, openHandoff }: {
  path: string; cardTitle: string; revision: number; result?: { data?: GateList; error?: string };
  canAttach: boolean; canManage: boolean; refresh: () => void; openHandoff: (id: string, trigger: HTMLElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const base = path + '/handoff-gates';
  return <section>
    <h3 id="card-requirements" tabIndex={-1}>Handoff requirements</h3>
    {result?.error && <p className="error" role="alert">{result.error}</p>}
    {result?.data && <>
      <p><StatusBadge tone={result.data.blockingCount > 0 && result.data.gates.length ? 'waiting' : 'neutral'}>{result.data.blockingCount > 0
        ? result.data.blockingCount + (result.data.blockingCount === 1 ? ' required handoff pending.' : ' required handoffs pending.')
        : 'No outstanding handoff requirements.'}</StatusBadge></p>
      {result.data.gates.length > 0 && <ol className="history-list">
        {result.data.gates.map((gate, _, entries) => {
          const ending = gate.id.slice(-8);
          const reference = gate.sharedTitle ?? (entries.some((entry) => entry.id !== gate.id && entry.id.endsWith(ending))
            ? 'Requirement ' + gate.id : 'Requirement ending ' + ending);
          return <li className="handoff-setting" key={gate.id}>
            <p><strong>{reference}</strong></p>
            <p>{gateState(gate)}</p>
            {gate.sharedHandoffId && <button type="button" className="text-button"
              onClick={(event) => { if (gate.sharedHandoffId) openHandoff(gate.sharedHandoffId, event.currentTarget); }}>Open shared handoff</button>}
            {canManage && gate.cancellationReview && <GateForm base={base} cardTitle={cardTitle}
              gate={gate} reference={reference} active revision={revision} refresh={refresh} />}
          </li>;
        })}
      </ol>}
    </>}
    {canAttach && <details className="handoff-setting" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Require a published handoff</summary>
      <GateForm base={base} cardTitle={cardTitle} active={open} revision={revision} refresh={refresh} />
    </details>}
  </section>;
}

function GateForm({ base, cardTitle, gate, reference, active, revision, refresh }: {
  base: string; cardTitle: string; gate?: Gate; reference?: string; active: boolean; revision: number; refresh: () => void;
}) {
  const [resolution, setResolution] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const replace = resolution === 'replace';
  const choose = !gate || replace;
  const path = gate ? base + '/' + gate.id : base;
  useNavigationGuard(path, reason || selected || undefined);
  const candidates = useData<Candidate[]>(active && choose ? base + '/candidates' + (gate ? '?replacing=' + gate.id : '') : null,
    revision, 'state', true);
  const candidate = candidates?.data?.find(({ id }) => id === selected);
  const query = search.trim().toLowerCase();
  const matches = (candidates?.data ?? []).filter((item) =>
    (candidateName(item) + ' ' + statusLabels[item.status]).toLowerCase().includes(query));
  const label = gate ? (replace ? 'Replace requirement' : resolution === 'waive' ? 'Waive requirement' : 'Resolve requirement') : 'Add requirement';

  return <ActionForm label={label} submitDisabled={!!gate && !resolution || choose && (!candidate || !!candidates?.error)}
    describeConfirmation={gate ? () => {
      const effect = replace && candidate ? 'Replace “' + reference + '” with “' + candidateName(candidate) + '” on “' + cardTitle
        + '”? The replacement must clear before moving.' : 'Waive “' + reference + '” on “' + cardTitle + '”? Other requirements will still apply.';
      return effect + ' Anyone who can view this board can read your reason in its activity.';
    } : undefined}
    action={async (data) => {
      const handoffId = field(data, 'handoffId');
      if (gate) {
        await send(path + (replace ? '/replace' : '/waive'), replace ? { handoffId, reason } : { reason });
      } else {
        await send(path, { handoffId });
      }
      setReason('');
      setSelected('');
      setSearch('');
      setResolution('');
      refresh();
    }}>
    {gate && <label>Resolution<select value={resolution} required aria-label={'Resolution for ' + reference} onChange={(event) => {
      setSelected('');
      setSearch('');
      setResolution(event.target.value);
    }}><option value="" disabled>Choose a resolution</option><option value="waive">Waive</option><option value="replace">Replace</option></select></label>}
    {choose && <>
      {active && !candidates && <p role="status">Loading eligible handoffs…</p>}
      {candidates?.error && <p role="alert" className="error">{candidates.error}</p>}
      {candidates?.data?.length === 0 && <p className="muted">No open handoffs are eligible for this card.</p>}
      {!!candidates?.data?.length && <>
        <label>Search eligible handoffs<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label>{replace ? 'Replacement handoff' : 'Published handoff'}<select name="handoffId" required value={candidate ? selected : ''}
          onChange={(event) => setSelected(event.target.value)}>
          <option value="" disabled>Choose an eligible handoff</option>
          {candidate && !matches.includes(candidate) && <option value={candidate.id}>{candidateName(candidate)} · {statusLabels[candidate.status]}</option>}
          {matches.map((item) => <option key={item.id} value={item.id}>{candidateName(item)} · {statusLabels[item.status]}</option>)}
        </select></label>
        {matches.length === 0 && <p className="muted">No handoffs match your search.</p>}
      </>}
    </>}
    {gate && resolution && <label>Reason<textarea name="reason" value={reason} onChange={(event) => setReason(event.target.value)}
      required maxLength={1000} /><span className="muted">Visible to anyone who can view this board.</span></label>}
  </ActionForm>;
}

import { useState } from 'react';
import { send } from './api';
import { ActionForm, field } from './forms';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';

type Gate = {
  id: string; disposition: 'REQUIRED' | 'WAIVED' | 'REPLACED'; blocking: boolean;
  cancellationReview: boolean; sharedHandoffId: string | null;
};
type GateList = { blockingCount: number; gates: Gate[] };

export function CardGates({ path, revision, canAttach, canManage, openHandoff }: {
  path: string; revision: number; canAttach: boolean; canManage: boolean; openHandoff: (id: string, trigger: HTMLElement) => void;
}) {
  const [changes, setChanges] = useState(0);
  const base = path + '/handoff-gates';
  const result = useData<GateList>(base, revision + changes);
  const reload = () => setChanges((value) => value + 1);
  return <section>
    <h3>Handoff requirements</h3>
    {result?.error && <p className="error" role="alert">{result.error}</p>}
    {result?.data && <>
      <p><StatusBadge tone={result.data.blockingCount > 0 && result.data.gates.length ? 'waiting' : 'neutral'}>{result.data.blockingCount > 0
        ? result.data.blockingCount + (result.data.blockingCount === 1 ? ' required handoff pending.' : ' required handoffs pending.')
        : 'No outstanding handoff requirements.'}</StatusBadge></p>
      {result.data.gates.map((gate) => <article className="handoff-setting" key={gate.id}>
        <p>{gate.cancellationReview ? 'Cancelled handoff needs board admin review' :
          gate.disposition === 'WAIVED' ? 'Waived requirement' : gate.disposition === 'REPLACED' ? 'Replaced requirement' :
          gate.blocking ? 'Required handoff pending' : 'Required handoff accepted'}</p>
        {gate.sharedHandoffId && <button type="button" className="text-button"
          onClick={(event) => { if (gate.sharedHandoffId) openHandoff(gate.sharedHandoffId, event.currentTarget); }}>Open shared handoff</button>}
        {canManage && gate.cancellationReview && <GateResolution path={base + '/' + gate.id} refresh={reload} />}
      </article>)}
    </>}
    {canAttach && <details className="handoff-setting">
      <summary>Require a published handoff</summary>
      <ActionForm label="Add requirement" resetOnSuccess action={async (data) => {
        await send(base, { handoffId: field(data, 'handoffId').trim() });
        reload();
      }}><label>Handoff ID<input name="handoffId" required /></label></ActionForm>
    </details>}
  </section>;
}

function GateResolution({ path, refresh }: { path: string; refresh: () => void }) {
  const [replace, setReplace] = useState(false);
  return <ActionForm label={replace ? 'Replace requirement' : 'Waive requirement'} action={async (data) => {
    const reason = field(data, 'reason');
    await send(path + (replace ? '/replace' : '/waive'),
      replace ? { handoffId: field(data, 'handoffId').trim(), reason } : { reason });
    refresh();
  }}>
    <label>Resolution<select value={replace ? 'replace' : 'waive'} onChange={(event) => setReplace(event.target.value === 'replace')}>
      <option value="waive">Waive</option><option value="replace">Replace</option>
    </select></label>
    {replace && <label>Replacement handoff ID<input name="handoffId" required /></label>}
    <label>Reason<textarea name="reason" required maxLength={1000} /></label>
  </ActionForm>;
}

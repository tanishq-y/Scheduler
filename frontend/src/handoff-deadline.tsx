import { field } from './forms';
import { deadlineText, type Deadline } from './handoff-data';

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function localDeadline(deadline: string) {
  const instant = new Date(deadline);
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function readDeadline(data: FormData, saved?: Deadline): Deadline {
  const value = field(data, 'deadline');
  if (saved && value === localDeadline(saved.deadline)) {
    return { deadline: saved.deadline, timeZone: saved.timeZone, reason: field(data, 'reason') };
  }
  return {
    deadline: new Date(value).toISOString(),
    timeZone: localZone,
    reason: field(data, 'reason'),
  };
}

export function HandoffDates({ committed, pending, cancelled }: { committed: Deadline | null; pending: Deadline | null; cancelled?: boolean }) {
  return <dl className="handoff-date-pair">
    <div>
      <dt>Agreed deadline</dt>
      <dd>{committed ? <time dateTime={committed.deadline}>{deadlineText(committed.deadline, committed.timeZone)}</time>
        : cancelled ? 'Cancelled before a deadline was agreed' : 'Awaiting agreement'}</dd>
    </div>
    {pending && <div className="proposed-date">
      <dt>Pending deadline proposal</dt>
      <dd><time dateTime={pending.deadline}>{deadlineText(pending.deadline, pending.timeZone)}</time></dd>
    </div>}
  </dl>;
}

export function DeadlineFields({ saved, edit }: {
  saved?: Deadline;
  edit?: { values: { deadline: string; reason: string }; change: (field: 'deadline' | 'reason', value: string) => void };
}) {
  const local = saved ? localDeadline(saved.deadline) : undefined;
  return <>
    <label>Deadline in {localZone}<input type="datetime-local" name="deadline" required
      value={edit?.values.deadline} defaultValue={edit ? undefined : local}
      onChange={edit && ((event) => edit.change('deadline', event.target.value))} /></label>
    <label>Reason<textarea name="reason" maxLength={1000} value={edit?.values.reason}
      defaultValue={edit ? undefined : saved?.reason} onChange={edit && ((event) => edit.change('reason', event.target.value))} /></label>
  </>;
}

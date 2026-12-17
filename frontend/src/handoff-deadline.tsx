import { field } from './forms';
import type { Deadline } from './handoff-data';

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function localValue(deadline: string) {
  const instant = new Date(deadline);
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function readDeadline(data: FormData, saved?: Deadline): Deadline {
  const value = field(data, 'deadline');
  if (saved && value === localValue(saved.deadline)) {
    return { deadline: saved.deadline, timeZone: saved.timeZone, reason: field(data, 'reason') };
  }
  return {
    deadline: new Date(value).toISOString(),
    timeZone: localZone,
    reason: field(data, 'reason'),
  };
}

export function DeadlineFields({ saved }: { saved?: Deadline }) {
  const local = saved ? localValue(saved.deadline) : undefined;
  return <>
    <label>Deadline in {localZone}<input type="datetime-local" name="deadline" required defaultValue={local} /></label>
    <label>Reason<textarea name="reason" maxLength={1000} defaultValue={saved?.reason} /></label>
  </>;
}

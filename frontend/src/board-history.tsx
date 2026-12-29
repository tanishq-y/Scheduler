import { type ReactNode } from 'react';
import { accessLost, errorMessage } from './api';
import { type LiveScope } from './live-updates';
import { usePagedHistory, type HistoryItem } from './paged-history';

export function activityDays<T>(items: T[], timestamp: (item: T) => string) {
  const groups: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = new Date(timestamp(item)).toLocaleDateString(undefined, { dateStyle: 'long' });
    const group = groups.at(-1);
    if (group?.day === day) group.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

export function BoardHistory<T extends HistoryItem>({ path, version, empty, render, liveScope = 'state', recent = [], onReload }: {
  path: string;
  version: number;
  empty: string;
  render: (item: T) => ReactNode;
  liveScope?: LiveScope;
  recent?: T[];
  onReload?: (version: number, items?: T[]) => void;
}) {
  const { first, items: history, next, loading, error, cursorInvalid, loadOlder, refresh } =
    usePagedHistory<T>(path, version, liveScope, onReload);
  const items = accessLost(error) ? [] : [...recent.filter((item) => !history.some((saved) => saved.id === item.id)), ...history];

  return <>
    {error !== undefined && <p role="alert" className="error">{cursorInvalid
      ? 'The older history position is unavailable. Refresh history to start from the latest entries.' : errorMessage(error)}</p>}
    {!first && !error && items.length === 0 && <p role="status">Loading history…</p>}
    {first && items.length === 0 && !error && <p className="empty-state">{empty}</p>}
    {activityDays(items, (item) => 'createdAt' in item ? item.createdAt : item.updatedAt).map(({ day, items }) => <section key={day}>
      <h4 className="activity-day">{day}</h4>
      <ul className="history-list">{items.map((item) => <li key={item.id}>{render(item)}</li>)}</ul>
    </section>)}
    {error !== undefined && <button type="button" className="text-button" disabled={loading} onClick={refresh}>Refresh history</button>}
    {next && <button type="button" className="text-button" disabled={loading} onClick={loadOlder}>Load older entries</button>}
  </>;
}

export function HistoryAuthor({ name, at }: { name: string; at: string }) {
  return <p className="muted">{name} · <time dateTime={at}>{new Date(at).toLocaleString()}</time></p>;
}

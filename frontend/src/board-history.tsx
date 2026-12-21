import { type ReactNode } from 'react';
import { accessLost, errorMessage } from './api';
import { type LiveScope } from './live-updates';
import { usePagedHistory, type HistoryItem } from './paged-history';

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
    {items.length > 0 && <ul className="history-list">
      {items.map((item) => <li key={item.id}>{render(item)}</li>)}
    </ul>}
    {error !== undefined && <button type="button" className="text-button" disabled={loading} onClick={refresh}>Refresh history</button>}
    {next && <button type="button" className="text-button" disabled={loading} onClick={loadOlder}>Load older entries</button>}
  </>;
}

export function HistoryAuthor({ name, at }: { name: string; at: string }) {
  return <p className="muted">{name} · <time dateTime={at}>{new Date(at).toLocaleString()}</time></p>;
}

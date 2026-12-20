import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { accessLost, errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

type Cursor = { beforeAt: string; beforeId: string };
type Page<T> = { items: T[]; next: Cursor | null };

export function BoardHistory<T extends { id: string }>({ path, version, empty, render, liveScope, recent = [], onReload }: {
  path: string;
  version: number;
  empty: string;
  render: (item: T) => ReactNode;
  liveScope?: LiveScope;
  recent?: T[];
  onReload?: (version: number, items?: T[]) => void;
}) {
  const [page, setPage] = useState<Page<T>>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const live = useLiveVersion(liveScope);
  const reloaded = useEffectEvent((version: number, items?: T[]) => onReload?.(version, items));
  const history = page?.items ?? [];
  const items = accessLost(error) ? [] : [...recent.filter((item) => !history.some((saved) => saved.id === item.id)), ...history];

  useEffect(() => {
    let current = true;
    get<Page<T>>(path).then((result) => {
      if (current) {
        setPage(result);
        setError(undefined);
        reloaded(version, result.items);
      }
    }).catch((failure: unknown) => {
      if (current) {
        setPage(undefined);
        setError(failure);
        reloaded(version);
      }
    });
    return () => { current = false; };
  }, [path, version, live]);

  async function older() {
    if (!page?.next || loading) return;
    const params = new URLSearchParams(page.next);
    setLoading(true);
    setError(undefined);
    try {
      const result = await get<Page<T>>(path + '?' + params);
      setPage((current) => current === page ? { items: [...page.items, ...result.items], next: result.next } : current);
    } catch (failure) {
      setError(failure);
    } finally {
      setLoading(false);
    }
  }

  return <>
    {error !== undefined && <p role="alert" className="error">{errorMessage(error)}</p>}
    {!page && !error && items.length === 0 && <p role="status">Loading history…</p>}
    {page && items.length === 0 && !error && <p className="muted">{empty}</p>}
    {items.length > 0 && <ul className="history-list">
      {items.map((item) => <li key={item.id}>{render(item)}</li>)}
    </ul>}
    {page?.next && <button type="button" className="text-button" disabled={loading} onClick={older}>Load older entries</button>}
  </>;
}

export function HistoryAuthor({ name, at }: { name: string; at: string }) {
  return <p className="muted">{name} · <time dateTime={at}>{new Date(at).toLocaleString()}</time></p>;
}

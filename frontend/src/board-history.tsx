import { useEffect, useState, type ReactNode } from 'react';
import { errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

type Cursor = { beforeAt: string; beforeId: string };
type Page<T> = { items: T[]; next: Cursor | null };

export function BoardHistory<T extends { id: string }>({ path, version, empty, render, liveScope }: {
  path: string;
  version: number;
  empty: string;
  render: (item: T) => ReactNode;
  liveScope?: LiveScope;
}) {
  const [page, setPage] = useState<Page<T>>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const live = useLiveVersion(liveScope);

  useEffect(() => {
    let current = true;
    get<Page<T>>(path).then((result) => {
      if (current) {
        setPage(result);
        setError('');
      }
    }).catch((failure: unknown) => {
      if (current) {
        setPage(undefined);
        setError(errorMessage(failure));
      }
    });
    return () => { current = false; };
  }, [path, version, live]);

  async function older() {
    if (!page?.next || loading) return;
    const params = new URLSearchParams(page.next);
    setLoading(true);
    setError('');
    try {
      const result = await get<Page<T>>(path + '?' + params);
      setPage((current) => current === page ? { items: [...page.items, ...result.items], next: result.next } : current);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setLoading(false);
    }
  }

  return <>
    {error && <p role="alert" className="error">{error}</p>}
    {!page && !error && <p role="status">Loading history…</p>}
    {page?.items.length === 0 && <p className="muted">{empty}</p>}
    {page && page.items.length > 0 && <ul className="history-list">
      {page.items.map((item) => <li key={item.id}>{render(item)}</li>)}
    </ul>}
    {page?.next && <button type="button" className="text-button" disabled={loading} onClick={older}>Load older entries</button>}
  </>;
}

export function HistoryAuthor({ name, at }: { name: string; at: string }) {
  return <p className="muted">{name} · <time dateTime={at}>{new Date(at).toLocaleString()}</time></p>;
}

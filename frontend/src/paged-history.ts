import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { accessLost, ApiError, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

type Cursor = { beforeAt: string; beforeId: string };
export type HistoryItem = { id: string } & ({ createdAt: string } | { updatedAt: string });
export type HistoryPage<T> = { items: T[]; next: Cursor | null };

type Loaded<T, P> = { path: string; first: P; older: T[]; next: Cursor | null; version: number; live: number };
type Intent = { path: string; kind: 'older' | 'refresh' | 'restart' };

function position(item: HistoryItem): Cursor {
  return { beforeAt: 'updatedAt' in item ? item.updatedAt : item.createdAt, beforeId: item.id };
}

function compare(left: Cursor, right: Cursor) {
  const milliseconds = Date.parse(left.beforeAt) - Date.parse(right.beforeAt);
  if (milliseconds) return milliseconds;
  // A JavaScript date drops the fractional precision PostgreSQL uses for the cursor.
  const fraction = (timestamp: string) => (timestamp.match(/\.(\d+)/)?.[1] ?? '').padEnd(9, '0');
  const leftFraction = fraction(left.beforeAt);
  const rightFraction = fraction(right.beforeAt);
  if (leftFraction !== rightFraction) return leftFraction < rightFraction ? -1 : 1;
  return left.beforeId === right.beforeId ? 0 : left.beforeId < right.beforeId ? -1 : 1;
}

function merge<T extends { id: string }>(first: T[], older: T[]) {
  const items = new Map(first.map((item) => [item.id, item]));
  for (const item of older) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  return [...items.values()];
}

async function readOlder<T>(path: string, cursor: Cursor, signal: AbortSignal) {
  const page = await get<HistoryPage<T>>(path + (path.includes('?') ? '&' : '?') + new URLSearchParams(cursor), signal);
  if (page.next && compare(page.next, cursor) >= 0) {
    throw new ApiError(410, 'INVALID_CURSOR', 'The history cursor did not advance.');
  }
  return page;
}

export function usePagedHistory<T extends HistoryItem, P extends HistoryPage<T> = HistoryPage<T>>(
  path: string, version: number, scope: LiveScope, onReload?: (version: number, items?: T[]) => void,
) {
  const live = useLiveVersion(scope);
  const previous = useRef<Loaded<T, P> | undefined>(undefined);
  const intent = useRef<Intent | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ path: string; data?: Loaded<T, P>; error?: unknown; loading?: boolean }>();
  const reloaded = useEffectEvent((version: number, items?: T[]) => onReload?.(version, items));

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const saved = previous.current?.path === path ? previous.current : undefined;
    const request = intent.current?.path === path ? intent.current : undefined;
    const append = request?.kind === 'older';
    const appendOnly = append && saved?.version === version && saved.live === live;
    setResult({ path, data: saved, loading: true });

    async function load(): Promise<Loaded<T, P>> {
      if (appendOnly && saved.next) {
        const page = await readOlder<T>(path, saved.next, signal);
        return { ...saved, older: merge(saved.older, page.items), next: page.next };
      }
      const first = await get<P>(path, signal);
      const oldest = request?.kind !== 'restart' ? saved?.older.at(-1) : undefined;
      const boundary = oldest && position(oldest);
      const older: T[] = [];
      let next = first.next;
      // Re-read the opened range from the current head so shifted pages have no gaps,
      // and stale or newly unauthorized rows cannot be carried forward from the old view.
      while (next && boundary && compare(next, boundary) > 0) {
        const page = await readOlder<T>(path, next, signal);
        older.push(...page.items);
        next = page.next;
      }
      if (append && next) {
        const page = await readOlder<T>(path, next, signal);
        older.push(...page.items);
        next = page.next;
      }
      return { path, first, older, next, version, live };
    }

    void load().then((data) => {
      if (signal.aborted) return;
      if (intent.current === request) intent.current = undefined;
      previous.current = data;
      setResult({ path, data });
      if (!appendOnly) reloaded(version, merge(data.first.items, data.older));
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      if (intent.current === request) intent.current = undefined;
      if (accessLost(error)) previous.current = undefined;
      setResult({ path, data: previous.current?.path === path ? previous.current : undefined, error });
      if (!appendOnly) reloaded(version);
    });
    return () => controller.abort();
  }, [path, version, live, revision]);

  const current = result?.path === path ? result : undefined;
  const cursorInvalid = current?.error instanceof ApiError
    && (current.error.code === 'INVALID_CURSOR' || current.error.status === 410);
  function request(kind: Intent['kind']) {
    if (intent.current?.path === path || current?.loading) return;
    intent.current = { path, kind };
    setRevision((value) => value + 1);
  }
  return {
    first: current?.data?.first,
    items: current?.data ? merge(current.data.first.items, current.data.older) : [],
    next: !cursorInvalid && current?.data?.next,
    loading: current?.loading,
    error: current?.error,
    cursorInvalid,
    loadOlder: () => request('older'),
    refresh: () => request(cursorInvalid ? 'restart' : 'refresh'),
  };
}

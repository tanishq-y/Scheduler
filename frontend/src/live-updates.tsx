import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, type Session } from './api';

export type LiveScope = 'state' | 'activity' | 'board' | 'access';
type RefreshHint = 'board' | 'handoff' | 'message' | 'access';

const versions = {
  state: createContext(0),
  activity: createContext(0),
  board: createContext(0),
  access: createContext(0),
};

export function useLiveVersion(scope: LiveScope = 'state') {
  return useContext(versions[scope]);
}

export function LiveUpdates({ children, onExpired }: { children: ReactNode; onExpired: () => void }) {
  const [version, setVersion] = useState({ state: 0, activity: 0, board: 0, access: 0 });

  useEffect(() => {
    const seen = new Set<string>();
    const pending = new Set<RefreshHint>();
    let source: EventSource | undefined;
    let refreshTimer: number | undefined;
    let retryTimer: number | undefined;
    let checking = false;
    let disposed = false;

    function refresh(hint: RefreshHint) {
      pending.add(hint);
      if (refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        const access = pending.has('access');
        const board = access || pending.has('board');
        const state = board || pending.has('handoff');
        pending.clear();
        if (!disposed) setVersion((current) => ({
          state: current.state + Number(state),
          activity: current.activity + 1,
          board: current.board + Number(board),
          access: current.access + Number(access),
        }));
      }, 100);
    }

    function connect() {
      const connection = new EventSource('/api/v1/events');
      source = connection;
      connection.onopen = () => refresh('access');
      connection.addEventListener('refresh', (message: MessageEvent<string>) => {
        const id = message.lastEventId;
        if (id && seen.has(id)) return;
        if (id) {
          seen.add(id);
          const oldest = seen.values().next().value;
          if (seen.size > 256 && oldest) seen.delete(oldest);
        }
        const hint = message.data;
        refresh(hint === 'board' || hint === 'handoff' || hint === 'message' ? hint : 'access');
      });
      connection.onerror = async () => {
        if (disposed || checking) return;
        checking = true;
        try {
          await get<Session>('/session');
        } catch (error) {
          if (!disposed && error instanceof ApiError && error.status === 401) {
            connection.close();
            onExpired();
            return;
          }
        } finally {
          checking = false;
        }
        if (!disposed && connection === source && connection.readyState === EventSource.CLOSED) {
          retryTimer = window.setTimeout(connect, 2000);
        }
      };
    }

    connect();
    return () => {
      disposed = true;
      source?.close();
      window.clearTimeout(refreshTimer);
      window.clearTimeout(retryTimer);
    };
  }, [onExpired]);

  return <versions.state.Provider value={version.state}>
    <versions.activity.Provider value={version.activity}>
      <versions.board.Provider value={version.board}>
        <versions.access.Provider value={version.access}>{children}</versions.access.Provider>
      </versions.board.Provider>
    </versions.activity.Provider>
  </versions.state.Provider>;
}

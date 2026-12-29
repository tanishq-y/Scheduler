import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, type Session } from './api';

export type LiveScope = 'state' | 'activity' | 'board' | 'access';
type RefreshHint = 'board' | 'handoff' | 'message' | 'access';
type ConnectionStatus = 'Live' | 'Reconnecting' | 'Updates paused';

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
  const [status, setStatus] = useState<ConnectionStatus>(() => navigator.onLine ? 'Reconnecting' : 'Updates paused');
  const [refreshNotice, setRefreshNotice] = useState('');
  const manualRefresh = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    const seen = new Set<string>();
    const pending = new Set<RefreshHint>();
    let source: EventSource | undefined;
    let refreshTimer: number | undefined;
    let retryTimer: number | undefined;
    let openTimer: number | undefined;
    let verifyTimer: number | undefined;
    let verification: AbortController | undefined;
    let refreshNoticeTimer: number | undefined;
    let attempts = 0;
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

    function disconnect() {
      const connection = source;
      source = undefined;
      connection?.close();
      verification?.abort();
      verification = undefined;
      window.clearTimeout(retryTimer);
      window.clearTimeout(openTimer);
      window.clearTimeout(verifyTimer);
    }

    async function reconnect(connection: EventSource) {
      if (disposed || source !== connection) return;
      disconnect();
      if (!navigator.onLine) {
        setStatus('Updates paused');
        return;
      }
      attempts += 1;
      setStatus(attempts >= 3 ? 'Updates paused' : 'Reconnecting');
      const check = new AbortController();
      verification = check;
      verifyTimer = window.setTimeout(() => check.abort(), 5000);
      try {
        await get<Session>('/session', check.signal);
      } catch (error) {
        if (verification === check && !disposed && error instanceof ApiError && error.status === 401) {
          disconnect();
          onExpired();
          return;
        }
      } finally {
        if (verification === check) window.clearTimeout(verifyTimer);
      }
      if (disposed || verification !== check) return;
      verification = undefined;
      retryTimer = window.setTimeout(connect, 1000 * 2 ** Math.min(attempts - 1, 4));
    }

    function connect() {
      if (disposed || !navigator.onLine) return;
      disconnect();
      if (attempts < 3) setStatus('Reconnecting');
      const connection = new EventSource('/api/v1/events');
      source = connection;
      openTimer = window.setTimeout(() => void reconnect(connection), 10000);
      connection.onopen = () => {
        if (disposed || source !== connection) return;
        window.clearTimeout(openTimer);
        attempts = 0;
        setStatus('Live');
        refresh('access');
      };
      connection.addEventListener('refresh', (message: MessageEvent<string>) => {
        if (disposed || source !== connection) return;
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
      connection.onerror = () => void reconnect(connection);
    }

    function offline() {
      disconnect();
      window.clearTimeout(refreshTimer);
      refreshTimer = undefined;
      pending.clear();
      setStatus('Updates paused');
    }

    function online() {
      attempts = 0;
      connect();
    }

    manualRefresh.current = () => {
      window.clearTimeout(refreshNoticeTimer);
      setRefreshNotice(navigator.onLine ? 'Checking for updates…' : 'You’re offline. Reconnect to refresh.');
      refreshNoticeTimer = window.setTimeout(() => setRefreshNotice(''), 3000);
      if (!navigator.onLine) return;
      refresh('access');
      if (!source || attempts >= 3) online();
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    connect();
    return () => {
      disposed = true;
      disconnect();
      manualRefresh.current = undefined;
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.clearTimeout(refreshTimer);
      window.clearTimeout(refreshNoticeTimer);
    };
  }, [onExpired]);

  return <versions.state.Provider value={version.state}>
    <versions.activity.Provider value={version.activity}>
      <versions.board.Provider value={version.board}>
        <versions.access.Provider value={version.access}>
          <div className="live-controls">
            <span className="connection-status" data-connection={status} role="status">{status}</span>
            <button type="button" className="text-button" aria-label="Refresh live views"
              onClick={() => manualRefresh.current?.()}>Refresh</button>
            <span className={refreshNotice ? 'muted' : 'visually-hidden'} role="status">{refreshNotice}</span>
          </div>
          {children}
        </versions.access.Provider>
      </versions.board.Provider>
    </versions.activity.Provider>
  </versions.state.Provider>;
}

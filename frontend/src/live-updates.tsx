import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, type Session } from './api';

const LiveVersion = createContext(0);

export function useLiveVersion() {
  return useContext(LiveVersion);
}

export function LiveUpdates({ children, onExpired }: { children: ReactNode; onExpired: () => void }) {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const seen = new Set<string>();
    let source: EventSource | undefined;
    let refreshTimer: number | undefined;
    let retryTimer: number | undefined;
    let checking = false;
    let disposed = false;

    function refresh() {
      if (refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        if (!disposed) setVersion((current) => current + 1);
      }, 100);
    }

    function connect() {
      const connection = new EventSource('/api/v1/events');
      source = connection;
      connection.onopen = refresh;
      connection.addEventListener('refresh', (message: MessageEvent) => {
        const id = message.lastEventId;
        if (id && seen.has(id)) return;
        if (id) {
          seen.add(id);
          const oldest = seen.values().next().value;
          if (seen.size > 256 && oldest) seen.delete(oldest);
        }
        refresh();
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

  return <LiveVersion.Provider value={version}>{children}</LiveVersion.Provider>;
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { accessLost, errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

export function useData<T>(path: string | null, version: number, scope: LiveScope = 'state', keepOnRefreshError = false) {
  return useRefreshableData<T>(path, version, scope, keepOnRefreshError).result;
}

export function useRefreshableData<T>(path: string | null, version: number, scope: LiveScope = 'state', keepOnRefreshError = false) {
  const live = useLiveVersion(scope);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  const request = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await get<T>(path, controller.signal);
      if (controller.signal.aborted) return;
      setResult({ path, data });
      return data;
    } catch (error) {
      if (controller.signal.aborted) return;
      setResult((previous) => ({
        path,
        data: keepOnRefreshError && !accessLost(error) && previous?.path === path ? previous.data : undefined,
        error: errorMessage(error),
      }));
      throw error;
    }
  }, [path, keepOnRefreshError]);

  useEffect(() => {
    void reload().catch(() => {});
    return () => request.current?.abort();
  }, [reload, version, live]);

  return { result: result?.path === path ? result : undefined, reload };
}

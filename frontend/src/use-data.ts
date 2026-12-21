import { useEffect, useState } from 'react';
import { accessLost, errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

export function useData<T>(path: string | null, version: number, scope: LiveScope = 'state', keepOnRefreshError = false) {
  const live = useLiveVersion(scope);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    get<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ path, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult((previous) => ({
        path,
        data: keepOnRefreshError && !accessLost(error) && previous?.path === path ? previous.data : undefined,
        error: errorMessage(error),
      }));
    });
    return () => controller.abort();
  }, [path, version, live, keepOnRefreshError]);
  return result?.path === path ? result : undefined;
}

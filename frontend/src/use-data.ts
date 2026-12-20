import { useEffect, useState } from 'react';
import { accessLost, errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

export function useData<T>(path: string | null, version: number, scope: LiveScope = 'state', keepOnRefreshError = false) {
  const live = useLiveVersion(scope);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    get<T>(path).then((data) => {
      if (!cancelled) setResult({ path, data });
    }).catch((error: unknown) => {
      if (!cancelled) setResult((previous) => ({
        path,
        data: keepOnRefreshError && !accessLost(error) && previous?.path === path ? previous.data : undefined,
        error: errorMessage(error),
      }));
    });
    return () => { cancelled = true; };
  }, [path, version, live, keepOnRefreshError]);
  return result?.path === path ? result : undefined;
}

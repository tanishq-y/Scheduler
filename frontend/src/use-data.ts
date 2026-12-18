import { useEffect, useState } from 'react';
import { errorMessage, get } from './api';
import { useLiveVersion, type LiveScope } from './live-updates';

export function useData<T>(path: string | null, version: number, scope: LiveScope = 'state') {
  const live = useLiveVersion(scope);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    get<T>(path).then((data) => {
      if (!cancelled) setResult({ path, data });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ path, error: errorMessage(error) });
    });
    return () => { cancelled = true; };
  }, [path, version, live]);
  return result?.path === path ? result : undefined;
}

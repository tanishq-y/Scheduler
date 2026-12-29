import { useEffect, useRef, useState } from 'react';
import { confirmDiscardEdits } from './versioned-edit';

export const workspaceViews = { boards: 'Boards', handoffs: 'Handoffs', settings: 'Settings', notifications: 'Notifications' } as const;
export type WorkspaceRoute = { workspace?: string; view: keyof typeof workspaceViews; board?: string; handoff?: string; card?: string };

function readRoute(): WorkspaceRoute {
  const params = new URLSearchParams(location.search);
  const view = params.get('view');
  return { workspace: params.get('workspace') || undefined, view: view === 'handoffs' || view === 'settings' || view === 'notifications' ? view : 'boards',
    board: params.get('board') || undefined, handoff: params.get('handoff') || undefined, card: params.get('card') || undefined };
}

export function workspaceHref(route: WorkspaceRoute) {
  const params = new URLSearchParams({ view: route.view });
  if (route.workspace) params.set('workspace', route.workspace);
  if (route.board) params.set('board', route.board);
  if (route.handoff) params.set('handoff', route.handoff);
  if (route.view === 'boards' && route.card) params.set('card', route.card);
  return '/?' + params.toString();
}

function pageKey(route: WorkspaceRoute) {
  return `${route.workspace ?? ''}/${route.view}/${route.board ?? ''}`;
}

function confirmRouteChange(from: WorkspaceRoute, next: WorkspaceRoute) {
  if (from.workspace !== next.workspace || from.board !== next.board) return confirmDiscardEdits();
  if (next.card && from.card !== next.card && !confirmDiscardEdits('/cards')) return false;
  if (from.view === 'settings' && next.view !== 'settings' && !confirmDiscardEdits('/settings')) return false;
  return !from.handoff || from.handoff === next.handoff || confirmDiscardEdits('/handoffs/' + from.handoff);
}

export function useWorkspaceRoute() {
  const [route, setRoute] = useState(readRoute);
  const current = useRef(route);
  const currentHistoryState = useRef(history.state);
  const positions = useRef(new Map<string, number>());

  function apply(next: WorkspaceRoute) {
    const from = pageKey(current.current);
    const to = pageKey(next);
    current.current = next;
    currentHistoryState.current = history.state;
    setRoute(next);
    if (to !== from) {
      positions.current.set(from, window.scrollY);
      requestAnimationFrame(() => {
        if (pageKey(current.current) === to) window.scrollTo(0, positions.current.get(to) ?? 0);
      });
    }
  }

  useEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    function pop() {
      const next = readRoute();
      const from = current.current;
      if (!confirmRouteChange(from, next)) {
        history.pushState(currentHistoryState.current, '', workspaceHref(from));
        return;
      }
      apply(next);
    }
    window.addEventListener('popstate', pop);
    return () => {
      history.scrollRestoration = previous;
      window.removeEventListener('popstate', pop);
    };
  }, []);

  function navigate(next: WorkspaceRoute, { discardConfirmed = false } = {}) {
    const from = current.current;
    if (workspaceHref(next) === workspaceHref(from)) return false;
    if (!discardConfirmed && !confirmRouteChange(from, next)) return false;
    history.pushState({ review: Boolean(next.handoff) }, '', workspaceHref(next));
    apply(next);
    return true;
  }

  function closeReview() {
    if (history.state?.review && current.current.handoff) {
      history.back();
    } else {
      const next = { ...current.current, handoff: undefined };
      if (!confirmRouteChange(current.current, next)) return;
      history.replaceState(null, '', workspaceHref(next));
      apply(next);
    }
  }

  function setDefaultWorkspace(workspace: string) {
    if (current.current.workspace) return;
    const next = { ...current.current, workspace };
    history.replaceState(history.state, '', workspaceHref(next));
    current.current = next;
    setRoute(next);
  }

  return { route, navigate, closeReview, setDefaultWorkspace };
}

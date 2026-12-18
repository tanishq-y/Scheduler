import { useState } from 'react';
import { errorMessage, get, send } from './api';
import { ActionForm } from './forms';
import { useData } from './use-data';

export type Notification = {
  id: string; eventType: string; createdAt: string; readAt: string | null;
  workspaceId: string | null; boardId: string | null; handoffId: string | null; title: string | null;
};
type Cursor = { beforeAt: string; beforeId: string };
type Page = { items: Notification[]; next: Cursor | null; unreadCount: number };

const labels: Record<string, string> = {
  ACCESS_CHANGED: 'Your access was updated',
  BOARD_DIRECTORY_CHANGED: 'Board directory updated',
  BOARD_MEMBERSHIP_CHANGED: 'Board membership updated',
  WORKSPACE_MEMBERSHIP_CHANGED: 'Workspace membership updated',
  HANDOFF_ROUTES_CHANGED: 'Handoff routes updated',
  HANDOFF_PUBLISHED: 'Handoff published',
  HANDOFF_CANCELLED: 'Handoff cancelled',
  DEADLINE_PROPOSED: 'Deadline proposed',
  DEADLINE_ACCEPTED: 'Deadline accepted',
  DEADLINE_DECLINED: 'Deadline declined',
  MESSAGE_POSTED: 'Shared message posted',
  PARTICIPANT_REASSIGNED: 'Handoff participant changed',
  EVIDENCE_SUBMITTED: 'Evidence submitted',
  EVIDENCE_CHANGES_REQUESTED: 'Evidence changes requested',
  EVIDENCE_APPROVED: 'Evidence approved',
  CARD_REQUIREMENTS_CHANGED: 'Card requirements updated',
  GATE_ATTACHED: 'Handoff requirement added',
  GATE_REPLACED: 'Handoff requirement replaced',
  GATE_WAIVED: 'Handoff requirement waived',
  CARD_ATTACHMENT_ADDED: 'Card attachment added',
  COMMENT_ADDED: 'Card comment added',
  CARD_CREATED: 'Card added',
  CARD_MOVED: 'Card moved',
  CARD_UPDATED: 'Card updated',
  CARD_ARCHIVED: 'Card archived',
};

export function Notifications({ onOpen }: { onOpen: (entry: Notification) => void }) {
  const [version, setVersion] = useState(0);
  const [older, setOlder] = useState<{ first: Page; items: Notification[]; next: Cursor | null }>();
  const [loading, setLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const result = useData<Page>('/notifications', version, 'activity');
  const page = result?.data;
  const more = older?.first === page ? older : undefined;
  const items = [...(page?.items ?? []), ...(more?.items ?? [])];
  const next = more ? more.next : page?.next;
  const unread = page?.unreadCount ?? 0;

  async function loadOlder() {
    if (!page || !next || loading) return;
    setLoading(true);
    setOlderError('');
    try {
      const additional = await get<Page>('/notifications?' + new URLSearchParams(next));
      setOlder({ first: page, items: [...(more?.items ?? []), ...additional.items], next: additional.next });
    } catch (error) {
      setOlderError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  return <details className="panel notifications">
    <summary>Notifications{unread > 0 && <span className="muted"> · {unread} unread</span>}</summary>
    {result?.error && <p className="error" role="alert">{result.error}</p>}
    {!result && <p role="status">Loading notifications…</p>}
    {page && items.length === 0 && <p className="muted">No notifications.</p>}
    {items.length > 0 && <ul className="history-list">
      {items.map((entry) => <li key={entry.id}>
        <p><strong>{labels[entry.eventType] ?? 'Board updated'}</strong>{!entry.readAt && <span className="muted"> · Unread</span>}</p>
        {entry.title && <p>{entry.title}</p>}
        <p className="muted"><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></p>
        {(entry.boardId || entry.handoffId) && <button type="button" className="text-button" onClick={() => onOpen(entry)}>
          {entry.handoffId ? 'Open handoff' : 'Open board'}
        </button>}
        {!entry.readAt && <ActionForm className="inline-form" label="Mark read" action={async () => {
          await send('/notifications/' + entry.id + '/read');
          setVersion((current) => current + 1);
        }} />}
      </li>)}
    </ul>}
    {olderError && <p className="error" role="alert">{olderError}</p>}
    {next && <button type="button" className="text-button" disabled={loading} onClick={() => void loadOlder()}>
      Load older notifications
    </button>}
  </details>;
}

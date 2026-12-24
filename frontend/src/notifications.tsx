import { useEffect, useState } from 'react';
import { errorMessage, send } from './api';
import { ActionForm } from './forms';
import { usePagedHistory, type HistoryPage } from './paged-history';

export type Notification = {
  id: string; eventType: string; createdAt: string; readAt: string | null;
  workspaceId: string | null; boardId: string | null; handoffId: string | null; title: string | null;
};
type Page = HistoryPage<Notification> & { unreadCount: number };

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

export function Notifications({ onOpen, onUnread }: { onOpen: (entry: Notification, trigger: HTMLElement) => void; onUnread: (count: number) => void }) {
  const [version, setVersion] = useState(0);
  const { first: page, items, next, loading, error, cursorInvalid, loadOlder, refresh } =
    usePagedHistory<Notification, Page>('/notifications', version, 'activity');
  const unread = page?.unreadCount ?? 0;
  useEffect(() => onUnread(unread), [unread, onUnread]);

  return <section className="panel notifications" aria-labelledby="notification-page-heading">
    <div className="notification-heading"><div><h1 id="notification-page-heading" tabIndex={-1}>Notifications</h1><p className="muted">{unread} unread · Activity across your workspaces</p></div>
      <button type="button" className="text-button" disabled={loading} onClick={refresh}>Refresh</button></div>
    {error !== undefined && <p className="error" role="alert">{cursorInvalid
      ? 'The older notification position is unavailable. Refresh notifications to start from the latest entries.' : errorMessage(error)}</p>}
    {!page && !error && <p role="status">Loading notifications…</p>}
    {page && items.length === 0 && <p className="muted">No notifications.</p>}
    {items.length > 0 && <ul className="history-list">
      {items.map((entry) => <li key={entry.id}>
        <p><strong>{labels[entry.eventType] ?? 'Board updated'}</strong>{!entry.readAt && <span className="muted"> · Unread</span>}</p>
        {entry.title && <p>{entry.title}</p>}
        <p className="muted"><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></p>
        {(entry.boardId || entry.handoffId) && <button type="button" className="text-button" onClick={(event) => onOpen(entry, event.currentTarget)}>
          {entry.handoffId ? 'Open handoff' : 'Open board'}
        </button>}
        {!entry.readAt && <ActionForm className="inline-form" label="Mark read" action={async () => {
          await send('/notifications/' + entry.id + '/read');
          setVersion((current) => current + 1);
        }} />}
      </li>)}
    </ul>}
    {error !== undefined && <button type="button" className="text-button" disabled={loading} onClick={refresh}>Refresh notifications</button>}
    {next && <button type="button" className="text-button" disabled={loading} onClick={loadOlder}>
      Load older notifications
    </button>}
  </section>;
}

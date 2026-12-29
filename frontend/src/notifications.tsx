import { useEffect, useState } from 'react';
import { errorMessage, send } from './api';
import { ActionForm } from './forms';
import { activityDays } from './board-history';
import { usePagedHistory, type HistoryPage } from './paged-history';

export type Notification = {
  id: string; eventType: string; createdAt: string; readAt: string | null;
  workspaceId: string | null; boardId: string | null; handoffId: string | null; cardId?: string | null; title: string | null;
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
  BOARD_CREATED: 'Board created',
  BOARD_ARCHIVED: 'Board archived',
  BOARD_RENAMED: 'Board renamed',
  BOARD_REORDERED: 'Board reordered',
  COLUMN_CREATED: 'Column added',
  COLUMN_RENAMED: 'Column renamed',
  COLUMN_REORDERED: 'Column reordered',
  COLUMN_ARCHIVED: 'Column archived',
  LABEL_CREATED: 'Label added',
};

export function Notifications({ onOpen, onUnread }: { onOpen: (entry: Notification, trigger: HTMLElement) => void; onUnread: (count: number | null) => void }) {
  const [version, setVersion] = useState(0);
  const { first: page, items, next, loading, error, cursorInvalid, loadOlder, refresh } =
    usePagedHistory<Notification, Page>('/notifications', version, 'activity');
  const unread = page?.unreadCount ?? null;
  useEffect(() => onUnread(unread), [unread, onUnread]);

  return <section className="panel notifications" aria-labelledby="notification-page-heading">
    <div className="notification-heading"><div><h1 id="notification-page-heading" tabIndex={-1}>Notifications</h1>
      <p className="muted"><span role="status">{unread === null ? error ? 'Unread count unavailable' : 'Checking unread count…' : `${unread} unread`}</span> · Activity across your workspaces</p></div>
      <button type="button" className="action-control action-secondary" disabled={loading} onClick={refresh}>Refresh notifications</button></div>
    {error !== undefined && <p className="error" role="alert">{cursorInvalid
      ? 'The older notification position is unavailable. Refresh notifications to start from the latest entries.' : errorMessage(error)}</p>}
    {!page && !error && <p role="status">Loading notifications…</p>}
    {page && items.length === 0 && <p className="muted">No notifications.</p>}
    {activityDays(items, (entry) => entry.createdAt).map(({ day, items }) => <section key={day}>
      <h2 className="activity-day">{day}</h2>
      <ul className="history-list">{items.map((entry) => {
        const description = labels[entry.eventType] ?? 'Activity updated';
        const subject = entry.title ?? description;
        const destination = entry.handoffId ? 'Open handoff' : entry.cardId ? 'Open card' : 'Open board';
        return <li key={entry.id} tabIndex={-1} className="notification-row">
        <div className="notification-copy">
          <p><strong>{description}</strong>{!entry.readAt && <span className="muted"> · Unread</span>}</p>
          {entry.title && <p>{entry.title}</p>}
          <p className="muted"><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></p>
        </div>
        {(entry.boardId || entry.handoffId || !entry.readAt) && <div className="action-row notification-actions">
          {(entry.boardId || entry.handoffId) && <button type="button" className="action-control action-primary"
            aria-label={destination + ' for ' + subject} onClick={(event) => onOpen(entry, event.currentTarget)}>{destination}</button>}
          {!entry.readAt && <ActionForm label="Mark read" emphasis={entry.boardId || entry.handoffId ? 'secondary' : 'primary'}
            accessibleLabel={'Mark read · ' + description + (entry.title ? ' · ' + entry.title : '')}
            action={async (_data, form) => {
              if (form.contains(document.activeElement)) form.closest('li')?.focus({ preventScroll: true });
              await send('/notifications/' + entry.id + '/read');
              setVersion((current) => current + 1);
            }} />}
        </div>}
      </li>})}</ul>
    </section>)}
    {next && <button type="button" className="action-control action-secondary" disabled={loading} onClick={loadOlder}>
      Load older notifications
    </button>}
  </section>;
}

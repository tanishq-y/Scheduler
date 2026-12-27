import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { send } from './api';
import { ActionForm, field } from './forms';
import { HandoffRecovery, HandoffRouteAdmin } from './handoff-admin';
import { HandoffDrafts } from './handoff-drafts';
import { HandoffInbox, HandoffReview } from './handoff-inbox';
import { Kanban } from './kanban';
import { Notifications, type Notification } from './notifications';
import { StatusBadge } from './status-badge';
import { useData } from './use-data';
import { confirmDiscardEdits } from './versioned-edit';
import { useWorkspaceRoute, workspaceHref, workspaceViews, type WorkspaceRoute } from './workspace-route';

type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
type BoardRole = Exclude<WorkspaceRole, 'OWNER'>;
type Workspace = { id: string; name: string; timeZone: string; role: WorkspaceRole };
type Board = {
  id: string; title: string; workspaceId: string; canRead: boolean; canWrite: boolean; canManageMembers: boolean;
};
type Member = { userId: string; email: string; role: WorkspaceRole; status: 'ACTIVE' | 'SUSPENDED' };
type BoardMember = Member & { workspaceRole: WorkspaceRole; workspaceActive: boolean };

const boardRoles: BoardRole[] = ['MEMBER', 'VIEWER', 'ADMIN'];

function display(value: string) {
  return value[0] + value.slice(1).toLowerCase();
}

function follow(event: MouseEvent<HTMLAnchorElement>, action: () => void) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  action();
}

export function Directory({ account }: { account: string }) {
  const navigation = useWorkspaceRoute();
  const { route, navigate } = navigation;
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const notificationTrigger = useRef<HTMLElement | null>(null);
  const focusBoardFromNotice = useRef(false);
  const workspaceView = useRef<HTMLDivElement>(null);
  const workspaces = useData<Workspace[]>('/workspaces', workspaceVersion, 'access', true);
  const current = route.workspace ? workspaces?.data?.find(({ id }) => id === route.workspace) : workspaces?.data?.[0];

  useEffect(() => {
    if (current && !route.workspace) navigation.setDefaultWorkspace(current.id);
  }, [current?.id, route.workspace]);

  useEffect(() => {
    if (route.view === 'boards' && focusBoardFromNotice.current) {
      focusBoardFromNotice.current = false;
      const frame = requestAnimationFrame(() => {
        const view = workspaceView.current;
        const target = view?.querySelector<HTMLElement>('#kanban-board-heading')
          ?? view?.querySelector<HTMLElement>('#workspace-boards-heading') ?? view;
        target?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (route.view !== 'notifications' || !notificationTrigger.current) return;
    const trigger = notificationTrigger.current;
    notificationTrigger.current = null;
    const frame = requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      else document.getElementById('notification-page-heading')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [route.view]);

  function openNotification(entry: Notification, trigger: HTMLElement) {
    if (!entry.workspaceId) return;
    const sameWorkspace = current?.id === entry.workspaceId;
    const opened = navigate({ workspace: sameWorkspace ? route.workspace : entry.workspaceId, view: entry.handoffId ? 'handoffs' : 'boards',
      board: entry.boardId ?? (sameWorkspace ? route.board : undefined), handoff: entry.handoffId ?? undefined });
    if (opened) {
      notificationTrigger.current = trigger;
      focusBoardFromNotice.current = !entry.handoffId;
    }
  }

  return <div className="directory">
    <aside className="sidebar">
      <nav aria-label="Workspaces">
        <h2>Workspaces</h2>
        {workspaces?.data?.map((workspace) => {
          const target = { workspace: workspace.id, view: 'boards' } as const;
          return <a key={workspace.id} className="nav-button" href={workspaceHref(target)}
            aria-current={current?.id === workspace.id ? 'true' : undefined}
            onClick={(event) => follow(event, () => { if (current?.id !== workspace.id) navigate(target); })}>{workspace.name}</a>;
        })}
      </nav>
      <nav className="workspace-views" aria-label="Workspace views">
        {(Object.keys(workspaceViews) as (keyof typeof workspaceViews)[])
          .filter((view) => view === 'notifications' || (current && (view !== 'settings' || current.role !== 'VIEWER'))).map((view) => {
          const target = { ...route, view, handoff: undefined };
          return <a key={view} className="nav-button" href={workspaceHref({ ...target, workspace: current?.id ?? route.workspace })}
            aria-current={route.view === view ? 'page' : undefined}
            onClick={(event) => follow(event, () => navigate(target))}>
            <span>{workspaceViews[view]}</span>{view === 'notifications' && unreadCount > 0 && <span className="nav-unread" aria-label={unreadCount + ' unread'}>{unreadCount}</span>}
          </a>;
        })}
      </nav>
    </aside>
    <section className="workspace-content">
      <div hidden={route.view !== 'notifications'} data-workspace-view="notifications">
        <Notifications onOpen={openNotification} onUnread={setUnreadCount} />
      </div>
      <div ref={workspaceView} tabIndex={-1} hidden={route.view === 'notifications'} data-workspace-view="workspace">
      {workspaces?.error && <p className="error" role="alert">{workspaces.error}</p>}
      {current ? <WorkspacePanel key={current.id} workspace={current} account={account} {...navigation}
        refreshWorkspace={() => setWorkspaceVersion((value) => value + 1)} />
        : workspaces?.data ? <><h1>Workspaces</h1><p>{route.workspace && workspaces.data.length
          ? 'This workspace is unavailable. Choose an accessible workspace.' : 'You have no active workspace memberships.'}</p></>
        : !workspaces?.error && <p role="status">Loading workspaces…</p>}
      </div>
    </section>
  </div>;
}

function WorkspacePanel({ workspace, account, route, navigate, closeReview, refreshWorkspace }: {
  workspace: Workspace; account: string; route: WorkspaceRoute; navigate: ReturnType<typeof useWorkspaceRoute>['navigate']; closeReview: () => void;
  refreshWorkspace: () => void;
}) {
  const [version, setVersion] = useState(0);
  const [handoffRevision, setHandoffRevision] = useState(0);
  const [visitedInbox, setVisitedInbox] = useState(route.view === 'handoffs');
  const path = '/workspaces/' + workspace.id;
  const boards = useData<Board[]>(path + '/boards', version, 'board', true);
  const lastBoardKey = `scheduler.board.${account}.${workspace.id}`;
  const boardId = route.board ?? sessionStorage.getItem(lastBoardKey);
  const board = boards?.data?.find((entry) => entry.id === boardId && entry.canRead);
  const admin = workspace.role === 'OWNER' || workspace.role === 'ADMIN';
  const readOnly = workspace.role === 'VIEWER' || (route.view === 'boards' && board && !board.canWrite);
  const refreshBoards = () => setVersion((value) => value + 1);
  const refreshHandoffs = () => setHandoffRevision((value) => value + 1);
  const trigger = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasReviewing = useRef(false);

  useEffect(() => {
    if (board) sessionStorage.setItem(lastBoardKey, board.id);
  }, [board?.id, lastBoardKey]);

  useEffect(() => {
    if (route.view === 'handoffs') setVisitedInbox(true);
  }, [route.view]);

  useEffect(() => {
    if (route.handoff) {
      wasReviewing.current = true;
      return;
    }
    if (!wasReviewing.current) return;
    wasReviewing.current = false;
    const previous = trigger.current;
    trigger.current = null;
    const frame = requestAnimationFrame(() => {
      const fallback = previous?.dataset.reviewFallback && document.getElementById(previous.dataset.reviewFallback);
      const destination = previous?.isConnected && !previous.closest('[hidden]') ? previous : fallback || heading.current;
      destination?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [route.handoff]);

  function openHandoff(id: string, button?: HTMLElement) {
    trigger.current = button ?? heading.current;
    navigate({ ...route, handoff: id });
  }

  return <>
    <h1 ref={heading} tabIndex={-1}>{workspace.name}</h1>
    <div className="workspace-context">
      <p className="muted">{display(workspace.role)} · {workspace.timeZone}</p>
      {readOnly && <StatusBadge>Read-only</StatusBadge>}
    </div>
    <div hidden={route.view !== 'boards'} data-workspace-view="boards">
      <section className="panel">
        <h2 id="workspace-boards-heading" tabIndex={-1}>Boards</h2>
        {boards?.error && <p className="error" role="alert">{boards.error}</p>}
        {route.board && boards?.data && !board && <p className="empty-state">This board is unavailable. Choose an accessible board.</p>}
        {boards?.data?.length === 0 && <p>You have no boards in this workspace.</p>}
        <ul className="board-list">
          {boards?.data?.map((entry) => <li key={entry.id}>
            {entry.canRead ? <button className="nav-button" aria-current={board?.id === entry.id ? 'true' : undefined}
              onClick={() => navigate({ ...route, board: entry.id, handoff: undefined })}>{entry.title}</button>
              : <><strong>{entry.title}</strong><span className="muted">Admin metadata</span></>}
          </li>)}
        </ul>
        {admin && <ActionForm className="inline-form" label="Create board" confirmSubmit={() => confirmDiscardEdits()} action={async (data) => {
          const created = await send<Board>(path + '/boards', { title: field(data, 'title') });
          refreshBoards();
          navigate({ ...route, board: created.id }, { discardConfirmed: true });
        }}><label>Board name<input name="title" maxLength={120} required /></label></ActionForm>}
      </section>
      {board && <BoardPanel key={board.id} boardId={board.id} boards={boards?.data ?? []} onChange={refreshBoards}
        handoffRevision={handoffRevision} openHandoff={openHandoff} onPublished={(id) => { openHandoff(id); refreshHandoffs(); }} />}
    </div>
    {(visitedInbox || route.view === 'handoffs') && <div hidden={route.view !== 'handoffs'} data-workspace-view="handoffs">
      <HandoffInbox workspaceId={workspace.id} select={openHandoff} selected={route.handoff} version={handoffRevision} refresh={refreshHandoffs} />
    </div>}
    {route.view === 'settings' && <section aria-label="Settings" data-workspace-view="settings">
      <h2>Workspace settings</h2>
      {admin && <HandoffRouteAdmin workspaceId={workspace.id} boards={boards?.data ?? []} />}
      {board?.canManageMembers && <>
        <HandoffRecovery boardId={board.id} onChange={refreshHandoffs} />
        <section className="panel"><BoardMembers board={board} onChange={refreshBoards} /></section>
      </>}
      {admin && <WorkspaceMembers workspace={workspace} boards={boards?.data ?? []} onChange={() => {
        refreshBoards();
        refreshWorkspace();
      }} />}
      {!admin && !board?.canManageMembers && <p className="empty-state">Settings are available to workspace or board administrators.</p>}
    </section>}
    {route.handoff && <HandoffReview key={route.handoff} id={route.handoff} workspaceId={workspace.id}
      version={handoffRevision} refresh={refreshHandoffs} close={closeReview} />}
  </>;
}

function BoardPanel({ boardId, boards, onChange, handoffRevision, openHandoff, onPublished }: {
  boardId: string; boards: Board[]; onChange: () => void; handoffRevision: number;
  openHandoff: (id: string, trigger: HTMLElement) => void; onPublished: (id: string) => void;
}) {
  const board = useData<Board>('/boards/' + boardId, 0, 'board', true);
  if (!board?.data) return board?.error ? <p className="error" role="alert">{board.error}</p> : <p role="status">Opening board…</p>;

  return <>
    {board.error && <p className="error" role="alert">{board.error}</p>}
    {board.data.canWrite && <HandoffDrafts boardId={boardId} onPublished={onPublished} />}
    <Kanban boardId={boardId} boards={boards} onDirectoryChange={onChange} openHandoff={openHandoff}
      handoffRevision={handoffRevision} />
  </>;
}

function BoardMembers({ board, onChange }: { board: Board; onChange: () => void }) {
  const [version, setVersion] = useState(0);
  const path = '/boards/' + board.id + '/members';
  const members = useData<BoardMember[]>(path, version, 'access');
  const refresh = () => { setVersion((value) => value + 1); onChange(); };

  return <div className="management">
    <h3>Board members</h3>
    {members?.error && <p className="error" role="alert">{members.error}</p>}
    {members?.data?.map((member) => <MembershipEditor key={member.userId + member.role + member.status}
      member={member} roles={boardRoles} path={path} refresh={refresh} />)}
    <ActionForm className="inline-form" label="Grant board access" action={async (data) => {
      await send(path, { email: field(data, 'email'), role: field(data, 'role') });
      refresh();
      return 'Board access granted.';
    }}>
      <label>Workspace member email<input name="email" type="email" maxLength={254} required /></label>
      <Roles roles={boardRoles} />
    </ActionForm>
    <ActionForm className="inline-form" label="Email a board invitation" action={async (data) => {
      await send('/workspaces/' + board.workspaceId + '/invitations', {
        email: field(data, 'email'), boardId: board.id, boardRole: field(data, 'role'),
      });
      return 'Invitation sent.';
    }}>
      <label>Workspace member email<input name="email" type="email" maxLength={254} required /></label>
      <Roles roles={boardRoles} />
    </ActionForm>
  </div>;
}

function WorkspaceMembers({ workspace, boards, onChange }: {
  workspace: Workspace; boards: Board[]; onChange: () => void;
}) {
  const [version, setVersion] = useState(0);
  const path = '/workspaces/' + workspace.id;
  const members = useData<Member[]>(path + '/members', version, 'access');
  const owner = workspace.role === 'OWNER';
  const roles = owner ? boardRoles : boardRoles.filter((role) => role !== 'ADMIN');
  const adminBoards = boards.filter((board) => board.canManageMembers);
  const successors = members?.data?.filter((member) => member.role !== 'OWNER' && member.status === 'ACTIVE');
  const refresh = () => { setVersion((value) => value + 1); onChange(); };

  return <section className="panel management">
    <h2>Workspace members</h2>
    {members?.error && <p className="error" role="alert">{members.error}</p>}
    {members?.data?.map((member) => member.role === 'OWNER' || (!owner && member.role === 'ADMIN')
      ? <p key={member.userId}>{member.email} · {display(member.role)} · {display(member.status)}</p>
      : <MembershipEditor key={member.userId + member.role + member.status} member={member}
          roles={roles} path={path + '/members'} refresh={refresh} />)}
    <ActionForm className="inline-form" label="Send workspace invitation" action={async (data) => {
      const boardId = field(data, 'boardId');
      await send(path + '/invitations', {
        email: field(data, 'email'), workspaceRole: field(data, 'role'),
        boardId: boardId || undefined, boardRole: boardId ? field(data, 'boardRole') : undefined,
      });
      return 'Invitation sent.';
    }}>
      <label>Email<input name="email" type="email" maxLength={254} required /></label>
      <Roles roles={roles} label="Workspace role" />
      {adminBoards.length > 0 && <>
        <label>Include a board<select name="boardId"><option value="">No board</option>
          {adminBoards.map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
        </select></label>
        <Roles name="boardRole" roles={boardRoles} label="Board role" />
      </>}
    </ActionForm>
    {owner && !!successors?.length && <ActionForm className="inline-form" label="Transfer ownership" action={async (data) => {
      await send(path + '/ownership-transfer', { userId: field(data, 'userId') });
      refresh();
      return 'Ownership transferred.';
    }}>
      <label>New owner<select name="userId" defaultValue="" required>
        <option value="" disabled>Choose an active member</option>
        {successors.map((member) => <option key={member.userId} value={member.userId}>{member.email}</option>)}
      </select></label>
    </ActionForm>}
  </section>;
}

function Roles({ roles, value = 'MEMBER', name = 'role', label = 'Role' }: {
  roles: BoardRole[]; value?: WorkspaceRole; name?: string; label?: string;
}) {
  return <label>{label}<select name={name} defaultValue={value}>
    {roles.map((role) => <option key={role} value={role}>{display(role)}</option>)}
  </select></label>;
}

function MembershipEditor({ member, roles, path, refresh }: {
  member: Member; roles: BoardRole[]; path: string; refresh: () => void;
}) {
  return <ActionForm className="inline-form member-row" label="Save" action={async (data) => {
    await send(path + '/' + member.userId, { role: field(data, 'role'), status: field(data, 'status') }, 'PATCH');
    refresh();
    return 'Membership updated.';
  }}>
    <p className="member-email">{member.email}</p>
    <Roles roles={roles} value={member.role} />
    <label>Status<select name="status" defaultValue={member.status}>
      <option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option>
    </select></label>
  </ActionForm>;
}

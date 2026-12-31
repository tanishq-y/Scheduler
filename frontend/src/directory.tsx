import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ApiError, send } from './api';
import { ActionForm, field } from './forms';
import { HandoffRecovery, HandoffRouteAdmin } from './handoff-admin';
import { HandoffDrafts } from './handoff-drafts';
import { HandoffInbox, HandoffReview } from './handoff-inbox';
import { Kanban } from './kanban';
import { Notifications, type Notification } from './notifications';
import { StatusBadge } from './status-badge';
import { useData, useRefreshableData } from './use-data';
import { confirmDiscardEdits, EditConflict, useVersionedEdit } from './versioned-edit';
import { useWorkspaceRoute, workspaceHref, workspaceViews, type WorkspaceRoute } from './workspace-route';

type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
type BoardRole = Exclude<WorkspaceRole, 'OWNER'>;
type Workspace = { id: string; name: string; timeZone: string; role: WorkspaceRole };
type Board = {
  id: string; title: string; workspaceId: string; canRead: boolean; canWrite: boolean; canManageMembers: boolean;
};
type Member = { userId: string; email: string; role: WorkspaceRole; status: 'ACTIVE' | 'SUSPENDED' };
type BoardMember = Member & { workspaceRole: WorkspaceRole; workspaceActive: boolean };
type InvitationLink = { email: string; url: string };

const boardRoles: BoardRole[] = ['MEMBER', 'VIEWER', 'ADMIN'];
const roleRank: Record<WorkspaceRole, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

function display(value: string) {
  return value[0] + value.slice(1).toLowerCase();
}

function recipientFields(value: string) {
  const login = value.trim();
  return login.includes('@') ? { email: login } : { username: login };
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
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const notificationTrigger = useRef<HTMLElement | null>(null);
  const focusBoardFromNotice = useRef(false);
  const workspaceView = useRef<HTMLDivElement>(null);
  const workspaceForm = useRef<HTMLDetailsElement>(null);
  const workspaceRequest = useRef<{ id: string; name: string; timeZone: string } | undefined>(undefined);
  const { result: workspaces, reload: reloadWorkspaces } = useRefreshableData<Workspace[]>('/workspaces', workspaceVersion, 'access', true);
  const current = route.workspace ? workspaces?.data?.find(({ id }) => id === route.workspace) : workspaces?.data?.[0];
  const canCreateWorkspace = workspaces?.data?.some(({ role }) => role === 'OWNER');

  useEffect(() => {
    if (current && !route.workspace) navigation.setDefaultWorkspace(current.id);
  }, [current?.id, route.workspace]);

  useEffect(() => {
    if (route.view === 'boards' && focusBoardFromNotice.current) {
      focusBoardFromNotice.current = false;
      let observer: MutationObserver | undefined;
      const frame = requestAnimationFrame(() => {
        const view = workspaceView.current;
        if (!view) return;
        const heading = view.querySelector<HTMLElement>('#kanban-board-heading');
        if (heading) {
          heading.focus();
          return;
        }
        const fallback = view.querySelector<HTMLElement>('#workspace-boards-heading') ?? view;
        fallback.focus();
        observer = new MutationObserver(() => {
          const loaded = view.querySelector<HTMLElement>('#kanban-board-heading');
          if (!loaded) return;
          observer?.disconnect();
          if (document.activeElement === fallback) loaded.focus();
        });
        observer.observe(view, { childList: true, subtree: true });
      });
      return () => {
        cancelAnimationFrame(frame);
        observer?.disconnect();
      };
    }
    if (route.view !== 'notifications' || !notificationTrigger.current) return;
    const trigger = notificationTrigger.current;
    notificationTrigger.current = null;
    const frame = requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      else document.getElementById('notification-page-heading')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [route.view, route.board, route.workspace]);

  function openNotification(entry: Notification, trigger: HTMLElement) {
    if (!entry.workspaceId) return;
    const sameWorkspace = current?.id === entry.workspaceId;
    const opened = navigate({ workspace: sameWorkspace ? route.workspace : entry.workspaceId, view: entry.handoffId ? 'handoffs' : 'boards',
      board: entry.boardId ?? (sameWorkspace ? route.board : undefined), handoff: entry.handoffId ?? undefined,
      card: entry.cardId ?? undefined });
    if (opened) {
      notificationTrigger.current = trigger;
      focusBoardFromNotice.current = !entry.handoffId && !entry.cardId;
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
      {canCreateWorkspace && <details ref={workspaceForm} className="workspace-creation">
        <summary>Create workspace</summary>
        <ActionForm label="Create workspace" resetOnSuccess action={async (data) => {
          const name = field(data, 'name').trim();
          const timeZone = field(data, 'timeZone').trim();
          if (workspaceRequest.current?.name !== name || workspaceRequest.current.timeZone !== timeZone) {
            workspaceRequest.current = { id: crypto.randomUUID(), name, timeZone };
          }
          const created = await send<Workspace>('/workspaces', workspaceRequest.current);
          workspaceRequest.current = undefined;
          const refreshed = await reloadWorkspaces().catch(() => undefined);
          if (!refreshed?.some(({ id }) => id === created.id)) return 'Workspace created. Refresh to open it.';
          if (navigate({ workspace: created.id, view: 'boards' })) {
            if (workspaceForm.current) workspaceForm.current.open = false;
            requestAnimationFrame(() => workspaceView.current?.querySelector('h1')?.focus());
          } else {
            return 'Workspace created. Open it from the Workspaces list.';
          }
        }}><label>Workspace name<input name="name" maxLength={120} required /></label>
          <label>Time zone<input name="timeZone" maxLength={80} required
            defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'} /></label>
        </ActionForm>
      </details>}
      <nav className="workspace-views" aria-label="Workspace views">
        {(Object.keys(workspaceViews) as (keyof typeof workspaceViews)[])
          .filter((view) => view === 'notifications' || (current && (view !== 'settings' || current.role !== 'VIEWER'))).map((view) => {
          const target = { ...route, view, handoff: undefined, card: undefined };
          return <a key={view} className="nav-button" href={workspaceHref({ ...target, workspace: current?.id ?? route.workspace })}
            aria-current={route.view === view ? 'page' : undefined}
            onClick={(event) => follow(event, () => navigate(target))}>
            <span>{workspaceViews[view]}</span>{view === 'notifications' && !!unreadCount &&
              <span className="nav-unread" aria-label={unreadCount + ' unread'}>{unreadCount > 99 ? '99+' : unreadCount}</span>}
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
  const [boardNotice, setBoardNotice] = useState('');
  const [workspaceInvite, setWorkspaceInvite] = useState<{ boardId: string }>();
  const path = '/workspaces/' + workspace.id;
  const boards = useData<Board[]>(path + '/boards', version, 'board', true);
  const lastBoardKey = `scheduler.board.${account}.${workspace.id}`;
  const boardId = route.board ?? sessionStorage.getItem(lastBoardKey);
  const board = boards?.data?.find((entry) => entry.id === boardId && entry.canRead);
  const admin = workspace.role === 'OWNER' || workspace.role === 'ADMIN';
  const readOnly = workspace.role === 'VIEWER' || (route.view === 'boards' && board && !board.canWrite);
  useEffect(() => {
    if (route.view !== 'settings') setWorkspaceInvite(undefined);
  }, [route.view]);
  const refreshBoards = (message?: string) => {
    if (message) setBoardNotice(message);
    setVersion((value) => value + 1);
  };
  const refreshHandoffs = () => setHandoffRevision((value) => value + 1);
  const trigger = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasReviewing = useRef(false);

  useEffect(() => {
    if (board) sessionStorage.setItem(lastBoardKey, board.id);
  }, [board?.id, lastBoardKey]);

  useEffect(() => {
    if (route.view === 'boards' && route.card && boards?.data && !board) {
      document.getElementById('workspace-boards-heading')?.focus();
    }
  }, [route.view, route.card, boards?.data, board]);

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
        {boardNotice && <p role="status">{boardNotice}</p>}
        {boards?.error && <p className="error" role="alert">{boards.error}</p>}
        {route.board && boards?.data && !board && <p className="empty-state">This board is unavailable. Choose an accessible board.</p>}
        {boards?.data?.length === 0 && <p>You have no boards in this workspace.</p>}
        <ul className="board-list">
          {boards?.data?.map((entry) => <li key={entry.id}>
            {entry.canRead ? <button className="nav-button" aria-current={board?.id === entry.id ? 'true' : undefined}
              onClick={() => {
                if (navigate({ ...route, board: entry.id, handoff: undefined, card: undefined })) setBoardNotice('');
              }}>{entry.title}</button>
              : <><strong>{entry.title}</strong><span className="muted">Admin metadata · Board access required to open</span></>}
          </li>)}
        </ul>
        {admin && <ActionForm className="inline-form" label="Create board" confirmSubmit={() => confirmDiscardEdits()} action={async (data) => {
          const created = await send<Board>(path + '/boards', { title: field(data, 'title') });
          refreshBoards();
          navigate({ ...route, board: created.id }, { discardConfirmed: true });
        }}><label>Board name<input name="title" maxLength={120} required /></label></ActionForm>}
      </section>
      {board && <BoardPanel key={board.id} boardId={board.id} targetCard={route.view === 'boards' ? route.card : undefined}
        boards={boards?.data ?? []} onChange={refreshBoards}
        handoffRevision={handoffRevision} openHandoff={openHandoff} onPublished={(id) => { openHandoff(id); refreshHandoffs(); }} />}
    </div>
    {(visitedInbox || route.view === 'handoffs') && <div hidden={route.view !== 'handoffs'} data-workspace-view="handoffs">
      <HandoffInbox workspaceId={workspace.id} select={openHandoff} selected={route.handoff} version={handoffRevision} refresh={refreshHandoffs} />
    </div>}
    {route.view === 'settings' && <section aria-label="Settings" data-workspace-view="settings">
      <h2>Workspace settings</h2>
      {admin && <section aria-label={'Workspace administration for ' + workspace.name}>
        <h3>Workspace administration · {workspace.name}</h3>
        <HandoffRouteAdmin workspaceId={workspace.id} boards={boards?.data ?? []} />
        <WorkspaceMembers workspace={workspace} boards={boards?.data ?? []} inviteFromBoard={workspaceInvite} onChange={() => {
          refreshBoards();
          refreshWorkspace();
        }} />
      </section>}
      {boards?.data?.some((entry) => entry.canManageMembers) && <section aria-labelledby="board-administration">
        <h3 id="board-administration">Board administration{board?.canManageMembers ? ' · ' + board.title : ''}</h3>
        <label>Board to manage<select value={board?.canManageMembers ? board.id : ''}
          onChange={(event) => navigate({ ...route, board: event.target.value, handoff: undefined })}>
          <option value="" disabled>Choose a board you manage</option>
          {boards.data.filter((entry) => entry.canManageMembers).map((entry) =>
            <option key={entry.id} value={entry.id}>{entry.title}</option>)}
        </select></label>
        {board?.canManageMembers && <div key={board.id}>
          <HandoffRecovery boardId={board.id} boardTitle={board.title} onChange={refreshHandoffs} />
          <section className="panel"><BoardMembers board={board} onChange={refreshBoards}
            onInviteNew={admin ? () => setWorkspaceInvite({ boardId: board.id }) : undefined} /></section>
        </div>}
      </section>}
      {!admin && boards?.data && !boards.data.some((entry) => entry.canManageMembers) &&
        <p className="empty-state">Settings are available to workspace or board administrators.</p>}
    </section>}
    {route.handoff && <HandoffReview key={route.handoff} id={route.handoff} workspaceId={workspace.id}
      version={handoffRevision} refresh={refreshHandoffs} close={closeReview} />}
  </>;
}

function BoardPanel({ boardId, targetCard, boards, onChange, handoffRevision, openHandoff, onPublished }: {
  boardId: string; targetCard?: string; boards: Board[]; onChange: (message?: string) => void; handoffRevision: number;
  openHandoff: (id: string, trigger: HTMLElement) => void; onPublished: (id: string) => void;
}) {
  const board = useData<Board>('/boards/' + boardId, 0, 'board', true);
  if (!board?.data) return board?.error ? <p className="error" role="alert">{board.error}</p> : <p role="status">Opening board…</p>;

  return <>
    {board.error && <p className="error" role="alert">{board.error}</p>}
    {board.data.canWrite && <HandoffDrafts boardId={boardId} onPublished={onPublished} />}
    <Kanban boardId={boardId} targetCard={targetCard} boards={boards} onDirectoryChange={onChange} openHandoff={openHandoff}
      handoffRevision={handoffRevision} />
  </>;
}

function BoardMembers({ board, onChange, onInviteNew }: { board: Board; onChange: () => void; onInviteNew?: () => void }) {
  const [version, setVersion] = useState(0);
  const path = '/boards/' + board.id + '/members';
  const members = useData<BoardMember[]>(path, version, 'access', true);
  const refresh = () => { setVersion((value) => value + 1); onChange(); };

  return <div className="management">
    <h3>Members on {board.title}</h3>
    {members?.error && <p className="error" role="alert">{members.error}</p>}
    {members?.data?.map((member) => <MembershipEditor key={member.userId} member={member} roles={boardRoles}
      path={path} scope={'board “' + board.title + '”'} refresh={refresh} />)}
    <section className="settings-actions" aria-label={'Invite to ' + board.title}>
      <h4>Invite to {board.title}</h4>
      <p className="muted">Send an email invitation to an existing workspace member.</p>
      <ActionForm className="inline-form" label="Email a board invitation" resetOnSuccess action={async (data) => {
        await send('/workspaces/' + board.workspaceId + '/invitations', {
          email: field(data, 'email'), boardId: board.id, boardRole: field(data, 'role'),
        });
        return 'Invitation sent.';
      }}>
        <label>Workspace member email<input name="email" type="email" maxLength={254} required /></label>
        <Roles roles={boardRoles} label="Board role" />
      </ActionForm>
      {onInviteNew ? <button type="button" className="text-button" onClick={onInviteNew}>Invite a new workspace member</button>
        : <p className="muted">A workspace admin can invite someone new and include this board.</p>}
    </section>
    <details className="settings-actions">
      <summary>Grant access directly</summary>
      <ActionForm className="inline-form" label="Grant board access" emphasis="secondary" resetOnSuccess action={async (data) => {
        await send(path, { ...recipientFields(field(data, 'recipient')), role: field(data, 'role') });
        refresh();
        return 'Board access granted.';
      }}>
        <label>Workspace member email or username<input name="recipient" maxLength={254} required /></label>
        <Roles roles={boardRoles} label="Board role" />
      </ActionForm>
    </details>
  </div>;
}

function WorkspaceMembers({ workspace, boards, onChange, inviteFromBoard }: {
  workspace: Workspace; boards: Board[]; onChange: () => void; inviteFromBoard?: { boardId: string };
}) {
  const [version, setVersion] = useState(0);
  const [inviteBoard, setInviteBoard] = useState('');
  const [delivery, setDelivery] = useState('email');
  const [inviteLink, setInviteLink] = useState<InvitationLink>();
  const [copyNotice, setCopyNotice] = useState('');
  const linkInput = useRef<HTMLInputElement>(null);
  const invitationSection = useRef<HTMLElement>(null);
  const path = '/workspaces/' + workspace.id;
  const members = useData<Member[]>(path + '/members', version, 'access', true);
  const owner = workspace.role === 'OWNER';
  const linkDelivery = owner && delivery === 'link';
  const roles = owner ? boardRoles : boardRoles.filter((role) => role !== 'ADMIN');
  const adminBoards = boards.filter((board) => board.canManageMembers);
  const includedBoard = adminBoards.find(({ id }) => id === inviteBoard);
  const successors = members?.data?.filter((member) => member.role !== 'OWNER' && member.status === 'ACTIVE');
  const refresh = () => { setVersion((value) => value + 1); onChange(); };

  useEffect(() => {
    if (!inviteFromBoard) return;
    if (owner) setDelivery('link');
    setInviteBoard(inviteFromBoard.boardId);
    setInviteLink(undefined);
    setCopyNotice('');
    invitationSection.current?.focus();
  }, [inviteFromBoard, owner]);

  return <section className="panel management">
    <h2>Workspace members</h2>
    {members?.error && <p className="error" role="alert">{members.error}</p>}
    {members?.data?.map((member) => <MembershipEditor key={member.userId} member={member}
      roles={roles} path={path + '/members'} scope={'workspace “' + workspace.name + '”'} refresh={refresh}
      editable={member.role !== 'OWNER' && (owner || member.role !== 'ADMIN')} />)}
    <section className="settings-actions" aria-label={'Invite to ' + workspace.name} ref={invitationSection} tabIndex={-1}>
      <h3>Invite to {workspace.name}</h3>
      <ActionForm className="inline-form" label={linkDelivery ? 'Create invitation link' : 'Send workspace invitation'} resetOnSuccess action={async (data) => {
        const boardId = field(data, 'boardId');
        const recipient = field(data, 'recipient').trim();
        const grant = {
          ...(linkDelivery ? recipientFields(recipient) : { email: recipient }), workspaceRole: field(data, 'role'),
          boardId: boardId || undefined, boardRole: boardId ? field(data, 'boardRole') : undefined,
        };
        setInviteLink(undefined);
        setCopyNotice('');
        if (linkDelivery) setInviteLink(await send<InvitationLink>(path + '/invitation-links', grant));
        else await send(path + '/invitations', grant);
        setInviteBoard('');
        return linkDelivery ? 'Invitation link created.' : 'Invitation sent.';
      }}>
        <label>{linkDelivery ? 'Email or username' : 'Email'}<input name="recipient" type={linkDelivery ? 'text' : 'email'}
          maxLength={254} required /></label>
        <Roles roles={roles} label="Workspace role" />
        {owner && <label>Delivery<select value={delivery} onChange={(event) => {
          setDelivery(event.target.value);
          setInviteLink(undefined);
          setCopyNotice('');
        }}><option value="email">Send email</option><option value="link">Create a private link</option></select></label>}
        {adminBoards.length > 0 && <>
          <label>Include a board<select name="boardId" value={includedBoard?.id ?? ''} onChange={(event) => setInviteBoard(event.target.value)}>
            <option value="">No board</option>
            {adminBoards.map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
          </select></label>
          {includedBoard && <Roles name="boardRole" roles={boardRoles} label="Board role" />}
        </>}
      </ActionForm>
      {owner && inviteLink && <div className="invitation-link">
        <p>Share this link privately with <strong>{inviteLink.email}</strong>. It can be used once and expires in 24 hours.</p>
        <label>Invitation link<input ref={linkInput} readOnly value={inviteLink.url} onFocus={(event) => event.target.select()} /></label>
        <button type="button" className="action-control action-secondary" onClick={async () => {
          try {
            await navigator.clipboard.writeText(inviteLink.url);
            setCopyNotice('Invitation link copied.');
          } catch {
            linkInput.current?.focus();
            linkInput.current?.select();
            setCopyNotice('The link is selected. Copy it using your browser or device controls.');
          }
        }}>Copy invitation link</button>
        {copyNotice && <p role="status">{copyNotice}</p>}
      </div>}
    </section>
    {owner && !!successors?.length && <section className="settings-actions settings-consequential" aria-label="Workspace ownership">
      <h3>Workspace ownership</h3>
      <ActionForm className="inline-form" label="Transfer ownership" emphasis="danger" describeConfirmation={(data) => {
        const successor = successors.find(({ userId }) => userId === field(data, 'userId'));
        if (successor) return 'Transfer ownership of “' + workspace.name + '” to ' + successor.email
          + '? They will become Owner and your role will change to Admin.';
      }} action={async (data) => {
        await send(path + '/ownership-transfer', { userId: field(data, 'userId') });
        refresh();
        return 'Ownership transferred.';
      }}>
        <label>New owner<select name="userId" defaultValue="" required>
          <option value="" disabled>Choose an active member</option>
          {successors.map((member) => <option key={member.userId} value={member.userId}>{member.email}</option>)}
        </select></label>
      </ActionForm>
    </section>}
  </section>;
}

function Roles({ roles, value = 'MEMBER', name = 'role', label = 'Role', accessibleLabel, onChange }: {
  roles: BoardRole[]; value?: WorkspaceRole; name?: string; label?: string; accessibleLabel?: string; onChange?: (role: WorkspaceRole) => void;
}) {
  return <label>{label}<select name={name} aria-label={accessibleLabel} defaultValue={onChange ? undefined : value} value={onChange ? value : undefined}
    onChange={onChange && ((event) => onChange(event.target.value as WorkspaceRole))}>
    {roles.map((role) => <option key={role} value={role}>{display(role)}</option>)}
  </select></label>;
}

function MembershipEditor({ member, roles, path, scope, refresh, editable = true }: {
  member: Member | BoardMember; roles: BoardRole[]; path: string; scope: string; refresh: () => void; editable?: boolean;
}) {
  const memberPath = path + '/' + member.userId;
  const edit = useVersionedEdit('/settings' + memberPath, { ...member, version: member.role + '/' + member.status },
    ({ role, status }) => ({ role, status }));
  const { role, status } = edit.values;
  const reducesAccess = (status === 'SUSPENDED' && member.status === 'ACTIVE')
    || roleRank[role as WorkspaceRole] < roleRank[member.role];
  const differences = () => edit.differences({ role: 'Role', status: 'Status' }, (_, value) => display(String(value)));
  if (!editable) return <div>
    <p>{member.email} · {display(member.role)} · {display(member.status)}</p>
    {edit.dirty && <>
      <p role="status">Your current access cannot save changes to this membership.</p>
      <EditConflict rows={differences()} />
      <button type="button" className="text-button" onClick={edit.discard}>Discard edits</button>
    </>}
  </div>;
  return <ActionForm className="inline-form member-row" label="Save changes" accessibleLabel={'Save changes for ' + member.email}
    emphasis={reducesAccess ? 'danger' : 'primary'} submitDisabled={edit.conflict || !edit.dirty}
    describeConfirmation={() => 'Change access for ' + member.email + ' on ' + scope + '? '
      + display(member.role) + ' · ' + display(member.status) + ' → ' + display(role) + ' · ' + display(status) + '.'
      + (status === 'SUSPENDED' ? ' This person will lose access in this scope.' : '')}
    action={async () => {
      try {
        await send(memberPath, { role, status, expectedRole: edit.base.role, expectedStatus: edit.base.status }, 'PATCH');
      } catch (error) {
        if (error instanceof ApiError && error.code === 'STALE_MEMBERSHIP') refresh();
        throw error;
      }
      edit.discard();
      refresh();
      return 'Membership updated.';
    }}>
    <p className="member-email">{member.email}</p>
    {'workspaceActive' in member && <p className="muted">{!member.workspaceActive || status === 'SUSPENDED' ? 'Effective board access · Inactive'
      : member.workspaceRole === 'VIEWER' ? 'Effective board access · Read-only because the workspace role is Viewer'
      : role === 'VIEWER' ? 'Effective board access · Read-only'
      : role === 'ADMIN' ? 'Effective board access · Manage and edit' : 'Effective board access · Edit'}</p>}
    <Roles roles={roles} value={role} accessibleLabel={'Role for ' + member.email + ' on ' + scope} onChange={(next) => edit.change('role', next)} />
    <label>Status<select name="status" aria-label={'Status for ' + member.email + ' on ' + scope}
      value={status} onChange={(event) => edit.change('status', event.target.value as Member['status'])}>
      <option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option>
    </select></label>
    {edit.conflict && <EditConflict rows={differences()} reapply={edit.reapply} />}
  </ActionForm>;
}

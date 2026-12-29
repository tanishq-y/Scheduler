import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { build } from 'vite';

const { output } = await build({ logLevel: 'silent', build: { write: false, modulePreload: false } });
const app = output.find(item => item.type === 'chunk' && item.isEntry).code;
const savedWithRefreshWarning = 'Saved. Couldn’t refresh the board.';
const board = { id: 'engineering', title: 'Engineering', canRead: true, canWrite: true, version: 0 };
const otherBoard = { id: 'qa', title: 'QA board', canRead: true, canWrite: false, version: 0 };
const todo = { id: 'todo', title: 'To do', category: 'TODO' };
const active = { id: 'active', title: 'In progress', category: 'ACTIVE' };
const title = 'Synthetic QA-02 card';
const body = 'Synthetic QA-02 comment';
const secondTitle = 'Another synthetic card';
const handoffTitle = 'Synthetic draft';
const email = 'asha@example.test';
const page = (items = []) => ({ items, next: null });
const time = (number) => '2026-12-20T00:00:' + String(number).padStart(2, '0') + 'Z';
const activity = (number) => ({ id: 'activity-' + number, actor: email, createdAt: time(number), summary: 'Activity ' + number });
const notice = (number) => ({ id: 'notice-' + number, eventType: 'CARD_CREATED', title: 'Notification ' + number,
  createdAt: time(number), readAt: null, workspaceId: 'pilot', boardId: 'engineering' });

function paginate(items, query, timestamp = 'createdAt') {
  const beforeAt = query.get('beforeAt');
  const beforeId = query.get('beforeId');
  const rows = items.filter(item => !beforeAt || item[timestamp] < beforeAt || (item[timestamp] === beforeAt && item.id < beforeId));
  const last = rows[1];
  return { items: rows.slice(0, 2), next: rows.length > 2 ? { beforeAt: last[timestamp], beforeId: last.id } : null };
}

function json(data, status = 200) {
  return Response.json(data, { status });
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

async function start(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://scheduler.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  window.scrollTo = (_x, y) => { window.scrollY = y; };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const server = {
    card: { id: 'fixture', columnId: todo.id, title, description: '', priority: 'NORMAL', labelIds: [], version: 0 },
    secondCard: { id: 'second', columnId: todo.id, title: secondTitle, description: '', priority: 'NORMAL', labelIds: [], version: 0 },
    createdCards: [],
    createRequests: 0,
    waitForCreate: undefined,
    draft: { id: 'draft', routeId: 'route', routeAlias: 'Engineering to QA', title: handoffTitle,
      brief: 'Original brief', deadline: '2030-01-04T17:00:00+05:30', timeZone: 'Asia/Kolkata', reason: 'Original reason', version: 0 },
    comments: [],
    moves: 0,
    posts: 0,
    edits: [],
    confirmations: 0,
    approveLeave: false,
    failBoardDirectory: false,
    boardActivity: [],
    handoffInbox: [],
    handoffReview: undefined,
    failHandoffRead: false,
    evidence: undefined,
    decisions: [],
    decisionResponseLost: false,
    staged: [],
    stagedReads: 0,
    holdStagedRead: undefined,
    uploadCount: 0,
    uploadOutcome: 'unknown',
    notifications: [],
    failOlderHistory: false,
    holdOlderHistory: undefined,
    historyReads: 0,
    sessionExpired: false,
    connections: 0,
    boardReads: 0,
    failBoard: false,
    failComments: false,
    outcome: 'saved',
    waitForWrite: undefined,
  };
  window.confirm = () => {
    server.confirmations += 1;
    return server.approveLeave;
  };
  function patch(key, input) {
    const { expectedVersion, ...fields } = JSON.parse(input);
    server.edits.push({ key, expectedVersion });
    if (server[key].version !== expectedVersion) {
      return json({ code: 'STALE_VERSION', message: 'This item changed. Reload it and try again.' }, 409);
    }
    server[key] = { ...server[key], ...fields, version: expectedVersion + 1 };
    return json(server[key]);
  }
  let stream;
  window.EventSource = class extends window.EventTarget {
    static CLOSED = 2;
    readyState = 0;
    constructor() {
      super();
      stream = this;
      server.connections += 1;
    }
    close() {
      this.readyState = 2;
    }
  };
  window.fetch = async (url, options = {}) => {
    const address = new URL(url, window.location.href);
    const path = address.pathname.replace('/api/v1', '');
    const query = address.searchParams;
    if (path.startsWith('/notifications/') && path.endsWith('/read')) {
      const id = path.split('/')[2];
      server.notifications = server.notifications.map(entry => entry.id === id ? { ...entry, readAt: time(55) } : entry);
      return new Response(null, { status: 204 });
    }
    if (path.startsWith('/cards/created-')) {
      const [, , id, detail] = path.split('/');
      if (detail === 'handoff-gates') return json({ blockingCount: 0, gates: [] });
      if (detail === 'attachments') return json([]);
      if (detail) return json(page());
      return json(server.createdCards.find(card => card.id === id));
    }
    switch (path) {
      case '/session': return server.sessionExpired ? json({ message: 'Signed out.' }, 401) : json({ email, userId: email });
      case '/csrf': return json({ headerName: 'X-CSRF-TOKEN', token: 'test' });
      case '/workspaces': return json([{ id: 'pilot', role: 'MEMBER', timeZone: 'UTC', name: 'Release Pilot' }]);
      case '/workspaces/pilot/boards':
        return server.failBoardDirectory ? json({ message: 'Board directory unavailable.' }, 503) : json([board, otherBoard]);
      case '/workspaces/pilot/handoffs': {
        const group = query.get('group');
        const grouped = server.handoffInbox.filter(item => {
          const itemGroup = item.status === 'ACCEPTED' || item.status === 'CANCELLED' ? 'CLOSED'
            : item.status === 'IN_PROGRESS' && item.yourSide === 'REQUESTER' ? 'WAITING' : 'NEEDS_YOU';
          return !group || itemGroup === group;
        });
        return json(paginate(grouped, query, 'updatedAt'));
      }
      case '/notifications': return json({ ...paginate(server.notifications, query), unreadCount: server.notifications.filter(entry => !entry.readAt).length });
      case '/boards/engineering': return json(board);
      case '/boards/engineering/activity':
        server.historyReads += 1;
        if (query.has('beforeAt')) {
          await server.holdOlderHistory;
          if (server.failOlderHistory) return json({ code: 'INVALID_CURSOR', message: 'The cursor is invalid.' }, 400);
        }
        return json(paginate(server.boardActivity, query));
      case '/boards/qa': return json(otherBoard);
      case '/boards/qa/kanban':
        await server.holdOtherBoard;
        return json({ board: otherBoard, canWrite: false, columns: [todo], cards: [], labels: [], assignees: [] });
      case '/boards/engineering/columns/todo/cards': {
        const id = 'created-' + ++server.createRequests;
        await server.waitForCreate;
        const card = { ...JSON.parse(options.body), id, columnId: todo.id, version: 0 };
        server.createdCards.push(card);
        return json(card, 201);
      }
      case '/boards/engineering/kanban': {
        server.boardReads += 1;
        const cards = [server.card, server.secondCard, ...server.createdCards];
        const search = query.get('q');
        if (search) await server.holdFilteredRead;
        return server.failBoard
          ? json({ code: 'UNAVAILABLE', message: 'Board refresh unavailable.' }, 503)
          : json({ board, canWrite: true, columns: [todo, active], labels: [], assignees: [],
            cards: server.filterBoard && search ? cards.filter(card => card.title.toLowerCase().includes(search.toLowerCase())) : cards,
            gateSummaries: server.handoffReview && { fixture: { blockingCount: 1, reviewHandoffId: server.handoffReview.id } } });
      }
      case '/handoffs/review':
        if (server.failHandoffRead) return json({ message: 'Handoff refresh unavailable.' }, 503);
        return server.handoffReview ? json(server.handoffReview) : json({ message: 'Unavailable' }, 404);
      case '/handoffs/review/evidence': return json(server.evidence);
      case '/handoffs/review/attachments': return json([]);
      case '/handoffs/review/evidence/attachments':
        if (options.method !== 'POST') {
          server.stagedReads += 1;
          const staged = [...server.staged];
          await server.holdStagedRead;
          return json(staged);
        }
        server.uploadCount += 1;
        if (server.uploadOutcome === 'unknown') throw new TypeError('Upload response lost');
        if (server.uploadOutcome === 'rejected') return json({ message: 'Invalid upload' }, 400);
        { const file = { id: options.body.get('uploadId'), filename: 'qa-smoke-v2.pdf', byteSize: 8 };
          server.staged.push(file);
          if (server.uploadOutcome === 'saved-response-lost') throw new TypeError('Upload response lost after saving');
          return json(file); }

      case '/handoffs/review/history': return json(page());
      case '/handoffs/review/evidence/approve': {
        const { deliveryId } = JSON.parse(options.body);
        server.decisions.push(deliveryId);
        server.evidence.acceptance = { deliveryRevisionId: deliveryId, approver: email };
        server.evidence.canApprove = false;
        server.handoffReview.status = 'ACCEPTED';
        if (server.decisionResponseLost) throw new TypeError('Response lost');
        return json({ id: deliveryId });
      }
      case '/cards/fixture': return options.method === 'PATCH' ? patch('card', options.body) : json(server.card);
      case '/cards/fixture/archive':
        (server.archives ??= []).push(JSON.parse(options.body));
        return json({ code: 'CARD_BLOCKED', message: 'A required handoff still blocks this card.' }, 409);
      case '/cards/second': return json(server.secondCard);
      case '/cards/fixture/attachments': return json([]);
      case '/cards/second/attachments': return json([]);
      case '/cards/fixture/handoff-gates': return json({ blockingCount: 0, gates: [] });
      case '/cards/second/handoff-gates': return json({ blockingCount: 0, gates: [] });
      case '/cards/fixture/activity': return json(page());
      case '/cards/second/activity':
      case '/cards/second/comments': return json(page());
      case '/boards/engineering/handoff-routes': return json([{ id: 'route', alias: 'Engineering to QA' }]);
      case '/boards/engineering/handoff-drafts': return json([server.draft]);
      case '/handoff-drafts/draft': return options.method === 'PATCH' ? patch('draft', options.body) : json(server.draft);
      case '/handoff-drafts/draft/attachments': return json([]);
      case '/cards/fixture/move':
        server.moves += 1;
        await server.waitForWrite;
        if (server.outcome === 'rejected') return json({ code: 'CARD_BLOCKED', message: 'A required handoff still blocks this card.' }, 409);
        server.card = { ...server.card, columnId: JSON.parse(options.body).columnId, version: server.card.version + 1 };
        if (server.outcome === 'unknown') throw new TypeError('Lost move response');
        return new Response(null, { status: 204 });
      case '/cards/fixture/comments':
        if (options.method !== 'POST') {
          return server.failComments ? json({ code: 'UNAVAILABLE', message: 'Comments unavailable.' }, 503) : json(page(server.comments));
        }
        server.posts += 1;
        await server.waitForWrite;
        if (server.outcome === 'rejected') return json({ code: 'CARD_ARCHIVED', message: 'This card has been archived.' }, 409);
        {
          const comment = { id: 'comment-' + server.posts, author: email, body: JSON.parse(options.body).body, createdAt: '2026-12-20T10:00:00Z' };
          server.comments.push(comment);
          if (server.outcome === 'unknown') throw new TypeError('Lost comment response');
          return json(comment, 201);
        }
      default: throw new Error('Unexpected API path ' + path);
    }
  };
  const button = name => [...document.querySelectorAll('button')].find(item => item.textContent === name);
  const text = () => document.body.textContent;
  async function reaches(check, message, timeout = 1000) {
    for (let elapsed = 0; elapsed < timeout; elapsed += 10) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(check(), message + '\n' + text());
  }
  function openCard() { button(title).click(); }
  function column() { return button(title).closest('.kanban-column').querySelector('h3').textContent; }
  function moveCard() {
    const columnSelect = [...document.querySelectorAll('select')].find(item => item.parentElement.textContent.startsWith('Move to column'));
    columnSelect.value = active.id;
    columnSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  function change(input, value) {
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
    set.call(input, value);
    input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }
  function setComment() {
    change(document.querySelector('textarea[name=body]'), body);
  }
  function incoming(data) {
    stream.dispatchEvent(new window.MessageEvent('refresh', { data }));
  }
  function connect() {
    stream.readyState = 1;
    stream.onopen?.();
  }
  function disconnect() {
    const previous = stream;
    previous.readyState = 2;
    return previous.onerror?.();
  }
  function online(value) {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value });
    window.dispatchEvent(new window.Event(value ? 'online' : 'offline'));
  }
  async function openDraft() {
    [...document.querySelectorAll('summary')].find(entry => entry.textContent === 'Draft a handoff').parentElement.open = true;
    await reaches(() => button('Preview ' + handoffTitle), 'The draft should appear');
    button('Preview ' + handoffTitle).click();
    await reaches(() => button('Update preview'), 'The existing draft should open');
    [...document.querySelectorAll('summary')].find(entry => entry.textContent === 'Edit draft').parentElement.open = true;
  }

  window.eval(app);
  await reaches(() => button(board.title), 'The board link should appear');
  button(board.title).click();
  await reaches(() => button(title), 'The card should appear');
  openCard();
  await reaches(() => button('Move card') && button('Post comment') && text().includes('No comments yet.'), 'Card controls should load');
  return { window, document, server, button, text, reaches, column, moveCard, setComment, change, incoming, connect, disconnect, online, openDraft };
}

test('zero board matches states the result and clearing resets inputs and ignores a late response', async t => {
  const { window, document, server, reaches, button, change, text } = await start(t);
  server.filterBoard = true;
  const controls = document.querySelector('form[aria-label="Board filters"]');
  const search = controls.elements.q;
  change(search, 'no matching card');
  change(controls.elements.status, 'DONE');
  change(controls.elements.dueBefore, '2030-01-02');
  button('Apply filters').click();
  await reaches(() => text().includes('No cards match your filters.') && !button(title), 'Render the confirmed empty result');
  const pending = deferred();
  server.holdFilteredRead = pending.promise;
  const reads = server.boardReads;
  change(search, 'late results');
  button('Apply filters').click();
  await reaches(() => server.boardReads === reads + 1 && text().includes('Updating board results…'), 'Report that the newer filters are loading');
  button('Clear filters').click();
  await reaches(() => button(title) && !text().includes('No cards match your filters.'), 'Restore the unfiltered cards');
  assert.deepEqual([...new document.defaultView.FormData(controls).values()], ['', '', '', '', '']);
  assert.equal(document.activeElement, search);
  pending.resolve();
  await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
  assert.equal(document.querySelector('.kanban-columns').getAttribute('aria-busy'), 'false');
  assert.ok(!text().includes('No cards match your filters.'));
  assert.ok(button(title));
});

test('card header actions focus their sections and keep the draft when navigating inside the card', async t => {
  const { document, button, change } = await start(t);
  const card = document.querySelector('[aria-label="Card detail"]');
  const titleField = card.querySelector('input[name=title]');
  change(titleField, 'Keep this draft while reading requirements');
  const links = card.querySelector('nav[aria-label="Card sections"]');
  for (const [label, heading] of [['Move', 'Move card'], ['Requirements', 'Handoff requirements'], ['Activity', 'Card activity']]) {
    assert.ok(links.contains(button(label)));
    button(label).click();
    assert.equal(document.activeElement.textContent, heading);
    assert.equal(titleField.value, 'Keep this draft while reading requirements');
  }
});

test('card actions distinguish save from archive and confirm the named archive before writing', async t => {
  const { document, server, button, change, reaches, text } = await start(t);
  const detail = document.querySelector('[aria-label="Card detail"]');
  const titleField = detail.querySelector('input[name=title]');
  assert.ok(button('Save card').matches('.action-primary:disabled'));
  change(titleField, 'Keep my draft through archive confirmation');
  assert.ok(button('Save card').matches('.action-primary:enabled'));
  assert.ok(button('Discard edits').matches('.action-secondary'));
  const archive = button('Archive card');
  assert.ok(archive.matches('.action-danger'));
  const prompt = () => detail.querySelector('[aria-label="Confirm archive card"]');
  archive.click();
  await reaches(prompt, 'Open the named confirmation');
  const confirmation = prompt();
  assert.match(confirmation.textContent, /Archive “Synthetic QA-02 card” on “Engineering”\?/);
  assert.match(confirmation.textContent, /Unsaved edits in this selection will be discarded/);
  assert.equal(document.activeElement, confirmation.querySelector('p'));
  button('Cancel').click();
  await reaches(() => !prompt(), 'Dismiss the confirmation without archiving');
  assert.equal(document.activeElement, archive);
  assert.equal(titleField.value, 'Keep my draft through archive confirmation');
  assert.equal(server.archives, undefined);
  archive.click();
  await reaches(prompt, 'Reopen the archive confirmation');
  assert.ok(button('Confirm archive card').matches('.action-danger-confirm'));
  button('Confirm archive card').click();
  await reaches(() => text().includes('A required handoff still blocks this card.'), 'Show the archive error in the card');
  assert.deepEqual(server.archives, [{ expectedVersion: 0 }]);
  assert.equal(titleField.value, 'Keep my draft through archive confirmation');
});

test('a confirmed move stays visible when the board refresh fails', async t => {
  const { server, reaches, text, button, column, moveCard } = await start(t);
  server.failBoard = true;
  moveCard();
  await reaches(() => !button('Move card').disabled, 'Destination selection should render');
  button('Move card').click();
  await reaches(() => server.boardReads === 2 && (text().includes(savedWithRefreshWarning) || text().includes('Board refresh unavailable.')), 'Board refresh should finish with a warning');
  assert.equal(column(), 'In progress');
  assert.ok(text().includes(savedWithRefreshWarning));
  assert.ok(button('Move card').matches(':disabled'));
  server.failBoard = false;
  button('Refresh board').click();
  await reaches(() => !text().includes(savedWithRefreshWarning), 'The board refresh should clear the warning');
  assert.equal(column(), 'In progress');
  assert.equal(server.moves, 1);
});

test('a rejected move leaves the original column and shows the rejection', async t => {
  const { server, reaches, text, button, column, moveCard } = await start(t);
  server.outcome = 'rejected';
  moveCard();
  await reaches(() => !button('Move card').disabled, 'Destination selection should render');
  button('Move card').click();
  await reaches(() => text().includes('A required handoff still blocks this card.'), 'Show the server rejection');
  assert.equal(column(), 'To do');
  assert.equal(server.moves, 1);
  assert.ok(!text().includes(savedWithRefreshWarning));
});

test('an uncertain move reconciles from the board without sending it again', async t => {
  const { server, reaches, text, button, column, moveCard } = await start(t);
  server.outcome = 'unknown';
  server.failBoard = true;
  moveCard();
  await reaches(() => !button('Move card').disabled, 'Destination selection should render');
  button('Move card').click();
  await reaches(() => text().includes('Checking whether the move saved'), 'Show that the move outcome is uncertain');
  assert.ok(button('Move card').matches(':disabled'));
  server.failBoard = false;
  button('Refresh board').click();
  await reaches(() => column() === 'In progress', 'Use the committed server position after refresh');
  assert.equal(server.moves, 1);
});

test('a confirmed comment remains visible once and clears its draft when the board read fails', async t => {
  const { document, server, reaches, text, button, setComment } = await start(t);
  server.failBoard = true;
  server.failComments = true;
  setComment();
  button('Post comment').click();
  await reaches(() => text().includes(savedWithRefreshWarning) || text().includes('Board refresh unavailable.'), 'Board refresh should finish with a warning');
  assert.equal(document.querySelector('textarea[name=body]').value, '');
  assert.ok(text().includes(savedWithRefreshWarning));
  assert.equal([...document.querySelectorAll('.comment-body')].filter(item => item.textContent === body).length, 1);
  server.failBoard = false;
  server.failComments = false;
  button('Refresh board').click();
  await reaches(() => !text().includes(savedWithRefreshWarning) && !text().includes('Comments unavailable.'), 'Refresh should reconcile the comment and clear the warning');
  assert.equal([...document.querySelectorAll('.comment-body')].filter(item => item.textContent === body).length, 1);
  assert.equal(server.posts, 1);
});

test('a rejected comment keeps the text and shows the server reason', async t => {
  const { document, server, reaches, text, button, setComment } = await start(t);
  server.outcome = 'rejected';
  setComment();
  button('Post comment').click();
  await reaches(() => text().includes('This card has been archived.'), 'Show the server rejection');
  assert.equal(document.querySelector('textarea[name=body]').value, body);
  assert.equal(server.comments.length, 0);
  assert.equal(server.posts, 1);
});

test('an uncertain comment requires a read before another write and blocks duplicate submissions', async t => {
  const { window, document, server, reaches, text, button, setComment } = await start(t);
  server.outcome = 'unknown';
  const writing = deferred();
  server.waitForWrite = writing.promise;
  setComment();
  const form = button('Post comment').form;
  form.requestSubmit();
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await reaches(() => server.posts > 0, 'The write should start');
  writing.resolve();
  await reaches(() => text().includes('Checking whether this comment saved'), 'Show that the comment outcome is uncertain');
  assert.equal(server.posts, 1);
  assert.ok(!button('Post as new comment'));
  assert.equal(document.querySelector('textarea[name=body]').value, body);
  server.failComments = true;
  button('Refresh comments').click();
  await reaches(() => text().includes('Comments unavailable.') && !button('Refresh comments').disabled,
    'A failed check should leave the comment locked');
  assert.ok(!button('Post as new comment'));
  server.failComments = false;
  button('Refresh comments').click();
  await reaches(() => button('Post as new comment'), 'Offer another write only after reloading comments');
  assert.equal([...document.querySelectorAll('.comment-body')].filter(item => item.textContent === body).length, 1);
  assert.equal(server.posts, 1);
});

test('an incoming card update preserves one editor and blocks an unreviewed overwrite', async t => {
  const { document, server, button, reaches, change, incoming } = await start(t);
  const input = () => document.querySelector('[aria-label="Card detail"] input[name=title]');
  change(input(), 'My unsaved card title');
  server.card = { ...server.card, title: 'Saved by another session', description: 'Another session also changed the description', version: 1 };
  incoming('board');
  await reaches(() => document.querySelector('[aria-label="Card detail"] h2').textContent === server.card.title, 'The card should receive the new server version');
  assert.equal(document.querySelectorAll('[aria-label="Card detail"] input[name=title]').length, 1);
  assert.equal(input().value, 'My unsaved card title');
  assert.ok(button('Save card').matches(':disabled'));
  const comparison = button('Reapply my edits').closest('details');
  comparison.open = true;
  assert.ok(comparison.textContent.includes('Saved by another session'));
  assert.ok(comparison.textContent.includes('My unsaved card title'));
  assert.equal(server.edits.length, 0);
  button('Reapply my edits').click();
  await reaches(() => !button('Save card').disabled, 'Permit saving after explicit reapplication');
  assert.equal(document.querySelector('[aria-label="Card detail"] textarea[name=description]').value, server.card.description);
  button('Save card').click();
  await reaches(() => document.body.textContent.includes('Card saved.'), 'The reviewed card edit should save');
  assert.equal(server.card.title, 'My unsaved card title');
  assert.equal(server.card.description, 'Another session also changed the description');
  assert.equal(server.card.version, 2);
  assert.deepEqual(server.edits, [{ key: 'card', expectedVersion: 1 }]);
  assert.equal(button('Discard edits'), undefined);
});

test('an incoming handoff update preserves the private brief and reason', async t => {
  const { document, server, button, reaches, change, incoming, openDraft } = await start(t);
  await openDraft();
  const edit = name => document.querySelector('.handoff-setting [name=' + name + ']');
  change(edit('brief'), 'My unsaved brief');
  change(edit('reason'), 'My unsaved reason');
  server.draft = { ...server.draft, title: 'Saved handoff title', brief: 'Saved brief from another session',
    reason: 'Saved reason', version: 1, deadline: '2030-01-05T12:30:00+05:30' };
  incoming('handoff');
  await reaches(() => document.body.textContent.includes(server.draft.brief), 'The shared preview should receive the new server version');
  assert.equal(edit('brief').value, 'My unsaved brief');
  assert.equal(edit('reason').value, 'My unsaved reason');
  assert.ok(button('Update preview').disabled);
  assert.ok(button('Publish handoff').disabled);
  button('Reapply my edits').closest('details').open = true;
  button('Reapply my edits').click();
  await reaches(() => !button('Update preview').disabled, 'Allow the reviewed handoff edit');
  button('Update preview').click();
  await reaches(() => document.body.textContent.includes('Draft saved.'), 'The reviewed handoff should save');
  assert.equal(server.draft.brief, 'My unsaved brief');
  assert.equal(server.draft.reason, 'My unsaved reason');
  assert.equal(server.draft.title, 'Saved handoff title');
  assert.equal(server.draft.deadline, '2030-01-05T12:30:00+05:30');
  assert.equal(server.draft.timeZone, 'Asia/Kolkata');
  assert.deepEqual(server.edits, [{ key: 'draft', expectedVersion: 1 }]);
});

test('a clean card and a clean handoff follow incoming versions', async t => {
  const { document, server, reaches, incoming, openDraft, text } = await start(t);
  await openDraft();
  server.card = { ...server.card, description: 'Server card description', version: 1 };
  server.draft = { ...server.draft, brief: 'Server handoff brief', version: 1 };
  incoming('board');
  await reaches(() => document.querySelector('textarea[name=description]').value === server.card.description
    && document.querySelector('.handoff-setting textarea[name=brief]').value === server.draft.brief,
  'Both clean forms should take the new values');
  assert.ok(!text().includes('Updated by a teammate.'));
  assert.equal(server.confirmations, 0);
});

test('leaving an edited card prompts before switching items or closing', async t => {
  const { window, document, server, button, reaches, change } = await start(t);
  const titleField = () => document.querySelector('[aria-label="Card detail"] input[name=title]');
  change(titleField(), 'Keep typing this title');
  await reaches(() => button('Discard edits'), 'Set the dirty navigation guard');
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), false);
  button(secondTitle).click();
  button('Close card').click();
  assert.equal(server.confirmations, 2);
  assert.equal(titleField().value, 'Keep typing this title');
  server.approveLeave = true;
  button(secondTitle).click();
  await reaches(() => titleField()?.value === secondTitle, 'Accept the discard and open the other card');
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), true);
  button(title).click();
  await reaches(() => titleField()?.value === title, 'Return to the saved title');
});

test('adding a card protects the current title and any edits made while creation is pending', async t => {
  const { document, server, button, reaches, change } = await start(t);
  const titleField = () => document.querySelector('[aria-label="Card detail"] input[name=title]');
  const newTitle = button('Add card').closest('form').querySelector('input[name=title]');
  change(titleField(), 'Keep my unsaved title');
  change(newTitle, 'New synthetic card');
  button('Add card').click();
  assert.equal(server.confirmations, 1);
  assert.equal(server.createRequests, 0);
  assert.equal(titleField().value, 'Keep my unsaved title');
  assert.equal(newTitle.value, 'New synthetic card');

  server.approveLeave = true;
  const write = deferred();
  server.waitForCreate = write.promise;
  button('Add card').click();
  await reaches(() => server.createRequests === 1, 'Start the confirmed creation');
  change(titleField(), 'New edit while creation is pending');
  write.resolve();
  await reaches(() => button('New synthetic card'), 'The created card appears on the board');
  assert.equal(titleField().value, 'New edit while creation is pending');

  change(newTitle, 'Open after discarding');
  button('Add card').click();
  await reaches(() => titleField()?.value === 'Open after discarding', 'Open the new card after accepting the discard');
  assert.equal(server.createRequests, 2);
  assert.equal(server.confirmations, 3);
  assert.equal(server.card.title, title);
});

test('a stale save uses the original version and keeps the draft for comparison', async t => {
  const { document, server, button, reaches, change, text } = await start(t);
  const input = document.querySelector('[aria-label="Card detail"] input[name=title]');
  change(input, 'My unsaved title before conflicting save');
  server.card = { ...server.card, title: 'Newer committed title', version: 1 };
  button('Save card').click();
  await reaches(() => text().includes('Updated by a teammate.'), 'Reload the conflict after the server rejects the original version');
  assert.deepEqual(server.edits, [{ key: 'card', expectedVersion: 0 }]);
  assert.equal(server.card.title, 'Newer committed title');
  assert.equal(input.value, 'My unsaved title before conflicting save');
  assert.ok(button('Save card').disabled);
  button('Discard edits').click();
  await reaches(() => input.value === 'Newer committed title', 'Explicit discard should restore the saved title');
});

test('a temporary board directory failure keeps the editor mounted', async t => {
  const { document, server, reaches, change, incoming, text } = await start(t);
  const description = document.querySelector('textarea[name=description]');
  change(description, 'Unsaved even when the board list cannot refresh');
  server.failBoardDirectory = true;
  incoming('board');
  await reaches(() => text().includes('Board directory unavailable.'), 'Show the directory refresh failure');
  assert.equal(document.querySelector('textarea[name=description]'), description);
  assert.equal(description.value, 'Unsaved even when the board list cannot refresh');
});

test('live board refresh retains the complete loaded history when records arrive at the top', async t => {
  const { server, button, reaches, text, incoming } = await start(t);
  server.boardActivity = [4, 3, 2, 1].map(activity);
  button('Board activity').click();
  await reaches(() => button('Load older entries'), 'Load the first board history page');
  button('Load older entries').click();
  await reaches(() => text().includes('Activity 1'), 'Load the older board history page');
  server.boardActivity = [8, 7, 6, 5, 4, 3, 2, 1].map(activity);
  incoming('board');
  await reaches(() => text().includes('Activity 8'), 'Display the latest board history');
  assert.deepEqual(text().match(/Activity [1-8]/g), [8, 7, 6, 5, 4, 3, 2, 1].map(n => 'Activity ' + n));
});

test('marking a notification on an older page reconciles the count and keeps focus in its row', async t => {
  const { document, server, button, reaches, text, incoming } = await start(t);
  server.notifications = [4, 3, 2, 1].map(notice);
  document.querySelector('nav[aria-label="Workspace views"] a[href*="notifications"]').click();
  incoming('message');
  await reaches(() => button('Load older notifications'), 'Load the first notifications page');
  button('Load older notifications').click();
  await reaches(() => text().includes('Notification 1'), 'Load the older notification');
  const older = () => [...document.querySelectorAll('.notifications li')].find(row => row.textContent.includes('Notification 1'));
  const row = older();
  const mark = [...row.querySelectorAll('button')].find(item => item.textContent === 'Mark read');
  assert.equal(row.querySelector('.action-primary').textContent, 'Open board');
  assert.ok(mark.matches('.action-secondary'));
  mark.focus();
  mark.click();
  assert.equal(document.activeElement, row, 'Move focus before the submit button becomes disabled');
  await reaches(() => document.querySelector('.notification-heading').textContent.includes('3 unread'), 'Reconcile the authoritative unread count');
  assert.equal(older(), row, 'The old notification must still be visible');
  assert.ok(!older().textContent.includes('Unread'));
  assert.equal(document.activeElement, row, 'Keep focus while the Mark read action disappears');
});

test('workspace navigation isolates boards, handoffs, settings and notifications; notification review returns to its origin', async t => {
  const { document, server, reaches, incoming } = await start(t);
  reviewFixture(server);
  server.notifications = [{ ...notice(1), handoffId: 'review', title: 'Review notification' }];
  incoming('message');
  const nav = view => document.querySelector('nav[aria-label="Workspace views"] a[href*="view=' + view + '"]');
  const shown = view => {
    const node = document.querySelector('[data-workspace-view="' + view + '"]');
    return !!node && !node.closest('[hidden]');
  };
  await reaches(() => nav('notifications')?.textContent.includes('1'), 'Unread badge is visible in the navigation');
  assert.equal(shown('boards'), true);
  assert.equal(shown('notifications'), false);
  nav('handoffs').click();
  await reaches(() => shown('handoffs'), 'Show only Handoffs');
  assert.equal(shown('boards'), false);
  assert.equal(shown('notifications'), false);
  nav('settings').click();
  await reaches(() => shown('settings'), 'Show only Settings');
  assert.equal(shown('handoffs'), false);
  assert.equal(shown('notifications'), false);
  nav('notifications').click();
  await reaches(() => shown('notifications'), 'Show only Notifications');
  assert.equal(shown('workspace'), false);
  const trigger = [...document.querySelectorAll('.notifications button')].find(node => node.textContent.trim() === 'Open handoff');
  assert.ok(trigger);
  trigger.click();
  await reaches(() => document.querySelector('dialog[open] .review-back'), 'Open the dedicated review with Back');
  const review = document.querySelector('dialog[open]');
  const heading = review.querySelector('h2');
  assert.equal(document.activeElement, heading);
  assert.deepEqual([...review.querySelectorAll('header h2, header button')].slice(1).map(node => node.textContent.trim()),
    ['\u2190 Back', 'Refresh handoff']);
  document.querySelector('dialog[open] .review-back').click();
  await reaches(() => shown('notifications') && !document.querySelector('dialog[open]') && document.activeElement === trigger, 'Back returns to the notification and restores focus');
  nav('boards').click();
  await reaches(() => shown('boards'), 'Return to Boards');
  assert.equal(shown('notifications'), false);
});

test('opening a board notification focuses the board and Back restores the notification action', async t => {
  const { window, document, server, reaches, button, incoming } = await start(t);
  const slow = deferred();
  server.holdOtherBoard = slow.promise;
  server.notifications = [{ ...notice(1), boardId: otherBoard.id, boardTitle: otherBoard.title }];
  incoming('message');
  document.querySelector('nav[aria-label="Workspace views"] a[href*="view=notifications"]').click();
  await reaches(() => button('Open board'), 'Show the board notification');
  const open = button('Open board');
  open.focus();
  open.click();
  await reaches(() => document.activeElement.id === 'workspace-boards-heading', 'Focus the Boards heading while the destination loads');
  slow.resolve();
  await reaches(() => document.activeElement === document.querySelector('.kanban h2'), 'Focus the loaded board heading');
  assert.equal(document.activeElement.textContent, otherBoard.title);
  window.history.back();
  await reaches(() => document.activeElement === open, 'Return focus to the original notification action');
});

test('an offline and online cycle preserves an unsaved edit and refreshes the open board', async t => {
  const { document, server, reaches, text, connect, online, change } = await start(t);
  const titleField = () => document.querySelector('[aria-label="Card detail"] input[name=title]');
  connect();
  await reaches(() => text().includes('Live'), 'Announce the connected event stream');
  change(titleField(), 'Unsubmitted card edit');
  online(false);
  await reaches(() => text().includes('Updates paused'), 'Show that live updates are paused');
  server.card = { ...server.card, title: 'Saved during disconnect', version: 1 };
  online(true);
  await reaches(() => text().includes('Reconnecting'), 'Announce the connection attempt');
  connect();
  await reaches(() => text().includes('Updated by a teammate.'), 'Refresh the selected editor after reconnect');
  assert.equal(titleField().value, 'Unsubmitted card edit');
  assert.ok(text().includes('Live'));
});

test('inbox groups preserve older authorized rows across a refresh and move a closed item to Closed', async t => {
  const { document, server, button, reaches, incoming } = await start(t);
  document.querySelector('nav[aria-label="Workspace views"] a[href*="handoffs"]').click();
  const handoff = (id) => ({ id: 'handoff-' + id, title: 'Handoff ' + id, status: 'IN_PROGRESS', yourSide: 'REQUESTER', updatedAt: time(id) });
  const waiting = () => document.getElementById('inbox-results-WAITING');
  const names = () => [...waiting().querySelectorAll('.history-list button')].map(item => item.textContent);
  const older = () => [...waiting().querySelectorAll('button')].find(item => item.textContent === 'Load older entries');
  server.handoffInbox = [5, 4, 3, 2, 1].map(handoff);
  incoming('handoff');
  await reaches(() => button('View Waiting'), 'An empty Needs you explains the state and offers Waiting');
  button('View Waiting').click();
  await reaches(() => older(), 'Load the first handoff page');
  older().click();
  await reaches(() => names().includes('Handoff 2'), 'Read an older handoff page');
  older().click();
  await reaches(() => names().includes('Handoff 1'), 'Open the older handoff range');
  server.handoffInbox = [{ ...handoff(1), status: 'ACCEPTED', updatedAt: time(6) }, handoff(5), handoff(4), handoff(2)];
  incoming('access');
  await reaches(() => names().length === 3, 'Refresh the ordered, currently authorized handoff range');
  assert.deepEqual(names(), ['Handoff 5', 'Handoff 4', 'Handoff 2']);
  button('Closed').click();
  await reaches(() => document.getElementById('inbox-results-CLOSED').textContent.includes('Handoff 1'), 'The completed handoff appears in Closed');
});

function reviewFixture(server) {
  server.handoffReview = { id: 'review', workspaceId: 'pilot', title: 'Release handoff', brief: 'Release review',
    status: 'IN_REVIEW', yourSide: 'REQUESTER', pending: null, committed: { deadline: time(10), timeZone: 'UTC' },
    participants: [{ side: 'REQUESTER', email }, { side: 'FULFILLER', email: 'ravi@example.test' }] };
  server.handoffInbox = [{ ...server.handoffReview, updatedAt: time(10) }];
  server.evidence = { currentDeliveryId: 'revision-two', acceptance: null, canApprove: true, revisions: [2, 1].map(number => ({
    id: number === 2 ? 'revision-two' : 'revision-one', revisionNumber: number, submitter: 'ravi@example.test',
    description: 'Synthetic QA evidence', createdAt: time(number), files: [{ id: 'file-' + number, filename: 'same-name.pdf', byteSize: 5 }],
  })) };
}

test('one board click opens the same review as the inbox and closing restores board focus and filters', async t => {
  const { window, document, server, button, reaches, change, incoming } = await start(t);
  reviewFixture(server);
  server.handoffReview.pending = { id: 'pending-proposal', revision: 2, deadline: time(15), timeZone: 'UTC',
    proposer: email, proposerSide: 'REQUESTER', reason: 'Allow time for the release' };
  const search = document.querySelector('input[name=q]');
  change(search, 'release');
  button('Apply filters').click();
  incoming('board');
  await reaches(() => button('Open handoff review'), 'The board offers a direct review link');
  window.scrollY = 160;
  const trigger = button('Open handoff review');
  trigger.focus();
  trigger.click();
  await reaches(() => button('Approve v2'), 'Open the current review without visiting the inbox');
  const panel = () => document.querySelector('dialog[open]');
  const actions = panel().querySelector('[aria-label="Next actions"]');
  assert.match(actions.textContent, /Deadline decisionravi@example\.test/);
  assert.match(actions.textContent, /Evidence decisionasha@example\.testReview v2\. same-name\.pdf/);
  assert.match(panel().textContent, /Agreed deadline/);
  assert.match(panel().textContent, /Pending deadline proposal/);
  assert.match(panel().textContent, /same-name\.pdf/);
  const reviewGrid = panel().querySelector('.review-grid');
  assert.deepEqual([...reviewGrid.children].map(node => node.getAttribute('aria-label')),
    ['Current delivery evidence', 'Evidence revisions', 'Handoff requirement']);
  const activityDisclosure = panel().querySelector('.review-activity');
  assert.equal(activityDisclosure.open, false, 'Full activity is collapsed by default');
  activityDisclosure.open = true;
  assert.equal(activityDisclosure.open, true);
  server.failHandoffRead = true;
  button('Refresh handoff').click();
  await reaches(() => panel().textContent.includes('Couldn’t refresh the handoff.'), 'Announce the failed refresh');
  assert.match(panel().textContent, /Agreed deadline/);
  assert.match(panel().textContent, /same-name\.pdf/);
  assert.equal(button('Approve v2').disabled, true);
  assert.equal(activityDisclosure.open, true, 'Activity remains open on refresh');
  server.failHandoffRead = false;
  button('Refresh handoff').click();
  await reaches(() => button('Approve v2')?.disabled === false, 'Enable decisions after a fresh read');
  button('← Back').click();
  await reaches(() => !panel() && document.activeElement === trigger, 'Close restores focus to the board trigger');
  assert.equal(window.scrollY, 160);
  document.querySelector('nav[aria-label="Workspace views"] a[href*="handoffs"]').click();
  await reaches(() => button('Release handoff'), 'Load the handoff inbox');
  button('Release handoff').click();
  await reaches(() => button('Approve v2'), 'The inbox opens the same review');
  assert.equal(panel().querySelector('h2').textContent, 'Release handoff');
  server.handoffReview.status = 'IN_PROGRESS';
  server.handoffInbox[0] = { ...server.handoffInbox[0], status: 'IN_PROGRESS' };
  incoming('handoff');
  await reaches(() => !document.querySelector('#inbox-results-NEEDS_YOU .history-list'), 'The selected item moves to Waiting');
  assert.equal(panel().querySelector('h2').textContent, 'Release handoff');
  button('← Back').click();
  await reaches(() => !panel() && document.activeElement === button('Needs you'), 'A moved row returns focus to its group control');
  document.querySelector('nav[aria-label="Workspace views"] a[href*="boards"]').click();
  await reaches(() => window.scrollY === 160, 'Returning to Boards restores scroll');
  assert.equal(document.querySelector('input[name=q]'), search);
  assert.equal(search.value, 'release');
});

test('Back, Escape, and browser Back guard an unsent evidence summary and preserve staged files', async t => {
  const { window, document, server, button, reaches, change, incoming } = await start(t);
  reviewFixture(server);
  server.handoffReview.status = 'IN_PROGRESS';
  server.handoffReview.yourSide = 'FULFILLER';
  server.handoffInbox[0] = { ...server.handoffInbox[0], ...server.handoffReview };
  server.staged = [{ id: 'staged-one', filename: 'qa-smoke-v2.pdf', byteSize: 8 }];
  incoming('board');
  await reaches(() => button('Open handoff review'), 'Open the QA handoff');
  const open = button('Open handoff review');
  open.focus();
  open.click();
  await reaches(() => button('Upload or submit evidence'), 'Show the evidence preparation action');
  button('Upload or submit evidence').click();
  const review = document.querySelector('dialog[open]');
  const summary = () => review.querySelector('textarea[name=description]');
  await reaches(summary, 'Load the evidence form');
  change(summary(), 'Keep the unsent evidence summary');
  const reviewUrl = window.location.href;
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), false);

  button('\u2190 Back').click();
  await reaches(() => server.confirmations === 1, 'Guard the review Back action');
  assert.equal(window.location.href, reviewUrl);
  assert.equal(window.history.state.review, true);
  assert.equal(summary().value, 'Keep the unsent evidence summary');

  review.dispatchEvent(new window.Event('cancel', { cancelable: true }));
  await reaches(() => server.confirmations === 2, 'Guard Escape');
  assert.equal(window.location.href, reviewUrl);
  assert.equal(summary().value, 'Keep the unsent evidence summary');

  window.history.back();
  await reaches(() => server.confirmations === 3, 'Guard browser Back');
  assert.equal(window.location.href, reviewUrl);
  assert.equal(summary().value, 'Keep the unsent evidence summary');
  assert.ok(review.querySelector('[href="/api/v1/files/staged-one"]'));

  server.approveLeave = true;
  button('\u2190 Back').click();
  await reaches(() => !document.querySelector('dialog[open]') && document.activeElement === open, 'Restore the origin after discarding');
  assert.equal(server.confirmations, 4);
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), true);
  open.click();
  await reaches(() => button('Upload or submit evidence'), 'Reopen the same evidence form');
  button('Upload or submit evidence').click();
  const reopened = document.querySelector('dialog[open]');
  await reaches(() => reopened.querySelector('[href="/api/v1/files/staged-one"]'), 'Previously staged file remains');
  assert.equal(reopened.querySelector('textarea[name=description]').value, '');
});

test('unknown upload blocks retries until the attachment list is checked and retains the evidence draft', async t => {
  const { window, document, server, button, reaches, change, incoming } = await start(t);
  reviewFixture(server);
  server.handoffReview.status = 'IN_PROGRESS';
  server.handoffReview.yourSide = 'FULFILLER';
  server.handoffInbox[0] = { ...server.handoffInbox[0], ...server.handoffReview };
  incoming('board');
  await reaches(() => button('Open handoff review'), 'Open the QA handoff');
  button('Open handoff review').click();
  await reaches(() => button('Upload or submit evidence'), 'Show the submit panel');
  button('Upload or submit evidence').click();
  await reaches(() => document.querySelector('dialog[open] input[type=file]'), 'Show staged upload form');
  const reviewDialog = document.querySelector('dialog[open]');
  const draft = reviewDialog.querySelector('textarea[name=description]');
  change(draft, 'Retain this exact draft');
  const fileInput = reviewDialog.querySelector('input[type=file]');
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [new window.File(['test'], 'qa-smoke-v2.pdf', { type: 'application/pdf' })] });
  fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  await reaches(() => [...reviewDialog.querySelectorAll('button')].some((button) => button.textContent === 'Upload file' && !button.disabled),
    'Enable upload after file selection');
  await reaches(() => button('Submit evidence revision')?.disabled, 'A selected file must be staged before submission');
  // JSDOM does not model a full native file chooser; submit the form event explicitly.
  fileInput.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await reaches(() => button('Retry upload')?.disabled, 'Unknown upload must block retry');
  assert.equal(server.uploadCount, 1);
  assert.equal(draft.value, 'Retain this exact draft');
  const check = button('Check uploaded files');
  check.focus();
  check.click();
  await reaches(() => button('Retry upload')?.disabled === false, 'Enable explicit retry only after list check');
  assert.equal(document.activeElement, button('Retry upload'));
  assert.equal(server.uploadCount, 1);
  assert.equal(reviewDialog.querySelector('textarea[name=description]').value, 'Retain this exact draft');
  server.uploadOutcome = 'saved';
  fileInput.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await reaches(() => server.staged.length === 1, 'Retry stages one file');
  assert.equal(server.uploadCount, 2);
});

test('checking a saved upload publishes the same attachment read and clears the duplicate retry', async t => {
  const { window, document, server, button, reaches, change, incoming } = await start(t);
  reviewFixture(server);
  server.handoffReview.status = 'IN_PROGRESS';
  server.handoffReview.yourSide = 'FULFILLER';
  server.handoffInbox[0] = { ...server.handoffInbox[0], ...server.handoffReview };
  server.uploadOutcome = 'saved-response-lost';
  incoming('board');
  await reaches(() => button('Open handoff review'), 'Open the QA handoff');
  button('Open handoff review').click();
  await reaches(() => button('Upload or submit evidence'), 'Show the submit panel');
  button('Upload or submit evidence').click();
  const review = document.querySelector('dialog[open]');
  await reaches(() => review.querySelector('input[type=file]'), 'Load the attachment list');
  const draft = review.querySelector('textarea[name=description]');
  change(draft, 'Keep this draft through upload recovery');
  const input = review.querySelector('input[type=file]');
  Object.defineProperty(input, 'files', { value: [new window.File(['test-pdf'], 'qa-smoke-v2.pdf')] });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await reaches(() => [...review.querySelectorAll('button')].some((button) => button.textContent === 'Upload file' && !button.disabled),
    'Enable upload after file selection');
  await reaches(() => button('Submit evidence revision')?.disabled, 'A selected file must block submission');
  input.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await reaches(() => button('Retry upload')?.disabled, 'Prevent a duplicate while the response is unknown');
  assert.equal(server.staged.length, 1);
  const reads = server.stagedReads;
  const ready = deferred();
  server.holdStagedRead = ready.promise;
  const check = button('Check uploaded files');
  check.focus();
  check.click();
  await reaches(() => server.stagedReads === reads + 1, 'Wait for the explicit attachment read');
  assert.match(check.closest('form').querySelector('[role=status]').textContent, /Working/);
  assert.equal(button('Retry upload').disabled, true);
  const stagedLink = `[href="/api/v1/files/${server.staged[0].id}"]`;
  assert.equal(review.querySelector(stagedLink), null);
  ready.resolve();
  await reaches(() => review.querySelector(stagedLink), 'Render the checked file directly');
  assert.equal(server.stagedReads, reads + 1);
  assert.equal(server.uploadCount, 1);
  assert.equal(button('Retry upload'), undefined);
  assert.match(document.activeElement.textContent, /A matching upload is already in the attachment list/);
  assert.equal(review.querySelector('input[type=file]').files.length, 0);
  assert.equal(draft.value, 'Keep this draft through upload recovery');
});

test('change-request actions put the submit button before Cancel in keyboard order', async t => {
  const { document, server, button, reaches, incoming } = await start(t);
  reviewFixture(server);
  incoming('board');
  await reaches(() => button('Open handoff review'), 'The review link should appear');
  button('Open handoff review').click();
  await reaches(() => button('Request changes'), 'Show the evidence review actions');
  button('Request changes').click();
  await reaches(() => button('Send change request'), 'Show the change-request form');
  const form = button('Send change request').form;
  assert.deepEqual([...form.querySelectorAll('button')].map(control => control.textContent), ['Send change request', 'Cancel']);
  form.querySelector('button[type=button]').click();
  await reaches(() => document.activeElement === button('Request changes'), 'Cancel returns focus to Request changes');
});

test('approval refuses a superseded UUID and checks a lost approval receipt without repeating the write', async t => {
  const { server, button, text, reaches, incoming } = await start(t);
  reviewFixture(server);
  incoming('board');
  await reaches(() => button('Open handoff review'), 'The review link should appear');
  button('Open handoff review').click();
  await reaches(() => button('Approve v2'), 'The original current revision should appear');
  button('Approve v2').click();
  await reaches(() => button('Confirm approval'), 'Show the specific revision confirmation');
  server.evidence.currentDeliveryId = 'revision-three';
  server.evidence.revisions.unshift({ ...server.evidence.revisions[0], id: 'revision-three', revisionNumber: 3 });
  button('Confirm approval').click();
  await reaches(() => text().includes('A newer revision is available'), 'Refresh the stale review without approving');
  assert.deepEqual(server.decisions, []);
  button('Cancel').click();
  await reaches(() => button('Approve v3'), 'Offer the replacement revision');
  button('Approve v3').click();
  await reaches(() => button('Confirm approval'), 'Confirm the replacement revision explicitly');
  server.decisionResponseLost = true;
  button('Confirm approval').click();
  await reaches(() => button('Check save status'), 'Offer a read after an unknown outcome');
  assert.deepEqual(server.decisions, ['revision-three']);
  button('Check save status').click();
  await reaches(() => text().includes('Revision 3 approved.'), 'Confirm the saved revision from a fresh read');
  assert.deepEqual(server.decisions, ['revision-three']);
});

test('an unavailable history cursor keeps the rows until the user refreshes explicitly', async t => {
  const { server, button, reaches, text, incoming } = await start(t);
  server.boardActivity = [5, 4, 3, 2, 1].map(activity);
  button('Board activity').click();
  await reaches(() => button('Load older entries'), 'Load board history');
  button('Load older entries').click();
  await reaches(() => text().includes('Activity 2'), 'Load the older page');
  server.failOlderHistory = true;
  server.boardActivity.unshift(activity(6));
  incoming('board');
  await reaches(() => button('Refresh history'), 'Offer an explicit cursor restart');
  assert.ok(text().includes('Activity 2'));
  assert.ok(!button('Load older entries'));
  server.failOlderHistory = false;
  button('Refresh history').click();
  await reaches(() => text().includes('Activity 6'), 'Start at the current head');
  assert.ok(!text().includes('Activity 2'));
  assert.ok(button('Load older entries'));
});

test('a live event that interrupts pagination retains the requested page', async t => {
  const { server, button, reaches, text, incoming } = await start(t);
  server.boardActivity = [4, 3, 2, 1].map(activity);
  button('Board activity').click();
  await reaches(() => button('Load older entries'), 'Load the first board history page');
  const waiting = deferred();
  server.holdOlderHistory = waiting.promise;
  button('Load older entries').click();
  await reaches(() => server.historyReads === 2, 'Start loading the older page');
  server.boardActivity.unshift(activity(5));
  incoming('board');
  await reaches(() => server.historyReads >= 4, 'Fetch the requested range again after the live event');
  waiting.resolve();
  await reaches(() => text().includes('Activity 5'), 'Render the refreshed range');
  assert.deepEqual(text().match(/Activity [1-5]/g), [5, 4, 3, 2].map(n => 'Activity ' + n));
});

test('a late history page cannot populate a different board', async t => {
  const { document, server, button, reaches, text } = await start(t);
  server.boardActivity = [4, 3, 2, 1].map(activity);
  button('Board activity').click();
  await reaches(() => button('Load older entries'), 'Load the first board history page');
  const waiting = deferred();
  server.holdOlderHistory = waiting.promise;
  button('Load older entries').click();
  await reaches(() => server.historyReads === 2, 'Start the older request');
  button(otherBoard.title).click();
  await reaches(() => document.querySelector('.kanban h2')?.textContent === otherBoard.title, 'Switch to the authorized QA board');
  waiting.resolve();
  await Promise.resolve();
  assert.ok(!text().includes('Activity 2'));
});

test('a failed stream reconnects automatically and signs out when the server rejects the session', async t => {
  const { server, reaches, text, button, connect, disconnect } = await start(t);
  connect();
  await reaches(() => text().includes('Live'), 'Show a connected stream');
  const connections = server.connections;
  disconnect();
  await reaches(() => text().includes('Reconnecting'), 'Show automatic reconnect in progress');
  await reaches(() => server.connections === connections + 1, 'Open exactly one replacement connection', 2200);
  connect();
  await reaches(() => text().includes('Live'), 'Show the restored stream');
  server.sessionExpired = true;
  disconnect();
  await reaches(() => button('Sign in'), 'Dispose of the expired session and show sign-in');
  assert.ok(!text().includes('Release Pilot'));
});

test('manual Refresh checks the current view while a stream is reconnecting', async t => {
  const { document, server, reaches, button, text, connect, disconnect, change } = await start(t);
  connect();
  await reaches(() => text().includes('Live'), 'Show a connected stream');
  const titleField = () => document.querySelector('[aria-label="Card detail"] input[name=title]');
  change(titleField(), 'Retain this unsaved title');
  disconnect();
  server.card = { ...server.card, title: 'Saved title from the server', version: 1 };
  button('Refresh').click();
  await reaches(() => text().includes('Updated by a teammate.'), 'Refresh the open card without a live event');
  assert.equal(titleField().value, 'Retain this unsaved title');
});

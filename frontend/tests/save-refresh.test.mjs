import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { build } from 'vite';

const { output } = await build({ logLevel: 'silent', build: { write: false, modulePreload: false } });
const app = output.find(item => item.type === 'chunk' && item.isEntry).code;
const savedWithRefreshWarning = 'Saved. Couldn’t refresh the board.';
const board = { id: 'engineering', title: 'Engineering', canRead: true, canWrite: true, version: 0 };
const todo = { id: 'todo', title: 'To do', category: 'TODO' };
const active = { id: 'active', title: 'In progress', category: 'ACTIVE' };
const title = 'Synthetic QA-02 card';
const body = 'Synthetic QA-02 comment';
const secondTitle = 'Another synthetic card';
const handoffTitle = 'Synthetic draft';
const email = 'asha@example.test';
const page = (items = []) => ({ items, next: null });

function json(data, status = 200) {
  return Response.json(data, { status });
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

async function start(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://scheduler.test/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  const server = {
    card: { id: 'fixture', columnId: todo.id, title, description: '', priority: 'NORMAL', labelIds: [], version: 0 },
    secondCard: { id: 'second', columnId: todo.id, title: secondTitle, description: '', priority: 'NORMAL', labelIds: [], version: 0 },
    draft: { id: 'draft', routeId: 'route', routeAlias: 'Engineering to QA', title: handoffTitle,
      brief: 'Original brief', deadline: '2030-01-04T17:00:00+05:30', timeZone: 'Asia/Kolkata', reason: 'Original reason', version: 0 },
    comments: [],
    moves: 0,
    posts: 0,
    edits: [],
    confirmations: 0,
    approveLeave: false,
    failBoardDirectory: false,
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
    constructor() {
      super();
      stream = this;
    }
    close() {}
  };
  window.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location.href).pathname.replace('/api/v1', '');
    switch (path) {
      case '/session': return json({ email });
      case '/csrf': return json({ headerName: 'X-CSRF-TOKEN', token: 'test' });
      case '/workspaces': return json([{ id: 'pilot', role: 'MEMBER', timeZone: 'UTC', name: 'Release Pilot' }]);
      case '/workspaces/pilot/boards':
        return server.failBoardDirectory ? json({ message: 'Board directory unavailable.' }, 503) : json([board]);
      case '/workspaces/pilot/handoffs': return json(page());
      case '/notifications': return json({ ...page(), unreadCount: 0 });
      case '/boards/engineering': return json(board);
      case '/boards/engineering/kanban':
        server.boardReads += 1;
        return server.failBoard
          ? json({ code: 'UNAVAILABLE', message: 'Board refresh unavailable.' }, 503)
          : json({ board, canWrite: true, columns: [todo, active], cards: [server.card, server.secondCard], labels: [], assignees: [] });
      case '/cards/fixture': return options.method === 'PATCH' ? patch('card', options.body) : json(server.card);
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
  async function reaches(check, message) {
    for (let elapsed = 0; elapsed < 1000; elapsed += 10) {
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
  return { window, document, server, button, text, reaches, column, moveCard, setComment, change, incoming, openDraft };
}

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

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
    comments: [],
    moves: 0,
    posts: 0,
    boardReads: 0,
    failBoard: false,
    failComments: false,
    outcome: 'saved',
    waitForWrite: undefined,
  };
  window.EventSource = class {
    addEventListener() {}
    close() {}
  };
  window.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location.href).pathname.replace('/api/v1', '');
    switch (path) {
      case '/session': return json({ email });
      case '/csrf': return json({ headerName: 'X-CSRF-TOKEN', token: 'test' });
      case '/workspaces': return json([{ id: 'pilot', role: 'MEMBER', timeZone: 'UTC', name: 'Release Pilot' }]);
      case '/workspaces/pilot/boards': return json([board]);
      case '/workspaces/pilot/handoffs': return json(page());
      case '/notifications': return json({ ...page(), unreadCount: 0 });
      case '/boards/engineering': return json(board);
      case '/boards/engineering/kanban':
        server.boardReads += 1;
        return server.failBoard
          ? json({ code: 'UNAVAILABLE', message: 'Board refresh unavailable.' }, 503)
          : json({ board, canWrite: true, columns: [todo, active], cards: [server.card], labels: [], assignees: [] });
      case '/cards/fixture': return json(server.card);
      case '/cards/fixture/attachments': return json([]);
      case '/cards/fixture/handoff-gates': return json({ blockingCount: 0, gates: [] });
      case '/cards/fixture/activity': return json(page());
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
  function setComment() {
    const input = document.querySelector('textarea[name=body]');
    const { set } = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    set.call(input, body);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }

  window.eval(app);
  await reaches(() => button(board.title), 'The board link should appear');
  button(board.title).click();
  await reaches(() => button(title), 'The card should appear');
  openCard();
  await reaches(() => button('Move card') && button('Post comment') && text().includes('No comments yet.'), 'Card controls should load');
  return { window, document, server, button, text, reaches, column, moveCard, setComment };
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

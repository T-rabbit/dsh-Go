import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installDOM } from './web-dom.mjs';
import { guardFormClose, installViewportSync } from '../web/lib/viewport.js';
import { mountRoom } from '../web/ui/room-page.js';
import { openNew } from '../web/ui/new-room.js';
import { openSeat } from '../web/ui/seat-config.js';
import { openDirBrowser } from '../web/ui/pickers.js';
import { openSide } from '../web/ui/room-side.js';
import { mountSession } from '../web/ui/session-view.js';

const src = path => readFileSync(new URL('../web/' + path, import.meta.url), 'utf8');
const enter = (field, isComposing = false) => field.listeners.keydown({ key: 'Enter', isComposing, preventDefault() {} });
const change = field => field.dispatchEvent(new Event('change'));

function fixture(t) {
  installDOM(t);
  const root = document.createElement('main');
  const room = { id: 'r', seats: [{ id: 's', key: 'codex/one', agent: 'codex' }],
    question: { id: 'q', who: 's', title: 'Ready?', options: ['OK'] }, tasks: [{ id: 't', state: 'open' }] };
  const calls = [];
  const ctx = {
    model: { rooms: [room], agents: ['codex', 'claude'], sessions: [{ key: 'a/1' }, { key: 'b/2' }] },
    modal(node, className, onClose) {
      root.append(node);
      return () => { node.remove(); onClose?.(); };
    },
    call(op, params) {
      const pending = Promise.withResolvers();
      calls.push({ op, params, ...pending });
      return pending.promise;
    },
  };
  return { ctx, room, root, calls, find: selector => root.querySelector(selector) };
}

for (const [op, area, input, button] of [
  ['room-say', '.rm-composer', 'textarea', '.rm-composer-send'],
  ['room-answer', '.rm-waits-host', 'input', '.rm-send-inline'],
  ['room-add', '.rm-board-host', 'input', '.rm-send-inline'],
]) test(op + ' ignores mixed Enter/clicks, retries on failure and preserves a newer draft', async t => {
  const { root, ctx, calls, find } = fixture(t);
  const view = mountRoom(root, ctx, 'r');
  const host = find(area);
  host.querySelector('.rm-add-task')?.click();
  const field = host.querySelector(input);
  const send = host.querySelector(button);
  field.focus();
  field.value = '  第一条  ';
  field.dispatchEvent(new Event('input'));
  enter(field, true);
  assert.equal(calls.length, 0);
  enter(field);
  view.update({ ...ctx.model, cells: [{ id: 'other', room: 'r', waiting: true }] });
  assert.equal(host.querySelector(input), field);
  assert.equal(send.disabled, true);
  send.click();
  enter(field);
  host.querySelector('.rm-choice')?.click();
  assert.deepEqual(calls.map(item => item.op), [op]);
  assert.equal(calls[0].params.text ?? calls[0].params.title, '第一条');
  calls[0].reject(new Error('offline'));
  await settle();
  assert.equal(send.disabled, false);
  assert.equal(field.value, '  第一条  ');
  send.click();
  field.value = '第二条待发送';
  field.dispatchEvent(new Event('input'));
  field.setSelectionRange(2, 4);
  enter(field);
  assert.equal(calls.length, 2);
  calls[1].resolve({});
  await settle();
  assert.equal(host.querySelector(input), field);
  assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], ['第二条待发送', 2, 4]);
  send.click();
  calls[2].resolve({});
  await settle();
  assert.equal(field.value, '');
  view.destroy();
});

test('a room question shares one pending answer across board, dock and composer', async t => {
  const { root, ctx, room, calls, find } = fixture(t);
  room.tasks = [{ ...room.question, state: 'need' }];
  const view = mountRoom(root, ctx, 'r');
  find('.rm-dock-front').click();
  const dock = find('.rm-dock-expand');
  const board = find('.rm-board-host');
  for (const host of [dock, board]) host.querySelector('.rm-task-row').click();
  const choice = find('.rm-waits-host').querySelector('.rm-choice');
  choice.click();
  dock.querySelector('.rm-choice').click();
  view.update(structuredClone(ctx.model));
  board.querySelector('.rm-choice').click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.text, 'OK');
  calls[0].reject(new Error('offline'));
  await settle();
  const field = board.querySelector('.rm-question').querySelector('input');
  field.value = '第一条';
  enter(field);
  view.update(structuredClone(ctx.model));
  const next = board.querySelector('.rm-question').querySelector('input');
  next.value = '新草稿';
  enter(next);
  choice.click();
  assert.equal(calls.length, 2);
  calls[1].resolve({});
  await settle();
  view.update(structuredClone(ctx.model));
  assert.equal(board.querySelector('.rm-question').querySelector('input').value, '新草稿');
  view.destroy();
});

test('the current room question updates choices without interrupting IME or bypassing an in-flight answer', async t => {
  const { ctx, room, root, find, calls } = fixture(t);
  const view = mountRoom(root, ctx, 'r');
  const input = find('.rm-room-question').querySelector('input');
  input.focus();
  input.value = '前缀zhong';
  input.setSelectionRange(2, 7);
  Object.assign(room.question, { question: '更新题面', options: ['新选项'] });
  view.update(structuredClone(ctx.model));
  assert.equal(document.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['前缀zhong', 2, 7]);
  assert.equal(find('.rm-ask-question-title').textContent, '更新题面');
  enter(input, true);
  assert.equal(calls.length, 0);
  find('.rm-choice').click();
  room.question.options = ['另一个选项'];
  view.update(ctx.model);
  assert.equal(find('.rm-choice').disabled, true);
  find('.rm-choice').click();
  assert.deepEqual(calls.map(item => item.params.text), ['新选项']);
  calls[0].reject(new Error('offline'));
  await settle();
  assert.equal(find('.rm-choice').disabled, false);
  room.question.rev = 'new-version';
  view.update(ctx.model);
  assert.equal(find('.rm-room-question').querySelector('input').value, '');
  room.question = null;
  view.update(ctx.model);
  assert.equal(find('.rm-room-question'), null);
  view.destroy();
});

test('only files included in the acknowledged request leave the composer', async t => {
  const { ctx, root, find, calls } = fixture(t);
  const view = mountRoom(root, ctx, 'r');
  const pick = find('.rm-composer').querySelector('input');
  ctx.pickFiles = async files => files;
  for (const name of ['sent.png', 'draft.png']) {
    pick.files = [{ name }];
    await pick.listeners.change();
    find('.rm-composer-send').click();
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params.files.map(file => file.name), ['sent.png']);
  calls[0].resolve({});
  await settle();
  assert.equal(find('.rm-composer-files').textContent, 'draft.png×');
  view.destroy();
});

test('an expanded dock keeps the live add editor and its selection on refresh', t => {
  const { ctx, room, root, find } = fixture(t);
  const view = mountRoom(root, ctx, 'r');
  find('.rm-dock-front').click();
  const dock = find('.rm-dock-expand');
  dock.querySelector('.rm-add-task').click();
  const input = dock.querySelector('input');
  input.value = '保留草稿和选区';
  input.setSelectionRange(2, 4);
  for (const title of [undefined, 'updated task']) {
    room.tasks[0].title = title;
    view.update(structuredClone(ctx.model));
    assert.equal(find('.rm-dock-expand').querySelector('input'), input);
    assert.equal(document.activeElement, input);
    assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 4]);
  }
  view.destroy();
});

for (const state of ['doing', 'need']) test(state + ' task stays mounted during composition, reordering and step changes', async t => {
  const { ctx, room, root, find, calls } = fixture(t);
  const task = { id: 'active', state, who: 's', title: '原题' };
  const other = room.tasks[0];
  room.tasks = [task, other];
  ctx.t = (key, params) => key === 'roomAbout' ? params.task + params.text : key;
  const view = mountRoom(root, ctx, 'r');
  find('.rm-dock-front').click();
  for (const host of [find('.rm-board-host'), find('.rm-dock-expand')]) {
    const row = host.querySelectorAll('.rm-task-row').find(el => el.dataset.task === task.id);
    row.click();
    const input = host.querySelector('.rm-task-more').querySelector('input');
    input.focus();
    input.value = '前缀zhong';
    input.setSelectionRange(2, 7);
    // Restoring focus after replacing an ancestor is already too late for IME.
    input.focus = () => assert.fail('editor was refocused');
    const before = calls.length;
    enter(input, true);
    assert.equal(calls.length, before);
    Object.assign(task, { title: '新题', steps: ['第一步'], question: '请回答', options: ['OK'] });
    for (const tasks of [[other, task], [task], [task, other]]) {
      room.tasks = tasks;
      view.update(structuredClone(ctx.model));
      assert.equal(document.activeElement, input);
      assert.equal(host.querySelector('.rm-task-more').querySelector('input'), input);
      assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['前缀zhong', 2, 7]);
      assert.equal(row.querySelector('.rm-task-title').textContent, '新题');
      assert.deepEqual(host.querySelectorAll('.rm-task-row').map(el => el.dataset.task), tasks.map(item => item.id));
    }
    input.value = '前缀中';
    enter(input);
    assert.equal(calls.length, before + 1);
    assert.equal(calls[before].params.text, state === 'doing' ? '新题前缀中' : '前缀中');
    calls[before].resolve({});
    await settle();
  }
  view.destroy();
});

for (const [op, open] of [
  ['room-open', ctx => openNew(ctx, null, { agent: 'codex' })],
  ['room-seat-add', ctx => openNew(ctx, 'r')],
  ['room-seat-config', ctx => openSeat(ctx, 'r', 's')],
]) test(op + ' locks pending submits and releases the button on failure', async t => {
  const { ctx, calls, find } = fixture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, presets: [] }));
  open(ctx);
  if (op === 'room-seat-add') find('.hw-seat-plus').click();
  const submit = find('.primary');
  submit.click();
  submit.click();
  assert.equal(submit.disabled, true);
  assert.deepEqual(calls.map(item => item.op), [op]);
  calls[0].reject(new Error('offline'));
  await settle();
  assert.equal(submit.disabled, false);
  submit.click();
  calls[1].resolve({});
  await settle();
  assert.equal(find('.primary'), null);
});

test('an old room-open result cannot navigate away from a newly opened draft', async t => {
  const { ctx, calls, find } = fixture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, presets: [] }));
  const navigations = [];
  ctx.go = (...route) => navigations.push(route);
  const close = openNew(ctx, null, { agent: 'codex' });
  find('.primary').click();
  close();
  openNew(ctx);
  find('.hw-new-prompt').value = '新草稿';
  calls[0].resolve({ room: 'other' });
  await settle();
  assert.deepEqual(navigations, []);
  assert.equal(find('.hw-new-prompt').value, '新草稿');
});

test('the 16 seats include agents, existing sessions and members who joined while adding', async t => {
  const { ctx, room, calls, find } = fixture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, presets: [] }));
  const check = (field, checked) => { field.checked = checked; change(field); };
  openNew(ctx);
  const sessions = find('.hw-new-sessions').querySelectorAll('input');
  const agents = () => find('.hw-new-choices').querySelectorAll('input[type="checkbox"]');
  for (let i = 0; i < 15; i++) find('.hw-seat-plus').click();
  check(sessions[0], true);
  assert.equal(find('.hw-seat-limit').hidden, false);
  assert.equal(find('.hw-seat-plus').disabled, true);
  assert.deepEqual([...agents(), ...sessions].map(input => input.disabled), [false, true, false, true]);
  check(agents()[1], true);
  check(sessions[1], true);
  assert.equal(agents()[1].checked, false);
  assert.equal(sessions[1].checked, false);
  check(sessions[0], false);
  assert.equal(agents()[1].disabled, false);
  check(agents()[1], true);
  assert.equal(sessions[0].disabled, true);
  find('.primary').click();
  assert.equal(calls[0].params.members.length, 16);
  calls[0].resolve({});
  await settle();

  room.seats = Array.from({ length: 15 }, (_, id) => ({ id }));
  const listeners = new Set();
  ctx.onModel = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  openNew(ctx, 'r');
  room.seats.push({ id: 15 });
  for (const callback of listeners) callback(ctx.model);
  assert.equal(find('.hw-seat-plus').disabled, true);
  room.seats.pop();
  for (const callback of listeners) callback(ctx.model);
  assert.equal(find('.hw-seat-plus').disabled, false);
  check(find('.hw-new-sessions').querySelector('input'), true);
  assert.equal(find('.hw-seat-plus').disabled, true);
  room.seats.push({ id: 15 });
  find('.primary').click();
  assert.equal(calls.length, 1);
  room.seats.pop();
  find('.primary').click();
  assert.deepEqual(calls[1].params.members, [{ session: 'a/1', agent: 'a' }]);
  calls[1].resolve({});
  await settle();
  assert.equal(listeners.size, 0);
});

test('only the last directory request may change the list, choice, loading state or error', async t => {
  const { ctx, find } = fixture(t);
  const requests = [];
  const paths = [];
  ctx.toast = error => assert.fail(error);
  t.mock.method(globalThis, 'fetch', () => {
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  });
  const respond = (i, path) => requests[i].resolve(Response.json({ path,
    entries: [{ name: path + '/child', path: path + '/child' }], presets: [{ path: '/a' }, { path: '/b' }] }));
  openDirBrowser(ctx, { onPick: path => paths.push(path) });
  respond(0, '/');
  await settle();
  const navigate = () => find('.hw-dir-presets').children.forEach(button => button.click());
  navigate();
  respond(2, '/b');
  await settle();
  respond(1, '/a');
  await settle();
  assert.equal(find('.hw-dir-current').textContent, '/b');
  assert.equal(find('.hw-dir-row-name').textContent, '/b/child');
  navigate();
  requests[3].reject(new Error('obsolete'));
  await settle();
  assert.equal(find('.primary').disabled, true);
  assert.equal(find('.hw-dir-row-name'), null);
  respond(4, '/b');
  await settle();
  find('.primary').click();
  assert.deepEqual(paths, ['/b']);
});

test('the side sheet keeps expansion and scroll, then closes before navigation or recipient selection', t => {
  const { ctx, room, find, root } = fixture(t);
  const listeners = new Set();
  ctx.onModel = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  room.digest = { done: Array(7).fill('done') };
  room.chronicle = Array(13).fill({ time: 1, text: 'progress' });
  const actions = [];
  ctx.go = (...args) => actions.push([listeners.size, ...args]);
  const choose = id => actions.push([listeners.size, id]);
  openSide(ctx, 'r');
  find('.hw-digest-more').click();
  find('.hw-chron-more').click();
  find('.hw-side-scroll').scrollTop = 123;
  for (const listener of listeners) listener(structuredClone(ctx.model));
  assert.equal(root.querySelectorAll('.hw-digest-line').length, 7);
  assert.equal(root.querySelectorAll('.hw-chron-row').length, 13);
  assert.equal(find('.hw-side-scroll').scrollTop, 123);
  assert.equal(find('.hw-sheet-close'), null);
  find('.hw-member-main').click();
  openSide(ctx, 'r', choose);
  find('.hw-member-main').click();
  openSide(ctx, 'r', choose);
  find('.hw-member-session').click();
  assert.deepEqual(actions, [[0, 'session', 'codex/one'], [0, 's'], [0, 'session', 'codex/one']]);
  assert.equal(find('.hw-side-sheet'), null);
  const css = src('styles/sheets.css');
  assert.match(css, /\.hw-side-heading h2 \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/);
  assert.match(css, /\.hw-member-row, \.hw-member-main, \.hw-member-name, \.hw-file-row[^{]*\{[^}]*min-width: 0; max-width: 100%; overflow-wrap: anywhere;/);
});

test('form dialogs keep their sole close target in a header outside the scrolling fields', async t => {
  const { ctx } = fixture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, path: '/', entries: [] }));
  const titles = [];
  ctx.modal = (body, name, onClose, title) => {
    assert.equal(body.querySelector('h2'), null);
    assert.equal(body.querySelector('.hw-modal-close'), null);
    assert.ok(body.querySelector('input'));
    titles.push([name, title]);
    return () => onClose?.();
  };
  openNew(ctx)();
  openNew(ctx, 'r')();
  openSeat(ctx, 'r', 's')();
  openDirBrowser(ctx)();
  await settle();
  assert.deepEqual(titles, [
    ['hw-new-modal', 'hiveNewRoom'], ['hw-new-modal', 'roomAddMember'],
    ['hw-seat-modal', 'roomSeatConfigureTitle'], ['hw-dir-modal', '选择工作目录'],
  ]);
  assert.match(src('main.js'), /dialog\.append\(el\('header', 'hw-form-head', .*closer\), content\)/);
  const css = src('styles/shell.css');
  assert.match(css, /\.hw-form-modal\[open\] \{[^}]*display: flex; flex-direction: column;/);
  assert.match(css, /\.hw-form-head \{[^}]*flex: none;/);
  assert.match(css, /\.hw-form-head \.hw-modal-close \{[^}]*position: static;/);
  assert.match(css, /\.hw-form-body \{[^}]*flex: 1 1 auto; min-height: 0; overflow: auto;/);
  assert.match(src('main.js'), /guardFormClose\(dialog, content, closer\)/);
});

// The browser can report a button target on pointerdown, then move the click from
// (650, 54) to (650, 46). Also exercise the guard with the old, smaller gap.
function formPress(tagName, top = 48) {
  const dialog = new EventTarget();
  const rect = (left, y, right, bottom) => () => ({ left, top: y, right, bottom });
  const field = { tagName, getBoundingClientRect: rect(172, top + 4, 672, 140) };
  const content = { getBoundingClientRect: rect(152, top, 692, 148),
    contains: node => node === field || node === content, querySelectorAll: () => [field] };
  const icon = {};
  const closer = { getBoundingClientRect: rect(638, 4, 682, 48), contains: node => node === icon || node === closer };
  guardFormClose(dialog, content, closer);
  let closed = 0;
  dialog.addEventListener('click', e => { if (e.target === dialog || closer.contains(e.target)) closed++; });
  const emit = (type, target, props = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    Object.defineProperty(event, 'target', { value: target });
    return dialog.dispatchEvent(event);
  };
  return { emit, field, content, closer, icon, dialog, closed: () => closed };
}

for (const tag of ['textarea', 'input']) test(tag + ' presses protect focus and draft even if the click is moved to close', () => {
  const { emit, field, closer, icon, dialog, closed } = formPress(tag);
  for (const clientX of [650, 656, 660, 666]) {
    const point = { clientX, clientY: 54 };
    assert.ok(emit('pointerdown', closer, point));
    assert.equal(emit('mousedown', closer, { clientX, clientY: 46 }), false);
    assert.equal(emit('click', closer, { detail: 1, clientX, clientY: 46 }), false);
    assert.ok(emit('touchstart', icon, { changedTouches: [point] }));
    assert.equal(emit('click', icon, { detail: 1 }), false);
    assert.ok(emit('pointerdown', field, point));
    assert.equal(emit('click', dialog, { detail: 1 }), false);
  }
  assert.equal(closed(), 0);
  emit('pointerdown', field, { clientX: 650, clientY: 54 });
  assert.ok(emit('mousedown', field));
  assert.ok(emit('click', field, { detail: 1 }));
  emit('pointerdown', closer, { clientX: 660, clientY: 26 });
  assert.ok(emit('mousedown', closer));
  assert.ok(emit('click', closer, { detail: 1 }));
  assert.equal(closed(), 1);
});

test('the header gap and rounded corner keep focus without blocking keyboard, backdrop or the next press', () => {
  const { emit, field, content, closer, dialog, closed } = formPress('textarea', 64);
  for (const [target, clientY] of [[closer, 54], [closer, 59], [content, 68]]) {
    emit('pointerdown', target, { clientX: 666, clientY });
    assert.equal(emit('mousedown', target), false);
    assert.equal(emit('click', closer, { detail: 1 }), false);
  }
  assert.equal(closed(), 0);
  for (const type of ['pointercancel', 'touchcancel']) {
    emit('pointerdown', field, { clientX: 650, clientY: 70 });
    emit(type, field);
    assert.ok(emit('click', closer, { detail: 1 }));
  }
  emit('pointerdown', field, { clientX: 650, clientY: 70 });
  assert.ok(emit('click', closer, { detail: 0 }));
  emit('pointerdown', field, { clientX: 650, clientY: 70 });
  emit('pointerdown', dialog, { clientX: 45, clientY: 80 });
  assert.ok(emit('click', dialog, { detail: 1 }));
  assert.equal(closed(), 4);
});

test('form protection uses the original field position and gives a fresh press on the button priority', () => {
  const { emit, field, closer, icon, closed } = formPress('input');
  emit('pointerdown', icon, { clientX: 650.5, clientY: 54.25 });
  field.getBoundingClientRect = () => ({ left: 172, top: 78, right: 672, bottom: 140 });
  assert.equal(emit('click', icon, { pointerType: 'touch', detail: 0, clientX: 650, clientY: 46 }), false);
  emit('pointerdown', field, { clientX: 650, clientY: 80 });
  emit('pointerdown', closer, { clientX: 660, clientY: 47.5 });
  assert.ok(emit('click', closer, { pointerType: 'touch', detail: 1 }));
  assert.equal(closed(), 1);
});

test('modal cleanup is shared by native close, cancel, backdrop, button and routing', () => {
  const main = src('main.js');
  assert.match(main, /if \(!openModals\.delete\(close\)\) return;[^}]*onClose\?\.\(\)/);
  assert.match(main, /dialog\.addEventListener\('close', close\)/);
  assert.match(main, /closer\.addEventListener\('click', close\)/);
  assert.match(main, /'cancel', event => \{ event\.preventDefault\(\); close\(\)/);
  assert.match(main, /if \(event\.target === dialog\) close\(\)/);
  assert.match(main, /'hashchange', [^}]*openModals[^}]*close\(\);[^}]*rerender\(\)/);
});

test('dialog inputs scroll after layout, never after focus changes or disposal', () => {
  const frames = new Map();
  let id = 0;
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); };
  const vv = { height: 568, addEventListener(type, fn) { this[type] = fn; } };
  const win = { innerHeight: 568, innerWidth: 320, visualViewport: vv, addEventListener() {},
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame: key => frames.delete(key) };
  const props = {};
  const calls = [];
  const field = { tagName: 'INPUT', closest: () => true, scrollIntoView: () => calls.push(props['--app-h']) };
  const doc = { activeElement: field, documentElement: { style: { setProperty(key, value) { props[key] = value; } } } };
  const dispose = installViewportSync(win, doc);
  vv.height = 264;
  vv.resize(); flush();
  assert.equal(props['--app-h'], '264px');
  assert.deepEqual(calls, []);
  flush();
  vv.height = 236;
  vv.resize(); flush();
  doc.activeElement = null;
  flush();
  doc.activeElement = field;
  vv.resize(); flush();
  dispose(); flush();
  assert.deepEqual(calls, ['264px']);
  assert.match(src('styles/sheets.css'), /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.hw-modal, \.hw-modal \*[^{]*\{ transition-duration: 0s !important;/);
});

test('session appends preserve open and focused tool calls, resets update and remove changed rows', t => {
  const { ctx, root, find } = fixture(t);
  let push, off = 0;
  ctx.channel = { watchSession(key, cb) { push = cb; return () => off++; } };
  const view = mountSession(root, ctx, 'codex/one');
  const events = [{ id: 'call', type: 'tool.call', name: 'read', args: { path: 'test' } }];
  push({ loading: false, events });
  const details = find('.hw-tool-call');
  details.open = true;
  const summary = find('summary');
  summary.focus();
  push({ events: [...structuredClone(events), { type: 'user.message', text: 'Next' }] });
  assert.equal(find('.hw-tool-call'), details);
  assert.equal(details.open, true);
  assert.equal(document.activeElement, summary);
  assert.equal(root.querySelectorAll('.hw-session-event').length, 2);
  push({ events: [{ ...events[0], name: 'Read file', argsJson: 'changed' }] });
  assert.equal(find('summary'), summary);
  assert.equal(document.activeElement, summary);
  assert.equal(details.open, true);
  assert.equal(find('pre').textContent, 'changed');
  push({ events: [{ type: 'user.message', text: 'reset' }] });
  assert.equal(find('.hw-tool-call'), null);
  assert.equal(root.querySelectorAll('.hw-session-event').length, 1);
  assert.match(find('.hw-session-event').textContent, /reset/);
  view.destroy();
  assert.equal(off, 1);
});

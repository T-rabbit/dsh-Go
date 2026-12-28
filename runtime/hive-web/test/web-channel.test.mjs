import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { HiveChannel, HANDSHAKE_MS, REQUEST_MS, RETRY_MS } from '../web/lib/state/channel.js';
import { installDOM } from './web-dom.mjs';

const key = 'agent/one';
const feed = 'host/s/' + key;

function transport(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const sockets = [];
  class Socket extends EventTarget {
    frames = [];
    constructor() { super(); sockets.push(this); }
    send(text) { this.frames.push(JSON.parse(text)); }
    close() { this.dispatchEvent(new Event('close')); }
    receive(body) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(body) })); }
    get ops() { return this.frames.filter(f => f.op).map(f => f.op); }
    get opens() { return this.frames.filter(f => f[0] === 'open'); }
    ready() { this.dispatchEvent(new Event('open')); this.receive({ op: 'ready', v: 1 }); }
    async reply(op, result = {}) {
      const { id } = this.frames.findLast(frame => frame.op === op);
      this.receive({ id, ok: true, result });
      await settle();
    }
    async link(node = 'host') { this.ready(); await this.reply('link', { node }); }
    data(name, entries, meta = {}) {
      const [, ch] = this.opens.findLast(f => f[2] === name);
      this.receive(['data', ch, entries, meta]);
    }
  }
  return { Socket, sockets };
}

function fixture(t) {
  const { Socket, sockets } = transport(t);
  const states = [];
  const channel = new HiveChannel({ WebSocket: Socket });
  const watch = () => channel.watchSession(key, state => states.push(state));
  t.after(() => channel.close());
  channel.connect();
  const retry = () => { t.mock.timers.tick(RETRY_MS); return sockets.at(-1); };
  return { channel, socket: sockets[0], sockets, states, watch, retry };
}

test('link is first even with queued reads, duplicate ready and an early session visit', async t => {
  const { socket, channel, watch } = fixture(t);
  const read = channel.call('room-file');
  watch();
  socket.ready(); socket.ready();
  assert.deepEqual(socket.ops, ['link']);
  await socket.reply('link', { node: 'host' });
  assert.deepEqual(socket.ops, ['link', 'room-file', 'attach']);
  await socket.reply('room-file', { name: 'file' });
  assert.deepEqual(await read, { name: 'file' });
});

for (const stage of ['connecting', 'link', 'online']) test('close cancels calls and timers during ' + stage, async t => {
  const { socket, sockets, channel, watch } = fixture(t);
  if (stage === 'link') socket.ready();
  if (stage === 'online') await socket.link();
  watch();
  channel.subscribe('host/hive', () => {});
  const done = assert.rejects(channel.call('room-file'), { code: 'closed' });
  channel.close();
  channel.connect();
  await done;
  const next = sockets[1];
  assert.equal(channel.node, null);
  assert.equal(channel.host, null);
  socket.ready();
  await next.link();
  assert.deepEqual(next.ops, ['link']);
  assert.deepEqual(next.opens, []);
  assert.equal(channel.status, 'online');
  channel.close();
  t.mock.timers.tick(REQUEST_MS * 2);
  assert.equal(sockets.length, 2);
  await assert.rejects(channel.call('room-file'), { code: 'closed' });
});

for (const stage of ['open', 'ready', 'link']) test('handshake has a deadline while waiting for ' + stage, async t => {
  const { channel, socket, retry, sockets } = fixture(t);
  if (stage === 'ready') socket.dispatchEvent(new Event('open'));
  if (stage === 'link') socket.ready();
  const write = assert.rejects(channel.send('room-say'), { code: 'timeout', uncertain: false });
  t.mock.timers.tick(HANDSHAKE_MS);
  await write;
  assert.equal(channel.status, 'offline');
  const next = retry();
  assert.equal(sockets.length, 2);
  await next.link();
  assert.deepEqual(next.ops, ['link']);
  assert.equal(channel.status, 'online');
});

test('sent writes time out without replay and a read can retry', async t => {
  const { socket, channel, sockets, retry } = fixture(t);
  await socket.link();
  const read = assert.rejects(channel.call('room-file'), { code: 'timeout', uncertain: false });
  const write = assert.rejects(channel.call('room-say'), { code: 'timeout', uncertain: true, message: /unknown/i });
  t.mock.timers.tick(REQUEST_MS);
  await Promise.all([read, write]);
  await socket.reply('room-say');
  const newer = channel.call('room-file');
  await socket.reply('room-file', { name: 'fresh' });
  assert.equal((await newer).name, 'fresh');
  assert.equal(sockets.length, 1);
  socket.close();
  const next = retry();
  await next.link();
  assert.deepEqual(next.ops, ['link']);
});

test('an expired call made before connect is never flushed', async t => {
  const { Socket, sockets } = transport(t);
  const channel = new HiveChannel({ WebSocket: Socket });
  t.after(() => channel.close());
  const expired = assert.rejects(channel.call('room-say'), { code: 'timeout', uncertain: false });
  t.mock.timers.tick(REQUEST_MS);
  await expired;
  channel.connect();
  await sockets[0].link();
  assert.deepEqual(sockets[0].ops, ['link']);
});

test('an attach timeout releases the key, ignores a late reply and allows a fresh visit', async t => {
  const { socket, watch, states } = fixture(t);
  await socket.link();
  const off = watch();
  t.mock.timers.tick(REQUEST_MS);
  await settle();
  assert.match(states.at(-1).error, /timeout/);
  assert.equal(states.at(-1).live, false);
  await socket.reply('attach', { feed });
  assert.deepEqual(socket.opens, []);
  off();
  watch();
  await socket.reply('attach', { feed });
  assert.deepEqual(socket.ops, ['link', 'attach', 'detach', 'attach']);
  assert.equal(states.at(-1).live, true);
});

test('transport loss rejects sent work and recovers even if attach never replied', async t => {
  const { socket, channel, states, watch, retry } = fixture(t);
  await socket.link();
  watch();
  const read = assert.rejects(channel.call('room-made'), { code: 'offline', uncertain: false });
  const write = assert.rejects(channel.call('room-answer'), { code: 'offline', uncertain: true });
  socket.close();
  await Promise.all([read, write]);
  assert.equal(states.at(-1).live, false);
  assert.match(states.at(-1).error, /offline/);
  const next = retry();
  await next.link();
  await socket.reply('attach', { feed: 'stale/s/one' });
  assert.deepEqual(next.ops, ['link', 'attach']);
  await next.reply('attach', { feed });
  assert.deepEqual(next.opens.map(f => f[2]), [feed]);
  assert.equal(states.at(-1).live, true);
  assert.equal(states.at(-1).error, undefined);
});

test('a reconnect resumes the same writer, drops old subscriptions on host change and replaces reset history', async t => {
  const { channel, socket, states, watch, retry } = fixture(t);
  watch();
  await socket.link();
  await socket.reply('attach', { feed });
  socket.data(feed, [[1, 'first', { b: 'boot' }]], { epoch: 'e', floor: 0 });
  const old = channel.node;
  socket.close();
  assert.equal(old.subscriptions.size, 0);
  assert.equal(states.at(-1).live, false);
  const second = retry();
  await second.link();
  await second.reply('attach', { feed });
  assert.deepEqual(second.opens, [['open', 1, feed, { epoch: 'e', after: 1, done: 1, mark: 'boot' }]]);
  second.data(feed, [[2, 'next']]);
  assert.deepEqual(states.at(-1).events, ['first', 'next']);
  second.data(feed, [[1, 'replacement']], { epoch: 'e2', floor: 0 });
  assert.deepEqual(states.at(-1).events, ['replacement']);
  second.close();
  const third = retry();
  await third.link('other');
  assert.deepEqual(states.at(-1).events, []);
  await third.reply('attach');
  const target = 'other/s/' + key;
  assert.deepEqual(third.opens, [['open', 1, target, {}]]);
  assert.deepEqual([...channel.node.subscriptions].map(s => s.feed), [target]);
  third.data(target, [[1, 'unrelated']], { epoch: 'different' });
  assert.deepEqual(states.at(-1).events, ['unrelated']);
});

test('empty feed reset discards the stale position and mark even when no new entries arrive', async t => {
  const { channel, socket, retry } = fixture(t);
  channel.subscribe('host/hive', () => {});
  await socket.link();
  socket.data('host/hive', [[9, {}, { b: 'old' }]], { epoch: 'e1', floor: 0 });
  socket.data('host/hive', [], { epoch: 'e2', floor: 2 });
  socket.close();
  const next = retry();
  await next.link();
  assert.deepEqual(next.opens, [['open', 1, 'host/hive', { epoch: 'e2', after: 2, done: 0 }]]);
});

for (const stage of ['connecting', 'link', 'retry']) test('exit during ' + stage + ' cancels an unsent attach', async t => {
  const { socket, states, watch, retry } = fixture(t);
  if (stage === 'link') socket.ready();
  const off = watch();
  if (stage === 'retry') socket.close();
  off();
  const before = states.length;
  const next = stage === 'retry' ? retry() : socket;
  await next.link();
  assert.deepEqual(next.ops, ['link']);
  assert.deepEqual(next.opens, []);
  assert.equal(states.length, before);
});

test('exit during attach waits for the reply, then releases it exactly once without updating the old page', async t => {
  const { socket, states, watch } = fixture(t);
  await socket.link();
  const off = watch();
  off(); off();
  const before = states.length;
  assert.deepEqual(socket.ops, ['link', 'attach']);
  await socket.reply('attach', { feed });
  assert.deepEqual(socket.ops, ['link', 'attach', 'detach']);
  assert.equal(states.length, before);
  assert.deepEqual(socket.opens, []);
});

test('an old reply cannot detach a newer visit, and multiple viewers share the current subscription', async t => {
  const { socket, channel, watch, states } = fixture(t);
  await socket.link();
  const leave = watch();
  const stale = socket.frames.at(-1);
  leave();
  const off = watch();
  const second = [];
  const another = channel.watchSession(key, state => second.push(state));
  await socket.reply('attach', { feed });
  socket.receive({ id: stale.id, ok: true, result: { feed } });
  await settle();
  assert.deepEqual(socket.ops, ['link', 'attach', 'attach']);
  assert.equal(socket.opens.length, 1);
  socket.data(feed, [[1, 'live']], { epoch: 'e' });
  assert.deepEqual(second.at(-1), states.at(-1));
  off();
  assert.equal(channel.node.subscriptions.size, 1);
  another();
  assert.equal(channel.node.subscriptions.size, 0);
  assert.deepEqual(socket.ops, ['link', 'attach', 'attach', 'detach']);
});

async function appFixture(t) {
  const { Socket, sockets } = transport(t);
  installDOM(t);
  const app = document.createElement('div');
  document.body = document.createElement('body');
  document.getElementById = () => app;
  document.documentElement = document.createElement('html');
  document.documentElement.removeAttribute = () => {};
  const win = new EventTarget();
  const previous = { WebSocket: globalThis.WebSocket, location: globalThis.location, getComputedStyle: globalThis.getComputedStyle };
  const getComputedStyle = () => ({ getPropertyValue: () => '' });
  Object.assign(globalThis, { window: win, location: { hash: '#/hive' }, WebSocket: Socket, getComputedStyle });
  const canvas = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  t.mock.method(Node.prototype, 'getContext', () => canvas);
  t.after(() => { win.dispatchEvent(new Event('beforeunload')); Object.assign(globalThis, previous); });
  t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await import('../web/main.js?' + encodeURIComponent(t.name));
  await settle();
  const [socket] = sockets;
  await socket.link();
  const update = () => t.mock.timers.tick(30);
  const devices = () => parseInt(app.querySelector('.app-sub').textContent, 10);
  const reset = (name, bodies, epoch) => {
    socket.data('host/' + name, bodies.map((body, i) => [i + 1, body]), { epoch, floor: 0 });
    update();
  };
  const here = id => ({ here: { id, agents: [], sessions: [] } });
  return { app, win, socket, sockets, update, devices, reset, here };
}

test('a confirmed permission survives immediate reopen and unrelated snapshots before the session feed catches up', async t => {
  const { app, win, socket, reset, update } = await appFixture(t);
  const seat = { id: 's', agent: 'dsh', node: 'host', mode: 'default' };
  const session = { key: 'dsh/one', agent: 'dsh', room: 'r', seat: 's', mode: 'default' };
  reset('hive', [{ here: { id: 'host', agents: ['dsh'], sessions: [session] } }, { room: 'r' }], 'h1');
  reset('t/r/log', [{ id: '1', at: [1, 'host'], seat }], 'log1');
  location.hash = '#/room/r';
  win.dispatchEvent(new Event('hashchange'));
  app.querySelector('.rm-head-members').click();
  const open = () => {
    document.body.querySelector('.hw-member-row').querySelector('.icon-btn').click();
    return document.body.querySelector('.hw-seat-mode');
  };
  const save = async mode => {
    document.body.querySelector('.hw-seat-config').querySelector('.primary').click();
    assert.equal(socket.frames.at(-1).mode, mode);
    await socket.reply('room-seat-config', { seat: { ...seat, mode }, reset: false });
    assert.equal(document.body.querySelector('.hw-seat-mode'), null);
  };
  open().value = 'bypassPermissions';
  await save('bypassPermissions');
  const reopened = open();
  assert.equal(reopened.value, 'bypassPermissions');
  socket.data('host/talk', [[1, { text: 'unrelated' }]]);
  update();
  assert.equal(reopened.value, 'bypassPermissions');
  reopened.value = 'default';
  await save('default');
  assert.equal(open().value, 'default');
  await settle();
});

test('the app rebuilds devices on hive reset and merges only current legacy, log and live records', async t => {
  const { app, win, socket, sockets, update, devices, reset, here } = await appFixture(t);
  reset('hive', [here('A'), here('B')], 'h1');
  assert.equal(devices(), 2);
  reset('hive', [here('A')], 'h2');
  assert.equal(devices(), 1);
  reset('hive', [], 'h3');
  assert.equal(devices(), 0);
  socket.data('host/hive', [[1, { room: 'r' }]]);
  update();
  location.hash = '#/room/r';
  win.dispatchEvent(new Event('hashchange'));
  const records = () => app.querySelectorAll('.rm-mine').map(row => row.dataset.id).sort();
  const say = id => ({ id, at: [1, 'host'], by: 'you', say: id, time: 1 });
  reset('t/r', [say('legacy'), say('shared')], 'old');
  reset('t/r/log', [say('log'), say('shared')], 'log1');
  reset('t/r/live', [say('live'), say('shared')], 'live1');
  assert.deepEqual(records(), ['legacy', 'live', 'log', 'shared']);
  reset('t/r/log', [say('fresh')], 'log2');
  assert.deepEqual(records(), ['fresh', 'legacy', 'live', 'shared']);
  reset('t/r/live', [], 'live2');
  assert.deepEqual(records(), ['fresh', 'legacy', 'shared']);
  reset('t/r', [], 'old2');
  assert.deepEqual(records(), ['fresh']);
  socket.data('host/t/r/log', [[2, say('more')]]);
  update();
  assert.deepEqual(records(), ['fresh', 'more']);
  reset('t/r/log', [], 'log3');
  assert.deepEqual(records(), []);
  const draft = app.querySelector('.rm-composer-input');
  draft.value = '保留未确认的消息';
  draft.dispatchEvent(new Event('input'));
  app.querySelector('.rm-composer-send').click();
  t.mock.timers.tick(REQUEST_MS);
  await settle();
  assert.match(document.body.querySelector('.hw-toast').textContent, /提交结果未知|Check the result/);
  assert.equal(draft.value, '保留未确认的消息');
  assert.equal(socket.ops.filter(op => op === 'room-say').length, 1);
  reset('hive', [], 'h4');
  assert.equal(socket.frames.filter(f => f[0] === 'close').length, 3);
  assert.equal(app.querySelector('.rm-body').hidden, true);
  socket.close();
  t.mock.timers.tick(RETRY_MS);
  await sockets[1].link('next');
  assert.deepEqual(sockets[1].opens.map(f => f[2]), ['next/hive', 'next/talk']);
  assert.deepEqual(sockets[1].ops, ['link']);
});

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgyDriver } from '../src/agy-suite/driver.js';
import { discover } from '../src/agy-suite/discover.js';
import { messages, transcript, userText } from '../src/agy-suite/transcript.js';

const OLD = Date.parse('2026-01-01T00:00:00Z');
const NEW = Date.parse('2026-01-02T00:00:00Z');

async function root(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-driver-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function hubFile(dir, port, csrfToken, mtime = OLD) {
  const at = join(dir, 'antigravity', 'daemon');
  await mkdir(at, { recursive: true });
  const file = join(at, `hub_${port}.json`);
  await writeFile(file, JSON.stringify({ pid: process.pid, httpPort: port, httpsPort: port + 1, csrfToken }));
  await utimes(file, new Date(mtime), new Date(mtime));
  return file;
}

async function transcriptFile(dir, id, rows, full) {
  const at = join(dir, 'antigravity', 'brain', id, '.system_generated', 'logs');
  await mkdir(at, { recursive: true });
  await writeFile(join(at, 'transcript.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  if (full) await writeFile(join(at, 'transcript_full.jsonl'), full.map(row => JSON.stringify(row)).join('\n') + '\n');
}

function conversation(id, title, runState = 'RUN_STATE_IDLE') {
  return { id, annotations: { title }, metadata: { projectId: 'p1' }, state: { runState } };
}

function makeAccounts() {
  const accounts = new Map();
  const calls = [];
  const transport = async ({ hub, method, body }) => {
    calls.push({ port: hub.httpPort, csrf: hub.csrfToken, method, body });
    const account = accounts.get(hub.httpPort);
    if (!account || account.offline) throw new Error('unreachable');
    if (account.csrfToken !== hub.csrfToken) throw new Error('stale csrf token');
    if (method === 'ListConversations') {
      const all = [...account.conversations.values()];
      if (!account.pageSize) return { conversations: all, nextPageToken: '' };
      const start = Number(body.pageToken ?? 0), end = start + account.pageSize;
      return { conversations: all.slice(start, end), nextPageToken: end < all.length ? String(end) : '' };
    }
    if (method === 'GetConversation') {
      const row = account.conversations.get(body.conversationId);
      if (!row) throw new Error('not found');
      return row;
    }
    if (method === 'CreateConversation') {
      if (!body.projectId) throw new Error('projectId required');
      const id = `created-${account.conversations.size + 1}`;
      const row = conversation(id, body.title ?? '', 'RUN_STATE_IDLE');
      account.conversations.set(id, row);
      account.created ??= [];
      account.created.push(body);
      return { conversation: row };
    }
    if (method === 'SendUserCascadeMessage') {
      account.sent ??= [];
      account.sent.push(body);
      return {};
    }
    throw new Error(`unknown method ${method}`);
  };
  return { accounts, calls, transport };
}

function fakeHub() {
  const events = [];
  const peers = {};
  for (const name of ['started', 'took', 'said', 'doing', 'planned', 'ended', 'rested', 'alive', 'asking']) {
    peers[name] = (key, ...args) => events.push({ name, key, args });
  }
  return { peers, events };
}

test('discover picks the newest hub, ignores broken files and falls back on a failed probe', async t => {
  const dir = await root(t);
  await hubFile(dir, 40001, 'token-a', OLD);
  await hubFile(dir, 40002, 'token-b', NEW);
  const at = join(dir, 'antigravity', 'daemon');
  await writeFile(join(at, 'hub_1.json'), '{');
  await writeFile(join(at, 'hub_40003.json'), JSON.stringify({ pid: 0, httpPort: 40003, csrfToken: 'x' }));

  await assert.rejects(discover(dir, async hub => { throw new Error(`dead ${hub.httpPort}`); }), /offline/);

  const seen = [];
  const result = await discover(dir, async hub => {
    seen.push(hub.httpPort);
    if (hub.httpPort === 40002) throw new Error('dead');
    return { ports: hub.httpPort };
  });
  assert.deepEqual(seen, [40002, 40001]);
  assert.equal(result.hub.httpPort, 40001);
  assert.deepEqual(result.rows, { ports: 40001 });

  const live = await discover(dir, async hub => ({ port: hub.httpPort }));
  assert.equal(live.hub.httpPort, 40002);
});

test('transcript sorts by step_index, prefers transcript_full for truncated content and maps roles', async t => {
  const dir = await root(t);
  await transcriptFile(dir, 'c1', [
    { step_index: 10, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'done' },
    { step_index: 2, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>hello</USER_REQUEST>\n<ADDITIONAL_METADATA>m</ADDITIONAL_METADATA>' },
    { step_index: 5, type: 'PLANNER_RESPONSE', status: 'RUNNING', content: '' },
    { step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'short…', truncated_fields: ['content'] },
  ], [
    { step_index: 5, type: 'PLANNER_RESPONSE', content: 'the complete answer' },
  ]);
  const rows = await transcript(dir, 'c1');
  assert.deepEqual(rows.map(row => row.step_index), [2, 5, 10]);
  assert.equal(rows[1].content, 'the complete answer');
  assert.deepEqual(messages(rows), [
    { id: '2', who: 'asked', text: 'hello' },
    { id: '5', who: 'said', text: 'the complete answer' },
    { id: '10', who: 'said', text: 'done' },
  ]);
  assert.equal(userText('<USER_REQUEST>a\nb</USER_REQUEST>'), 'a\nb');
  assert.equal(userText('plain'), 'plain');

  await transcriptFile(dir, 'c2', [{ step_index: 1, type: 'PLANNER_RESPONSE', content: 'short', truncated_fields: ['content'] }]);
  const only = await transcript(dir, 'c2');
  assert.equal(only[0].content, 'short'); // no full log: keep what there is
});

test('sessions expose only joined conversations and follow an account switch without a cached hub', async t => {
  const dir = await root(t);
  const world = makeAccounts();
  await hubFile(dir, 41001, 'token-a', OLD);
  world.accounts.set(41001, { csrfToken: 'token-a', conversations: new Map([['conv-a', conversation('conv-a', 'A')]]) });
  const driver = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0, dataRoot: join(dir, 'data') });
  const hub = fakeHub();
  await driver.start(hub);
  t.after(() => driver.close());

  assert.deepEqual(driver.sessions(), []);
  assert.equal(driver.describe('agy/conv-a'), undefined);
  await assert.rejects(driver.resolveConversation('conv-a'), /not joined/);

  await driver.join('agy/conv-a');
  assert.deepEqual(driver.sessions().map(row => row.key), ['agy/conv-a']);
  assert.equal(driver.describe('agy/conv-a').busy, false);
  assert.equal(driver.idle('agy/conv-a'), true);

  // Another account appears: a new hub file and a new token. The old rows are gone.
  await hubFile(dir, 41002, 'token-b', NEW);
  world.accounts.set(41002, { csrfToken: 'token-b', conversations: new Map([['conv-b', conversation('conv-b', 'B')]]) });
  await driver.poll();
  assert.deepEqual(driver.sessions(), []);
  assert.equal(driver.available(), true);
  assert.equal(world.calls.at(-1).csrf, 'token-b');
  await driver.join('agy/conv-b');
  assert.deepEqual(driver.sessions().map(row => row.key), ['agy/conv-b']);

  // The token changed on the same port: a cached descriptor would now fail.
  await hubFile(dir, 41002, 'token-c', NEW + 1);
  world.accounts.set(41002, { csrfToken: 'token-c', conversations: new Map([['conv-b', conversation('conv-b', 'B')]]) });
  await driver.poll();
  assert.equal(world.calls.at(-1).csrf, 'token-c');
  assert.deepEqual(driver.sessions().map(row => row.key), ['agy/conv-b']);

  // Listing follows page tokens.
  world.accounts.get(41002).pageSize = 1;
  world.accounts.get(41002).conversations.set('conv-c', conversation('conv-c', 'C'));
  await driver.poll();
  await driver.join('agy/conv-c');
  assert.deepEqual(driver.sessions().map(row => row.key), ['agy/conv-b', 'agy/conv-c']);

  // The joined set (ids only) survives a restart from dataRoot.
  const again = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0, dataRoot: join(dir, 'data') });
  await again.start(fakeHub());
  t.after(() => again.close());
  assert.deepEqual(again.sessions().map(row => row.key), ['agy/conv-b', 'agy/conv-c']);
});

test('resolveConversation honours an explicit id, then a unique running one, then the latest delivery', async t => {
  const dir = await root(t);
  const world = makeAccounts();
  await hubFile(dir, 42001, 't');
  world.accounts.set(42001, { csrfToken: 't', conversations: new Map([
    ['a', conversation('a', 'A', 'RUN_STATE_RUNNING')],
    ['b', conversation('b', 'B', 'RUN_STATE_RUNNING')],
    ['c', conversation('c', 'C')],
  ]) });
  const driver = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0 });
  await driver.start(fakeHub());
  t.after(() => driver.close());
  for (const id of ['a', 'b', 'c']) await driver.join(`agy/${id}`);

  await assert.rejects(driver.resolveConversation(), /conversation_id/);
  assert.equal(await driver.resolveConversation('b'), 'b');
  assert.equal(await driver.resolveConversation('agy/c'), 'c');
  await assert.rejects(driver.resolveConversation('nope'), /conversation_id/);

  world.accounts.get(42001).conversations.get('a').state.runState = 'RUN_STATE_IDLE';
  world.accounts.get(42001).conversations.get('b').state.runState = 'RUN_STATE_IDLE';
  await assert.rejects(driver.resolveConversation(), /conversation_id/);

  await driver.deliver('agy/c', 'peer-1', 'first');
  assert.equal(await driver.resolveConversation(), 'c');
  await driver.deliver('agy/a', 'peer-2', 'last');
  assert.equal(await driver.resolveConversation(), 'a');

  world.accounts.get(42001).conversations.get('b').state.runState = 'RUN_STATE_RUNNING';
  assert.equal(await driver.resolveConversation(), 'b');
});

test('drives started → took → doing → said → ended → rested from transcript changes', async t => {
  const dir = await root(t);
  const world = makeAccounts();
  await hubFile(dir, 43001, 't');
  const account = { csrfToken: 't', conversations: new Map([['conv', conversation('conv', 'Conv')]]) };
  world.accounts.set(43001, account);
  const driver = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0 });
  const hub = fakeHub();
  await driver.start(hub);
  t.after(() => driver.close());
  await driver.join('agy/conv');
  hub.events.length = 0;

  await driver.deliver('agy/conv', 'peer-7', '你好');
  assert.deepEqual(account.sent, [{ cascadeId: 'conv', items: [{ text: '你好' }] }]);

  await transcriptFile(dir, 'conv', [
    { step_index: 3, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>你好</USER_REQUEST>\n<ADDITIONAL_METADATA>m</ADDITIONAL_METADATA>' },
  ]);
  account.conversations.get('conv').state.runState = 'RUN_STATE_RUNNING';
  await driver.poll();
  assert.deepEqual(hub.events.filter(event => event.name !== 'alive').map(event => [event.name, event.args[0]]),
    [['started', undefined], ['took', 'peer-7']].map(([name, arg]) => [name, arg]));
  assert.equal(hub.events.find(event => event.name === 'took').args[0], 'peer-7');

  await transcriptFile(dir, 'conv', [
    { step_index: 3, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>你好</USER_REQUEST>\n<ADDITIONAL_METADATA>m</ADDITIONAL_METADATA>' },
    { step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', content: '我先看看', tool_calls: [{ name: 'read_file', args: { path: '/x' } }] },
    { step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', content: '完成了' },
  ]);
  hub.events.length = 0;
  await driver.poll();
  assert.deepEqual(hub.events.filter(event => ['doing', 'said'].includes(event.name)).map(event => [event.name, ...event.args]),
    [['doing', 'read_file', '{"path":"/x"}'], ['said', '我先看看'], ['said', '完成了']]);

  account.conversations.get('conv').state.runState = 'RUN_STATE_IDLE';
  hub.events.length = 0;
  await driver.poll();
  assert.deepEqual(hub.events.filter(event => ['ended', 'rested'].includes(event.name)).map(event => [event.name, ...event.args]),
    [['ended', 'completed', undefined], ['rested']]);
  assert.equal(driver.idle('agy/conv'), true);

  // Another turn ends in ERROR_MESSAGE: the outcome is failed, with its text as the reason.
  await transcriptFile(dir, 'conv', [
    { step_index: 3, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>你好</USER_REQUEST>\n<ADDITIONAL_METADATA>m</ADDITIONAL_METADATA>' },
    { step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', content: '我先看看', tool_calls: [{ name: 'read_file', args: { path: '/x' } }] },
    { step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', content: '完成了' },
    { step_index: 6, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>再来</USER_REQUEST>' },
    { step_index: 7, type: 'ERROR_MESSAGE', status: 'ERROR', content: 'boom' },
  ]);
  account.conversations.get('conv').state.runState = 'RUN_STATE_RUNNING';
  hub.events.length = 0;
  await driver.poll();
  assert.deepEqual(hub.events.filter(event => event.name === 'started').length, 1);
  account.conversations.get('conv').state.runState = 'RUN_STATE_IDLE';
  hub.events.length = 0;
  await driver.poll();
  assert.deepEqual(hub.events.filter(event => event.name === 'ended').map(event => event.args), [['failed', 'boom']]);
});

test('open verifies an explicit id, creates only with projectId, and deliver is refused outside the hive', async t => {
  const dir = await root(t);
  const world = makeAccounts();
  await hubFile(dir, 44001, 't');
  world.accounts.set(44001, { csrfToken: 't', conversations: new Map([['x', conversation('x', 'X')]]) });
  const readOnly = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0 });
  await readOnly.start(fakeHub());
  t.after(() => readOnly.close());
  await assert.rejects(readOnly.open('agy', undefined, undefined), /read-only/);
  assert.equal(await readOnly.open('agy', undefined, 'x'), 'agy/x');
  await assert.rejects(readOnly.open('agy', undefined, 'missing'), /not found|no such conversation/);

  const writing = createAgyDriver({ geminiRoot: dir, transport: world.transport, pollMs: 0, projectId: 'p1' });
  await writing.start(fakeHub());
  t.after(() => writing.close());
  const key = await writing.open('agy', undefined, undefined, { title: '新的' });
  assert.match(key, /^agy\/created-/);
  assert.deepEqual(world.accounts.get(44001).created, [{ projectId: 'p1', title: '新的' }]);
  await assert.rejects(writing.deliver('agy/uninvited', 'peer-1', 'hi'), /not in the hive/);
  await assert.rejects(writing.deliver('agy/x', 'peer-1', 'hi'), /not in the hive/); // x joined only on readOnly's state
});

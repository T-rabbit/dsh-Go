import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startMcpBridge } from '../src/agy-suite/mcp-bridge.js';

const script = fileURLToPath(new URL('../mcp/agy-peers-mcp.js', import.meta.url));
const token = randomBytes(24).toString('base64url');
const options = { host: '127.0.0.1', port: 0, token };

async function fixture(t) {
  const calls = [], ids = [];
  const waiting = Promise.withResolvers();
  const driver = { async resolveConversation(id) {
    ids.push(id);
    if (id === 'missing') throw new Error('not joined');
    return id ?? 'default';
  } };
  const hub = { peers: { async call(key, tool, args, signal) {
    calls.push({ key, tool, args });
    if (tool === 'wait') {
      waiting.resolve(signal);
      await once(signal, 'abort');
      signal.throwIfAborted();
    }
    return key;
  } } };
  const { url, close } = await startMcpBridge({ ...options, driver, hub });
  t.after(close);
  const post = (body, authorization = `Bearer ${token}`) => fetch(url, {
    method: 'POST', headers: { authorization }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { calls, ids, post, url, close, waiting: waiting.promise };
}

test('rejects wildcard, DNS, public binds and missing token', async () => {
  for (const host of ['', '0.0.0.0', '::', 'localhost', '8.8.8.8']) {
    await assert.rejects(startMcpBridge({ ...options, host }), /address/);
  }
  await assert.rejects(startMcpBridge({ ...options, token: '' }), /token/);
});

test('auth, method, size and invalid inputs fail before resolving a caller', async t => {
  const { post, ids, url } = await fixture(t);
  assert.equal((await fetch(url)).status, 404);
  for (const auth of ['', `Basic  ${token}`, `Bearer ${'x'.repeat(token.length)}`]) {
    assert.equal((await post({ tool: 'peers' }, auth)).status, 401);
  }
  assert.equal((await post('x'.repeat(512 * 1024 + 1))).status, 413);
  for (const input of ['{', null, { tool: 'bogus' }, { tool: 'read', args: [] },
    { tool: 'send', conversationId: null }, { tool: 'send', conversation_id: 'a', args: { conversation_id: 'b' } }]) {
    assert.equal((await post(input)).status, 400);
  }
  assert.deepEqual(ids, []);
});

test('resolves every call, strips routing hints and never falls back on a resolver error', async t => {
  const { post, ids, calls } = await fixture(t);
  for (const params of [{}, { conversationId: 'a' }, { conversation_id: 'b' }, { args: { conversation_id: 'c', from: 'x' } }]) {
    assert.equal((await post({ tool: 'read', ...params })).status, 200);
  }
  const rejected = await post({ tool: 'send', conversationId: 'missing' });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await rejected.json(), { error: 'not joined' });
  assert.deepEqual(ids, [undefined, 'a', 'b', 'c', 'missing']);
  assert.deepEqual(calls, ['default', 'a', 'b', 'c'].map(id => ({
    key: `agy/${id}`, tool: 'read', args: id === 'c' ? { from: 'x' } : {},
  })));
});

test('closing the listener aborts pending calls', { timeout: 5000 }, async t => {
  const { post, close, waiting } = await fixture(t);
  const disconnected = assert.rejects(post({ tool: 'wait' }));
  const aborted = once(await waiting, 'abort');
  await close();
  await Promise.all([disconnected, aborted]);
});

test('stdio checks mode, preserves schemas, forwards errors and cancels without replying', { timeout: 8000 }, async t => {
  const { url, waiting } = await fixture(t);
  const dir = await mkdtemp(join(tmpdir(), 'agy-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  await writeFile(path, JSON.stringify({ url, token }), { mode: 0o600 });
  await chmod(path, 0o644);
  const bad = spawnSync(process.execPath, [script, path], { input: '', encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /0600/);
  assert.ok(!bad.stderr.includes(token));
  await chmod(path, 0o600);
  const child = spawn(process.execPath, [script, path]);
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  const next = async () => JSON.parse((await lines.next()).value);
  send(1, 'initialize', { protocolVersion: '2025-06-18' });
  assert.deepEqual((await next()).result.capabilities, { tools: {} });
  send(2, 'tools/list');
  const { tools } = (await next()).result;
  assert.equal(tools.length, 5);
  for (const tool of tools) assert.equal(tool.inputSchema.properties.conversation_id.type, 'string');
  assert.deepEqual(tools.find(tool => tool.name === 'read').inputSchema.required, ['from']);
  send(3, 'tools/call', { name: 'peers', arguments: { conversation_id: 'joined' } });
  assert.equal((await next()).result.content[0].text, 'agy/joined');
  send(4, 'tools/call', { name: 'peers', arguments: { conversation_id: 'missing' } });
  assert.equal((await next()).result.isError, true);
  send(5, 'tools/call', { name: 'wait' });
  const aborted = once(await waiting, 'abort');
  send(undefined, 'notifications/cancelled', { requestId: 5 });
  await aborted;
  send(6, 'ping');
  assert.equal((await next()).id, 6);
  const exit = once(child, 'exit');
  child.stdin.end();
  assert.equal((await exit)[0], 0);
  assert.ok((await lines.next()).done);
});

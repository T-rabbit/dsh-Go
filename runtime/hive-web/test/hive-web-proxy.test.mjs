import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Node } from '../../agent-host/lib/hive/node.js';
import { acceptUpgrade } from '../../agent-host/lib/ws.js';
import { startAgentHost } from '../../agent-host/lib/server.js';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';

const CHANNEL = '/dsh-go/v1/agent-backends/channel';

function httpCall(url, { method = 'GET', headers = {} } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: target.hostname, port: target.port, path: target.pathname + target.search, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function clientText(text, first = 0x81) {
  const payload = Buffer.from(text), mask = randomBytes(4), length = payload.length;
  let head;
  if (length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | length; }
  else if (length < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(length, 2); }
  else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(length), 2); }
  head[0] = first;
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

class ChannelClient {
  constructor(socket, head) {
    this.socket = socket; this.buffer = Buffer.alloc(0); this.seen = []; this.onmessage = undefined;
    socket.on('data', chunk => this.push(chunk));
    socket.on('error', () => {});
    if (head?.length) this.push(head);
  }
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const opcode = this.buffer[0] & 0x0f;
      let length = this.buffer[1] & 0x7f, offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (this.buffer.length < 10) return; length = Number(this.buffer.readBigUInt64BE(2)); offset = 10; }
      if (this.buffer[1] & 0x80) offset += 4;
      if (this.buffer.length < offset + length) return;
      const payload = this.buffer.subarray(offset, offset + length);
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 8) this.closeCode = payload.readUInt16BE();
      if (opcode === 1) {
        try { const message = JSON.parse(payload.toString('utf8')); this.seen.push(message); this.onmessage?.(message); } catch { /* not JSON */ }
      }
    }
  }
  send(value) { this.socket.write(clientText(JSON.stringify(value))); }
  destroy() { this.socket.destroy(); }
}

function openChannel(url, headers = {}) {
  const target = new URL(url);
  const key = randomBytes(16).toString('base64');
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: target.hostname, port: target.port, path: target.pathname + target.search,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': key, ...headers },
    });
    req.once('upgrade', (res, socket, head) => resolve({ status: res.statusCode, client: new ChannelClient(socket, head) }));
    req.once('response', res => { res.resume(); resolve({ status: res.statusCode }); });
    req.once('error', reject);
    req.end();
  });
}

async function until(check, timeout = 4_000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function waitFor(client, predicate, timeout = 4_000) {
  const existing = client.seen.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    const timer = setInterval(() => {
      const found = client.seen.find(predicate);
      if (found) { clearInterval(timer); resolve(found); }
      else if (Date.now() > deadline) { clearInterval(timer); reject(new Error('timed out waiting for channel message')); }
    }, 5);
  });
}

function probeDriver() {
  const sessions = new Set();
  const driver = {
    owns: key => key.startsWith('probe/'),
    agents: async () => [{ id: 'probe', label: 'Probe' }],
    open: async (agent, cwd, session) => { const key = `probe/${session ?? randomBytes(3).toString('hex')}`; sessions.add(key); return key; },
    deliver: async () => ({ accepted: true }),
    stop: async () => {},
    idle: () => true,
    describe: key => ({ key, agent: 'probe', label: 'Probe', cwd: '/tmp', busy: false }),
    sessions: () => [...sessions].map(driver.describe),
    read: () => [],
  };
  return driver;
}

async function startHive(t, { driver } = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hive-web-test-'));
  const host = await startAgentHost({ host: '127.0.0.1', port: 0, dataRoot, ...(driver ? { hub: { peers: [driver] } } : {}) });
  const inner = new URL(host.url);
  const webRoot = await mkdtemp(join(tmpdir(), 'hive-web-root-'));
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>hive</title><script src="/status.js"></script>');
  await writeFile(join(webRoot, 'assets', 'app.js'), 'export const ok = true;\n');
  const config = loadConfig(['--host', '127.0.0.1', '--port', '0'], {});
  const token = `hive-web-token-${randomBytes(4).toString('hex')}`;
  const server = await startServer({
    config, token, webRoot, upstream: { host: inner.hostname, port: Number(inner.port), token: inner.searchParams.get('token') },
  });
  t.after(async () => {
    await server.close();
    await host.close();
    await rm(dataRoot, { recursive: true, force: true });
    await rm(webRoot, { recursive: true, force: true });
  });
  return { host, server, url: server.url, token, webRoot, dataRoot };
}

test('HTTP gate: health, LAN auth status, login cookie, CSRF logout, static CSP and Host allowlist', { timeout: 30_000 }, async t => {
  const f = await startHive(t);
  assert.match(f.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(f.url.endsWith('/'), false);

  const health = await httpCall(`${f.url}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.text), { ok: true, app: 'hive-web' });

  const status = await httpCall(`${f.url}/api/auth/status`);
  assert.equal(status.status, 200);
  assert.deepEqual(JSON.parse(status.text), { authenticated: true, mode: 'lan', lan: true });

  const page = await httpCall(`${f.url}/`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>hive<\/title>/);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  const asset = await httpCall(`${f.url}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /javascript/);
  assert.equal((await httpCall(`${f.url}/..%2F..%2Fetc%2Fpasswd`)).status, 404);

  const host = 'hive.cucc.734000.xyz:2083';
  assert.equal((await httpCall(f.url + '/', { headers: { host, 'x-forwarded-for': '127.0.0.1' } })).status, 200, 'the SPA shell loads before auth so login can render');
  for (const path of ['/api/auth/status', '/dsh-go/v1/agent-backends']) {
    assert.equal((await httpCall(f.url + path, { headers: { host, 'x-forwarded-for': '127.0.0.1' } })).status, 401);
  }
  const loginUrl = `${f.url}/login?token=${encodeURIComponent(f.token)}`;
  assert.equal((await httpCall(loginUrl, { headers: { host, origin: f.url } })).status, 403);
  const publicLogin = await httpCall(loginUrl, { headers: { host, 'x-forwarded-proto': 'http' } });
  assert.equal(publicLogin.headers.location, `https://${host}/`);
  assert.match(publicLogin.headers['set-cookie'][0], /; Secure/);

  assert.equal((await httpCall(`${f.url}/api/health`, { headers: { host: 'evil.example' } })).status, 403);
  assert.equal(JSON.parse((await httpCall(`${f.url}/api/health`, { headers: { host: 'evil.example' } })).text).error.code, 'forbidden-host');

  assert.equal((await httpCall(`${f.url}/login?token=wrong`)).status, 401);
  const login = await httpCall(`${f.url}/login?token=${encodeURIComponent(f.token)}`);
  assert.equal(login.status, 303);
  assert.equal(login.headers.location, `${f.url}/`);
  const setCookie = [login.headers['set-cookie']].flat().join('; ');
  assert.match(setCookie, /^hive_web_local=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.ok(!/Secure/i.test(setCookie), 'http origins do not get the Secure attribute');
  const cookie = setCookie.split(';')[0];
  const viaCookie = JSON.parse((await httpCall(`${f.url}/api/auth/status`, { headers: { cookie } })).text);
  assert.equal(viaCookie.mode, 'cookie');

  assert.equal((await httpCall(`${f.url}/api/logout`, { method: 'POST', headers: { cookie } })).status, 403);
  assert.equal((await httpCall(`${f.url}/api/logout`, { method: 'POST', headers: { cookie, 'x-hive-csrf': '1' } })).status, 415);
  const out = await httpCall(`${f.url}/api/logout`, { method: 'POST', headers: { cookie, 'x-hive-csrf': '1', 'content-type': 'application/json' } });
  assert.equal(out.status, 200);
  assert.match([out.headers['set-cookie']].flat().join('; '), /Max-Age=0/);

  const backends = await httpCall(`${f.url}/dsh-go/v1/agent-backends?only=%5B%5D`);
  assert.equal(backends.status, 200);
  assert.equal(JSON.parse(backends.text).v, 1);
  assert.ok(Array.isArray(JSON.parse(backends.text).backends));
  assert.equal((await httpCall(`${f.url}/dsh-go/v1/agent-host?ping=1`)).status, 404, 'not on the whitelist');
});

test('HTTP and WS rebuild upstream headers and never relay Set-Cookie or CORS', { timeout: 5000 }, async t => {
  const observed = [];
  const inner = createServer((req, res) => {
    observed.push(req);
    res.writeHead(200, { 'set-cookie': 'private=inner', 'access-control-allow-origin': '*', 'content-type': 'image/png' });
    res.end('image');
  });
  inner.on('upgrade', (req, socket, head) => {
    observed.push(req);
    acceptUpgrade(req, socket, head, { maxMessage: 1024 }).send('{"op":"ready"}');
  });
  inner.listen(0, '127.0.0.1');
  await once(inner, 'listening');
  const upstream = { host: '127.0.0.1', port: inner.address().port, token: 'upstream-fixture' };
  const config = loadConfig(['--host', '127.0.0.1', '--port', '0'], {});
  const server = await startServer({ config, token: 'edge-fixture', upstream });
  t.after(async () => { await server.close(); await new Promise(resolve => inner.close(resolve)); });
  const headers = { origin: server.url, referer: server.url, authorization: 'Bearer edge-fixture', cookie: 'browser=value', 'x-forwarded-for': '127.0.0.1' };
  for (const path of ['', '/sessions', '/image']) {
    const response = await httpCall(`${server.url}/dsh-go/v1/agent-backends${path}?id=1&token=ignored`, { headers });
    assert.equal(response.text, 'image');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.equal(observed.at(-1).url, `/dsh-go/v1/agent-backends${path}?id=1`);
  }
  const { client } = await openChannel(server.url + CHANNEL, headers);
  await waitFor(client, message => message.op === 'ready');
  assert.equal(observed.length, 4);
  for (const req of observed) {
    assert.equal(req.headers.host, `127.0.0.1:${upstream.port}`);
    assert.equal(req.headers.authorization, `Bearer ${upstream.token}`);
    for (const name of ['origin', 'referer', 'cookie', 'x-forwarded-for']) assert.equal(req.headers[name], undefined);
  }
  const closed = once(client.socket, 'close');
  await server.close();
  await closed;
});

test('WS gate: a missing or foreign Origin is refused; a valid Origin or a bearer token is admitted', { timeout: 30_000 }, async t => {
  const f = await startHive(t);
  const url = f.url + CHANNEL;
  assert.equal((await openChannel(url)).status, 403);
  assert.equal((await openChannel(url, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await openChannel(url, { origin: f.url, host: 'evil.example' })).status, 403);
  const host = 'hive.cucc.734000.xyz:2083';
  assert.equal((await openChannel(url, { host, origin: `https://${host}` })).status, 401);

  const good = await openChannel(url, { origin: f.url });
  assert.equal(good.status, 101);
  assert.deepEqual(await waitFor(good.client, m => m.op === 'ready'), { op: 'ready', v: 1 });
  good.client.destroy();

  const bearer = await openChannel(url, { authorization: `Bearer ${f.token}` });
  assert.equal(bearer.status, 101);
  assert.deepEqual(await waitFor(bearer.client, m => m.op === 'ready'), { op: 'ready', v: 1 });
  bearer.client.destroy();
});

test('LAN checks upgrade head, fragmented requests, sequence, binary and cumulative 4 MiB limit', { timeout: 15000 }, async t => {
  const f = await startHive(t);
  const target = new URL(f.url);
  const socket = connect(Number(target.port), target.hostname);
  await once(socket, 'connect');
  const headers = [`GET ${CHANNEL} HTTP/1.1`, `Host: ${target.host}`, `Origin: ${f.url}`,
    'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, '', ''].join('\r\n');
  socket.write(Buffer.concat([Buffer.from(headers), clientText('{"op":"settings","id":1}') ]));
  let response = Buffer.alloc(0);
  while (!response.includes('\r\n\r\n')) response = Buffer.concat([response, (await once(socket, 'data'))[0]]);
  const client = new ChannelClient(socket, response.subarray(response.indexOf('\r\n\r\n') + 4));
  assert.equal((await waitFor(client, m => m.id === 1)).error.code, 'auth-required');
  socket.write(Buffer.concat([clientText('{"op":"set', 1), clientText('tings","id":2}', 128)]));
  assert.equal((await waitFor(client, m => m.id === 2)).error.code, 'auth-required');
  socket.destroy();
  for (const [code, frames] of [
    [1003, [clientText('{}', 0x82)]], [1002, [clientText('{}', 128)]],
    [1002, [clientText('', 1), clientText('{}')]],
    [1009, [clientText(' '.repeat(4 * 1024 * 1024), 1), clientText('x', 128)]],
    [1009, [Buffer.from('81ff0000000000400001', 'hex')]],
  ]) {
    const { client } = await openChannel(f.url + CHANNEL, { origin: f.url });
    client.socket.write(Buffer.concat(frames));
    await until(() => client.closeCode);
    assert.equal(client.closeCode, code);
    client.destroy();
  }
});

test('through the proxy a real startAgentHost answers ready -> link -> hive -> room -> room feed; LAN may not change host settings', { timeout: 60_000 }, async t => {
  const f = await startHive(t, { driver: probeDriver() });
  const channel = await openChannel(f.url + CHANNEL, { origin: f.url });
  assert.equal(channel.status, 101);
  const client = channel.client;
  assert.deepEqual(await waitFor(client, m => m.op === 'ready'), { op: 'ready', v: 1 });

  let link;
  client.onmessage = message => { if (Array.isArray(message) && link) link.receive(message); };
  client.send({ id: 1, op: 'link', node: 'browser-1' });
  const linked = await waitFor(client, m => m.id === 1);
  assert.equal(linked.ok, true, JSON.stringify(linked));
  const hubNode = linked.result.node;
  assert.equal(typeof hubNode, 'string');

  const node = new Node('browser-1');
  link = node.link(hubNode, frame => client.send(frame));
  for (const message of client.seen) if (Array.isArray(message)) link.receive(message);

  const hive = [];
  node.subscribe(`${hubNode}/hive`, {}, entries => { if (entries) hive.push(...entries); });
  await until(() => JSON.stringify(hive).includes('"here"'));
  const hiveText = JSON.stringify(hive);
  assert.match(hiveText, /"here"/);

  client.send({ id: 2, op: 'room-open', text: 'hello hive room', agents: ['probe'] });
  const opened = await waitFor(client, m => m.id === 2);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const room = opened.result.room;
  assert.equal(typeof room, 'string');

  const roomFeed = [];
  node.subscribe(`${hubNode}/t/${room}`, {}, entries => { if (entries) roomFeed.push(...entries); });
  await until(() => JSON.stringify(roomFeed).includes('hello hive room'));
  assert.ok(JSON.stringify(roomFeed).includes('hello hive room'));

  client.send({ id: 3, op: 'settings', idleMinutes: 5 });
  const blocked = await waitFor(client, m => m.id === 3);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'auth-required');
  client.send({ id: 4, op: ['settings'] });
  assert.equal((await waitFor(client, m => m.id === 4)).error.code, 'auth-required');
  client.destroy();
});

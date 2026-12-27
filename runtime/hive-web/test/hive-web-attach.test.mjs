import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { acceptUpgrade } from '../../agent-host/lib/ws.js';
import { loadConfig } from '../src/config.js';
import { createAuth } from '../src/lan-auth.js';
import { AGENTS_CHANNEL, AGENTS_ROOT, createHostJsonUpstream, createProxy } from '../src/proxy.js';
import { startServer } from '../src/server.js';

function req(remoteAddress, headers = {}) {
  return { headers: { host: 'localhost:5095', ...headers }, socket: { remoteAddress } };
}

test('loadConfig: --attach-host-json parses cleanly without consuming next arg', () => {
  const cfg = loadConfig(['--attach-host-json', '--port', '5099'], {});
  assert.equal(cfg.attachHostJson, true);
  assert.equal(cfg.port, 5099);
  assert.deepEqual(cfg.trustedProxies, ['192.168.8.28', '192.168.8.228']);

  const envCfg = loadConfig([], { HIVE_WEB_ATTACH_HOST: '1' });
  assert.equal(envCfg.attachHostJson, true);
});

test('lan-auth: both .28 and .228 are denied LAN bypass and proxy headers fail closed', () => {
  const auth = createAuth({
    allowedOrigins: ['http://localhost:5095', 'https://hive.cucc.734000.xyz:2083'],
    publicOrigin: 'https://hive.cucc.734000.xyz:2083',
    trustedProxies: ['192.168.8.28', '192.168.8.228'],
    token: 'secret-token',
  });
  assert.equal(auth.check(req('192.168.8.64')).ok, true);
  assert.equal(auth.check(req('192.168.8.64')).mode, 'lan');
  assert.equal(auth.check(req('192.168.8.28')).status, 401);
  assert.equal(auth.check(req('192.168.8.228')).status, 401);
  for (const [k, v] of [
    ['x-forwarded-for', '192.168.8.64'],
    ['x-real-ip', '192.168.8.64'],
    ['forwarded', 'for=192.168.8.64'],
    ['cf-connecting-ip', '192.168.8.64'],
  ]) {
    const verdict = auth.check(req('192.168.8.64', { [k]: v }));
    assert.equal(verdict.ok, false, `${k} must disable LAN bypass`);
    assert.equal(verdict.status, 401);
  }
});

test('createHostJsonUpstream rotates cleanly on host.json update and proxy returns 502 when missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hive-attach-'));
  const file = join(dir, 'host.json');
  const mkUpstream = (label) => {
    const srv = createServer((rq, rs) => {
      if (rq.headers.authorization !== `Bearer tok-${label}`) {
        rs.writeHead(401).end();
        return;
      }
      rs.writeHead(200, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({ label }));
    });
    srv.on('upgrade', (rq, sock, head) => {
      const ws = acceptUpgrade(rq, sock, head, { maxMessage: 1024 * 1024 });
      if (!ws) return;
      if (rq.headers.authorization !== `Bearer tok-${label}`) {
        ws.close(1008, 'bad token');
        return;
      }
      ws.send(JSON.stringify({ label }));
      ws.on('message', () => ws.close(1000));
    });
    return srv;
  };

  const s1 = mkUpstream('one');
  const s2 = mkUpstream('two');
  await new Promise(r => s1.listen(0, '127.0.0.1', r));
  await new Promise(r => s2.listen(0, '127.0.0.1', r));
  const resolver = createHostJsonUpstream(dir);
  const proxy = createProxy({ upstream: resolver });
  const app = await startServer({
    config: loadConfig(['--port', '0', '--attach-host-json'], {}),
    token: 'web-tok',
    upstream: resolver,
  });

  try {
    // Missing host.json -> 502
    const r0 = await fetch(`${app.url}${AGENTS_ROOT}`);
    assert.equal(r0.status, 502);

    // Point to s1
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${s1.address().port}`, token: 'tok-one' }));
    const r1 = await fetch(`${app.url}${AGENTS_ROOT}`);
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { label: 'one' });

    // Rotate to s2 with bumped mtime
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${s2.address().port}`, token: 'tok-two' }));
    const future = new Date(Date.now() + 2000);
    utimesSync(file, future, future);

    const r2 = await fetch(`${app.url}${AGENTS_ROOT}`);
    assert.equal(r2.status, 200);
    assert.deepEqual(await r2.json(), { label: 'two' });

    // Verify WS upgrade routes to rotated s2
    const wsMsg = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${app.url.replace('http:', 'ws:')}${AGENTS_CHANNEL}`, {
        headers: { origin: app.url },
      });
      ws.onmessage = ev => { resolve(JSON.parse(ev.data)); ws.send('bye'); };
      ws.onerror = reject;
    });
    assert.deepEqual(wsMsg, { label: 'two' });
  } finally {
    proxy.close();
    await app.close();
    s1.close();
    s2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('login rate limit returns 429 after 15 failures and clears after success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hive-rl-'));
  writeFileSync(join(dir, 'host.json'), JSON.stringify({ url: 'http://127.0.0.1:1', token: 'x' }));
  const app = await startServer({
    config: loadConfig(['--port', '0', '--attach-host-json'], {}),
    token: 'right-token',
    upstream: createHostJsonUpstream(dir),
  });
  try {
    // 5 failures followed by valid login clears counter
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${app.url}/login?token=wrong`, { redirect: 'manual' });
      assert.equal(r.status, 401);
    }
    const ok = await fetch(`${app.url}/login?token=right-token`, { redirect: 'manual' });
    assert.equal(ok.status, 303);

    // Now 15 failures succeed in returning 401, 16th returns 429 even with valid token
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${app.url}/login?token=wrong`, { redirect: 'manual' });
      assert.equal(r.status, 401);
    }
    const blocked = await fetch(`${app.url}/login?token=right-token`, { redirect: 'manual' });
    assert.equal(blocked.status, 429);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

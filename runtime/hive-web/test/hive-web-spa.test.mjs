// SPA boundary: the shell and its asset files must load before auth (the login page
// renders from them), while every API/proxy path still needs LAN, cookie or bearer.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = request({
      hostname: target.hostname, port: target.port, path: target.pathname + target.search, method: 'GET', headers,
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); req.end();
  });
}

test('SPA shell and assets load before auth; API and proxy do not; deep links fall back to index', async t => {
  const config = loadConfig(['--host', '127.0.0.1', '--port', '0'], {});
  const token = 'spa-test-token';
  const server = await startServer({ config, token, upstream: { host: '127.0.0.1', port: 1, token: 'inner' } });
  t.after(() => server.close());
  const host = 'hive.cucc.734000.xyz:2083';

  for (const path of ['/', '/main.js', '/styles/tokens.css', '/ui/hive-page.js', '/lib/state/channel.js', '/lib/brand.js', '/assets/agents/dsh.png', '/assets/user.svg', '/room/some-id', '/session/dsh%2Fabc', '/login', '/favicon.svg']) {
    const response = await get(server.url + path, { host });
    assert.equal(response.status, 200, `unauthenticated static ${path}`);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  }
  assert.match((await get(server.url + '/assets/agents/dsh.png', { host })).headers['content-type'], /image\/png/);
  assert.match((await get(server.url + '/assets/user.svg', { host })).headers['content-type'], /image\/svg\+xml/);
  const page = await get(server.url + '/room/some-id', { host });
  assert.match(page.text, /<script type="module" src="\/main\.js">/);

  for (const path of ['/api/auth/status', '/dsh-go/v1/agent-backends', '/dsh-go/v1/agent-backends/sessions']) {
    assert.equal((await get(server.url + path, { host })).status, 401, `protected ${path}`);
  }
  assert.equal((await get(server.url + '/login?token=wrong', { host })).status, 401);
  assert.equal((await get(server.url + '/api/auth/status', { host, authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await get(server.url + '/favicon.ico', { host })).status, 204);
});

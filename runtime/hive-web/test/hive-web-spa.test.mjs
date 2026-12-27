// SPA boundary: the shell and its asset files must load before auth (the login page
// renders from them), while every API/proxy path still needs LAN, cookie or bearer.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { parseRoute, routeHash } from '../web/lib/route.js';
import { mountLogin } from '../web/ui/login-view.js';
import { installDOM } from './web-dom.mjs';

function get(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = request({
      hostname: target.hostname, port: target.port, path: target.pathname + target.search, method, headers,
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
  const shell = await get(server.url + '/', { host });
  assert.match(shell.text, /<script type="module" src="\/main\.js">/);
  for (const path of ['/hive', '/room/sample', '/session/demo', '/room/a.b', '/session/dsh%2Ftask.1', '/login']) {
    const page = await get(server.url + path, { host });
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8', path);
    assert.equal(page.text, shell.text);
    assert.equal(page.headers.etag, shell.headers.etag);
    const cached = await get(server.url + path, { host, 'if-none-match': shell.headers.etag });
    assert.equal(cached.status, 304);
    assert.equal(cached.text, '');
  }
  assert.equal((await get(server.url + '/ui/missing.js', { host, 'if-none-match': '*' })).status, 404);

  for (const path of ['/api/auth/status', '/dsh-go/v1/agent-backends', '/dsh-go/v1/agent-backends/sessions']) {
    assert.equal((await get(server.url + path, { host })).status, 401, `protected ${path}`);
  }
  assert.equal((await get(server.url + '/login?token=wrong', { host })).status, 401);
  assert.equal((await get(server.url + '/api/auth/status', { host, authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await get(server.url + '/favicon.ico', { host })).status, 204);
});

test('deep links and hash navigation decode once and can return to the hive', () => {
  const route = path => parseRoute(new URL(path, 'http://example.test'));
  for (const [path, expected] of [
    ['/room/sample', { name: 'room', id: 'sample' }],
    ['/session/demo', { name: 'session', key: 'demo' }],
    ['/room/项目%20A', { name: 'room', id: '项目 A' }],
    ['/session/dsh%2Fa%252Fb', { name: 'session', key: 'dsh/a%2Fb' }],
    ['/session/agent/one.v2', { name: 'session', key: 'agent/one.v2' }],
  ]) {
    assert.deepEqual(route(path + '?tab=x'), expected);
    assert.deepEqual(route('/#' + path), expected);
    assert.deepEqual(route('/room/old' + routeHash(expected.name, expected.id ?? expected.key)), expected);
  }
  for (const path of ['/', '/hive', '/room/', '/session', '/#/room/%zz', '/session/demo#/hive']) {
    assert.deepEqual(route(path), { name: 'hive' });
  }
});

test('login resumes the selected view without forwarding unrelated URL parameters', t => {
  installDOM(t);
  const previous = globalThis.location;
  t.after(() => { if (previous === undefined) delete globalThis.location; else globalThis.location = previous; });
  const root = document.createElement('main');
  const login = mountLogin(root);
  assert.equal(root.querySelector('button').type, 'submit');
  root.querySelector('input').value = 'fixture';
  for (const [path, resume] of [
    ['/room/sample?tab=ignored', '#/room/sample'],
    ['/session/codex%2Fdemo.1', '#/session/codex%2Fdemo.1'],
    ['/room/old#/session/dsh/one', '#/session/dsh%2Fone'],
    ['/room/old#/hive', ''],
  ]) {
    const { pathname, hash } = new URL(path, 'http://example.test');
    globalThis.location = { pathname, hash };
    root.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    assert.equal(location.href, '/login?token=fixture' + resume);
  }
  login.destroy();
});

test('static GET and HEAD revalidate weak tags, including same-size edits, without caching APIs', async t => {
  const webRoot = await mkdtemp(join(tmpdir(), 'hive-static-'));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  const file = join(webRoot, 'main.js');
  await writeFile(file, 'first');
  const config = loadConfig(['--host', '127.0.0.1', '--port', '0'], {});
  const server = await startServer({ config, webRoot, token: 'fixture', upstream: () => null });
  t.after(() => server.close());
  const url = server.url + '/main.js';
  const first = await get(url);
  const { etag } = first.headers;
  assert.match(etag, /^W\/"[^"]+"$/);
  assert.equal(first.headers['cache-control'], 'no-cache');
  assert.equal(first.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(first.text, 'first');
  const head = await get(url, {}, 'HEAD');
  assert.equal(head.headers.etag, etag);
  assert.equal(head.headers['content-length'], '5');
  assert.equal(head.text, '');
  for (const match of [etag, etag.slice(2), '"other", ' + etag, '*']) {
    for (const method of ['GET', 'HEAD']) {
      const cached = await get(url, { 'if-none-match': match }, method);
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.etag, etag);
      assert.equal(cached.headers['cache-control'], 'no-cache');
      assert.equal(cached.text, '');
    }
  }
  await writeFile(file, 'later');
  const fresh = await get(url, { 'if-none-match': etag });
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.headers.etag, etag);
  assert.equal(fresh.text, 'later');
  const api = await get(server.url + '/api/health', { 'if-none-match': '*' });
  assert.equal(api.status, 200);
  assert.equal(api.headers.etag, undefined);
  assert.equal(api.headers['cache-control'], 'no-store');
});

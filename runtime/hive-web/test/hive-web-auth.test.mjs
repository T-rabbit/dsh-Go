import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { createAuth, isLanAddress, normalizeAddress } from '../src/lan-auth.js';

const HTTP_ORIGIN = 'http://localhost:5095';
const HTTPS_ORIGIN = 'https://secure.test:2083';

function makeAuth() {
  return createAuth({ allowedOrigins: [HTTP_ORIGIN, HTTPS_ORIGIN], trustedProxies: ['192.168.8.28'], token: 'token-1' });
}

function req(remoteAddress, headers = {}) {
  return { headers: { host: 'localhost:5095', ...headers }, socket: { remoteAddress } };
}

test('loadConfig: defaults are the four documented origins, port 5095 and both proxy IPs trusted', () => {
  const config = loadConfig([], {});
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.port, 5095);
  assert.ok(isAbsolute(config.dataRoot));
  assert.equal(config.publicOrigin, 'https://hive.cucc.734000.xyz:2083');
  assert.deepEqual(config.allowedOrigins, [
    'http://192.168.8.31:5095', 'http://localhost:5095', 'http://127.0.0.1:5095', 'https://hive.cucc.734000.xyz:2083',
  ]);
  assert.deepEqual(config.trustedProxies, ['192.168.8.28', '192.168.8.228']);
});

test('loadConfig: CLI flags, HIVE_WEB_* variables, and the bare ALLOWED_ORIGINS/TRUSTED_PROXIES aliases', () => {
  const cli = loadConfig([
    '--host', '127.0.0.1', '--port=7001', '--data-root', '/tmp/hive-data', '--public-origin', 'https://x.example:8443',
    '--trusted-proxy', '10.0.0.2', '--trusted-proxy', '10.0.0.3',
  ], {});
  assert.equal(cli.host, '127.0.0.1');
  assert.equal(cli.port, 7001);
  assert.equal(cli.dataRoot, '/tmp/hive-data');
  assert.equal(cli.publicOrigin, 'https://x.example:8443');
  assert.deepEqual(cli.trustedProxies, ['10.0.0.2', '10.0.0.3']);
  assert.ok(cli.allowedOrigins.includes('http://127.0.0.1:7001'));

  const env = loadConfig([], {
    HIVE_WEB_HOST: '10.0.0.5', HIVE_WEB_PORT: '6001', HIVE_WEB_DATA_ROOT: '/tmp/env-data',
    HIVE_WEB_PUBLIC_ORIGIN: 'https://env.example:443',
    HIVE_WEB_ALLOWED_ORIGINS: 'http://a.example:1,http://b.example:2',
    TRUSTED_PROXIES: '10.1.1.1,10.1.1.2',
  });
  assert.equal(env.host, '10.0.0.5');
  assert.equal(env.port, 6001);
  assert.equal(env.dataRoot, '/tmp/env-data');
  assert.deepEqual(env.allowedOrigins, ['http://a.example:1', 'http://b.example:2']);
  assert.deepEqual(env.trustedProxies, ['10.1.1.1', '10.1.1.2']);

  const beaten = loadConfig(['--port', '7002'], { HIVE_WEB_PORT: '6001', ALLOWED_ORIGINS: 'http://only.example:9' });
  assert.equal(beaten.port, 7002);
  assert.deepEqual(beaten.allowedOrigins, ['http://only.example:9']);
  assert.equal(loadConfig([], { HIVE_WEB_PORT: '6001' }).port, 6001);
  assert.throws(() => loadConfig(['--port', '99999'], {}));
  assert.throws(() => loadConfig(['--nope', '1'], {}));
});

test('isLanAddress: the stated CIDRs only, never 100.64.0.0/10, IPv4-mapped forms included', () => {
  for (const address of ['127.0.0.1', '127.255.255.254', '10.1.2.3', '172.16.0.1', '172.31.255.255',
    '192.168.8.31', '169.254.1.1', '::1', 'fc00::1', 'fe80::1', '::ffff:192.168.8.31']) {
    assert.equal(isLanAddress(address), true, address);
  }
  for (const address of ['100.64.0.1', '100.127.255.255', '8.8.8.8', '172.32.0.1', '::ffff:100.64.0.1', 'not-an-ip', '']) {
    assert.equal(isLanAddress(address), false, address);
  }
  assert.equal(normalizeAddress('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeAddress('::ffff:7f00:1'), '127.0.0.1');
});

test('the admission order: trusted proxy beats LAN, X-Forwarded-For is never consulted', () => {
  const auth = makeAuth();
  for (const address of ['127.0.0.1', '192.168.8.31', '10.9.8.7']) {
    const verdict = auth.check(req(address));
    assert.equal(verdict.ok, true, address);
    assert.equal(verdict.mode, 'lan');
    assert.equal(verdict.lan, true);
  }
  const viaProxy = auth.check(req('192.168.8.28'));
  assert.equal(viaProxy.ok, false);
  assert.equal(viaProxy.status, 401);
  assert.equal(auth.check(req('::ffff:192.168.8.28')).ok, false);

  for (const address of ['8.8.8.8', '100.64.0.1']) {
    assert.equal(auth.check(req(address)).ok, false);
    assert.equal(auth.check(req(address, { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' })).ok, false);
    assert.equal(auth.check(req(address, { 'x-forwarded-proto': 'https' })).status, 401);
  }
  assert.equal(auth.check(req('192.168.8.28', { 'x-forwarded-for': '127.0.0.1' })).ok, false);
});

test('Host must be an allowed origin and Origin must be its exact pair', () => {
  const auth = makeAuth();
  assert.equal(auth.check(req('127.0.0.1', { host: 'evil.example:5095' })).status, 403);
  assert.equal(auth.check(req('127.0.0.1', { host: 'lan.test:9999' })).status, 403);
  assert.equal(auth.check(req('127.0.0.1', { origin: 'http://evil.example' })).status, 403);
  assert.equal(auth.check(req('127.0.0.1', { origin: 'https://lan.test:5095' })).status, 403, 'scheme is part of the pair');
  assert.equal(auth.check(req('127.0.0.1', { origin: HTTP_ORIGIN })).ok, true);
  assert.equal(auth.check(req('127.0.0.1', { host: 'secure.test:2083', origin: HTTPS_ORIGIN })).status, 401);
});

test('bearer, opaque cookie login (Secure only for https), logout and upgrade origin rule', () => {
  const auth = makeAuth();
  assert.equal(auth.check(req('8.8.8.8', { authorization: 'Bearer token-1' })).mode, 'bearer');
  assert.equal(auth.check(req('8.8.8.8', { authorization: 'Bearer wrong' })).ok, false);

  const site = auth.siteFor('localhost:5095');
  assert.equal(auth.login(site, 'wrong'), undefined);
  const login = auth.login(site, 'token-1');
  assert.match(login.cookie, /^hive_web_local=/);
  assert.match(login.cookie, /; Path=\/; HttpOnly; SameSite=Lax/);
  assert.ok(!/Secure/i.test(login.cookie));
  const cookie = login.cookie.split(';')[0];
  const cookieVerdict = auth.check(req('8.8.8.8', { cookie }));
  assert.equal(cookieVerdict.mode, 'cookie');
  assert.equal(cookieVerdict.ok, true);
  assert.equal(auth.check(req('8.8.8.8', { cookie, origin: HTTP_ORIGIN })).ok, true);
  assert.equal(auth.check(req('8.8.8.8', { cookie: cookie + 'x' })).ok, false);

  const secureSite = auth.siteFor('secure.test:2083');
  const secureLogin = auth.login(secureSite, 'token-1');
  assert.match(secureLogin.cookie, /^hive_web_session=/);
  assert.match(secureLogin.cookie, /; Secure/);
  assert.equal(auth.check(req('8.8.8.8', { host: 'secure.test:2083', cookie: secureLogin.cookie.split(';')[0] })).ok, true);

  auth.logout(login.session);
  assert.equal(auth.check(req('8.8.8.8', { cookie })).ok, false);

  assert.equal(auth.check(req('127.0.0.1'), { upgrade: true }).status, 403, 'WS needs an Origin');
  assert.equal(auth.check(req('127.0.0.1', { origin: HTTP_ORIGIN }), { upgrade: true }).ok, true);
  assert.equal(auth.check(req('127.0.0.1', { origin: 'http://evil.example' }), { upgrade: true }).status, 403);
  assert.equal(auth.check(req('8.8.8.8', { authorization: 'Bearer token-1' }), { upgrade: true }).mode, 'bearer');
});

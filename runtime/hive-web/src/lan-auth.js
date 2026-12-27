import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

// 100.64.0.0/10 (CGNAT) is deliberately absent: it is not a LAN address.
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];
const LAN = new BlockList();
for (const [ip, bits] of [
  ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['169.254.0.0', 16], ['fc00::', 7], ['::1', 128], ['fe80::', 10],
]) LAN.addSubnet(ip, bits, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** `::ffff:127.0.0.1` and `::ffff:7f00:1` are both 127.0.0.1. */
export function normalizeAddress(address) {
  if (typeof address !== 'string') return '';
  const mapped = /^::ffff:(.+)$/i.exec(address);
  if (!mapped) return address;
  if (isIP(mapped[1]) === 4) return mapped[1];
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped[1]);
  if (!hex) return address;
  const high = parseInt(hex[1], 16), low = parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** The permit list from the design (§6.4). Checks normalised addresses only; never X-Forwarded-For. */
export function isLanAddress(address) {
  const ip = normalizeAddress(address);
  const version = isIP(ip);
  return version !== 0 && LAN.check(ip, version === 6 ? 'ipv6' : 'ipv4');
}

function listOf(entries) {
  const list = new BlockList();
  for (const entry of entries) {
    const [ip, bits] = String(entry).split('/');
    const version = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) list.addAddress(ip, version);
    else list.addSubnet(ip, Number(bits), version);
  }
  return list;
}

function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

function safeEqual(a, b) {
  const left = Buffer.from(a ?? ''), right = Buffer.from(b ?? '');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The one admission algorithm (§6.4): trusted proxy is checked before LAN, so a request relayed
 * from .28 needs a token/cookie even though its socket address is RFC1918.
 */
export function createAuth({ allowedOrigins, publicOrigin, trustedProxies = [], token }) {
  if (typeof token !== 'string' || !token) throw new Error('Missing access token');
  const expected = Buffer.from(token);
  const matches = value => safeEqual(value, expected);
  const proxies = listOf(trustedProxies);
  const sites = new Map();
  for (const value of allowedOrigins) {
    const url = new URL(value);
    if (sites.has(url.host)) throw new Error(`Duplicate allowed origin host: ${url.host}`);
    const secure = url.protocol === 'https:';
    sites.set(url.host, {
      origin: url.origin,
      allowLan: !secure && url.origin !== publicOrigin && (url.hostname === 'localhost' || isLanAddress(url.hostname.replace(/[\[\]]/g, ''))),
      cookieName: secure ? 'hive_web_session' : 'hive_web_local',
      flags: `; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
    });
  }
  const sessions = new Map();
  const trusted = address => !!address && proxies.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

  function sessionOf(header, site) {
    const value = cookieValue(header, site.cookieName);
    if (!value) return undefined;
    const [id, signature, extra] = value.split('.');
    if (!id || !signature || extra !== undefined) return undefined;
    if (!safeEqual(signature, createHmac('sha256', expected).update(id).digest('base64url'))) return undefined;
    const session = sessions.get(id);
    return session?.origin === site.origin ? session : undefined;
  }

  function check(req, { upgrade = false } = {}) {
    const site = sites.get(req.headers?.host ?? '');
    if (!site) return { ok: false, status: 403, code: 'forbidden-host' };
    const origin = req.headers.origin;
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const bearerOk = bearer !== undefined && matches(bearer);
    if (origin !== undefined && origin !== site.origin) return { ok: false, status: 403, code: 'forbidden-origin' };
    if (upgrade && origin === undefined && !bearerOk) return { ok: false, status: 403, code: 'forbidden-origin' };
    const session = sessionOf(req.headers.cookie, site);
    const address = normalizeAddress(req.socket?.remoteAddress ?? '');
    const forwarded = PROXY_HEADERS.some(name => req.headers[name] !== undefined);
    const local = site.allowLan && !forwarded && !!address && !trusted(address) && isLanAddress(address);
    const mode = bearerOk ? 'bearer' : session ? 'cookie' : local ? 'lan' : undefined;
    if (!mode) return { ok: false, status: 401, code: 'unauthorized' };
    return { ok: true, status: 200, mode, lan: local, site, session };
  }

  /** `GET /login?token=`: constant-time compare, then an origin-bound opaque session cookie. */
  function login(site, value) {
    if (!matches(value)) return undefined;
    const id = randomBytes(24).toString('base64url');
    const signature = createHmac('sha256', expected).update(id).digest('base64url');
    const session = { id, origin: site.origin, sockets: new Set() };
    sessions.set(id, session);
    return { session, cookie: `${site.cookieName}=${id}.${signature}${site.flags}` };
  }

  function logout(session) {
    if (!session) return;
    sessions.delete(session.id);
    for (const socket of session.sockets) socket.destroy();
  }

  function clearCookie(site) {
    return `${site.cookieName}=${site.flags}; Max-Age=0`;
  }

  function attach(session, socket) {
    if (!session) return;
    session.sockets.add(socket);
    socket.once('close', () => session.sockets.delete(socket));
  }

  return { check, login, logout, clearCookie, attach, siteFor: host => sites.get(host) };
}

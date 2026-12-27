import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth, normalizeAddress } from './lan-auth.js';
import { AGENTS_CHANNEL, createProxy, isAgentPath } from './proxy.js';
import { createOptionsProvider } from './options.js';

const LOGIN_WINDOW = 300_000;
const LOGIN_LIMIT = 15;
const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.woff2': 'font/woff2',
};
const CSP = "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' wss: ws:; style-src 'self'";
const COMMON = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const WORDS = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed' };

/** Only the SPA shell and its assets load before auth so the login view can render. */
function isSpaPublicPath(pathname) {
  if (pathname === '/' || pathname === '/index.html' || pathname === '/main.js' || pathname === '/favicon.svg' || pathname === '/favicon.ico' || pathname === '/hive') return true;
  return ['/styles/', '/ui/', '/lib/', '/room/', '/session/', '/assets/'].some(prefix => pathname.startsWith(prefix));
}

function sendJson(res, status, body, extra = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    ...COMMON, 'content-type': 'application/json; charset=utf-8', 'content-length': bytes.length, 'cache-control': 'no-store', ...extra,
  });
  res.end(bytes);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function refuse(socket, status) {
  socket.end(`HTTP/1.1 ${status} ${WORDS[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function displayHost(address) {
  if (address.address === '0.0.0.0') return '127.0.0.1';
  if (address.address === '::') return '[::1]';
  return address.family === 'IPv6' ? `[${address.address}]` : address.address;
}

/**
 * The hive-web HTTP boundary: the same auth gate for static, API, and the agent-host reverse proxy.
 * `upstream` is an embedded agent host or a synchronous resolver.
 */
export async function startServer({ config, token, upstream, webRoot = DEFAULT_WEB_ROOT, options }) {
  if (!config || !upstream) throw new Error('startServer needs config and upstream');
  const failures = new Map();
  let auth = createAuth({ ...config, token });
  const proxy = createProxy({ upstream });
  const optionsProvider = options ?? createOptionsProvider({ upstream });
  const sockets = new Set();
  const root = resolve(webRoot);

  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) sendError(res, 500, 'failed', 'hive-web request failed');
      else res.destroy();
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method-not-allowed', 'method not allowed');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return sendError(res, 400, 'bad-request', 'bad path'); }
    if (pathname.includes('\\') || pathname.includes('\0') || pathname.includes('//')) return sendError(res, 404, 'not-found', 'no such file');
    const segments = pathname.split('/').filter(Boolean);
    if (segments.some(segment => segment === '..' || segment === '.')) return sendError(res, 404, 'not-found', 'no such file');
    // Room and session identifiers can contain dots or an encoded separator.
    if (!segments.length || pathname === '/hive' || pathname.startsWith('/room/') || pathname.startsWith('/session/')) {
      segments.splice(0, segments.length, 'index.html');
    } else if (pathname.endsWith('/')) segments.push('index.html');
    let file = resolve(root, ...segments);
    if (file !== root && !file.startsWith(root + sep)) return sendError(res, 404, 'not-found', 'no such file');
    let bytes;
    try { bytes = await readFile(file); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (/\.[^/]+$/.test(pathname)) return sendError(res, 404, 'not-found', 'no such file');
      file = resolve(root, 'index.html');
      try { bytes = await readFile(file); } catch { return sendError(res, 404, 'not-found', 'no such file'); }
    }
    // Validate the actual bytes, including same-size edits and the SPA fallback.
    const tag = '"' + createHash('sha256').update(bytes).digest('base64url') + '"';
    const headers = {
      ...COMMON, 'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      etag: 'W/' + tag, 'cache-control': 'no-cache', 'content-security-policy': CSP,
    };
    const match = req.headers['if-none-match']?.split(',').some(value => ['*', tag, headers.etag].includes(value.trim()));
    if (match) return res.writeHead(304, headers).end();
    res.writeHead(200, { ...headers, 'content-length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  async function handle(req, res) {
    if (!/^\/(?!\/)/.test(req.url) || /[\\#]|(?:^|\/)\.{1,2}(?:\/|$)/.test(req.url.split('?')[0])) return sendError(res, 400, 'bad-request', 'bad path');
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return sendError(res, 400, 'bad-request', 'invalid request URL'); }
    if (Number(req.headers['content-length']) > 4 * 1024 * 1024) return sendError(res, 413, 'too-large', 'request body too large');
    // Host allowlist is the first check for every path, including /api/health.
    const site = auth.siteFor(req.headers.host);
    if (!site) return sendError(res, 403, 'forbidden-host', 'host not allowed');
    if (req.headers.origin !== undefined && req.headers.origin !== site.origin) return sendError(res, 403, 'forbidden-origin', 'origin not allowed');

    if (url.pathname === '/favicon.ico' && ['GET', 'HEAD'].includes(req.method)) return res.writeHead(204, COMMON).end();
    if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      return sendJson(res, 200, { ok: true, app: 'hive-web' });
    }
    if (url.pathname === '/login' && req.method === 'GET') {
      if (!url.searchParams.has('token')) return serveStatic(req, res, url);
      const peer = normalizeAddress(req.socket?.remoteAddress ?? '');
      const now = Date.now();
      const cutoff = now - LOGIN_WINDOW;
      // Reinserting on failure keeps peers ordered by their most recent failure.
      for (const [ip, times] of failures) {
        if (times.at(-1) > cutoff) break;
        failures.delete(ip);
      }
      const recent = failures.get(peer)?.filter(time => time > cutoff) ?? [];
      if (recent.length >= LOGIN_LIMIT) return sendError(res, 429, 'rate-limited', 'too many failed attempts');
      const login = auth.login(site, url.searchParams.get('token'));
      failures.delete(peer);
      if (!login) {
        failures.set(peer, [...recent, now]);
        return sendError(res, 401, 'unauthorized', 'authentication required');
      }
      res.writeHead(303, {
        ...COMMON, location: new URL('/', site.origin).href, 'set-cookie': login.cookie,
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      });
      res.end();
      return;
    }

    const verdict = auth.check(req);
    if (!verdict.ok) {
      if (verdict.status === 401 && (req.method === 'GET' || req.method === 'HEAD') && isSpaPublicPath(url.pathname)) return serveStatic(req, res, url);
      return sendError(res, verdict.status, verdict.code, 'authentication required');
    }

    if (url.pathname === '/api/auth/status' && req.method === 'GET') {
      return sendJson(res, 200, { authenticated: true, mode: verdict.mode, lan: verdict.lan });
    }
    if (url.pathname === '/api/options/models') {
      if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'method not allowed');
      const data = await optionsProvider.getModels({ refresh: url.searchParams.get('refresh') === '1' });
      return sendJson(res, 200, data);
    }
    if (url.pathname === '/api/options/dirs') {
      if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'method not allowed');
      try {
        const data = await optionsProvider.getDirs(url.searchParams.get('path') || '', {
          showHidden: url.searchParams.get('hidden') === '1',
        });
        return sendJson(res, 200, data);
      } catch (err) {
        if (err?.status && err?.code) return sendError(res, err.status, err.code, err.message);
        throw err;
      }
    }
    if (url.pathname === '/api/logout') {
      if (req.method !== 'POST') return sendError(res, 405, 'method-not-allowed', 'method not allowed');
      if (req.headers['x-hive-csrf'] !== '1') return sendError(res, 403, 'csrf-required', 'X-Hive-CSRF header required');
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return sendError(res, 415, 'json-required', 'application/json required');
      auth.logout(verdict.session);
      return sendJson(res, 200, { ok: true }, { 'set-cookie': auth.clearCookie(verdict.site) });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-hive-csrf'] !== '1') {
      return sendError(res, 403, 'csrf-required', 'X-Hive-CSRF header required');
    }
    if (isAgentPath(url.pathname)) return proxy.http(req, res, url);
    if (url.pathname === AGENTS_CHANNEL) return sendError(res, 426, 'upgrade-required', 'websocket upgrade required');
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/dsh-go/')) return sendError(res, 404, 'not-found', 'no such route');
    return serveStatic(req, res, url);
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.url !== AGENTS_CHANNEL) return refuse(socket, 404);
    const verdict = auth.check(req, { upgrade: true });
    if (!verdict.ok) return refuse(socket, verdict.status);
    if (verdict.session) auth.attach(verdict.session, socket);
    proxy.upgrade(req, socket, head, { lan: verdict.mode === 'lan' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  const url = `http://${displayHost(address)}:${address.port}`;
  if (config.port === 0) {
    const allowedOrigins = config.allowedOrigins.map(origin => origin.replace(/:0$/, `:${address.port}`));
    auth = createAuth({ ...config, allowedOrigins, token });
  }

  let closing;
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      proxy.close();
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    })();
    return closing;
  }
  return { url, close };
}

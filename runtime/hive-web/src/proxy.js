import { request } from 'node:http';
import { acceptUpgrade } from '../../agent-host/lib/ws.js';

export const AGENTS_ROOT = '/dsh-go/v1/agent-backends';
export const AGENTS_CHANNEL = `${AGENTS_ROOT}/channel`;
const routes = new Set([AGENTS_ROOT, `${AGENTS_ROOT}/sessions`, `${AGENTS_ROOT}/image`]);
export const isAgentPath = pathname => routes.has(pathname);
const MAX_MESSAGE = 4 * 1024 * 1024;

// A new owner command must never become accessible to anonymous LAN clients by default.
const collaboration = new Set([
  'link', 'list', 'sessions', 'preview', 'attach', 'detach', 'ask-answer',
  'room-open', 'room-say', 'room-file', 'room-made', 'room-add', 'room-assign', 'room-answer', 'room-stop',
  'room-seat-mode', 'room-seat-remove', 'room-seat-rename', 'room-seat-add', 'room-seat-config',
  'room-seat-rebind', 'room-delete',
]);

export function createProxy({ upstream }) {
  const open = new Set();
  const authorization = `Bearer ${upstream.token}`;
  const channel = `ws://${upstream.host}:${upstream.port}${AGENTS_CHANNEL}`;

  function http(req, res, url) {
    if (!isAgentPath(url.pathname) || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    url.searchParams.delete('token');
    const inner = request({
      host: upstream.host, port: upstream.port, method: req.method, agent: false,
      path: url.pathname + url.search, headers: { authorization },
    }, response => {
      for (const name of ['content-type', 'content-length']) {
        if (response.headers[name] !== undefined) res.setHeader(name, response.headers[name]);
      }
      res.writeHead(response.statusCode, {
        'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      });
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    open.add(inner);
    res.once('close', () => inner.destroy());
    inner.once('close', () => open.delete(inner));
    inner.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    inner.end();
  }

  function upgrade(req, socket, head, { lan }) {
    // Terminate both hops: the same parser sees Upgrade head, continuations and later TCP chunks.
    const client = acceptUpgrade(req, socket, head, { maxMessage: MAX_MESSAGE });
    if (!client) return;
    socket.pause();
    const inner = new WebSocket(channel, { headers: { authorization } });
    let early = [];
    const stop = () => { inner.close(); socket.destroy(); };
    const handle = { destroy: stop };
    open.add(handle);
    inner.onopen = () => {
      if (client.closed) return inner.close();
      for (const text of early) inner.send(text);
      early = undefined;
      socket.resume();
    };
    inner.onmessage = ({ data }) => {
      if (socket.writableLength > MAX_MESSAGE) return stop();
      client.send(data);
    };
    inner.onerror = () => client.close(1011, 'agent host unavailable');
    inner.onclose = () => { open.delete(handle); client.close(1001); };
    client.once('close', () => { socket.resume(); inner.close(); });
    client.on('message', text => {
      let message;
      try { message = JSON.parse(text); } catch { return client.close(1002, 'invalid JSON'); }
      if (!Array.isArray(message)) {
        if (typeof message?.op !== 'string' || (lan && !collaboration.has(message.op))) {
          const id = ['number', 'string'].includes(typeof message?.id) ? message.id : null;
          client.send(JSON.stringify({ id, ok: false, error: { code: 'auth-required', message: 'access token required' } }));
          return;
        }
      }
      if (early) early.push(text); // Only bytes already included with the HTTP Upgrade.
      else if (inner.readyState !== WebSocket.OPEN || inner.bufferedAmount > MAX_MESSAGE) stop();
      else inner.send(text);
    });
  }

  function close() {
    for (const connection of open) connection.destroy();
    open.clear();
  }
  return { http, upgrade, close };
}

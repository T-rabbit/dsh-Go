import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { PEER_TOOLS } from '../../../agent-host/lib/agents/peer-tools.js';

const MAX_BODY = 512 * 1024;
const tools = new Set(PEER_TOOLS.map(tool => tool.name));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function startMcpBridge({ host = '172.21.0.1', port = 5096, token, hub, driver }) {
  // Never resolve a name or fall back to a wildcard if the bridge is missing.
  if (!isIPv4(host) || !/^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host)) {
    throw new Error('an explicit private or loopback IPv4 bridge address is required');
  }
  if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw new Error('invalid bridge token');
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer(async (req, res) => {
    const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (req.method !== 'POST' || req.url !== '/') return reply(404, { error: 'not found' });
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(401, { error: 'unauthorized' });

    const controller = new AbortController();
    const { signal } = controller;
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > MAX_BODY) {
          res.setHeader('connection', 'close');
          return reply(413, { error: 'the message is too long' });
        }
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return reply(400, { error: 'invalid JSON' }); }
      if (!object(body) || !tools.has(body.tool)) return reply(400, { error: 'unknown tool' });
      const { tool, args = {} } = body;
      if (!object(args)) return reply(400, { error: 'invalid arguments' });
      const { conversation_id, ...cleanArgs } = args;
      const ids = [body.conversationId, body.conversation_id, conversation_id].filter(id => id !== undefined);
      if (ids.some(id => typeof id !== 'string' || !id.trim() || id !== ids[0])) {
        return reply(400, { error: 'invalid or conflicting conversation_id' });
      }
      const id = await driver.resolveConversation(ids[0]);
      signal.throwIfAborted();
      const text = await hub.peers.call(`agy/${id}`, tool, cleanArgs, signal);
      if (!signal.aborted) reply(200, { text });
    } catch (error) {
      if (!signal.aborted) reply(400, { error: String(error?.message ?? error) });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen({ host, port }, resolve));
  return {
    url: `http://${host}:${server.address().port}/`,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

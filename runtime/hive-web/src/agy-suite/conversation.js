import { execFile } from 'node:child_process';
import { discover } from './discover.js';

// Only the static program goes on argv. The token and prompt go over stdin.
const client = `
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const { hub, method, body } = JSON.parse(input);
  process.kill(hub.pid, 0);
  const service = method === 'SendUserCascadeMessage' ? 'exa.language_server_pb.LanguageServerService' : 'product.v1.ConversationService';
  const response = await fetch('http://127.0.0.1:' + hub.httpPort + '/' + service + '/' + method, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': hub.csrfToken },
    body: JSON.stringify(body)
  });
  if (!response.ok) process.exit(1);
  process.stdout.write(await response.text());
`;

function docker({ container, hub, method, body, signal }) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', ['exec', '-i', container, 'node', '--input-type=module', '-e', client],
      { signal, timeout: 12000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (!err) {
          try { return resolve(JSON.parse(stdout)); } catch { /* invalid RPC response */ }
        }
        reject(new Error(`AGY ${method} failed`));
      });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ hub, method, body }));
  });
}

export function conversationService({ geminiRoot, container = 'antigravity-web-suite', transport = docker, signal }) {
  const call = (hub, method, body) => {
    signal?.throwIfAborted?.();
    return transport({ container, hub, method, body, signal });
  };
  async function list(hub) {
    const rows = new Map(), seen = new Set();
    let pageToken;
    for (;;) {
      const page = await call(hub, 'ListConversations', { pageSize: 100, includeArchived: true, ...(pageToken ? { pageToken } : {}) });
      for (const row of page.conversations ?? []) rows.set(row.id, row);
      const next = page.nextPageToken;
      if (!next) break;
      if (seen.has(next)) throw new Error('Repeated page');
      seen.add(next);
      pageToken = next;
    }
    return rows;
  }
  return {
    scan: () => discover(geminiRoot, list),
    get: (hub, conversationId) => call(hub, 'GetConversation', { conversationId }),
    create: (hub, body) => call(hub, 'CreateConversation', body),
    sendUserMessage: (hub, cascadeId, text) => call(hub, 'SendUserCascadeMessage', { cascadeId, items: [{ text }] }),
  };
}

import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';

const { PEER_ABOUT, PEER_TOOLS } = existsSync(new URL('./peer-tools.js', import.meta.url))
  ? await import('./peer-tools.js')
  : await import('../../agent-host/lib/agents/peer-tools.js');
const tools = PEER_TOOLS.map(({ inputSchema, ...tool }) => ({
  ...tool,
  inputSchema: { ...inputSchema, properties: {
    ...inputSchema.properties,
    conversation_id: { type: 'string', description: 'Your joined AGY conversation ID. Specify it when the caller is ambiguous.' },
  } },
}));

function config(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw new Error('expected a 0600 config file');
    const { url, token } = JSON.parse(readFileSync(fd, 'utf8'));
    if (new URL(url).protocol !== 'http:' || typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw new Error();
    return { url, token };
  } finally { closeSync(fd); }
}
let connection;
try { connection = config(process.argv[2]); }
catch {
  console.error('Expected a private 0600 config file containing url and token');
  process.exit(1);
}

const calls = new Map();
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const fail = (id, code, message) => send({ id, error: { code, message } });

async function call(id, { name, arguments: args = {}, _meta }) {
  const controller = new AbortController();
  const { signal } = controller;
  calls.set(id, controller);
  let progress = 0;
  const timer = _meta?.progressToken === undefined ? undefined : setInterval(() => {
    send({ method: 'notifications/progress', params: { progressToken: _meta.progressToken, progress: ++progress } });
  }, 30_000);
  const result = (text, isError) => {
    if (!signal.aborted) send({ id, result: { content: [{ type: 'text', text }], ...(isError && { isError }) } });
  };
  try {
    const response = await fetch(connection.url, {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tool: name, args }),
    });
    const { text, error } = await response.json();
    result(text ?? error, !response.ok);
  } catch (error) {
    result(`The host does not answer: ${error.message}`, true);
  } finally {
    clearInterval(timer);
    calls.delete(id);
  }
}

function dispatch(line) {
  let message;
  try { message = JSON.parse(line); } catch { return fail(null, -32700, 'parse error'); }
  if (typeof message?.method !== 'string') return fail(null, -32600, 'invalid request');
  const { id, method, params } = message;
  if (method === 'notifications/cancelled') return calls.get(params?.requestId)?.abort();
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} },
      instructions: PEER_ABOUT, serverInfo: { name: 'peers', title: 'Other agents', version: '1.0.0' } } });
  } else if (method === 'tools/list') send({ id, result: { tools } });
  else if (method === 'tools/call') {
    if (calls.has(id) || !tools.some(tool => tool.name === params?.name)) return fail(id, -32602, 'duplicate id or unknown tool');
    void call(id, params);
  } else if (method === 'ping') send({ id, result: {} });
  else fail(id, -32601, 'method not found');
}

// Bound unterminated frames too; discard only up to the next newline.
let line = '', overflow = false;
process.stdin.setEncoding('utf8').on('data', chunk => {
  const parts = chunk.split('\n');
  for (const [i, part] of parts.entries()) {
    if (!overflow) line += part;
    if (line.length > 1024 * 1024) overflow = true;
    if (i === parts.length - 1) break;
    if (overflow) fail(null, -32600, 'request too long');
    else if (line.trim()) dispatch(line);
    line = '';
    overflow = false;
  }
}).on('end', () => { for (const controller of calls.values()) controller.abort(); });

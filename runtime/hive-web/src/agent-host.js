// hive-web's backend: the same AgentHub as `dsh-go-agents`, embedded on 127.0.0.1
// with only this process's extra peer driver (Antigravity Web Suite) attached.
import { startAgentHost } from '../../agent-host/lib/server.js';
import { createAgyDriver } from './agy-suite/driver.js';

/** Read the optional Antigravity Web Suite driver settings from the environment. */
export function agySuiteFromEnv(env = process.env) {
  if (env.HIVE_WEB_AGY_DISABLE === '1') return undefined;
  const poll = Number(env.HIVE_WEB_AGY_POLL_MS);
  return {
    geminiRoot: env.HIVE_WEB_AGY_GEMINI_ROOT || '/root/workspace/agy-web-suite/data/gemini',
    container: env.HIVE_WEB_AGY_CONTAINER || 'antigravity-web-suite',
    ...(env.HIVE_WEB_AGY_PROJECT_ID ? { projectId: env.HIVE_WEB_AGY_PROJECT_ID } : {}),
    ...(Number.isFinite(poll) && poll >= 0 ? { pollMs: poll } : {}),
  };
}

/**
 * Start `startAgentHost` on loopback with an ephemeral port.
 * Returns the internal base URL/TCP port and token for the reverse proxy; neither leaves this process.
 */
export async function startHiveBackend({ dataRoot, peerDrivers = [], agySuite, ...options } = {}) {
  const agy = agySuite ? createAgyDriver({ ...agySuite, dataRoot }) : undefined;
  const running = await startAgentHost({
    host: '127.0.0.1', port: 0, dataRoot,
    ...(agy ? { peerDrivers: [...peerDrivers, agy] } : peerDrivers.length ? { peerDrivers } : {}),
    ...options,
  });
  const at = new URL(running.url);
  let closed;
  try { await agy?.start?.(running.hub); }
  catch (error) { await running.close(); throw error; }
  return {
    url: at.origin, host: at.hostname, port: Number(at.port), token: at.searchParams.get('token'),
    hub: running.hub, agy,
    async close() { closed ??= (async () => { await agy?.close?.().catch(() => {}); await running.close(); })(); return closed; },
  };
}

/** Start the conversation-routing MCP HTTP bridge only when HIVE_WEB_AGY_BRIDGE_PORT asks for it. */
export async function startAgyBridge({ env = process.env, hub, driver }) {
  if (!env.HIVE_WEB_AGY_BRIDGE_PORT) return undefined;
  if (!driver) throw new Error('HIVE_WEB_AGY_BRIDGE_PORT needs the agy-suite driver');
  const port = Number(env.HIVE_WEB_AGY_BRIDGE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid HIVE_WEB_AGY_BRIDGE_PORT');
  const token = env.HIVE_WEB_AGY_BRIDGE_TOKEN;
  if (!token) throw new Error('HIVE_WEB_AGY_BRIDGE_PORT needs HIVE_WEB_AGY_BRIDGE_TOKEN');
  const { startMcpBridge } = await import('./agy-suite/mcp-bridge.js');
  return startMcpBridge({ host: env.HIVE_WEB_AGY_BRIDGE_HOST || '172.21.0.1', port, token, hub, driver });
}

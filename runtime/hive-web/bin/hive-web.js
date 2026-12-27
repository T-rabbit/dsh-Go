#!/usr/bin/env node
import { loadConfig } from '../src/config.js';
import { loadAccessToken } from '../src/access-token.js';
import { agySuiteFromEnv, startAgyBridge, startHiveBackend } from '../src/agent-host.js';
import { createHostJsonUpstream } from '../src/proxy.js';
import { startServer } from '../src/server.js';

async function main() {
  const config = loadConfig(process.argv.slice(2), process.env);
  const token = await loadAccessToken(config.dataRoot, process.env);
  const backend = config.attachHostJson ? undefined : await startHiveBackend({ dataRoot: config.dataRoot, agySuite: agySuiteFromEnv(process.env) });
  let app, bridge;
  try {
    const upstream = backend ?? createHostJsonUpstream(config.dataRoot);
    app = await startServer({ config, token, upstream });
    if (backend) bridge = await startAgyBridge({ env: process.env, hub: backend.hub, driver: backend.agy });
  } catch (error) { await backend?.close(); throw error; }

  console.log(`hive-web listening on ${app.url}`);
  if (config.attachHostJson) console.log(`hive-web attached to ${config.dataRoot}/host.json`);
  if (bridge) console.log(`agy-peers bridge listening on ${bridge.url}`);
  console.log(`token file: ${process.env.HIVE_WEB_TOKEN_FILE || `${config.dataRoot}/hive-web/access-token`}`);

  let closing;
  const stop = signal => {
    closing ??= (async () => {
      await bridge?.close?.().catch(() => {});
      await app?.close?.().catch(() => {});
      await backend?.close().catch(() => {});
      process.exitCode = signal === 'SIGTERM' || signal === 'SIGINT' ? 0 : 1;
    })();
  };
  process.once('SIGINT', () => void stop('SIGINT'));
  process.once('SIGTERM', () => void stop('SIGTERM'));
}

main().catch(error => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});

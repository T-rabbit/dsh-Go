import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Account changes rotate both port and token. Never persist or log descriptors.
export async function discover(geminiRoot, probe) {
  const dir = join(geminiRoot, 'antigravity', 'daemon');
  const candidates = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const match = /^hub_(\d+)\.json$/.exec(entry.name);
    if (!match || !entry.isFile()) continue;
    const file = join(dir, entry.name);
    try {
      const { pid, httpPort, csrfToken } = JSON.parse(await readFile(file, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0 || httpPort !== Number(match[1]) ||
          httpPort < 1 || httpPort > 65535 || typeof csrfToken !== 'string' || !csrfToken) continue;
      candidates.push({ pid, httpPort, csrfToken, time: (await stat(file)).mtimeMs });
    } catch { /* being replaced */ }
  }
  for (const hub of candidates.sort((a, b) => b.time - a.time)) {
    try { return { hub, rows: await probe(hub) }; } catch { /* dead daemon */ }
  }
  throw new Error('AGY is offline');
}

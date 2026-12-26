// One access token per hive-web data directory: the only credential a non-LAN
// browser presents. 0600 because anyone who can read it can log in.
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function loadAccessToken(dataRoot, env = process.env) {
  if (typeof env.HIVE_WEB_TOKEN === 'string' && env.HIVE_WEB_TOKEN.trim()) return env.HIVE_WEB_TOKEN.trim();
  const dir = join(dataRoot, 'hive-web');
  const file = env.HIVE_WEB_TOKEN_FILE || join(dir, 'access-token');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    const token = (await readFile(file, 'utf8')).trim();
    if (token) { await chmod(file, 0o600); return token; }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const token = randomBytes(32).toString('base64url');
  try { await writeFile(file, `${token}\n`, { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  await chmod(file, 0o600);
  return (await readFile(file, 'utf8')).trim();
}

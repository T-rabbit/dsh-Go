import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const OPTIONS = ['--host', '--port', '--data-root', '--public-origin', '--trusted-proxy'];
const DEFAULTS = ['192.168.8.31', 'localhost', '127.0.0.1'];

/** Both model discovery and the embedded driver must address the same AGY suite. */
export function agyLocation(env) {
  return {
    geminiRoot: env.HIVE_WEB_AGY_GEMINI_ROOT || env.AGY_GEMINI_ROOT || '/root/workspace/agy-web-suite/data/gemini',
    container: env.HIVE_WEB_AGY_CONTAINER || env.AGY_CONTAINER || 'antigravity-web-suite',
  };
}

function parseOrigins(text) {
  const values = Array.isArray(text) ? text : text.trim().startsWith('[') ? JSON.parse(text) : text.split(/[\s,]+/);
  return [...new Set(values.filter(Boolean).map(value => {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Not an HTTP origin: ${value}`);
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error(`Not an origin: ${value}`);
    return url.origin;
  }))];
}

function parseList(text) {
  return String(text).split(/[\s,]+/).filter(Boolean);
}

function isProxy(value) {
  const [ip, bits, extra] = value.split('/');
  if (extra !== undefined) return false;
  const version = isIP(ip);
  return version !== 0 && (bits === undefined || /^\d+$/.test(bits) && Number(bits) <= (version === 6 ? 128 : 32));
}

/** Reads hive-web's startup configuration. CLI options win over HIVE_WEB_* variables, then the bare aliases. */
export function loadConfig(argv = [], env = process.env) {
  const options = new Map();
  let attachHostJson = ['1', 'true'].includes(env.HIVE_WEB_ATTACH_HOST);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--attach-host-json') {
      attachHostJson = true;
      continue;
    }
    const [key, inline] = argv[i].split(/=(.*)/s);
    if (!OPTIONS.includes(key)) throw new Error(`Unknown option: ${key}`);
    const value = inline ?? argv[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`Missing value: ${key}`);
    options.set(key, [...(options.get(key) ?? []), value]);
  }
  const pick = (name, ...names) => options.get(`--${name}`)?.at(-1)
    ?? names.map(key => env[key]).find(value => value !== undefined && value !== '');
  const host = pick('host', 'HIVE_WEB_HOST') ?? '0.0.0.0';
  const portText = pick('port', 'HIVE_WEB_PORT') ?? '5095';
  if (!/^\d+$/.test(portText) || Number(portText) > 65535) throw new Error(`Invalid port: ${portText}`);
  const port = Number(portText);
  const dataRoot = resolve(pick('data-root', 'HIVE_WEB_DATA_ROOT') ?? resolve(env.HOME ?? homedir(), '.dsh-go', 'agents'));
  const publicOrigin = parseOrigins(pick('public-origin', 'HIVE_WEB_PUBLIC_ORIGIN') ?? 'https://hive.cucc.734000.xyz:2083')[0];
  const originsText = pick('allowed-origins', 'HIVE_WEB_ALLOWED_ORIGINS', 'ALLOWED_ORIGINS');
  const allowedOrigins = originsText !== undefined
    ? parseOrigins(originsText)
    : parseOrigins([...DEFAULTS, ...(isIP(host) && host !== '0.0.0.0' ? [host] : [])].map(name => `http://${name.includes(':') ? `[${name}]` : name}:${port}`).concat(publicOrigin));
  const proxyText = options.get('--trusted-proxy')?.join(',')
    ?? env.HIVE_WEB_TRUSTED_PROXY ?? env.HIVE_WEB_TRUSTED_PROXIES ?? env.TRUSTED_PROXIES ?? '192.168.8.28,192.168.8.228';
  const trustedProxies = [...new Set(parseList(proxyText))];
  if (!trustedProxies.length || trustedProxies.some(value => !isProxy(value))) throw new Error('trustedProxies must be IP addresses or CIDRs');
  return { host, port, dataRoot, publicOrigin, allowedOrigins, trustedProxies, attachHostJson };
}

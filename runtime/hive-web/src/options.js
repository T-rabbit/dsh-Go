// Discover selectable models, reasoning efforts, and working directories for hive-web.
// Zero external dependencies; never returns credentials, API keys, tokens, or base URLs.
import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { discover } from './agy-suite/discover.js';

const CACHE_TTL_MS = 30_000;
const MAX_DIR_ENTRIES = 200;

const SECRET_KEYS = new Set([
  'apikey', 'api_key', 'apikeyenv', 'api_key_env',
  'token', 'secret', 'password', 'authorization', 'baseurl', 'base_url',
]);

const EFFORT_LABELS = {
  off: '关闭',
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'max',
  ultra: '超高',
  persistent: 'persistent',
};

const DEFAULT_DSH_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

const DEFAULT_AGY_MODELS = [
  { id: 'MODEL_PLACEHOLDER_M532', label: 'Gemini Neon (High)', description: 'Antigravity flagship reasoning' },
  { id: 'MODEL_PLACEHOLDER_M427', label: 'Gemini Carbon (High)', description: 'Frontier Gemini model' },
  { id: 'MODEL_PLACEHOLDER_M525', label: 'Gemini Hydrogen (High)', description: 'Fast Gemini model' },
];

const DEFAULT_CWD_PRESETS = [
  '/root/workspace',
  '/root/docker-compose/dsh-Go',
  '/root/workspace/dsh-go-host-bridge',
  '/root/workspace/codex-web-suite',
  '/root/deepseek-harness',
  '/root/dsh-plugins',
];

const AGY_MODELS_SCRIPT = `
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const { hub } = JSON.parse(input);
  process.kill(hub.pid, 0);
  const response = await fetch(
    'http://127.0.0.1:' + hub.httpPort + '/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': hub.csrfToken,
      },
      body: '{}',
    }
  );
  if (!response.ok) process.exit(1);
  process.stdout.write(await response.text());
`;

function toEffortOptions(ids) {
  const seen = new Set();
  const out = [];
  for (const raw of ids ?? []) {
    const id = typeof raw === 'string' ? raw.trim() : typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof raw?.label === 'string' && raw.label.trim() ? raw.label.trim() : (EFFORT_LABELS[id] ?? id);
    out.push({ id, label });
  }
  return out;
}

function unquoteYaml(raw) {
  let s = raw.trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const quote = s[0];
    s = s.slice(1, -1);
    if (quote === '"') {
      s = s.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      s = s.replace(/''/g, "'");
    }
    return s;
  }
  // Strip inline comment only when preceded by whitespace.
  const commentMatch = /\s+#/.exec(s);
  if (commentMatch) s = s.slice(0, commentMatch.index).trim();
  return s;
}

function parseKv(line) {
  const idx = line.indexOf(':');
  if (idx <= 0) return null;
  const key = line.slice(0, idx).trim().replace(/^["']|["']$/g, '');
  if (!key) return null;
  const rest = line.slice(idx + 1);
  if (rest && !/^\s/.test(rest)) return null;
  return { key, value: unquoteYaml(rest) };
}

/**
 * Pure-JS indentation-aware parser for DSH cordis.patch.yml.
 * Extracts only llm-pi-ai provider/model metadata and agent-default-model; skips all secrets.
 */
export function parseDshPatchYaml(yamlText) {
  const empty = { defaultModel: null, defaultEffort: null, models: [], efforts: toEffortOptions(DEFAULT_DSH_EFFORTS) };
  if (typeof yamlText !== 'string' || !yamlText.trim()) return empty;

  // Split top-level YAML array entries (`- ...` at indent 0).
  const items = [];
  let current = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^-\s+/.test(rawLine) || rawLine === '-') {
      if (current) items.push(current);
      current = [rawLine];
    } else if (current) {
      current.push(rawLine);
    }
  }
  if (current) items.push(current);

  const metaOfItem = (lines) => {
    let id = '', name = '';
    const firstKv = parseKv(lines[0].replace(/^-\s*/, ''));
    if (firstKv) {
      if (firstKv.key === 'id') id = firstKv.value;
      else if (firstKv.key === 'name') name = firstKv.value;
    }
    const baseIndent = lines[0].match(/^\s*/)[0].length;
    for (let i = 1; i < lines.length; i++) {
      const indent = lines[i].match(/^\s*/)[0].length;
      if (indent > baseIndent + 2) continue;
      const kv = parseKv(lines[i].trim());
      if (!kv || SECRET_KEYS.has(kv.key.toLowerCase())) continue;
      if (kv.key === 'id') id = kv.value;
      else if (kv.key === 'name') name = kv.value;
    }
    return { id, name };
  };

  let defaultProvider = null;
  let defaultModelId = null;
  let defaultEffort = null;
  const models = [];
  const seenModels = new Set();

  for (const lines of items) {
    const meta = metaOfItem(lines);
    const isDefaultModel = meta.id === 'agent-default-model' || meta.name === '@deepseek-ai/dsh-agent-default-model';
    const isLlmPiAi = meta.id === 'llm-pi-ai' || meta.name === '@deepseek-ai/dsh-llm-pi-ai';

    if (isDefaultModel) {
      let configIndent = null;
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        const indent = line.match(/^\s*/)[0].length;
        const trimmed = line.trim();
        if (configIndent !== null && indent <= configIndent) break;
        const kv = parseKv(trimmed);
        if (!kv || SECRET_KEYS.has(kv.key.toLowerCase())) continue;
        if (kv.key === 'config' && configIndent === null) { configIndent = indent; continue; }
        if (configIndent !== null) {
          if (kv.key === 'provider') defaultProvider = kv.value || null;
          else if (kv.key === 'model') defaultModelId = kv.value || null;
          else if (kv.key === 'reasoningEffort') defaultEffort = kv.value || null;
        }
      }
      continue;
    }

    if (!isLlmPiAi) continue;

    let configIndent = null;
    let providersIndent = null;
    let providerIndent = null;
    let providerKey = null;
    let providerDisplay = '';
    let modelsIndent = null;
    let modelItemIndent = null;
    let currentModel = null;
    let effortsIndent = null;

    const flushModel = () => {
      if (!providerKey || !currentModel?.id) { currentModel = null; return; }
      const fullId = `${providerKey}/${currentModel.id}`;
      if (!seenModels.has(fullId)) {
        seenModels.add(fullId);
        const entry = {
          id: fullId,
          label: currentModel.name || currentModel.id,
          description: providerDisplay || providerKey,
        };
        if (currentModel.efforts.length) entry.efforts = currentModel.efforts;
        models.push(entry);
      }
      currentModel = null;
    };

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const indent = line.match(/^\s*/)[0].length;
      const trimmed = line.trim();

      if (configIndent !== null && indent <= configIndent) { flushModel(); break; }
      if (providersIndent !== null && indent <= providersIndent) {
        flushModel();
        providersIndent = null; providerIndent = null; providerKey = null; providerDisplay = '';
        modelsIndent = null; modelItemIndent = null; effortsIndent = null;
      }
      if (modelsIndent !== null && indent <= modelsIndent && !trimmed.startsWith('-')) {
        flushModel();
        modelsIndent = null; modelItemIndent = null; effortsIndent = null;
      }
      if (providerIndent !== null && indent <= providerIndent) {
        flushModel();
        providerIndent = null; providerKey = null; providerDisplay = '';
        modelsIndent = null; modelItemIndent = null; effortsIndent = null;
      }
      if (effortsIndent !== null && indent <= effortsIndent) {
        effortsIndent = null;
      }

      if (configIndent === null) {
        const kv = parseKv(trimmed);
        if (kv?.key === 'config') configIndent = indent;
        continue;
      }
      if (providersIndent === null) {
        const kv = parseKv(trimmed);
        if (kv?.key === 'providers') providersIndent = indent;
        continue;
      }
      if (providerIndent === null) {
        const kv = parseKv(trimmed);
        if (kv && !SECRET_KEYS.has(kv.key.toLowerCase())) {
          providerIndent = indent;
          providerKey = kv.key;
          providerDisplay = '';
        }
        continue;
      }
      if (modelsIndent !== null && trimmed.startsWith('-') && (modelItemIndent === null || indent === modelItemIndent)) {
        flushModel();
        modelItemIndent = indent;
        effortsIndent = null;
        currentModel = { id: '', name: '', efforts: [] };
        const afterDash = trimmed.replace(/^-\s*/, '');
        const kv = parseKv(afterDash);
        if (kv && !SECRET_KEYS.has(kv.key.toLowerCase())) {
          if (kv.key === 'id') currentModel.id = kv.value;
          else if (kv.key === 'name') currentModel.name = kv.value;
        }
        continue;
      }
      if (modelsIndent !== null && currentModel && effortsIndent !== null && indent > effortsIndent) {
        const kv = parseKv(trimmed);
        if (kv && !SECRET_KEYS.has(kv.key.toLowerCase()) && !currentModel.efforts.includes(kv.key)) {
          currentModel.efforts.push(kv.key);
        }
        continue;
      }
      if (modelsIndent !== null && currentModel && modelItemIndent !== null && indent > modelItemIndent) {
        // Ignore nested blocks under compat/input except reasoningEfforts.
        if (effortsIndent === null) {
          const kv = parseKv(trimmed);
          if (!kv || SECRET_KEYS.has(kv.key.toLowerCase())) continue;
          if (indent <= modelItemIndent + 2) {
            if (kv.key === 'id') currentModel.id = kv.value;
            else if (kv.key === 'name') currentModel.name = kv.value;
            else if (kv.key === 'reasoningEfforts') effortsIndent = indent;
          }
        }
        continue;
      }

      const kv = parseKv(trimmed);
      if (!kv || SECRET_KEYS.has(kv.key.toLowerCase())) continue;
      if (indent > providerIndent && modelsIndent === null) {
        if (kv.key === 'displayName') providerDisplay = kv.value;
        else if (kv.key === 'models') { modelsIndent = indent; modelItemIndent = null; }
      }
    }
    flushModel();
  }

  const defaultModel = defaultProvider && defaultModelId
    ? `${defaultProvider}/${defaultModelId}`
    : (defaultModelId || null);

  return {
    defaultModel,
    defaultEffort,
    models,
    efforts: toEffortOptions(DEFAULT_DSH_EFFORTS),
  };
}

/** Extracts only top-level model and model_reasoning_effort from Codex config.toml. */
export function parseCodexConfigToml(tomlText) {
  if (typeof tomlText !== 'string' || !tomlText.trim()) {
    return { defaultModel: null, defaultEffort: null };
  }
  let defaultModel = null;
  let defaultEffort = null;
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) break; // Stop at first TOML table header.
    const m = /^([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/.exec(line);
    if (!m) continue;
    if (m[1] === 'model') defaultModel = m[2].trim() || null;
    else if (m[1] === 'model_reasoning_effort') defaultEffort = m[2].trim() || null;
  }
  return { defaultModel, defaultEffort };
}

function defaultAgyTransport({ container, hub }) {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(
      'docker',
      ['exec', '-i', container, 'node', '--input-type=module', '-e', AGY_MODELS_SCRIPT],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (!err) {
          try { return resolvePromise(JSON.parse(stdout)); } catch { /* invalid JSON */ }
        }
        reject(new Error('AGY model list failed'));
      }
    );
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ hub }));
  });
}

function formatAgyModelData(data) {
  const configs = Array.isArray(data?.clientModelConfigs) ? data.clientModelConfigs : [];
  const defaultModel = data?.defaultOverrideModelConfig?.modelOrAlias?.model || null;
  const models = [];
  const seen = new Set();
  for (const cfg of configs) {
    if (cfg?.disabled) continue;
    const id = cfg?.modelOrAlias?.model || cfg?.modelOrAlias?.alias;
    const label = typeof cfg?.label === 'string' ? cfg.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const parts = [];
    const frac = cfg?.quotaInfo?.remainingFraction;
    if (typeof frac === 'number' && Number.isFinite(frac)) {
      parts.push(`配额 ${Math.round(frac * 100)}%`);
    }
    if (typeof cfg?.tagDescription === 'string' && cfg.tagDescription.trim()) {
      parts.push(cfg.tagDescription.trim());
    }
    models.push({
      id,
      label,
      ...(parts.length ? { description: parts.join(' · ') } : {}),
    });
  }
  if (!models.length) {
    return { defaultModel: defaultModel || DEFAULT_AGY_MODELS[0].id, models: DEFAULT_AGY_MODELS.map(m => ({ ...m })) };
  }
  const pickedDefault = models.some(m => m.id === defaultModel) ? defaultModel : models[0].id;
  return { defaultModel: pickedDefault, models };
}

function makeDirError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function isDir(p) {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

async function resolvePresets(presetsOverride, env = process.env) {
  let raw;
  if (Array.isArray(presetsOverride)) {
    raw = presetsOverride;
  } else if (typeof env.HIVE_WEB_CWD_PRESETS === 'string' && env.HIVE_WEB_CWD_PRESETS.trim()) {
    raw = env.HIVE_WEB_CWD_PRESETS.split(/[,:]/).map(s => s.trim()).filter(Boolean);
  } else {
    raw = [...DEFAULT_CWD_PRESETS, homedir()];
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const expanded = expandHome(String(item).trim());
    if (!expanded || !isAbsolute(expanded)) continue;
    const norm = resolve(expanded);
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (await isDir(norm)) {
      out.push({ path: norm, label: basename(norm) || norm });
    }
  }
  return out;
}

/**
 * Lists subdirectories inside [requestedPath] along with quick-pick presets.
 */
export async function listDirectory(requestedPath = '', {
  showHidden = false,
  presets,
  defaultRoot,
  maxEntries = MAX_DIR_ENTRIES,
  env = process.env,
} = {}) {
  const presetList = await resolvePresets(presets, env);
  let target = typeof requestedPath === 'string' ? requestedPath.trim() : '';
  if (target.includes('\0')) throw makeDirError(400, 'bad-path', 'invalid path');

  if (!target) {
    const candidates = [defaultRoot, env.HIVE_WEB_DEFAULT_CWD, '/root/workspace', homedir()].filter(Boolean);
    target = homedir();
    for (const candidate of candidates) {
      const norm = resolve(expandHome(candidate));
      if (await isDir(norm)) { target = norm; break; }
    }
  } else {
    target = expandHome(target);
    if (!isAbsolute(target)) throw makeDirError(400, 'bad-path', 'path must be absolute');
    target = resolve(target);
  }

  let info;
  try { info = await stat(target); }
  catch (err) {
    if (err?.code === 'ENOENT') throw makeDirError(404, 'not-found', 'directory not found');
    if (err?.code === 'EACCES' || err?.code === 'EPERM') throw makeDirError(403, 'forbidden', 'directory not accessible');
    throw makeDirError(400, 'bad-path', 'cannot inspect path');
  }
  if (!info.isDirectory()) throw makeDirError(400, 'not-directory', 'path is not a directory');

  let dirents;
  try { dirents = await readdir(target, { withFileTypes: true }); }
  catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') throw makeDirError(403, 'forbidden', 'directory not readable');
    throw makeDirError(400, 'bad-path', 'cannot read directory');
  }

  const dirs = [];
  for (const entry of dirents) {
    if (!showHidden && entry.name.startsWith('.')) continue;
    const childPath = join(target, entry.name);
    let ok = entry.isDirectory();
    if (!ok && entry.isSymbolicLink()) ok = await isDir(childPath);
    if (ok) dirs.push({ name: entry.name, path: childPath });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const truncated = dirs.length > maxEntries;
  const entries = truncated ? dirs.slice(0, maxEntries) : dirs;
  const parentDir = dirname(target);
  const parent = parentDir === target ? null : parentDir;

  return { path: target, parent, truncated, presets: presetList, entries };
}

function mergeModelOptions(base = [], extra = []) {
  const map = new Map();
  for (const item of base) {
    if (!item?.id) continue;
    map.set(item.id, { ...item });
  }
  for (const item of extra) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    const prev = map.get(id);
    if (!prev) {
      map.set(id, {
        id,
        label: (typeof item.label === 'string' && item.label.trim()) || id,
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
        ...(Array.isArray(item.efforts) && item.efforts.length ? { efforts: item.efforts } : {}),
      });
    } else {
      if ((!prev.label || prev.label === prev.id) && typeof item.label === 'string' && item.label.trim()) prev.label = item.label.trim();
      if (!prev.description && typeof item.description === 'string' && item.description.trim()) prev.description = item.description.trim();
      if (!prev.efforts?.length && Array.isArray(item.efforts) && item.efforts.length) prev.efforts = item.efforts;
    }
  }
  return [...map.values()];
}

async function queryUpstreamCapabilities(target) {
  const result = new Map();
  if (!target?.host || !target?.port || !target?.token) return result;
  const host = target.host.includes(':') ? `[${target.host}]` : target.host;
  const headers = { Authorization: `Bearer ${target.token}` };
  let live;
  try {
    const resp = await fetch(`http://${host}:${target.port}/dsh-go/v1/agent-backends`, {
      headers, signal: AbortSignal.timeout(2500),
    });
    if (!resp.ok) return result;
    const body = await resp.json();
    live = Array.isArray(body?.live) ? body.live : [];
  } catch {
    return result;
  }

  const keyByBackend = new Map();
  for (const row of live) {
    if (row?.backendId && row?.key && !keyByBackend.has(row.backendId)) {
      keyByBackend.set(row.backendId, row.key);
    }
  }
  if (!keyByBackend.size) return result;

  await new Promise((resolveDone) => {
    let ws;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* ignore */ }
      resolveDone();
    };
    const timer = setTimeout(finish, 2500);
    try {
      ws = new WebSocket(`ws://${host}:${target.port}/dsh-go/v1/agent-backends/channel`, { headers });
    } catch {
      finish();
      return;
    }
    const pending = new Map();
    let seq = 0;
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg?.op === 'ready') {
        for (const [backendId, key] of keyByBackend.entries()) {
          const id = String(++seq);
          pending.set(id, backendId);
          ws.send(JSON.stringify({ id, op: 'capabilities', key }));
        }
        if (!pending.size) finish();
        return;
      }
      if (msg?.id != null && pending.has(msg.id)) {
        const backendId = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok && msg.result) result.set(backendId, msg.result);
        if (!pending.size) finish();
      }
    };
    ws.onerror = finish;
    ws.onclose = finish;
  });

  return result;
}

export function createOptionsProvider({
  upstream,
  env = process.env,
  dshPatchPath,
  codexConfigPath,
  agyGeminiRoot,
  agyContainer,
  agyTransport = defaultAgyTransport,
  cwdPresets,
  defaultCwd,
  probeUpstream = true,
} = {}) {
  let cache = null;

  const resolveUpstream = () => {
    if (!upstream) return null;
    try { return typeof upstream === 'function' ? upstream() : upstream; }
    catch { return null; }
  };

  async function loadDsh() {
    const file = dshPatchPath ?? join(env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'web', 'cordis.patch.yml');
    try {
      const text = await readFile(file, 'utf8');
      return parseDshPatchYaml(text);
    } catch {
      return { defaultModel: null, defaultEffort: null, models: [], efforts: toEffortOptions(DEFAULT_DSH_EFFORTS) };
    }
  }

  async function loadCodex() {
    const candidates = codexConfigPath
      ? [codexConfigPath]
      : [
          env.CODEX_CONFIG_TOML,
          '/root/workspace/codex-web-suite/data/codex/config.toml',
          join(homedir(), '.codex', 'config.toml'),
        ].filter(Boolean);
    let parsed = { defaultModel: null, defaultEffort: null };
    for (const file of candidates) {
      try {
        const text = await readFile(file, 'utf8');
        parsed = parseCodexConfigToml(text);
        break;
      } catch { /* try next */ }
    }
    const models = parsed.defaultModel
      ? [{ id: parsed.defaultModel, label: parsed.defaultModel }]
      : [];
    return {
      defaultModel: parsed.defaultModel,
      defaultEffort: parsed.defaultEffort,
      models,
      efforts: toEffortOptions(DEFAULT_CODEX_EFFORTS),
    };
  }

  async function loadAgy() {
    const geminiRoot = agyGeminiRoot ?? env.AGY_GEMINI_ROOT ?? '/root/workspace/agy-web-suite/data/gemini';
    const container = agyContainer ?? env.AGY_CONTAINER ?? 'antigravity-web-suite';
    try {
      const { rows } = await discover(geminiRoot, (hub) => agyTransport({ container, hub }));
      const formatted = formatAgyModelData(rows);
      return {
        defaultModel: formatted.defaultModel,
        defaultEffort: null,
        models: formatted.models,
        efforts: [],
      };
    } catch {
      return {
        defaultModel: DEFAULT_AGY_MODELS[0].id,
        defaultEffort: null,
        models: DEFAULT_AGY_MODELS.map(m => ({ ...m })),
        efforts: [],
      };
    }
  }

  async function getModels({ refresh = false } = {}) {
    const now = Date.now();
    if (!refresh && cache && now - cache.updatedAt < CACHE_TTL_MS) return cache;

    const [dsh, codex, agy, liveCaps] = await Promise.all([
      loadDsh(),
      loadCodex(),
      loadAgy(),
      probeUpstream ? queryUpstreamCapabilities(resolveUpstream()) : Promise.resolve(new Map()),
    ]);

    const agents = {
      dsh,
      codex,
      'acp:agy': agy,
    };

    for (const [backendId, caps] of liveCaps.entries()) {
      const current = agents[backendId] ?? { defaultModel: null, defaultEffort: null, models: [], efforts: [] };
      const capModels = caps?.models?.options;
      const mergedModels = Array.isArray(capModels) ? mergeModelOptions(current.models, capModels) : current.models;
      const defaultModel = current.defaultModel || caps?.models?.current || null;
      const capEfforts = caps?.effort?.levels;
      const efforts = Array.isArray(capEfforts) && capEfforts.length ? toEffortOptions(capEfforts) : current.efforts;
      const defaultEffort = current.defaultEffort || caps?.effort?.current || null;
      agents[backendId] = { defaultModel, defaultEffort, models: mergedModels, efforts };
    }

    cache = { agents, updatedAt: Date.now() };
    return cache;
  }

  function getDirs(requestedPath = '', opts = {}) {
    return listDirectory(requestedPath, {
      ...opts,
      presets: opts.presets ?? cwdPresets,
      defaultRoot: opts.defaultRoot ?? defaultCwd,
      env,
    });
  }

  return { getModels, getDirs };
}

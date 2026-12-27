// Discover selectable models, reasoning efforts, and working directories for hive-web.
// Zero external dependencies; never returns credentials, API keys, tokens, or base URLs.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { discover } from './agy-suite/discover.js';
import { agyLocation } from './config.js';

const CACHE_TTL_MS = 5_000;
const MAX_DIR_ENTRIES = 200;

const SECRET_KEYS = new Set([
  'apikey', 'api_key', 'apikeyenv', 'api_key_env',
  'token', 'secret', 'password', 'authorization', 'baseurl', 'base_url',
]);

const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const EFFORT_ORDER_INDEX = new Map(EFFORT_ORDER.map((id, i) => [id, i]));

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

const AGY_TIER_RE = /\s*\((Off|None|Minimal|Low|Medium|High|XHigh|Max|Ultra)\)\s*$/i;

const DEFAULT_AGY_MODELS = [
  { id: 'MODEL_PLACEHOLDER_M532', label: 'Gemini Neon', efforts: [], effortModelMap: {} },
  { id: 'MODEL_PLACEHOLDER_M427', label: 'Gemini Carbon', efforts: [], effortModelMap: {} },
  { id: 'MODEL_PLACEHOLDER_M525', label: 'Gemini Hydrogen', efforts: [], effortModelMap: {} },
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

function sortEffortIds(ids) {
  return [...ids].sort((a, b) => {
    const ia = EFFORT_ORDER_INDEX.has(a) ? EFFORT_ORDER_INDEX.get(a) : 999;
    const ib = EFFORT_ORDER_INDEX.has(b) ? EFFORT_ORDER_INDEX.get(b) : 999;
    return ia !== ib ? ia - ib : a.localeCompare(b);
  });
}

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
 * Pure-JS indentation-aware parser for DSH cordis.patch.yml (fallback when live dsh-web RPC is unavailable).
 * Extracts only llm-pi-ai provider/model metadata and agent-default-model; skips all secrets.
 */
export function parseDshPatchYaml(yamlText) {
  const empty = { defaultModel: null, defaultEffort: null, models: [], efforts: toEffortOptions(DEFAULT_DSH_EFFORTS) };
  if (typeof yamlText !== 'string' || !yamlText.trim()) return empty;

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
          group: providerDisplay || providerKey,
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

/**
 * Formats the live DSH `models/catalog` RPC result value into hive-web options.
 */
export function formatDshCatalog(value) {
  const groups = Array.isArray(value?.groups) ? value.groups : [];
  const routable = Array.isArray(value?.routableProviders) && value.routableProviders.length
    ? new Set(value.routableProviders)
    : null;
  const models = [];
  const seen = new Set();
  const effortUnion = new Set();

  for (const group of groups) {
    const groupId = typeof group?.id === 'string' ? group.id.trim() : '';
    if (!groupId) continue;
    if (routable && !routable.has(groupId)) continue;
    const groupName = (typeof group?.name === 'string' && group.name.trim()) || groupId;
    for (const model of Array.isArray(group?.models) ? group.models : []) {
      const modelId = typeof model?.id === 'string' ? model.id.trim() : '';
      if (!modelId) continue;
      const fullId = `${groupId}/${modelId}`;
      if (seen.has(fullId)) continue;
      seen.add(fullId);
      const rawEfforts = Array.isArray(model?.reasoning?.efforts)
        ? model.reasoning.efforts.map(e => (typeof e === 'string' ? e : e?.id)).filter(id => typeof id === 'string' && id.trim()).map(id => id.trim())
        : [];
      for (const eff of rawEfforts) effortUnion.add(eff);
      const entry = {
        id: fullId,
        label: (typeof model?.name === 'string' && model.name.trim()) || modelId,
        group: groupName,
      };
      if (rawEfforts.length) entry.efforts = rawEfforts;
      if (typeof model?.reasoning?.defaultEffort === 'string' && model.reasoning.defaultEffort.trim()) {
        entry.defaultEffort = model.reasoning.defaultEffort.trim();
      }
      models.push(entry);
    }
  }

  const def = value?.default;
  const defaultProvider = typeof def?.provider === 'string' ? def.provider.trim() : '';
  const defaultModelId = typeof def?.model === 'string' ? def.model.trim() : '';
  const defaultModel = defaultProvider && defaultModelId
    ? `${defaultProvider}/${defaultModelId}`
    : (defaultModelId || null);
  const defaultEffort = (typeof def?.reasoningEffort === 'string' && def.reasoningEffort.trim()) || null;

  const efforts = effortUnion.size
    ? toEffortOptions(sortEffortIds(effortUnion))
    : toEffortOptions(DEFAULT_DSH_EFFORTS);

  return { defaultModel, defaultEffort, models, efforts };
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
    if (line.startsWith('[')) break;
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

/**
 * Groups Antigravity model variants that differ only by trailing thinking tier
 * (Low/Medium/High/XHigh/...) into clean base models with separated `efforts`
 * and `effortModelMap`, omitting quota percentages and verbose descriptions.
 */
export function formatAgyModelData(data) {
  const configs = Array.isArray(data?.clientModelConfigs) ? data.clientModelConfigs : [];
  const rawDefaultId = data?.defaultOverrideModelConfig?.modelOrAlias?.model || null;

  const groupedOrder = [];
  const groupedMap = new Map();
  const seenIds = new Set();
  let defaultModel = null;
  let defaultEffort = null;

  for (const cfg of configs) {
    if (cfg?.disabled) continue;
    const id = cfg?.modelOrAlias?.model || cfg?.modelOrAlias?.alias;
    const label = typeof cfg?.label === 'string' ? cfg.label.trim() : '';
    if (!id || !label || seenIds.has(id)) continue;
    seenIds.add(id);

    const match = AGY_TIER_RE.exec(label);
    if (match) {
      const baseLabel = label.slice(0, match.index).trim();
      const tier = match[1].toLowerCase();
      let entry = groupedMap.get(baseLabel);
      if (!entry) {
        entry = { label: baseLabel, grouped: true, effortModelMap: {}, tiers: new Set() };
        groupedMap.set(baseLabel, entry);
        groupedOrder.push(entry);
      }
      if (!entry.effortModelMap[tier]) {
        entry.effortModelMap[tier] = id;
        entry.tiers.add(tier);
      }
      if (id === rawDefaultId) {
        defaultModel = id;
        defaultEffort = tier;
      }
    } else {
      const key = `\0standalone:${id}`;
      const entry = { label, grouped: false, id };
      groupedMap.set(key, entry);
      groupedOrder.push(entry);
      if (id === rawDefaultId) {
        defaultModel = id;
        defaultEffort = null;
      }
    }
  }

  if (!groupedOrder.length) {
    return {
      defaultModel: rawDefaultId || DEFAULT_AGY_MODELS[0].id,
      defaultEffort: null,
      models: DEFAULT_AGY_MODELS.map(m => ({ ...m })),
    };
  }

  const models = groupedOrder.map(entry => {
    if (!entry.grouped) {
      return { id: entry.id, label: entry.label, efforts: [] };
    }
    const efforts = sortEffortIds(entry.tiers);
    let groupDefaultEffort = null;
    if (rawDefaultId) {
      for (const tier of efforts) {
        if (entry.effortModelMap[tier] === rawDefaultId) { groupDefaultEffort = tier; break; }
      }
    }
    if (!groupDefaultEffort) {
      groupDefaultEffort = efforts.includes('high')
        ? 'high'
        : efforts.includes('medium')
          ? 'medium'
          : efforts[0];
    }
    return {
      id: entry.effortModelMap[groupDefaultEffort],
      label: entry.label,
      efforts,
      defaultEffort: groupDefaultEffort,
      effortModelMap: entry.effortModelMap,
    };
  });

  if (!defaultModel) {
    defaultModel = models[0].id;
    defaultEffort = models[0].defaultEffort ?? null;
  }

  return { defaultModel, defaultEffort, models };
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
        ...(typeof item.group === 'string' && item.group.trim() ? { group: item.group.trim() } : {}),
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
        ...(Array.isArray(item.efforts) && item.efforts.length ? { efforts: item.efforts } : {}),
      });
    } else {
      if ((!prev.label || prev.label === prev.id) && typeof item.label === 'string' && item.label.trim()) prev.label = item.label.trim();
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
  let pending = null;
  let dshCookieCache = null;

  const resolveUpstream = () => {
    if (!upstream) return null;
    try { return typeof upstream === 'function' ? upstream() : upstream; }
    catch { return null; }
  };

  async function fetchDshCookie(base, token, cacheKey) {
    const authRes = await fetch(`${base}/?token=${encodeURIComponent(token)}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(2500),
    });
    const rawCookies = typeof authRes.headers.getSetCookie === 'function'
      ? authRes.headers.getSetCookie()
      : (authRes.headers.get('set-cookie') ? [authRes.headers.get('set-cookie')] : []);
    const cookie = rawCookies.map(c => String(c).split(';')[0]).filter(Boolean).join('; ');
    if (!cookie) throw new Error('DSH auth returned no cookie');
    dshCookieCache = { key: cacheKey, cookie };
    return cookie;
  }

  async function fetchLiveDshModels(target) {
    if (!target?.host || !target?.port || !target?.token) return null;
    const host = target.host.includes(':') ? `[${target.host}]` : target.host;
    const dshInfoResp = await fetch(`http://${host}:${target.port}/dsh-go/v1/dsh`, {
      headers: { Authorization: `Bearer ${target.token}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!dshInfoResp.ok) return null;
    const dshInfo = await dshInfoResp.json();
    if (!dshInfo?.running || !dshInfo?.port || !dshInfo?.token) return null;

    const base = `http://127.0.0.1:${dshInfo.port}`;
    const cacheKey = `${dshInfo.port}:${dshInfo.token}`;
    let cookie = dshCookieCache?.key === cacheKey ? dshCookieCache.cookie : null;
    if (!cookie) cookie = await fetchDshCookie(base, dshInfo.token, cacheKey);

    const callCatalog = async (cookieHeader) => fetch(`${base}/api/models/catalog`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'models/catalog', payload: { args: {} } }),
      signal: AbortSignal.timeout(3000),
    });

    let rpcRes = await callCatalog(cookie);
    if (rpcRes.status === 401 || rpcRes.status === 403) {
      dshCookieCache = null;
      cookie = await fetchDshCookie(base, dshInfo.token, cacheKey);
      rpcRes = await callCatalog(cookie);
    }
    if (!rpcRes.ok) return null;
    const body = await rpcRes.json();
    if (!body?.result?.ok || !body?.result?.value) return null;
    return formatDshCatalog(body.result.value);
  }

  async function loadDsh(target) {
    if (probeUpstream && target) {
      try {
        const live = await fetchLiveDshModels(target);
        if (live?.models?.length) return live;
      } catch { /* fall back to cordis.patch.yml */ }
    }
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
    const defaults = agyLocation(env);
    const geminiRoot = agyGeminiRoot ?? defaults.geminiRoot;
    const container = agyContainer ?? defaults.container;
    try {
      const { rows } = await discover(geminiRoot, (hub) => agyTransport({ container, hub }));
      const formatted = formatAgyModelData(rows);
      return {
        defaultModel: formatted.defaultModel,
        defaultEffort: formatted.defaultEffort,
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

  async function loadModels() {
    const target = resolveUpstream();
    const [dsh, codex, agy, liveCaps] = await Promise.all([
      loadDsh(target),
      loadCodex(),
      loadAgy(),
      probeUpstream ? queryUpstreamCapabilities(target) : Promise.resolve(new Map()),
    ]);

    const agents = {
      dsh,
      codex,
      'acp:agy': agy,
    };

    for (const [backendId, caps] of liveCaps.entries()) {
      const current = agents[backendId] ?? { defaultModel: null, defaultEffort: null, models: [], efforts: [] };
      const hasGroupedAgy = backendId === 'acp:agy' && current.models.some(m => m.effortModelMap && Object.keys(m.effortModelMap).length);
      const capModels = caps?.models?.options;
      const mergedModels = !hasGroupedAgy && Array.isArray(capModels)
        ? mergeModelOptions(current.models, capModels)
        : current.models;
      const defaultModel = current.defaultModel || caps?.models?.current || null;
      const capEfforts = caps?.effort?.levels;
      const efforts = !hasGroupedAgy && Array.isArray(capEfforts) && capEfforts.length
        ? toEffortOptions(capEfforts)
        : current.efforts;
      const defaultEffort = current.defaultEffort || caps?.effort?.current || null;
      agents[backendId] = { defaultModel, defaultEffort, models: mergedModels, efforts };
    }

    return { agents, updatedAt: Date.now() };
  }

  async function getModels({ refresh = false } = {}) {
    if (pending && (!refresh || pending.refresh)) return pending.promise;
    if (!refresh && cache && Date.now() - cache.updatedAt < CACHE_TTL_MS) return cache;

    // A forced refresh supersedes an older ordinary read, even if that read finishes last.
    cache = null;
    const request = { refresh, promise: loadModels() };
    pending = request;
    try {
      const result = await request.promise;
      if (pending === request) cache = result;
      return result;
    } finally {
      if (pending === request) pending = null;
    }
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

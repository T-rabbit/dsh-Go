import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { agySuiteFromEnv } from '../src/agent-host.js';
import {
  createOptionsProvider,
  formatAgyModelData,
  formatDshCatalog,
  listDirectory,
  parseCodexConfigToml,
  parseDshPatchYaml,
} from '../src/options.js';
import { startServer } from '../src/server.js';

const SAMPLE_DSH_YAML = `
# test patch
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      custom-magpie:
        displayName: magpie
        api: openai-responses
        baseURL: http://192.168.8.28:3425
        apiKey: super-secret-key-should-not-leak
        apiKeyEnv: CUSTOM_MAGPIE_API_KEY
        models:
          - id: auto/deepseek-v4.1-flash
            name: V4.1 Flash Magpie
            input:
              - text
              - image
            reasoningEfforts:
              off: none
              low: low
              high: high
              max: max
            compat:
              chatTemplateKwargs: {}
          - id: xingchi/gpt-6.3-astra
            name: GPT-6.3 Astra
            reasoningEfforts:
              low: low
              medium: medium
              high: high
              xhigh: xhigh
              max: max
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: custom-magpie
    model: xingchi/gpt-6.3-astra
    reasoningEffort: high
`;

test('parseDshPatchYaml extracts provider-prefixed model IDs, group, efforts, defaults, and omits secrets', () => {
  const parsed = parseDshPatchYaml(SAMPLE_DSH_YAML);
  assert.equal(parsed.defaultModel, 'custom-magpie/xingchi/gpt-6.3-astra');
  assert.equal(parsed.defaultEffort, 'high');
  assert.equal(parsed.models.length, 2);
  assert.deepEqual(parsed.models[0], {
    id: 'custom-magpie/auto/deepseek-v4.1-flash',
    label: 'V4.1 Flash Magpie',
    group: 'magpie',
    efforts: ['off', 'low', 'high', 'max'],
  });
  assert.deepEqual(parsed.models[1], {
    id: 'custom-magpie/xingchi/gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    group: 'magpie',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  });
  const text = JSON.stringify(parsed);
  assert.equal(text.includes('super-secret-key'), false);
  assert.equal(text.includes('CUSTOM_MAGPIE_API_KEY'), false);
  assert.equal(text.includes('192.168.8.28:3425'), false);
});

test('formatDshCatalog filters routableProviders, preserves groups, efforts, and default selection', () => {
  const catalog = {
    default: { provider: 'custom-magpie', model: 'group/gpt-6.3astra', reasoningEffort: 'high' },
    routableProviders: ['deepseek-official', 'custom-magpie'],
    groups: [
      {
        id: 'deepseek-official',
        name: 'DeepSeek API',
        models: [
          {
            id: 'deepseek-flash',
            name: 'DeepSeek-V4.1-Flash',
            reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }], defaultEffort: 'high' },
          },
        ],
      },
      {
        id: 'hidden-provider',
        name: 'Should Be Filtered',
        models: [{ id: 'nope', name: 'Nope' }],
      },
      {
        id: 'custom-magpie',
        name: 'magpie',
        models: [
          {
            id: 'group/gpt-6.3astra',
            name: 'GPT-6.3Astra',
            reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'max' }] },
          },
        ],
      },
    ],
  };
  const formatted = formatDshCatalog(catalog);
  assert.equal(formatted.defaultModel, 'custom-magpie/group/gpt-6.3astra');
  assert.equal(formatted.defaultEffort, 'high');
  assert.deepEqual(formatted.models, [
    {
      id: 'deepseek-official/deepseek-flash',
      label: 'DeepSeek-V4.1-Flash',
      group: 'DeepSeek API',
      efforts: ['off', 'low', 'high', 'max'],
      defaultEffort: 'high',
    },
    {
      id: 'custom-magpie/group/gpt-6.3astra',
      label: 'GPT-6.3Astra',
      group: 'magpie',
      efforts: ['low', 'medium', 'high', 'max'],
    },
  ]);
  assert.deepEqual(formatted.efforts.map(e => e.id), ['off', 'low', 'medium', 'high', 'max']);
});

test('formatAgyModelData groups thinking-tier variants separately and strips quota/descriptions', () => {
  const raw = {
    defaultOverrideModelConfig: { modelOrAlias: { model: 'MODEL_NEON_HIGH' } },
    clientModelConfigs: [
      { label: 'Gemini Neon (XHigh)', modelOrAlias: { model: 'MODEL_NEON_XHIGH' }, quotaInfo: { remainingFraction: 0.09 }, tagDescription: 'Deep reasoning' },
      { label: 'Gemini Neon (Low)', modelOrAlias: { model: 'MODEL_NEON_LOW' }, quotaInfo: { remainingFraction: 0.09 } },
      { label: 'Gemini Neon (High)', modelOrAlias: { model: 'MODEL_NEON_HIGH' }, quotaInfo: { remainingFraction: 0.09 } },
      { label: 'Gemini Neon (Medium)', modelOrAlias: { model: 'MODEL_NEON_MED' }, quotaInfo: { remainingFraction: 0.09 } },
      { label: 'Orchestrator (Neon)', modelOrAlias: { model: 'MODEL_ORCH_NEON' }, quotaInfo: { remainingFraction: 0.09 }, tagDescription: 'Neon offloads steps' },
      { label: 'Claude Opus 5.5 (Low)', modelOrAlias: { model: 'MODEL_OPUS_LOW' }, quotaInfo: { remainingFraction: 1 } },
      { label: 'Claude Opus 5.5 (Medium)', modelOrAlias: { model: 'MODEL_OPUS_MED' }, quotaInfo: { remainingFraction: 1 } },
      { label: 'Claude Opus 5.5 (High)', modelOrAlias: { model: 'MODEL_OPUS_HIGH' }, quotaInfo: { remainingFraction: 1 } },
      { label: 'Disabled Model (High)', disabled: true, modelOrAlias: { model: 'MODEL_OFF' } },
    ],
  };
  const formatted = formatAgyModelData(raw);
  assert.equal(formatted.defaultModel, 'MODEL_NEON_HIGH');
  assert.equal(formatted.defaultEffort, 'high');
  assert.equal(formatted.models.length, 3);

  assert.deepEqual(formatted.models[0], {
    id: 'MODEL_NEON_HIGH',
    label: 'Gemini Neon',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    effortModelMap: {
      xhigh: 'MODEL_NEON_XHIGH',
      low: 'MODEL_NEON_LOW',
      high: 'MODEL_NEON_HIGH',
      medium: 'MODEL_NEON_MED',
    },
  });
  assert.deepEqual(formatted.models[1], {
    id: 'MODEL_ORCH_NEON',
    label: 'Orchestrator (Neon)',
    efforts: [],
  });
  assert.deepEqual(formatted.models[2], {
    id: 'MODEL_OPUS_HIGH',
    label: 'Claude Opus 5.5',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    effortModelMap: {
      low: 'MODEL_OPUS_LOW',
      medium: 'MODEL_OPUS_MED',
      high: 'MODEL_OPUS_HIGH',
    },
  });

  const text = JSON.stringify(formatted);
  assert.equal(text.includes('配额'), false);
  assert.equal(text.includes('Deep reasoning'), false);
  assert.equal(text.includes('Neon offloads'), false);
});

test('parseCodexConfigToml extracts top-level model and reasoning effort only', () => {
  const toml = `
model_provider = "xingchi"
model = "gpt-6.3-astra"
model_reasoning_effort = "high"

[model_providers.xingchi]
model = "ignored-in-table"
`;
  assert.deepEqual(parseCodexConfigToml(toml), {
    defaultModel: 'gpt-6.3-astra',
    defaultEffort: 'high',
  });
});

async function modelFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hive-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { env: {}, probeUpstream: false, dshPatchPath: join(root, 'missing.yml'),
    codexConfigPath: join(root, 'config.toml'), agyGeminiRoot: root };
}

async function mockDaemon(root, port) {
  const dir = join(root, 'antigravity', 'daemon');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'hub_' + port + '.json'), JSON.stringify({ pid: 1, httpPort: port, csrfToken: 'fixture' }));
}

const agyModels = model => ({ clientModelConfigs: [{ label: model, modelOrAlias: { model } }] });

test('five cold reads share one load, a refresh skips the five-second cache and the TTL restarts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  const opts = await modelFixture(t);
  let loads = 0;
  const provider = createOptionsProvider({ ...opts, upstream: () => { loads++; return null; } });
  const batch = async (refresh = false) => {
    const results = await Promise.all(Array.from({ length: 5 }, () => provider.getModels({ refresh })));
    assert.equal(new Set(results).size, 1);
    return results[0];
  };
  await writeFile(opts.codexConfigPath, 'model = "first"');
  const first = await batch();
  assert.equal(first.agents.codex.defaultModel, 'first');
  assert.equal(loads, 1);
  await writeFile(opts.codexConfigPath, 'model = "second"');
  t.mock.timers.tick(4500);
  assert.equal(await batch(), first);
  const fresh = await batch(true);
  assert.equal(fresh.agents.codex.defaultModel, 'second');
  assert.equal(loads, 2);
  t.mock.timers.tick(4999);
  assert.equal(await batch(), fresh);
  t.mock.timers.tick(1);
  assert.notEqual(await batch(), fresh);
  assert.equal(loads, 3);
});

test('a forced refresh wins over a slower cold read and concurrent callers share the refresh', async t => {
  const opts = await modelFixture(t);
  await mockDaemon(opts.agyGeminiRoot, 1234);
  const entered = Promise.withResolvers();
  const slow = Promise.withResolvers();
  let loads = 0;
  const provider = createOptionsProvider({ ...opts, agyTransport: () => {
    if (++loads === 1) { entered.resolve(); return slow.promise; }
    return agyModels('new');
  } });
  const old = provider.getModels();
  await entered.promise;
  const [fresh, joined] = await Promise.all([provider.getModels({ refresh: true }), provider.getModels()]);
  assert.equal(fresh, joined);
  assert.equal(fresh.agents['acp:agy'].defaultModel, 'new');
  slow.resolve(agyModels('old'));
  assert.equal((await old).agents['acp:agy'].defaultModel, 'old');
  assert.equal(await provider.getModels(), fresh);
  assert.equal(loads, 2);
});

test('a failed batch releases all readers, including after a forced refresh', async t => {
  const opts = await modelFixture(t);
  let fail = true, reads = 0;
  const env = { get CODEX_CONFIG_TOML() {
    reads++;
    if (fail) throw new Error('model configuration unavailable');
    return opts.codexConfigPath;
  } };
  await writeFile(opts.codexConfigPath, 'model = "working"');
  const provider = createOptionsProvider({ ...opts, env, codexConfigPath: undefined });
  for (const refresh of [false, true]) {
    fail = true;
    const before = reads;
    const requests = Array.from({ length: 5 }, () => provider.getModels({ refresh }));
    await Promise.all(requests.map(job => assert.rejects(job, /configuration unavailable/)));
    assert.equal(reads, before + 1);
    fail = false;
    const result = await provider.getModels();
    assert.equal(result.agents.codex.defaultModel, 'working');
    assert.equal(await provider.getModels(), result);
    assert.equal(reads, before + 2);
  }
});

test('discovery and the embedded driver use HIVE_WEB_AGY_* before legacy aliases', async t => {
  const opts = await modelFixture(t);
  const legacy = join(opts.agyGeminiRoot, 'legacy');
  const preferred = join(opts.agyGeminiRoot, 'preferred');
  await mockDaemon(legacy, 1234);
  await mockDaemon(preferred, 5678);
  const aliases = { AGY_GEMINI_ROOT: legacy, AGY_CONTAINER: 'legacy' };
  for (const [env, geminiRoot, container, port] of [
    [aliases, legacy, 'legacy', 1234],
    [{ ...aliases, HIVE_WEB_AGY_GEMINI_ROOT: '', HIVE_WEB_AGY_CONTAINER: '' }, legacy, 'legacy', 1234],
    [{ ...aliases, HIVE_WEB_AGY_GEMINI_ROOT: preferred, HIVE_WEB_AGY_CONTAINER: 'primary' }, preferred, 'primary', 5678],
  ]) {
    const driver = agySuiteFromEnv(env);
    assert.equal(driver.geminiRoot, geminiRoot);
    assert.equal(driver.container, container);
    const probes = [];
    const provider = createOptionsProvider({ ...opts, env, agyGeminiRoot: undefined,
      agyTransport: call => { probes.push([call.container, call.hub.httpPort]); return agyModels('found'); } });
    assert.equal((await provider.getModels()).agents['acp:agy'].defaultModel, 'found');
    assert.deepEqual(probes, [[container, port]]);
  }
  assert.equal(agySuiteFromEnv({ HIVE_WEB_AGY_DISABLE: '1' }), undefined);
});

test('listDirectory lists only folders, handles dotfiles, presets, and rejects invalid paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hive-dirs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'alpha'));
  await mkdir(join(root, 'Beta'));
  await mkdir(join(root, '.hidden'));
  await writeFile(join(root, 'file.txt'), 'hello');

  const normal = await listDirectory(root, { presets: [root, join(root, 'missing')] });
  assert.equal(normal.path, root);
  assert.deepEqual(normal.entries.map(e => e.name), ['alpha', 'Beta']);
  assert.equal(normal.presets.length, 1);
  assert.equal(normal.presets[0].path, root);
  assert.ok(normal.parent);

  const withHidden = await listDirectory(root, { showHidden: true, presets: [root] });
  assert.deepEqual(withHidden.entries.map(e => e.name), ['.hidden', 'alpha', 'Beta']);

  await assert.rejects(() => listDirectory('relative/path'), err => err.status === 400 && err.code === 'bad-path');
  await assert.rejects(() => listDirectory(join(root, 'nope')), err => err.status === 404 && err.code === 'not-found');
  await assert.rejects(() => listDirectory(join(root, 'file.txt')), err => err.status === 400 && err.code === 'not-directory');
  await assert.rejects(() => listDirectory(root + '\0bad'), err => err.status === 400 && err.code === 'bad-path');
});

test('/api/options/models and /api/options/dirs enforce auth, Host, method, and return expected JSON', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hive-opt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dshYaml = join(root, 'cordis.patch.yml');
  const codexToml = join(root, 'config.toml');
  const subDir = join(root, 'project-a');
  await mkdir(subDir);
  await writeFile(dshYaml, SAMPLE_DSH_YAML);
  await writeFile(codexToml, 'model = "gpt-6.3-astra"\nmodel_reasoning_effort = "medium"\n');

  const options = createOptionsProvider({
    dshPatchPath: dshYaml,
    codexConfigPath: codexToml,
    agyGeminiRoot: join(root, 'no-gemini'),
    cwdPresets: [root],
    defaultCwd: root,
    probeUpstream: false,
  });

  const token = 'test-access-token-123';
  const server = await startServer({
    config: {
      host: '127.0.0.1',
      port: 0,
      publicOrigin: 'https://hive.example.test:2083',
      allowedOrigins: ['http://127.0.0.1:0', 'https://hive.example.test:2083'],
      trustedProxies: ['127.0.0.1'],
    },
    token,
    upstream: { host: '127.0.0.1', port: 1, token: 'up' },
    options,
  });
  t.after(() => server.close());

  for (const path of ['/api/options/models', '/api/options/dirs']) {
    const r = await fetch(server.url + path);
    assert.equal(r.status, 401, path);
  }

  const badHostStatus = await new Promise((resolve, reject) => {
    const u = new URL(server.url + '/api/options/models');
    const req = httpRequest({
      host: u.hostname, port: u.port, path: u.pathname, method: 'GET',
      headers: { host: 'evil.example', authorization: `Bearer ${token}` },
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(badHostStatus, 403);

  const postRes = await fetch(server.url + '/api/options/models', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-hive-csrf': '1' },
  });
  assert.equal(postRes.status, 405);

  const modelsRes = await fetch(server.url + '/api/options/models', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(modelsRes.status, 200);
  assert.equal(modelsRes.headers.get('cache-control'), 'no-store');
  const modelsBody = await modelsRes.json();
  assert.equal(modelsBody.agents.dsh.defaultModel, 'custom-magpie/xingchi/gpt-6.3-astra');
  assert.equal(modelsBody.agents.codex.defaultModel, 'gpt-6.3-astra');
  assert.ok(modelsBody.agents['acp:agy'].models.length >= 3);
  assert.equal(JSON.stringify(modelsBody).includes('super-secret-key'), false);

  const dirsRes = await fetch(server.url + '/api/options/dirs', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(dirsRes.status, 200);
  const dirsBody = await dirsRes.json();
  assert.equal(dirsBody.path, root);
  assert.deepEqual(dirsBody.entries.map(e => e.name), ['project-a']);

  const badDir = await fetch(server.url + '/api/options/dirs?path=not/absolute', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(badDir.status, 400);
});

test('new-room.js and seat-config.js wire pickers.js without touching l10n keys', async () => {
  const newRoom = await readFile(new URL('../web/ui/new-room.js', import.meta.url), 'utf8');
  const seatConfig = await readFile(new URL('../web/ui/seat-config.js', import.meta.url), 'utf8');
  const pickers = await readFile(new URL('../web/ui/pickers.js', import.meta.url), 'utf8');
  assert.match(newRoom, /from '\.\/pickers\.js'/);
  assert.match(newRoom, /createDirPicker/);
  assert.match(newRoom, /createModelEffortControls/);
  assert.match(seatConfig, /from '\.\/pickers\.js'/);
  assert.match(seatConfig, /createDirPicker/);
  assert.match(seatConfig, /createModelEffortControls/);
  assert.match(pickers, /openDirBrowser/);
  assert.match(pickers, /effortModelMap/);
  assert.match(pickers, /optgroup/);
  assert.match(pickers, /modelLabel/);
  assert.match(newRoom, /hw-new-seat-card/);
  assert.match(newRoom, /hw-seat-name-input/);
  assert.match(newRoom, /成员名字不能重复/);
  assert.doesNotMatch(pickers, /style=/);
});

test('hex cells are clickable, elevated on selection, and hive-panel supports quick-send', async () => {
  const css = await readFile(new URL('../web/styles/hive.css', import.meta.url), 'utf8');
  const panel = await readFile(new URL('../web/ui/hive-panel.js', import.meta.url), 'utf8');
  const map = await readFile(new URL('../web/ui/hive-map.js', import.meta.url), 'utf8');
  assert.match(css, /\.hv-cell\s*\{[^}]*pointer-events:\s*auto;/);
  assert.match(css, /\.hv-cell--picked\s*\{[^}]*scale\(/);
  assert.match(panel, /hv-panel__composer/);
  assert.match(panel, /hv-panel__new/);
  assert.match(panel, /avatarFor/);
  assert.doesNotMatch(panel, /\$\{device\.agents/);
  assert.match(map, /pickedDraw/);
});

test('markdown addInline does not infinite-loop on recursive bold/link/code spans', async () => {
  class FakeNode {}
  class FakeText extends FakeNode {
    constructor(text) { super(); this.textContent = text; }
  }
  class FakeEl extends FakeNode {
    constructor(tag) { super(); this.tagName = tag; this.children = []; this.dataset = {}; }
    append(...nodes) { this.children.push(...nodes); }
    get childNodes() { return this.children; }
    setAttribute() {}
  }
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (text) => new FakeText(text),
  };
  try {
    const { markdown } = await import('../web/ui/markdown.js');
    const sample = '前文 **加粗一** 和 __加粗二__ 还有 `code` 以及 [**嵌套链接**](https://example.com) 结束\n第二段 **再次加粗**';
    const root = markdown(sample);
    const collect = (node, out = []) => {
      if (node instanceof FakeEl) { out.push(node.tagName); for (const c of node.children) collect(c, out); }
      return out;
    };
    const tags = collect(root);
    assert.ok(tags.includes('strong'));
    assert.ok(tags.includes('code'));
    assert.ok(tags.includes('a'));
    assert.equal(tags.filter((t) => t === 'strong').length, 4);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  }
});

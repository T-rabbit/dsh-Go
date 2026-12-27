import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { createOptionsProvider, listDirectory, parseCodexConfigToml, parseDshPatchYaml } from '../src/options.js';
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

test('parseDshPatchYaml extracts provider-prefixed model IDs, efforts, defaults, and omits secrets', () => {
  const parsed = parseDshPatchYaml(SAMPLE_DSH_YAML);
  assert.equal(parsed.defaultModel, 'custom-magpie/xingchi/gpt-6.3-astra');
  assert.equal(parsed.defaultEffort, 'high');
  assert.equal(parsed.models.length, 2);
  assert.deepEqual(parsed.models[0], {
    id: 'custom-magpie/auto/deepseek-v4.1-flash',
    label: 'V4.1 Flash Magpie',
    description: 'magpie',
    efforts: ['off', 'low', 'high', 'max'],
  });
  assert.deepEqual(parsed.models[1], {
    id: 'custom-magpie/xingchi/gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    description: 'magpie',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  });
  const text = JSON.stringify(parsed);
  assert.equal(text.includes('super-secret-key'), false);
  assert.equal(text.includes('CUSTOM_MAGPIE_API_KEY'), false);
  assert.equal(text.includes('192.168.8.28:3425'), false);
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

  // 127.0.0.1 is a trusted proxy here, so unauthenticated requests must be rejected (401).
  for (const path of ['/api/options/models', '/api/options/dirs']) {
    const r = await fetch(server.url + path);
    assert.equal(r.status, 401, path);
  }

  // Bad Host must be 403 (use http.request because fetch ignores forbidden Host header).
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

  // Non-GET must be 405 (with CSRF header so it reaches method check).
  const postRes = await fetch(server.url + '/api/options/models', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-hive-csrf': '1' },
  });
  assert.equal(postRes.status, 405);

  // Authenticated GET /api/options/models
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

  // Authenticated GET /api/options/dirs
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
  assert.doesNotMatch(pickers, /style=/);
});

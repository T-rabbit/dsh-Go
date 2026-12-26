// The web dictionary must be the ARB files' full non-metadata string set, in both
// languages, and t() must fill placeholders (and simple ICU plurals) in it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dict, t } from '../web/lib/state/l10n.js';

const readArb = name => JSON.parse(readFileSync(new URL(`../../../app/lib/l10n/parts/hive_${name}.arb`, import.meta.url), 'utf8'));
const strip = arb => Object.fromEntries(Object.entries(arb).filter(([key]) => !key.startsWith('@')));

test('dict mirrors the ARB files: same counts, same keys, no metadata', () => {
  const zh = strip(readArb('zh')), en = strip(readArb('en'));
  assert.equal(Object.keys(dict.zh).length, Object.keys(zh).length);
  assert.equal(Object.keys(dict.en).length, Object.keys(en).length);
  assert.equal(Object.keys(dict.zh).length, Object.keys(dict.en).length);
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(zh).sort());
  assert.deepEqual(Object.keys(dict.en).sort(), Object.keys(en).sort());
  assert.ok(Object.keys(dict.zh).every(key => !key.startsWith('@')));
  assert.ok(Object.values(dict.zh).every(value => typeof value === 'string'));
});

test('key strings and placeholder filling', () => {
  for (const key of ['hiveTitle', 'hiveSubtitle', 'hiveCounts', 'hiveBusy', 'hiveWaitsForYou', 'hiveStill',
    'roomPaused', 'roomHeldUp', 'roomStuck', 'roomDigestYours', 'roomChronicleTitle', 'roomChronicleGap']) {
    assert.ok(Object.hasOwn(dict.zh, key), key);
    assert.ok(Object.hasOwn(dict.en, key), key);
  }
  assert.equal(t('zh', 'hiveTitle'), '蜂巢');
  assert.equal(t('en', 'hiveTitle'), 'Hive');
  assert.equal(t('zh', 'hiveCounts', { devices: 3, agents: 2, busy: 1 }), '3 台设备 · 2 个 Agent · 1 个在忙');
  assert.equal(t('en', 'hiveCounts', { devices: 3, agents: 2, busy: 1 }), '3 devices · 2 agents · 1 working');
  assert.equal(t('en', 'hiveCounts', { devices: 1, agents: 1, busy: 1 }), '1 device · 1 agent · 1 working');
  assert.equal(t('en', 'hiveCountsQuiet', { devices: 1, agents: 1 }), '1 device · 1 agent');
  assert.equal(t('zh', 'hiveJustNow'), '刚刚');
  assert.equal(Buffer.from(t('zh', 'hiveJustNow'), 'utf8').toString('hex'), 'e5889ae5889a');
  assert.equal(t('en', 'roomMadeCount', { count: 1 }), '1 file');
  assert.equal(t('en', 'roomMadeCount', { count: 2 }), '2 files');
  assert.equal(t('zh', 'hiveCounts', { devices: 3 }), dict.zh.hiveCounts.replace('{devices}', '3').replace('{agents}', '{agents}').replace('{busy}', '{busy}'));
  // an unknown key comes back as its own name; a missing language falls back to English.
  assert.equal(t('zh', 'noSuchKey'), 'noSuchKey');
  assert.equal(t('fr', 'hiveTitle'), 'Hive');
});

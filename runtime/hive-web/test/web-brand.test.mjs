// Official agent artwork mapping for the visual redo.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { agentIconUrl, agentSlug, userIconUrl, agentLabel } from '../web/lib/brand.js';

const file = path => new URL(`../web${path}`, import.meta.url);

test('agent ids map onto the official png artwork and the user portrait svg', () => {
  assert.equal(agentSlug('dsh'), 'dsh');
  assert.equal(agentSlug('dsh-desktop'), 'dsh');
  assert.equal(agentSlug('acp:agy'), 'antigravity');
  assert.equal(agentSlug('antigravity'), 'antigravity');
  assert.equal(agentSlug('claude'), 'claude');
  assert.equal(agentSlug('codex'), 'codex');
  assert.equal(agentSlug('acp:claude'), 'claude');
  assert.equal(agentSlug('weird'), null);
  assert.equal(agentIconUrl('dsh'), '/assets/agents/dsh.png');
  assert.equal(agentIconUrl('antigravity'), '/assets/agents/antigravity.png');
  assert.equal(agentIconUrl('weird'), '/assets/agents/generic.svg');
  assert.equal(userIconUrl, '/assets/user.svg');
  assert.equal(agentLabel('dsh'), 'DSH');
  assert.equal(agentLabel('antigravity'), 'Antigravity');
});

test('all referenced artwork files are present in web/assets', () => {
  for (const path of ['/assets/agents/dsh.png', '/assets/agents/antigravity.png', '/assets/agents/claude.png', '/assets/agents/codex.png',
    '/assets/agents/generic.svg', '/assets/user.svg']) {
    assert.ok(existsSync(file(path)), path);
    assert.ok(statSync(file(path)).size > 100, path);
  }
});

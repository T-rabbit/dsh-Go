// Regressions for the 1440x900 / 390x844 real-browser acceptance feedback.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nextTheme } from '../web/lib/state/hive-front.js';
import { allAgents } from '../web/ui/new-room.js';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('desktop three-column grid leaves the hive map the flexible main column', () => {
  const css = read('../web/styles/hive.css');
  assert.match(css, /grid-template-columns: minmax\(256px, 22fr\) minmax\(0, 54fr\) minmax\(280px, 24fr\);/);
  assert.doesNotMatch(css, /22fr\) minmax\(0, 1fr\) minmax\(280px, 24fr\)/);
});

test('checkbox and radio keep a compact box instead of inheriting the full-width field style', () => {
  const css = read('../web/styles/tokens.css');
  assert.match(css, /input\[type="checkbox"\], input\[type="radio"\] \{[^}]*width: 18px; height: 18px; flex: 0 0 auto;/);
  assert.match(css, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), select, textarea \{/);
  assert.match(read('../web/styles/shell.css'), /\.app-language \{[^}]*white-space: nowrap/);
});

test('allAgents keeps only real agent ids (string and object forms), never an empty ghost row', () => {
  const model = {
    devices: [{ id: 'd1', name: 'debian', agents: ['antigravity', { id: 'dsh', label: 'DSH' }] }],
    agents: [{ id: 'antigravity', label: 'Antigravity', host: 'd1' }, { id: 'dsh', label: 'DSH', host: 'd1' }, null, {}, { id: '', label: 'bad' }],
  };
  const rows = allAgents(model);
  assert.deepEqual(rows.map(row => row.id), ['antigravity', 'dsh']);
  assert.ok(rows.every(row => typeof row.id === 'string' && row.id && typeof row.label === 'string' && row.label));
  assert.equal(rows.filter(row => row.id === 'antigravity').length, 1);
  assert.equal(rows.find(row => row.id === 'antigravity').label, 'Antigravity', 'friendly label survives model.devices[].agents being ids');
  assert.equal(rows.find(row => row.id === 'dsh').label, 'DSH');
});

test('the doubled-mode segmented control hides its native radio dot but keeps focus-visible styling', () => {
  const sheets = read('../web/styles/sheets.css');
  assert.match(sheets, /\.hw-new-modes input \{[^}]*position: absolute;[^}]*opacity: 0;[^}]*pointer-events: none;/);
  assert.match(sheets, /\.hw-new-modes input:focus-visible \+ span \{ outline:/);
});

test('dom el skips null/undefined/false without creating a literal "null" text node', async () => {
  class FakeNode { constructor(tag) { this.tag = tag; this.children = []; this.className = ''; } append(...xs) { this.children.push(...xs); } setAttribute() {} addEventListener() {} }
  const previous = globalThis.Node;
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: tag => new FakeNode(tag),
    createTextNode: text => Object.assign(new FakeNode('#text'), { text }),
  };
  try {
    const { el } = await import('../web/lib/dom.js');
    const node = el('div', '', el('span', '', 'ok'), null, undefined, false);
    assert.equal(node.children.some(child => child.tag === '#text' && child.text === 'null'), false);
    assert.equal(node.children.length, 1);
  } finally { globalThis.Node = previous; delete globalThis.document; }
});

test('auto theme first click flips the visible appearance; language and a11y strings are localized', () => {
  assert.equal(nextTheme('auto', false), 'dark');
  assert.equal(nextTheme('auto', true), 'light');
  assert.equal(nextTheme('dark', false), 'light');
  assert.equal(nextTheme('light', false), 'auto');
  const main = read('../web/main.js');
  assert.match(main, /ctx\.tr\('关闭', 'Close'\)/);
  assert.match(main, /setConn\(conn\.dataset\.status \|\| 'offline'\)/);
  assert.match(read('../web/ui/hive-map.js'), /ctx\.lang === 'en' \? ', ' : '，'/);
});

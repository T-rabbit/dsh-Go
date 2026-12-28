// Regressions for the 1440x900 / 390x844 real-browser acceptance feedback.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { installDOM } from './web-dom.mjs';
import { nextTheme } from '../web/lib/state/hive-front.js';
import { t as translate } from '../web/lib/state/l10n.js';
import { allAgents } from '../web/ui/new-room.js';
import { createRoomBoard } from '../web/ui/room-board.js';
import { stillOf } from '../web/ui/room-dock.js';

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

test('epoch-0 still is ignored everywhere a still timestamp is read', () => {
  assert.equal(stillOf({ still: 0 }), null);
  assert.equal(stillOf({ still: '0' }), null);
  assert.equal(stillOf({}), null);
  assert.equal(stillOf(null), null);
  assert.equal(stillOf({ still: 1700000000000 }), 1700000000000);
});

test('room board renders elapsed idle minutes from the session timestamp', t => {
  installDOM(t);
  const now = 1798430040000;
  const room = {
    id: 'room',
    seats: [{ id: 'seat', agent: 'codex' }],
    cells: { seat: 'cell' },
    tasks: [{ id: 'task', state: 'doing', who: 'seat', step: 1, steps: ['first', 'second'] }],
  };
  const ctx = { t: (key, params) => translate('zh', key, params) };
  for (const bare of [false, true]) {
    const board = createRoomBoard(ctx, room.id, { bare });
    for (const [still, expected] of [
      [now - 3 * 60_000, '3 分钟没动静'],
      [now - 3 * 60_000 - 59_999, '3 分钟没动静'],
      [now + 60_000, '1 分钟没动静'],
      [0, '1/2'],
    ]) {
      board.update({ now, rooms: [room], cells: [{ id: 'cell', still }] });
      assert.equal(board.el.querySelector('.rm-task-state').textContent, expected);
    }
    board.destroy();
  }
});

test('mobile room header keeps the single-layer room-name capsule and the composer textarea is vertically centred', () => {
  const css = read('../web/styles/room.css');
  assert.doesNotMatch(css, /\.rm-header \.rm-head-main \{ display: none; \}/);
  assert.match(css, /\.rm-composer-input \{[^}]*min-height: 42px;/);
});

test('room-open success navigates to the new room and style/time copy is unified', () => {
  const newRoom = read('../web/ui/new-room.js');
  assert.match(newRoom, /openedRoom = result\?\.room/);
  assert.match(newRoom, /ctx\.go\?\.\('room', openedRoom\)/);
  const side = read('../web/ui/room-side.js');
  assert.match(side, /TR\(ctx, '分页', 'Page'\)/);
  assert.doesNotMatch(side, /'页面'/);
  assert.match(side, /roomSpanMinutes/);
  assert.match(side, /'<1 分钟'/);
});

test('deploy template puts --patch after --profile web and before --host', () => {
  const example = read('../deploy/dsh-web.service.d-hive.conf.example');
  assert.match(example, /--profile web --patch \/root\/\.dsh-go\/agents\/dsh\/hive\.yml --host 127\.0\.0\.1 --port 5090/);
  assert.doesNotMatch(example, /--no-open --patch/);
  assert.match(read('../deploy/README.md'), /--profile web` 之后、`--host` 之前/);
});

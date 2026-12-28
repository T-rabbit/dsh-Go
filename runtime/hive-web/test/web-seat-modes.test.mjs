import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installDOM } from './web-dom.mjs';
import { t as translate } from '../web/lib/state/l10n.js';
import { createHivePanel } from '../web/ui/hive-panel.js';
import { openSeat } from '../web/ui/seat-config.js';

const basic = ['default', 'bypassPermissions'];
const expected = {
  dsh: basic, 'acp:dsh': basic, 'dsh-desktop': basic, 'acp:other': basic,
  codex: ['read-only', 'auto', 'full-access'],
  claude: ['default', 'acceptEdits', 'plan', 'bypassPermissions'],
  'acp:agy': ['default', 'accept-edits', 'auto', 'plan', 'bypassPermissions'],
};

function editor(t, lang) {
  installDOM(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, presets: [] }));
  const seat = { id: 's' };
  const calls = [];
  const root = document.createElement('main');
  const ctx = {
    lang, t: (key, params) => translate(lang, key, params),
    model: { rooms: [{ id: 'r', seats: [seat] }] },
    modal(node) { root.append(node); return () => node.remove(); },
    async call(op, patch) { calls.push({ op, patch }); },
  };
  const panel = createHivePanel(ctx);
  t.after(() => panel.destroy());
  async function open(agent, mode) {
    Object.assign(seat, { agent, mode });
    openSeat(ctx, 'r', seat.id);
    const select = root.querySelector('.hw-seat-mode');
    await settle(); // the async model picker must not change the permissions
    assert.equal(root.querySelector('.hw-seat-mode'), select);
    const options = select.children;
    const current = options.filter(o => o.value === select.value);
    assert.equal(current.length, 1);
    panel.update({ cell: seat, model: ctx.model });
    assert.equal(panel.el.querySelector('.hv-panel__pill').textContent, current[0].textContent);
    return select;
  }
  async function save() {
    root.querySelector('.primary').click();
    await settle();
    assert.equal(root.children.length, 0);
    assert.equal(calls.at(-1).op, 'room-seat-config');
    return calls.at(-1).patch;
  }
  return { open, save, root, ctx };
}

test('a failed save keeps the exact AGY mode for retry, and reverting omits mode', async t => {
  const { open, save, root, ctx } = editor(t, 'zh');
  const select = await open('acp:agy', 'auto');
  select.value = 'accept-edits';
  const attempt = t.mock.method(ctx, 'call', async () => { throw new Error('offline'); }, { times: 1 });
  root.querySelector('.primary').click();
  await settle();
  assert.equal(attempt.mock.calls[0].arguments[1].mode, 'accept-edits');
  assert.equal(root.querySelector('.hw-seat-mode'), select);
  assert.equal(select.value, 'accept-edits');
  assert.equal((await save()).mode, 'accept-edits');

  const next = await open('acp:agy', 'accept-edits');
  next.value = 'auto';
  next.value = 'accept-edits';
  assert.ok(!Object.hasOwn(await save(), 'mode'));
});

for (const lang of ['zh', 'en']) {
  test(lang + ' seat modes have unique labels, backend IDs and matching badges after save and reopen', async t => {
    const { open, save } = editor(t, lang);
    for (const [agent, ids] of Object.entries(expected)) {
      let select = await open(agent);
      assert.equal(select.value, agent === 'codex' ? 'auto' : 'default');
      assert.deepEqual(select.children.map(o => o.value), ids);
      const labels = select.children.map(o => o.textContent);
      assert.equal(new Set(labels).size, ids.length);
      if (agent === 'acp:agy') assert.deepEqual(labels.slice(1, 3), lang === 'zh' ? ['接受编辑', '自动'] : ['Accept edits', 'Auto']);
      if (agent === 'codex') assert.equal(labels[1], lang === 'zh' ? '自动' : 'Auto');
      assert.ok(!Object.hasOwn(await save(), 'mode'));
      for (const [i, id] of ids.entries()) {
        select = await open(agent, ids[(i + 1) % ids.length]);
        select.value = id;
        const patch = await save();
        assert.equal(patch.mode, id);
        const reopened = await open(agent, patch.mode);
        assert.equal(reopened.value, id);
        assert.ok(!Object.hasOwn(await save(), 'mode'));
      }
    }
  });

  test(lang + ' historical permissions remain selected and are never cleared by an unrelated edit', async t => {
    const { open, save, root } = editor(t, lang);
    for (const [agent, saved] of [['codex', 'danger-full-access'], ['dsh', 'full-access'], ['acp:agy', 'acceptEdits'], ['acp:other', 'custom-mode']]) {
      const select = await open(agent, saved);
      assert.equal(select.value, saved);
      assert.equal(select.children.length, expected[agent].length + 1);
      assert.ok(select.children.at(-1).textContent.includes(saved));
      root.querySelector('input').value = '新昵称';
      const patch = await save();
      assert.equal(patch.name, '新昵称');
      assert.ok(!Object.hasOwn(patch, 'mode'));
      const next = await open(agent, saved);
      next.value = expected[agent][0];
      assert.equal((await save()).mode, expected[agent][0]);
    }
  });
}

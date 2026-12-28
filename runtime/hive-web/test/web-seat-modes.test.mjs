import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installDOM } from './web-dom.mjs';
import { buildModel } from '../web/lib/state/hive-model.js';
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
  const calls = [];
  const listeners = new Set();
  const root = document.createElement('main');
  const ctx = {
    lang, t: (key, params) => translate(lang, key, params),
    onModel(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    modal(node, className, onClose) { root.append(node); return () => { node.remove(); onClose?.(); }; },
    async call(op, patch) { calls.push({ op, patch }); },
  };
  const panel = createHivePanel(ctx);
  t.after(() => panel.destroy());
  async function open(agent, mode, session) {
    ctx.model = buildModel({
      devices: [{ id: 'host', agents: [agent], defaultModes: { [agent]: session?.fallback }, sessions: session ? [
        { agent, key: agent + '/other', room: 'other', seat: 's', mode: 'plan' },
        { agent, key: agent + '/bound', room: 'r', seat: 's', mode: session.mode },
      ] : [] }],
      rooms: [{ id: 'r', records: [
        { id: '1', at: [1, 'host'], seat: { id: 's', agent, node: 'host', mode } },
      ] }],
    });
    openSeat(ctx, 'r', 's');
    const select = root.querySelector('.hw-seat-mode');
    await settle(); // the async model picker must not change the permissions
    assert.equal(root.querySelector('.hw-seat-mode'), select);
    const options = select.children;
    const current = options.filter(o => o.value === select.value);
    assert.equal(current.length, 1);
    const cell = ctx.model.cell(ctx.model.room('r').cells.s);
    panel.update({ cell, model: ctx.model });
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
  function publish(mode) {
    const seat = ctx.model.room('r').seats[0];
    seat.session.mode = mode;
    for (const listener of listeners) listener(ctx.model);
  }
  return { open, save, root, ctx, calls, publish, listeners };
}

test('a late permission update follows the bound session without sending mode for a nickname edit', async t => {
  const { open, root, publish, save, listeners } = editor(t, 'zh');
  const select = await open('dsh', 'default', { mode: 'default' });
  root.querySelector('input').value = 'Reviewer';
  publish('bypassPermissions');
  assert.equal(select.value, 'bypassPermissions');
  const patch = await save();
  assert.equal(patch.name, 'Reviewer');
  assert.ok(!Object.hasOwn(patch, 'mode'));
  assert.equal(listeners.size, 0);
});

test('explicit default drafts survive late updates and compare against the updated permission', async t => {
  const { open, publish, save } = editor(t, 'zh');
  for (const [agent, initial, granted] of [
    ['dsh', 'default', 'bypassPermissions'], ['codex', 'auto', 'full-access'], ['acp:agy', 'default', 'accept-edits'],
  ]) {
    const select = await open(agent, initial, { mode: initial });
    for (const value of [granted, initial]) {
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    publish(granted);
    assert.equal(select.value, initial);
    assert.equal((await save()).mode, initial);
  }
});

test('the editor follows the bound session and sends an explicit return to the default', async t => {
  const { open, save } = editor(t, 'zh');
  for (const [agent, mode, target] of [
    ['dsh', 'bypassPermissions', 'default'], ['codex', 'full-access', 'auto'],
    ['codex', 'read-only', 'auto'], ['acp:agy', 'accept-edits', 'default'], ['claude', 'plan', 'default'],
  ]) {
    for (const stored of [undefined, target]) {
      const select = await open(agent, stored, { mode });
      assert.equal(select.value, mode);
      select.value = target;
      const patch = await save();
      assert.equal(patch.mode, target);
      assert.equal((await open(agent, patch.mode, { mode: target })).value, target);
      assert.ok(!Object.hasOwn(await save(), 'mode'));
    }
  }
});

test('cancel, unchanged saves and unrelated edits leave the bound permission alone', async t => {
  const { open, save, root, ctx, calls, listeners } = editor(t, 'en');
  const session = { mode: 'bypassPermissions' };
  const initial = await open('dsh', 'default', session);
  assert.equal(initial.value, session.mode);
  assert.ok(!Object.hasOwn(await save(), 'mode'));
  const close = openSeat(ctx, 'r', 's');
  root.querySelector('.hw-seat-mode').value = 'default';
  close();
  assert.equal(listeners.size, 0);
  assert.equal(calls.length, 1);
  const select = await open('dsh', 'default', session);
  select.value = 'default';
  select.value = session.mode;
  root.querySelector('input').value = 'Reviewer';
  const [model, effort] = root.querySelectorAll('.hw-picker-select');
  model.value = 'test-model';
  effort.value = 'high';
  const patch = await save();
  assert.deepEqual([patch.name, patch.model, patch.effort], ['Reviewer', 'test-model', 'high']);
  assert.ok(!Object.hasOwn(patch, 'mode'));
});

test('without a session mode the saved seat takes precedence over the device default', async t => {
  const { open, save } = editor(t, 'zh');
  for (const stored of ['auto', undefined]) {
    const select = await open('codex', stored, { fallback: 'read-only' });
    assert.equal(select.value, stored ?? 'read-only');
    assert.ok(!Object.hasOwn(await save(), 'mode'));
  }
});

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

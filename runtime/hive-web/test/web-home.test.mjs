// Exercise the same home view on clock ticks, feed updates, and timeline replay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { installDOM } from './web-dom.mjs';
import { installViewportSync } from '../web/lib/viewport.js';
import { mountHive } from '../web/ui/hive-page.js';
import { createTimeline } from '../web/ui/hive-timeline.js';

const css = name => readFileSync(new URL('../web/styles/' + name + '.css', import.meta.url), 'utf8');

function home(t) {
  installDOM(t);
  const clock = t.mock.method(globalThis, 'setInterval', () => ({}));
  const root = document.createElement('main');
  const model = {
    cells: [], devices: [], events: [],
    sessions: [
      { key: 'a', room: 'one', asks: [{ id: 'q', kind: 'question', title: 'Ask', free: true, options: [{ id: 1, label: 'Go' }] }] },
      { key: 'b', name: 'B', waiting: true, asks: [] },
    ],
    rooms: [{ id: 'one', title: 'Team' }, { id: 'two', question: { id: 'task', rev: 1, title: 'Review', options: ['OK'] } }],
  };
  const actions = [];
  const ctx = { model, tr: zh => zh, go: (...args) => actions.push(args), openSide: id => actions.push(['side', id]) };
  const view = mountHive(root, ctx);
  t.after(() => view.destroy());
  const [tick, delay] = clock.mock.calls[0].arguments;
  assert.equal(delay, 5000);
  return { find: s => root.querySelector(s), model, view, tick, actions };
}

test('the home clock and unrelated feed changes keep the same answer editor and room strip offset', t => {
  const { find, model, view, tick } = home(t);
  const input = find('.rm-input');
  Object.assign(input, { value: '保留草稿与选区', selectionStart: 2, selectionEnd: 4 });
  find('.hv-rooms').scrollLeft = 450;
  for (const update of [tick, () => view.update({ ...structuredClone(model), now: Date.now() })]) {
    update();
    assert.equal(find('.rm-input'), input);
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['保留草稿与选区', 2, 4]);
    assert.equal(find('.hv-rooms').scrollLeft, 450);
  }
});

test('new questions, reordering, and removal leave an unrelated draft connected and selected', t => {
  const { find, model, view } = home(t);
  const editor = find('.rm-input');
  editor.focus();
  editor.value = '保留草稿与选区';
  editor.setSelectionRange(2, 4);
  const scrolls = [];
  editor.getBoundingClientRect = () => ({ left: 0, height: 40, width: 80,
    top: find('.hv-asks').querySelectorAll('input').indexOf(editor) * 180 });
  editor.scrollIntoView = opts => scrolls.push(opts.block);
  document.elementFromPoint = () => editor;
  const other = key => ({ key, asks: [{ id: 'q', kind: 'question', title: key, free: true }] });
  const [first] = model.sessions;
  for (const sessions of [[first, other('b')], [other('b'), first], [first, other('b')],
    [other('c'), other('b'), first], [first]]) {
    view.update({ ...model, sessions: structuredClone(sessions) });
    const inputs = find('.hv-asks').querySelectorAll('input');
    assert.equal(inputs[sessions.indexOf(first)], editor);
    assert.equal(inputs.length, sessions.length);
    assert.equal(document.activeElement, editor);
    assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['保留草稿与选区', 2, 4]);
  }
  assert.deepEqual(scrolls, Array(4).fill('nearest'));
  document.elementFromPoint = () => null;
  view.update({ ...model, sessions: [other('c'), first] });
  assert.equal(scrolls.length, 4);
});

test('content and action changes refresh waiting cards, replay hides them and live restores them', t => {
  const { find, model, view } = home(t);
  const [asking, held] = model.sessions;
  const [ask] = asking.asks;
  const question = model.rooms[1].question;
  for (const change of [
    () => { ask.text = 'detail'; }, () => { ask.options[0].label = 'Later'; }, () => { ask.id = 'next'; },
    () => { asking.key = 'new'; }, () => { model.rooms[0].title = 'Renamed'; },
  ]) {
    const old = find('.rm-input');
    change();
    view.update(model);
    assert.notEqual(find('.rm-input'), old);
  }
  const input = find('.rm-input');
  for (const change of [() => { held.waiting = false; }, () => { question.rev++; }, () => { question.options.push('No'); }]) {
    const old = find('.hv-question');
    change();
    view.update(model);
    assert.notEqual(find('.hv-question'), old);
    assert.equal(find('.rm-input'), input);
  }
  assert.equal(find('.hv-question--wait'), null);
  find('.hv-tl__strip').listeners.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(find('.hv-waiting').hidden, true);
  find('.hv-tl__back').listeners.click();
  assert.equal(find('.hv-waiting').hidden, false);
  assert.equal(find('.rm-input'), input);
  ask.free = false;
  view.update(model);
  assert.equal(find('.rm-input'), null);
});

test('Enter and Space on the side button keep native activation, the card opens only on its own keys', t => {
  const { find, actions, tick } = home(t);
  const card = find('.hv-room-card');
  const side = find('.hv-room-card__side');
  for (const key of ['Enter', ' ']) {
    card.listeners.keydown({ key, target: side, preventDefault: () => assert.fail('cancelled side activation') });
    tick();
    assert.equal(find('.hv-room-card__side'), side);
    side.listeners.click({ stopPropagation() {} });
    card.listeners.keydown({ key, target: card, preventDefault() {} });
    assert.deepEqual(actions.splice(0), [['side', 'one'], ['room', 'one']]);
  }
});

test('the timeline positions the tooltip by the same fraction of the track and its own width', t => {
  installDOM(t);
  const line = createTimeline({});
  const tip = line.el.querySelector('.hv-tl__tip');
  for (const [head, fraction] of [[-1, '0'], [50, '0.5'], [100, '1']]) {
    line.update({ head, now: 100, span: 100 });
    assert.equal(tip.style['--tip-part'], fraction);
  }
  assert.match(css('hive'), /\.hv-tl__tip \{[^}]*left: calc\(100% \* var\(--tip-part\)\);[^}]*translateX\(calc\(-100% \* var\(--tip-part\)\)\)/);
});

test('touch input defaults follow the global font reset, including login and home questions', () => {
  const tokens = css('tokens');
  const reset = tokens.indexOf('input:not([type="checkbox"]):not([type="radio"]), select, textarea');
  assert.ok(reset >= 0);
  assert.match(tokens.slice(reset), /font: inherit;[\s\S]*@media \(pointer: coarse\) \{\s*input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), textarea \{ font-size: 16px;/);
});

test('keyboard resize reveals home and login fields but leaves room scrolling to the room view', () => {
  const calls = [];
  const doc = { documentElement: { style: { setProperty() {} } } };
  const vv = { height: 568, addEventListener(type, fn) { this[type] = fn; } };
  const win = {
    visualViewport: vv, innerHeight: 568, innerWidth: 320,
    addEventListener() {}, requestAnimationFrame(fn) { this.frame = fn; return 1; },
  };
  for (const host of ['.hv-waiting', '.hw-login', '.rm-page']) {
    doc.activeElement = {
      tagName: 'INPUT', closest: list => list.split(', ').includes(host),
      scrollIntoView: ({ block }) => calls.push([host, block]),
    };
    vv.height = 568;
    const dispose = installViewportSync(win, doc);
    vv.height = 236;
    vv.resize();
    win.frame();
    dispose();
  }
  assert.deepEqual(calls, [['.hv-waiting', 'nearest'], ['.hw-login', 'nearest']]);
  assert.match(css('sheets'), /:root\.is-kb \.hw-login \{[^}]*--app-top[^}]*--kb-inset[^}]*--app-h/);
});

test('the agent header has a single metadata line and compact keyboard spacing', () => {
  const hive = css('hive');
  assert.doesNotMatch(hive, /\.hv-panel__meta \{[^}]*flex-wrap: wrap/);
  assert.match(hive, /\.hv-panel__meta > span \{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.match(hive, /\.app-shell\.is-kb \.hv-panel \{[^}]*--panel-space: 2px;[^}]*var\(--app-h, 100dvh\)/);
  assert.match(hive, /\.hv-panel__composer \{[^}]*flex: 0 0 auto;[^}]*var\(--panel-space\)/);
});

test('all three desktop columns scroll independently, including the live list below the map', () => {
  assert.match(css('hive'), /@media \(min-width: 960px\)[\s\S]*?\.hv-col \{[^}]*min-height: 0;[^}]*overflow-y: auto;/);
});

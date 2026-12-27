// Visual-redo contracts: the living parts that are easy to regress while styling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const src = path => readFileSync(new URL(`../web/${path}`, import.meta.url), 'utf8');

test('home map includes the person hexagon in its first device list and uses brand avatars', () => {
  const map = src('ui/hive-map.js');
  assert.match(map, /youCell = cells\.find\(\(cell\) => cell\.isYou\)/);
  assert.match(map, /ids\.unshift\(youCell\.id\)/);
  assert.match(map, /avatarFor\(agentId, !!cell\.isYou/);
  assert.doesNotMatch(map, /\.slice\(0, 1\)/);
});

test('room header is one floating layer with a member-icon capsule; old secondary tools are gone', () => {
  const page = src('ui/room-page.js');
  assert.match(page, /rm-head-members/);
  assert.doesNotMatch(page, /rm-head-style|rm-head-board|rm-head-to/);
  assert.match(page, /bindDial\(members/);
  const css = src('styles/room.css');
  assert.doesNotMatch(css, /\.rm-header \.rm-head-main \{ display: none; \}/);
  assert.match(css, /\.rm-header \{ position: relative; z-index: 3;.+\}/);
});

test('talk bubbles keep lead/rest typography, brand glyphs and the inline @ chip', () => {
  const talk = src('ui/room-talk.js');
  for (const needle of ['rm-lead', 'rm-rest', 'rm-to-chip', 'avatarFor(']) assert.ok(talk.includes(needle), needle);
  assert.match(src('styles/room.css'), /\.rm-lead \.md[^{]*\{[^}]*font-size: 16px;[^}]*font-weight: 600;/);
  assert.match(src('styles/room.css'), /\.rm-rest \.md[^{]*\{[^}]*font-size: 14px;/);
});

test('timeline is a quiet equal-dot row (not a histogram) and composer builds its input capsule', () => {
  const timeline = src('ui/hive-timeline.js');
  assert.match(timeline, /count === 0 \? 3 : 4/);
  assert.doesNotMatch(timeline, /const tall =/);
  assert.match(src('ui/room-page.js'), /composerHost\.append\(composer\);\n  buildComposer\(\);/);
});

test('the floating app bar has menu/title/plus instead of stacking status, language and theme controls', () => {
  const main = src('main.js');
  assert.match(main, /app-menu-btn/);
  assert.match(main, /app-plus-btn/);
  assert.doesNotMatch(main, /langBtn|themeBtn|backBtn/);
  assert.match(main, /openMenu\(\)/);
});


test('P1 colour safety: --on-surface follows the theme ink and .rm-plain explicitly uses ink', () => {
  assert.match(src('styles/tokens.css'), /--on-surface: var\(--ink\);/);
  assert.match(src('styles/room.css'), /\.rm-plain \{[^}]*color: var\(--ink\);/);
  assert.doesNotMatch(src('styles/tokens.css'), /--on-surface: #ffffff/);
});

test('composer textarea is vertically centred with 22px line height and never shows native resize arrows', () => {
  const css = src('styles/room.css');
  for (const re of [/\bline-height: 22px;/, /\bpadding: 10px 0;/, /\bmin-height: 42px;/, /\balign-self: center;/, /\bresize: none;/, /\boverflow-y: hidden;/]) assert.match(css, re);
  assert.match(src('ui/room-page.js'), /next >= 160 \? 'auto' : 'hidden'/);
});

test('the read-more toggle uses an inline chevron svg (no U+2304 tofu)', () => {
  const talk = src('ui/room-talk.js');
  assert.match(talk, /toggle\.append\(icon\('chevron', 14\)\)/);
  assert.equal(talk.includes('\u2304'), false);
});

test('the viewport shrinks for the soft keyboard and the composer follows --app-h / --kb-inset', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /interactive-widget=resizes-content/);
  const room = src('styles/room.css');
  assert.match(room, /\.rm-page \{[^}]*position: fixed; top: var\(--app-top, 0px\); left: 0; right: 0;/);
  assert.match(room, /\.rm-page \{[^}]*height: var\(--app-h, 100dvh\)/);
  assert.match(room, /\.app-shell\.is-kb \.rm-composer-host \{[^}]*padding-bottom: 6px/);
  assert.match(room, /@media \(pointer: coarse\) \{ \.rm-composer-input \{ font-size: 16px; \} \}/);
  const hive = src('styles/hive.css');
  assert.match(hive, /\.hv-panel \{[^}]*bottom: calc\(8px \+ var\(--kb-inset, 0px\) \+ var\(--safe-bottom\)\)/);
  assert.match(hive, /\.app-shell\.is-kb \.hv-panel \{[^}]*--kb-inset/);
  assert.match(hive, /\.hv-panel \{[^}]*display: flex; flex-direction: column; overflow: hidden;/);
  assert.match(hive, /\.hv-panel__bodywrap \{[^}]*min-height: 0; overflow-y: auto;/);
  assert.match(hive, /@media \(pointer: coarse\) \{ \.hv-panel \.hv-panel__composer input\.hv-panel__input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\) \{ font-size: 16px; \} \}/);
  assert.match(src('styles/shell.css'), /\.hw-toast \{[^}]*var\(--kb-inset, 0px\)/);
  assert.match(src('styles/shell.css'), /\.hw-modal--sheet \{[^}]*margin-bottom: var\(--kb-inset, 0px\)/);
  assert.match(src('styles/sheets.css'), /calc\(var\(--app-h, 100dvh\) - 16px\)/);
  assert.match(src('styles/sheets.css'), /\.hw-new-modal, \.hw-seat-modal[^{]*\{[^}]*top: var\(--app-top, 0px\);[^}]*bottom: var\(--kb-inset, 0px\);/);
  assert.match(src('main.js'), /installViewportSync\(\)/);
  assert.match(src('ui/room-talk.js'), /atBottom\(slack = 0\)/);
  assert.match(src('ui/room-page.js'), /new ResizeObserver\(/);
  assert.match(src('ui/room-page.js'), /visualViewport\?\.addEventListener\('resize', pinTalkOnKeyboard\)/);
});

test('viewport sync writes --app-h/--app-top/--kb-inset and only flags is-kb for a real keyboard', async () => {
  const { installViewportSync } = await import('../web/lib/viewport.js');
  const props = new Map();
  const toggles = new Map();
  const listeners = {};
  let scrolls = 0;
  let raf = null;
  const flush = () => { const fn = raf; raf = null; fn(); };
  const vv = { height: 700, offsetTop: 0, scale: 1, addEventListener: (type, fn) => { listeners[type] = fn; } };
  const shell = { dataset: { route: 'room' }, classList: { toggle: (name, on) => toggles.set(name, on) } };
  const doc = {
    documentElement: { style: { setProperty: (key, value) => props.set(key, value) } },
    querySelector: () => shell,
    addEventListener: (type, fn) => { listeners['doc:' + type] = fn; },
  };
  const win = {
    innerHeight: 700, innerWidth: 390, scrollY: 0, visualViewport: vv,
    addEventListener: (type, fn) => { listeners['win:' + type] = fn; },
    requestAnimationFrame: (fn) => { raf = fn; return 1; },
    scrollTo: () => { scrolls++; },
  };
  installViewportSync(win, doc);
  assert.equal(props.get('--app-h'), '700px');
  assert.equal(props.get('--app-top'), '0px');
  assert.equal(props.get('--kb-inset'), '0px');
  assert.equal(toggles.get('is-kb'), false);

  // iOS Safari: visualViewport shrinks and is pushed down by offsetTop
  vv.height = 400; vv.offsetTop = 60;
  listeners.resize();
  flush();
  assert.equal(props.get('--app-h'), '400px');
  assert.equal(props.get('--app-top'), '60px');
  assert.equal(props.get('--kb-inset'), '240px');
  assert.equal(toggles.get('is-kb'), true);
  assert.equal(scrolls, 0);

  // Android resizes-content: innerHeight shrinks with vv, so kb-inset stays 0 (no double offset)
  win.innerHeight = 400; vv.height = 400; vv.offsetTop = 0;
  listeners.resize();
  flush();
  assert.equal(props.get('--kb-inset'), '0px');
  assert.equal(toggles.get('is-kb'), false);

  // A focused editable still flags the keyboard when kb-inset is 0
  listeners['doc:focusin']({ target: { tagName: 'TEXTAREA' } });
  flush();
  assert.equal(toggles.get('is-kb'), true);
  listeners['doc:focusout']();
  flush();
  assert.equal(toggles.get('is-kb'), false);

  // Pinch zoom is not a keyboard
  vv.scale = 2; vv.height = 300;
  listeners.resize();
  flush();
  assert.equal(props.get('--app-h'), '400px');
});

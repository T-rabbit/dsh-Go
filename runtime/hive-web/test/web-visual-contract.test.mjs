// Visual-redo contracts: the living parts that are easy to regress while styling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { installDOM } from './web-dom.mjs';

const src = path => readFileSync(new URL(`../web/${path}`, import.meta.url), 'utf8');

// Match declarations on the intended selector, including comma-separated groups.
const roomRules = [...src('styles/room.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
function roomStyle(selector) {
  return roomRules.filter(([, list]) => list.split(',').some(s => s.trim() === selector))
    .map(([, , declarations]) => declarations).join(' ');
}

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

test('talk bubbles keep lead/rest typography, brand glyphs, multi-@ chips, 3-line clamp, and bubble timestamps', () => {
  const talk = src('ui/room-talk.js');
  for (const needle of ['rm-lead', 'rm-rest', 'rm-to-chips', 'rm-to-chip', 'rm-bubble-foot', 'rm-bubble-time', 'rm-day-sep', 'avatarFor(']) {
    assert.ok(talk.includes(needle), needle);
  }
  const css = src('styles/room.css');
  assert.match(css, /\.rm-lead \.md[^{]*\{[^}]*font-size: 14px;[^}]*font-weight: 600;/);
  assert.match(css, /\.rm-mine-block, \.rm-theirs-body \{[^}]*font-size: 13px;/);
  assert.match(css, /\.rm-mine-block \.md, \.rm-theirs-body \.md \{[^}]*font-size: 13px;[^}]*line-height: 1\.5;/);
  assert.match(css, /\.rm-asked \.rm-asked-text \{[^}]*font-size: 13px;[^}]*line-height: 1\.5;/);
  assert.match(css, /\.rm-rest \.md[^{]*\{[^}]*font-size: 12px;[^}]*line-height: 1\.5;/);
  assert.match(css, /\.md-code \{[^}]*font-size: 12px;/);
  assert.match(roomStyle('.rm-rest.is-clamped'), /-webkit-line-clamp: 3;.*line-clamp: 3;.*overflow: hidden;/);
  assert.match(roomStyle('.rm-expand-toggle.is-open svg'), /rotate\(180deg\)/);
  assert.match(roomStyle('.rm-bubble-foot'), /display: flex;.*justify-content: flex-end;.*min-width: 0;/);
  assert.match(roomStyle('.rm-bubble-time'), /flex: 0 0 auto;.*white-space: nowrap;.*font-size: 11px;/);
  assert.match(roomStyle('.rm-to-chips'), /display: flex;.*flex-wrap: wrap;/);
  assert.match(roomStyle('.rm-composer-host'), /position: relative;/);
  assert.match(roomStyle('.rm-mention-pop'), /position: absolute;.*bottom: calc\(100% \+ 4px\);.*max-height: min\(220px, calc\(var\(--app-h, 100dvh\) \* 0\.35\)\);.*overflow-y: auto;.*overscroll-behavior: contain;/);
  // Touch 16px input red line remains intact across all stylesheets.
  assert.match(css, /@media \(pointer: coarse\) \{ \.rm-composer-input \{ font-size: 16px; \} \}/);
  assert.match(css, /@media \(pointer: coarse\) \{ \.rm-page input\.rm-input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\) \{ font-size: 16px; \} \}/);
  assert.match(src('styles/hive.css'), /@media \(pointer: coarse\) \{ \.hv-panel \.hv-panel__composer input\.hv-panel__input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\) \{ font-size: 16px; \} \}/);
  assert.match(src('styles/sheets.css'), /@media \(pointer: coarse\)[\s\S]*font-size: 16px;/);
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

test('composer grows to its text and scrolls at the visual viewport cap, including on keyboard resize', () => {
  const css = roomStyle('.rm-composer-input');
  for (const re of [/\bline-height: 22px;/, /\bpadding: 10px 0;/, /\bmin-height: 42px;/, /\balign-self: center;/, /\bresize: none;/, /\boverflow-y: auto;/]) assert.match(css, re);
  assert.match(css, /max-height: clamp\(42px, [^;]*var\(--app-h, 100dvh\)[^;]*, 160px\)/);
  const page = src('ui/room-page.js');
  assert.match(page, /setProperty\('height', 'auto'\);\s*input\.style\.setProperty\('height', input\.scrollHeight/);
  assert.doesNotMatch(page, /setProperty\('overflow-y',/);
});

test('the read-more toggle uses an inline chevron svg (no U+2304 tofu)', () => {
  const talk = src('ui/room-talk.js');
  assert.match(talk, /toggle\.append\(icon\('chevron', 14\)\)/);
  assert.equal(talk.includes('\u2304'), false);
});

test('short form dialogs reserve a fixed gap below the full-size close button even before keyboard detection', () => {
  const css = src('styles/shell.css');
  assert.match(src('styles/tokens.css'), /--touch: 44px;/);
  assert.match(css, /\.hw-form-head \.hw-modal-close \{[^}]*width: var\(--touch\); height: var\(--touch\);/);
  assert.match(css, /\.hw-form-modal\[open\] \{[^}]*--form-gap: 16px;/);
  assert.match(css, /:root\.is-kb \.hw-form-head \{ padding-block: 0 var\(--form-gap\);/);
  assert.match(css, /@media \(max-height: 240px\) \{[^@]*\.hw-form-head \{ padding-block: 0 var\(--form-gap\);/);
  const prompt = src('styles/sheets.css').match(/textarea\.hw-new-prompt \{([^}]+)\}/)[1];
  assert.match(prompt, /--prompt-limit: max\(var\(--touch\), var\(--modal-max-height\) - var\(--touch\) - var\(--form-gap\) - 12px\)/);
  assert.match(prompt, /max-height: var\(--prompt-limit\)/);
  assert.match(prompt, /scroll-margin-block: 4px 8px/);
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

test('keyboard survives direct and two-stage rotation without treating normal resizing as typing', async () => {
  const { installViewportSync } = await import('../web/lib/viewport.js');
  for (const mode of ['direct', 'transient', 'visual', 'desktop', 'unfocused']) {
    const vv = { height: 844, addEventListener(type, fn) { this[type] = fn; } };
    const win = { innerWidth: 390, innerHeight: 844, visualViewport: vv, addEventListener() {},
      matchMedia: () => ({ matches: mode !== 'desktop' }), requestAnimationFrame(fn) { this.frame = fn; return 1; } };
    const props = {}, toggles = [], reveals = [];
    const field = { tagName: 'INPUT', closest: s => s.includes('.hw-login'), scrollIntoView: () => reveals.push(vv.height) };
    const classList = { toggle: (_, active) => toggles.push(active) };
    const doc = { activeElement: mode === 'unfocused' ? null : field, querySelector: () => ({ classList }),
      documentElement: { classList, style: { setProperty: (k, v) => { props[k] = v; } } } };
    const dispose = installViewportSync(win, doc);
    const resize = (w, h, expected, inner = h) => {
      win.innerWidth = w; win.innerHeight = inner;
      vv.height = h; vv.offsetTop = h === inner ? 0 : 18;
      vv.resize(); win.frame();
      assert.deepEqual(toggles.slice(-2), [expected, expected], mode + ' ' + w + 'x' + h);
      assert.equal(props['--app-h'], h + 'px');
      assert.equal(props['--kb-inset'], inner - h - vv.offsetTop + 'px');
    };
    if (mode !== 'direct') {
      resize(844, 390, false);
      resize(390, 844, false);
    }
    const kb = !['desktop', 'unfocused'].includes(mode);
    const show = (w, h, full) => resize(w, h, kb, mode === 'visual' ? full : h);
    show(390, 494, 844);
    if (mode === 'transient') resize(844, 390, false);
    show(844, 180, 390);
    show(844, 152, 390);
    if (mode === 'transient') resize(390, 844, false);
    show(390, 466, 844);
    resize(390, 844, false);
    assert.deepEqual(reveals, kb ? [494, 180, 152, 466] : []);
    dispose();
  }
});

test('a touch-generated mouse press keeps the room editor focused without cancelling gestures or controls', () => {
  const page = src('ui/room-page.js');
  assert.doesNotMatch(src('ui/room-talk.js'), /scroller\.tabIndex\s*=/);
  assert.match(page, /page\.addEventListener\('mousedown', keepEditorFocus\)/);
  assert.match(page, /page\.removeEventListener\('mousedown', keepEditorFocus\)/);
  assert.doesNotMatch(page, /addEventListener\('(touchstart|touchmove|blur)',/);
  const guard = page.slice(page.indexOf('function keepEditorFocus'), page.indexOf("page.addEventListener('mousedown'"));
  assert.match(guard, /page\.contains\(active\).*active\.matches\('input, textarea, \[contenteditable\]'/);
  assert.match(guard, /event\.target\.closest\('button, a, input, textarea, select, summary, label, \[role="button"\], \[contenteditable\]'\)\) return;/);
  assert.match(guard, /firesTouchEvents[\s\S]+pointer: coarse[\s\S]+event\.preventDefault\(\)/);
  assert.doesNotMatch(guard, /\.focus\(|stopPropagation|\.rm-talk/);
});

test('quotes, completion metadata, author names and files cannot widen the transcript', () => {
  for (const selector of ['.rm-talk-host', '.rm-talk-wrap', '.rm-talk', '.rm-talk-inner', '.rm-entry', '.rm-text-body',
    '.rm-text-body > *', '.rm-quote', '.rm-finish-line', '.rm-finish-title', '.rm-file-chip', '.rm-file-name',
    '.rm-made-chip', '.rm-who', '.rm-who-sp']) assert.match(roomStyle(selector), /min-width: 0;/, selector);
  for (const selector of ['.md', '.md p', '.rm-plain', '.rm-finish-result', '.rm-note-text']) {
    assert.match(roomStyle(selector), /overflow-wrap: anywhere;/, selector);
  }
  for (const selector of ['.rm-made', '.rm-files']) assert.match(roomStyle(selector), /flex-wrap: wrap;/, selector);
  for (const selector of ['.rm-time', '.rm-finish-count']) {
    assert.match(roomStyle(selector), /flex: 0 0 auto;/, selector);
    assert.match(roomStyle(selector), /white-space: nowrap;/, selector);
  }
  assert.match(roomStyle('.rm-text-body > *'), /max-width: 100%;/);
  assert.match(roomStyle('.md-code'), /max-width: 100%;.*overflow-x: auto;/);
  assert.match(roomStyle('.rm-dock-title'), /max-width: \d+%;.*text-overflow: ellipsis;/);
  assert.match(roomStyle('.rm-bubble-mode .rm-theirs-body.rm-bubble'), /border-radius: 18px;.*max-width: 92%;/);
  for (const mode of ['.rm-bubble-mode', '.rm-page-mode']) assert.match(roomStyle(mode + ' .rm-mine-block'), /max-width: 86%;/);
});

test('stop sits in the front row, with a smaller circle and a full 44px touch target', () => {
  const css = src('styles/room.css');
  assert.ok(css.includes('container: cards / size;'));
  const compact = css.slice(css.indexOf('@container cards (height < 66px)'));
  for (const part of ['padding-bottom: 6px;', '100cqh - 40px', 'padding-block: 4px;']) assert.ok(compact.includes(part));
  assert.match(roomStyle('.rm-dock'), /align-items: flex-end;/);
  assert.match(roomStyle('.rm-dock-front'), /grid-row: 2;/);
  const stop = roomStyle('.rm-stop');
  assert.match(stop, /grid-area: 2 \/ 2; align-self: center; position: relative;/);
  assert.match(stop, /width: 32px; height: 32px; min-width: 0; min-height: 0;/);
  assert.match(roomStyle('.rm-stop::before'), /content: ''; position: absolute; inset: -6px;/);
  assert.match(src('ui/room-dock.js'), /icon\('stop', 12\)/);
});

test('a delayed scroll event from the last pin preserves bottom tracking, but reading history cancels it', async t => {
  const { createRoomTalk } = await import('../web/ui/room-talk.js');
  installDOM(t);
  const talk = createRoomTalk({}, 'r');
  const [list] = talk.el.children;
  let top = 0;
  list.scrollHeight = 1000;
  list.clientHeight = 400;
  Object.defineProperty(list, 'scrollTop', {
    get: () => top,
    set: value => { top = Math.min(value, list.scrollHeight - list.clientHeight); },
  });
  talk.scrollToBottom();
  list.clientHeight = 250;
  list.dispatchEvent(new Event('scroll'));
  assert.equal(talk.wasAtBottom(), true);
  talk.scrollToBottom();
  assert.equal(list.scrollTop, 750);
  list.scrollTop -= 120;
  list.dispatchEvent(new Event('scroll'));
  assert.equal(talk.wasAtBottom(), false);
  talk.destroy();
});

test('stop clears on pause, completion, busy-to-idle without a task, and room removal', async t => {
  const { createRoomDock } = await import('../web/ui/room-dock.js');
  installDOM(t);
  const dock = createRoomDock({}, 'r');
  const stop = dock.el.children.find(node => node.className === 'rm-stop');
  const update = (busy, state, paused = false) => {
    const room = { id: 'r', seats: [{ id: 's' }], cells: { s: 'agent' }, tasks: state ? [{ id: 't', state }] : [], paused, updatedAt: 1 };
    dock.update({ rooms: [room], cells: [{ id: 'agent', room: 'r', busy }], now: 1 });
    return stop.hidden;
  };
  assert.equal(update(true), false);
  assert.equal(update(false), true);
  assert.equal(update(false, 'doing'), false);
  assert.equal(update(true, 'doing', true), true);
  assert.equal(update(true, 'doing'), false);
  assert.equal(update(false, 'done'), true);
  assert.equal(update(true), false);
  dock.update({ rooms: [] });
  assert.equal(stop.hidden, true);
});

test('header limits only the avatar preview and the dial can reach members beyond it', () => {
  const page = src('ui/room-page.js');
  assert.match(page, /seats\.length > 5 \? 4 : seats\.length/);
  assert.match(page, /seats\.slice\(0, visible\)/);
  assert.match(page, /'rm-head-extra', '\+' \+ \(seats\.length - visible\)/);
  assert.match(page, /members\.addEventListener\('click'.*ctx\.openSide\(roomId\)/);
  assert.match(page, /bindDial\(members, ctx, \(\) => seats,/);
  assert.match(page, /if \(sig === headerSig\) return;/);
  assert.match(roomStyle('.rm-head-members'), /touch-action: none;/);
  assert.match(src('ui/hive-dial.js'), /count > 5 \|\| radius/);
  assert.match(src('styles/sheets.css'), /\.hw-dial--grid \{[^}]*max-height:[^}]*overflow-y: auto;/);
});

test('short rooms scroll cards and attachments independently and keep the inline answer visible', () => {
  for (const selector of ['.rm-cards', '.rm-asks-host', '.rm-waits-host', '.rm-dock-host', '.rm-composer-files']) {
    assert.match(roomStyle(selector), /max-height: [^;]+; overflow-y: auto;/, selector);
  }
  assert.match(src('ui/room-page.js'), /col\.append\(talkHost, cards, composerHost\)/);
  assert.match(src('styles/room.css'), /@container room \(max-height: 220px\) and \(min-width: 500px\)/);
  assert.match(src('styles/room.css'), /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rm-page,[^{]*\{[^}]*transition-duration: 0s !important;/);
  assert.match(src('styles/room.css'), /@media \(pointer: coarse\) \{ \.rm-page input\.rm-input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\) \{ font-size: 16px;/);
  assert.match(src('ui/room-page.js'), /observe\(cards\)/);
  assert.match(src('ui/room-page.js'), /cards\.contains\(field\).*field\.scrollIntoView\(\{ block: 'center' \}\)/);
});

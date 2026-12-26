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

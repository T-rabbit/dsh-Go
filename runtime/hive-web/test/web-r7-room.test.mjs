// R7 frontend tests: multi-mention picker & chips, 3-line muted clamp, and bubble timestamps.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installDOM } from './web-dom.mjs';
import { t } from '../web/lib/state/l10n.js';
import { plainOf } from '../web/ui/markdown.js';
import {
  mountRoom,
  findMentionTrigger,
  filterMentionSeats,
  mentionedSeatIds,
} from '../web/ui/room-page.js';
import {
  createRoomTalk,
  roomEntries,
  formatBubbleTime,
  formatDayLabel,
} from '../web/ui/room-talk.js';

function makeCtx(lang = 'zh', extra = {}) {
  return {
    lang,
    style: 'bubbles',
    t: (key, params) => t(lang, key, params),
    tr: (zh, en) => (lang === 'en' ? en : zh),
    ...extra,
  };
}

function makeRoomModel() {
  const seats = [
    { id: 's-qi', name: '总指挥-小七', agent: 'antigravity', key: 'agy/qi' },
    { id: 's-ning', name: '前端架构-宁宁', agent: 'dsh', key: 'dsh/ning' },
    { id: 's-jiu', name: '测试验证-小玖', agent: 'codex', key: 'codex/jiu' },
  ];
  const room = {
    id: 'r1',
    title: '研发群',
    seats,
    cells: { 's-qi': 'cell-qi', 's-ning': 'cell-ning', 's-jiu': 'cell-jiu' },
    tasks: [],
    records: [],
  };
  return {
    rooms: [room],
    cells: [
      { id: 'cell-qi', room: 'r1', name: '总指挥-小七' },
      { id: 'cell-ning', room: 'r1', name: '前端架构-宁宁' },
      { id: 'cell-jiu', room: 'r1', name: '测试验证-小玖' },
    ],
    events: [],
  };
}

function keyEvent(key, extra = {}) {
  let prevented = false;
  return {
    key,
    isComposing: false,
    shiftKey: false,
    preventDefault() { prevented = true; },
    get defaultPrevented() { return prevented; },
    ...extra,
  };
}

test('mention helpers detect trigger, match full name / tail alias / id / agent, and detect picked seats', () => {
  const seats = makeRoomModel().rooms[0].seats;
  assert.deepEqual(findMentionTrigger('@', 1), { query: '', start: 0, end: 1 });
  assert.deepEqual(findMentionTrigger('hello @宁', 8), { query: '宁', start: 6, end: 8 });
  assert.deepEqual(findMentionTrigger('@总指挥-小七 @小玖', 11), { query: '小玖', start: 8, end: 11 });
  assert.equal(findMentionTrigger('foo@bar', 7), null);
  assert.equal(findMentionTrigger('@小七 后续', 6), null);

  assert.deepEqual(filterMentionSeats(seats, '宁宁').map(s => s.id), ['s-ning']);
  assert.deepEqual(filterMentionSeats(seats, 'CODEX').map(s => s.id), ['s-jiu']);
  assert.deepEqual(filterMentionSeats(seats, 's-qi').map(s => s.id), ['s-qi']);
  assert.equal(filterMentionSeats(seats, '').length, 3);

  const picked = mentionedSeatIds('@总指挥-小七 @小玖 请看', seats);
  assert.equal(picked.has('s-qi'), true);
  assert.equal(picked.has('s-jiu'), true);
  assert.equal(picked.has('s-ning'), false);
});

test('mention popover supports continuous multi-@ insertion, Enter without sending, mousedown focus guard, and @ button', async t => {
  installDOM(t);
  const root = document.createElement('main');
  const model = makeRoomModel();
  const calls = [];
  let sidePick = null;
  const ctx = makeCtx('zh', {
    model,
    openSide(roomId, onRecipient) { sidePick = onRecipient; },
    call(op, params) {
      calls.push({ op, params });
      return Promise.resolve({});
    },
  });
  const view = mountRoom(root, ctx, 'r1');
  const input = root.querySelector('.rm-composer-input');
  const pop = root.querySelector('.rm-mention-pop');
  const atBtn = root.querySelector('.rm-at');

  // @ button is always visible and mousedown prevents focus loss.
  assert.equal(atBtn.hidden, false);
  input.focus();
  const atDown = keyEvent('', {});
  atBtn.listeners.mousedown(atDown);
  assert.equal(atDown.defaultPrevented, true);

  // Clicking @ button inserts '@' and opens the popover with all 3 seats.
  atBtn.click();
  assert.equal(input.value, '@');
  assert.equal(pop.hidden, false);
  assert.equal(pop.querySelectorAll('.rm-mention-item').length, 3);

  // mousedown on popover and item both prevent default so soft keyboard stays up.
  const popDown = keyEvent('', {});
  pop.listeners.mousedown(popDown);
  assert.equal(popDown.defaultPrevented, true);
  const firstItem = pop.querySelectorAll('.rm-mention-item')[0];
  const itemDown = keyEvent('', {});
  firstItem.listeners.mousedown(itemDown);
  assert.equal(itemDown.defaultPrevented, true);

  // ArrowDown moves selection to 宁宁, Enter inserts @前端架构-宁宁 and does NOT send.
  const downEv = keyEvent('ArrowDown');
  input.listeners.keydown(downEv);
  assert.equal(downEv.defaultPrevented, true);
  assert.equal(pop.querySelector('.is-active').dataset.seatId, 's-ning');

  const enterPick = keyEvent('Enter');
  input.listeners.keydown(enterPick);
  assert.equal(enterPick.defaultPrevented, true);
  assert.equal(calls.length, 0);
  assert.equal(input.value, '@前端架构-宁宁 ');
  assert.equal(input.selectionStart, input.value.length);
  assert.equal(pop.hidden, true);
  assert.equal(document.activeElement, input);

  // Typing a second @query filters to 小玖 and marks already-mentioned 宁宁 when unfiltered.
  input.value = '@前端架构-宁宁 @';
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new Event('input'));
  assert.equal(pop.hidden, false);
  const ningRow = pop.querySelectorAll('.rm-mention-item').find(el => el.dataset.seatId === 's-ning');
  assert.ok(ningRow.querySelector('.rm-mention-picked'));

  // IME composing must not trigger or steal Enter.
  const imeEv = keyEvent('Enter', { isComposing: true });
  input.listeners.keydown(imeEv);
  assert.equal(imeEv.defaultPrevented, false);
  assert.equal(calls.length, 0);

  // Narrow by tail alias and click to insert second mention.
  input.value = '@前端架构-宁宁 @小玖';
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new Event('input'));
  const filtered = pop.querySelectorAll('.rm-mention-item');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].dataset.seatId, 's-jiu');
  filtered[0].click();
  assert.equal(input.value, '@前端架构-宁宁 @测试验证-小玖 ');
  assert.equal(pop.hidden, true);

  // Header recipient picker appends mention instead of overwriting with single exclusive `to`.
  root.querySelector('.rm-head-main').click();
  assert.equal(typeof sidePick, 'function');
  sidePick('s-qi');
  assert.equal(input.value, '@前端架构-宁宁 @测试验证-小玖 @总指挥-小七 ');

  // Sending transmits full multi-@ text without single-target `to` override.
  input.value += '请同步进度';
  input.dispatchEvent(new Event('input'));
  const sendEv = keyEvent('Enter');
  input.listeners.keydown(sendEv);
  assert.equal(sendEv.defaultPrevented, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'room-say');
  assert.equal(calls[0].params.to, undefined);
  assert.equal(calls[0].params.text, '@前端架构-宁宁 @测试验证-小玖 @总指挥-小七 请同步进度');

  view.destroy();
});

test('my bubble renders all multi-@ targets inside .rm-to-chips', t => {
  installDOM(t);
  const model = makeRoomModel();
  const now = new Date(2026, 11, 28, 10, 30, 0).getTime();
  model.now = now;
  model.events = [
    {
      id: 'e1',
      room: 'r1',
      kind: 'say',
      from: 'you',
      to: ['cell-ning', 'cell-jiu'],
      all: false,
      text: '@前端架构-宁宁 @测试验证-小玖 一起评审',
      time: now,
    },
  ];
  const talk = createRoomTalk(makeCtx('zh'), 'r1');
  talk.update(model);
  const chipsWrap = talk.el.querySelector('.rm-to-chips');
  assert.ok(chipsWrap);
  const chips = chipsWrap.querySelectorAll('.rm-to-chip');
  assert.equal(chips.length, 2);
  assert.deepEqual(chips.map(c => c.querySelector('.rm-to-chip-name').textContent), ['@前端架构-宁宁', '@测试验证-小玖']);
  talk.destroy();
});

test('plainOf preserves multi-line breaks and muted continuation clamps to 3 lines with real overflow measurement & scroll preservation', t => {
  assert.equal(plainOf('- **第一行**\n- 第二行\n\n- 第三行\n- 第四行'), '第一行\n第二行\n第三行\n第四行');
  assert.equal(plainOf('说明\n```js\nconst a = 1;\n```\n结尾'), '说明\n结尾');

  installDOM(t);
  const model = makeRoomModel();
  const baseTime = new Date(2026, 11, 28, 9, 0, 0).getTime();
  model.now = baseTime + 60_000;
  model.events = [
    {
      id: 'm-short',
      room: 'r1',
      kind: 'say',
      from: 'cell-ning',
      all: true,
      text: '标题一\n短行一\n短行二',
      time: baseTime,
    },
    {
      id: 'm-long',
      room: 'r1',
      kind: 'say',
      from: 'cell-ning',
      all: true,
      text: '标题二\n第一行\n第二行\n第三行\n第四行',
      time: baseTime + 10_000,
    },
    {
      id: 'm-code',
      room: 'r1',
      kind: 'say',
      from: 'cell-jiu',
      all: true,
      text: '代码标题\n```js\nconsole.log(1)\n```',
      time: baseTime + 20_000,
    },
  ];
  const talk = createRoomTalk(makeCtx('zh'), 'r1');
  const [scroller] = talk.el.children;
  talk.update(model);

  const previews = talk.el.querySelectorAll('.rm-rest');
  assert.equal(previews.length, 3);
  for (const p of previews) assert.ok(p.className.includes('is-clamped'));

  // Simulate layout geometry: short fits in 3 lines, long overflows 3 lines, code has hidden code block.
  previews[0].clientHeight = 36;
  previews[0].scrollHeight = 36;
  previews[1].clientHeight = 54;
  previews[1].scrollHeight = 72;
  previews[2].clientHeight = 18;
  previews[2].scrollHeight = 18;

  talk.syncExpandToggles();
  const toggles = talk.el.querySelectorAll('.rm-expand-toggle');
  assert.equal(toggles.length, 3);
  assert.equal(toggles[0].hidden, true);
  assert.equal(toggles[1].hidden, false);
  assert.match(toggles[1].textContent, /查看原文/);
  assert.equal(toggles[2].hidden, false);

  // Clicking expand preserves scrollTop and renders full markdown with "收起" + is-open.
  scroller.scrollTop = 180;
  toggles[1].click();
  assert.equal(scroller.scrollTop, 180);
  const longRow = talk.el.querySelectorAll('.rm-theirs')[1];
  assert.equal(longRow.querySelector('.is-clamped'), null);
  const openToggle = longRow.querySelector('.rm-expand-toggle');
  assert.ok(openToggle.className.includes('is-open'));
  assert.equal(openToggle.textContent, '收起');

  // Incremental live message update keeps expanded state for m-long.
  model.events.push({
    id: 'm-new',
    room: 'r1',
    kind: 'say',
    from: 'cell-qi',
    all: true,
    text: '新消息',
    time: baseTime + 30_000,
  });
  talk.update(model);
  const longRowAfter = talk.el.querySelectorAll('.rm-theirs')[1];
  assert.equal(longRowAfter.querySelector('.is-clamped'), null);
  assert.ok(longRowAfter.querySelector('.rm-expand-toggle').className.includes('is-open'));

  talk.destroy();
});

test('formatBubbleTime, formatDayLabel, day separators, answered timestamps, and bubble footers work across dates', t => {
  const now = new Date(2026, 11, 28, 14, 30, 0).getTime();
  const sameDay = new Date(2026, 11, 28, 8, 5, 9).getTime();
  const yesterday = new Date(2026, 11, 27, 23, 45, 0).getTime();
  const earlierYear = new Date(2025, 11, 31, 23, 59, 0).getTime();

  assert.equal(formatBubbleTime(sameDay, now), '08:05');
  assert.equal(formatBubbleTime(yesterday, now), '12-27 23:45');
  assert.equal(formatBubbleTime(earlierYear, now), '2025-12-31 23:59');
  assert.equal(formatBubbleTime(null, now), '');
  assert.equal(formatBubbleTime(0, now), '');
  assert.equal(formatBubbleTime(Number.NaN, now), '');

  const zhCtx = makeCtx('zh');
  const enCtx = makeCtx('en');
  assert.equal(formatDayLabel(zhCtx, sameDay, now), '今天');
  assert.equal(formatDayLabel(zhCtx, yesterday, now), '昨天');
  assert.equal(formatDayLabel(enCtx, sameDay, now), 'Today');
  assert.equal(formatDayLabel(enCtx, yesterday, now), 'Yesterday');
  assert.equal(formatDayLabel(zhCtx, earlierYear, now), '2025-12-31');

  installDOM(t);
  const model = makeRoomModel();
  model.now = now;
  model.rooms[0].tasks = [{ id: 't1', title: '完成任务', state: 'done', since: yesterday, time: sameDay }];
  model.rooms[0].records = [{ id: 'rec-ans', time: sameDay + 60_000, change: { answer: '收到答复' } }];
  model.events = [
    { id: 'e-prev', room: 'r1', kind: 'say', from: 'cell-qi', all: true, text: '昨晚同步', time: yesterday },
    { id: 'e-mine', room: 'r1', kind: 'say', from: 'you', all: true, text: '今早确认', time: sameDay },
    { id: 'e-need', room: 'r1', kind: 'need', from: 'cell-ning', text: '要继续吗？', time: sameDay + 30_000 },
    { id: 'e-done', room: 'r1', kind: 'done', from: 'cell-jiu', task: 't1', text: '完成任务', time: sameDay + 120_000 },
  ];

  const entries = roomEntries(model.rooms[0], model.events);
  const ansEntry = entries.find(e => e.type === 'answered');
  assert.equal(ansEntry?.time, sameDay + 60_000);

  const talk = createRoomTalk(zhCtx, 'r1');
  talk.update(model);

  // Day separator inserted when crossing from yesterday to today.
  const seps = talk.el.querySelectorAll('.rm-day-sep');
  assert.equal(seps.length, 1);
  assert.equal(seps[0].textContent, '今天');

  // Pause uses absolute time (HH:mm), not relative agoText.
  const pause = talk.el.querySelector('.rm-pause');
  assert.ok(pause);
  assert.equal(pause.textContent, '08:05');

  // Author header (.rm-who-about) no longer duplicates relative time.
  assert.equal(talk.el.querySelector('.rm-who-about'), null);

  // Every bubble (theirs, mine, asked, answered, finished) carries <time class="rm-bubble-time">.
  const times = talk.el.querySelectorAll('.rm-bubble-time');
  assert.equal(times.length, 5);
  assert.deepEqual(times.map(node => node.textContent), ['12-27 23:45', '08:05', '08:05', '08:06', '08:07']);
  for (const node of times) {
    assert.equal(node.tagName, 'time');
    assert.ok(node.datetime && node.datetime.includes('T'));
    assert.match(node.title, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  }

  talk.destroy();
});

test('syncExpandToggles detects 3-line overflow on WebKit where clamped scrollHeight equals clientHeight', t => {
  installDOM(t);
  const model = makeRoomModel();
  const baseTime = new Date(2026, 11, 28, 9, 0, 0).getTime();
  model.now = baseTime + 60_000;
  model.events = [
    {
      id: 'wk-2line',
      room: 'r1',
      kind: 'say',
      from: 'cell-ning',
      all: true,
      text: '两行标题\n行1\n行2',
      time: baseTime,
    },
    {
      id: 'wk-3line',
      room: 'r1',
      kind: 'say',
      from: 'cell-ning',
      all: true,
      text: '三行标题\n行1\n行2\n行3',
      time: baseTime + 10_000,
    },
    {
      id: 'wk-4line',
      room: 'r1',
      kind: 'say',
      from: 'cell-ning',
      all: true,
      text: '四行标题\n行1\n行2\n行3\n行4',
      time: baseTime + 20_000,
    },
    {
      id: 'wk-long',
      room: 'r1',
      kind: 'say',
      from: 'cell-jiu',
      all: true,
      text: '长文标题\n' + '很长的一段续文内容。'.repeat(40),
      time: baseTime + 30_000,
    },
  ];

  const talk = createRoomTalk(makeCtx('zh'), 'r1');
  const [scroller] = talk.el.children;
  talk.update(model);

  const previews = talk.el.querySelectorAll('.rm-rest');
  assert.equal(previews.length, 4);

  // Mock WebKit layout: when .is-clamped is active, scrollHeight === clientHeight (capped at 54px);
  // removing .is-clamped reveals the true natural height.
  const specs = [
    { clamped: 36, natural: 36 },
    { clamped: 54, natural: 54 },
    { clamped: 54, natural: 72 },
    { clamped: 54, natural: 288 },
  ];
  previews.forEach((preview, idx) => {
    const classes = new Set(preview.className.split(/\s+/).filter(Boolean));
    const syncClassName = () => { preview.className = [...classes].join(' '); };
    preview.classList = {
      contains: (cls) => classes.has(cls),
      add: (cls) => { classes.add(cls); syncClassName(); },
      remove: (cls) => { classes.delete(cls); syncClassName(); },
      toggle: (cls, force) => {
        const on = force === undefined ? !classes.has(cls) : Boolean(force);
        if (on) classes.add(cls); else classes.delete(cls);
        syncClassName();
      },
    };
    const heightNow = () => (classes.has('is-clamped') ? specs[idx].clamped : specs[idx].natural);
    Object.defineProperty(preview, 'clientHeight', { get: heightNow });
    Object.defineProperty(preview, 'scrollHeight', { get: heightNow });
    preview.getBoundingClientRect = () => ({ height: heightNow() });
  });

  // Simulate user scrolled away in history; probing must not lose scrollTop.
  scroller.scrollHeight = 1200;
  scroller.clientHeight = 400;
  scroller.scrollTop = 240;
  scroller.dispatchEvent(new Event('scroll'));

  talk.syncExpandToggles();
  const toggles = talk.el.querySelectorAll('.rm-expand-toggle');
  assert.equal(toggles.length, 4);
  assert.equal(toggles[0].hidden, true);
  assert.equal(toggles[1].hidden, true);
  assert.equal(toggles[2].hidden, false);
  assert.equal(toggles[3].hidden, false);
  assert.match(toggles[2].textContent, /查看原文/);
  assert.match(toggles[3].textContent, /查看原文/);
  // All previews synchronously restored .is-clamped after probing.
  for (const preview of previews) {
    assert.equal(preview.classList.contains('is-clamped'), true);
  }
  assert.equal(scroller.scrollTop, 240);

  talk.destroy();
});

// A room's talk: what was said and done, oldest at the top. Keeps to the last line while the
// person is there; read further up, it stays put and the key below counts what came since.
import { el, icon } from '../lib/dom.js';
import { markdown, headlineOf, plainOf } from './markdown.js';
import { avatarFor } from '../lib/brand.js';

const YOU = 'you';
const WHILE = 8 * 60_000;
const APART = 26;
const RAIL_GAP = 14;

const fromOf = (e) => e.from ?? e.by ?? '';
const toOf = (e) => (Array.isArray(e.to) ? e.to : []);
const allOf = (e) => e.all === true || (e.kind === 'say' && toOf(e).length === 0);
const askOf = (e) => e.ask === true;
const aboutOf = (e) => e.about ?? null;
const taskIdOf = (e) => (e.task && typeof e.task === 'object' ? e.task.id : e.task) ?? null;
const textOf = (e) => e.text ?? e.title ?? '';

const L = (ctx, key, params) => (typeof ctx?.t === 'function' ? ctx.t(key, params ?? {}) : key);
const TR = (ctx, zh, en) => (typeof ctx?.tr === 'function' ? ctx.tr(zh, en) : (ctx?.lang === 'en' ? en : zh));
const pad2 = (n) => String(n).padStart(2, '0');

function validDate(time) {
  if (time == null || time === '') return null;
  const num = Number(time);
  if (!Number.isFinite(num) || num <= 0) return null;
  const date = new Date(num);
  return Number.isNaN(date.getTime()) ? null : date;
}

function localDayKey(time) {
  const d = validDate(time);
  if (!d) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Absolute bubble timestamp: HH:mm today, MM-DD HH:mm this year, YYYY-MM-DD HH:mm across years. */
export function formatBubbleTime(time, now = Date.now()) {
  const d = validDate(time);
  if (!d) return '';
  const ref = validDate(now) ?? new Date();
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate()) {
    return hhmm;
  }
  if (d.getFullYear() === ref.getFullYear()) {
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm}`;
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm}`;
}

/** Day separator label: Today / Yesterday / MM-DD / YYYY-MM-DD. */
export function formatDayLabel(ctx, time, now = Date.now()) {
  const d = validDate(time);
  if (!d) return '';
  const ref = validDate(now) ?? new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, ref)) return TR(ctx, '今天', 'Today');
  const yesterday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - 1);
  if (sameDay(d, yesterday)) return TR(ctx, '昨天', 'Yesterday');
  if (d.getFullYear() === ref.getFullYear()) return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatFullTime(time) {
  const d = validDate(time);
  if (!d) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function bubbleTimeNode(time, now) {
  const label = formatBubbleTime(time, now);
  if (!label) return null;
  const d = validDate(time);
  const node = el('time', 'rm-bubble-time', label);
  node.setAttribute('datetime', d.toISOString());
  node.title = formatFullTime(time);
  return node;
}

/** "12 分钟前"-style words for a time, same steps as the phone. */
export function agoText(ctx, time, now) {
  const seconds = Math.floor((now - time) / 1000);
  if (seconds < 8) return L(ctx, 'hiveJustNow');
  if (seconds < 60) return L(ctx, 'hiveSecondsAgo', { count: seconds });
  if (seconds < 3600) return L(ctx, 'hiveMinutesAgo', { count: Math.floor(seconds / 60) });
  if (seconds < 86400) return L(ctx, 'hiveHoursAgo', { count: Math.floor(seconds / 3600) });
  return L(ctx, 'hiveDaysAgo', { count: Math.floor(seconds / 86400) });
}

export function spanText(ctx, ms) {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  if (minutes < 60) return L(ctx, 'roomSpanMinutes', { minutes });
  return L(ctx, 'roomSpanHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/**
 * The lines a room's talk is made of (the phone's roomEntries, 1:1):
 * {type:'pause'|'said'|'asked'|'answered'|'finished'|'note', id, ...}
 */
export function roomEntries(room, events) {
  const here = (events ?? []).filter((e) => e.room === room.id && e.kind !== 'step')
    .sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const done = new Set();
  for (const e of here) if (e.kind === 'done') done.add(`${fromOf(e)}|${taskIdOf(e)}`);
  const listed = here.filter((e) => !(e.kind === 'claim' && done.has(`${fromOf(e)}|${taskIdOf(e)}`)));

  const tasks = new Map();
  for (const task of room.tasks ?? []) tasks.set(task.id, task);
  if (!tasks.size) for (const t of Object.values(room.taskById ?? {})) tasks.set(t.id, t);

  const answers = [];
  for (const record of room.records ?? []) {
    const answer = record?.change?.answer;
    if (typeof answer === 'string' && answer.trim()) answers.push({ id: record.id, time: record.time, text: answer.trim() });
  }
  answers.sort((a, b) => a.time - b.time);

  const waiting = new Set();
  for (const task of tasks.values()) {
    if (task.state !== 'need') continue;
    for (let i = listed.length - 1; i >= 0; i--) {
      if (listed[i].kind === 'need' && taskIdOf(listed[i]) === task.id) { waiting.add(listed[i].id); break; }
    }
  }

  const entries = [];
  let before;
  const goOn = (id, time) => {
    if (before !== undefined && time - before >= WHILE) entries.push({ type: 'pause', id: `${id} when`, time });
    before = time;
  };
  let answerAt = 0;
  const answered = (until) => {
    while (answerAt < answers.length && answers[answerAt].time <= until) {
      const answer = answers[answerAt++];
      goOn(answer.id, answer.time);
      entries.push({ type: 'answered', id: `${answer.id} answer`, text: answer.text, time: answer.time });
    }
  };

  for (let i = 0; i < listed.length; i++) {
    const event = listed[i];
    if (waiting.has(event.id)) continue;
    answered(event.time);
    goOn(event.id, event.time);
    const last = entries[entries.length - 1];
    const same = last && (last.type === 'said' || last.type === 'asked') && last.event
      ? fromOf(last.event) === fromOf(event) && allOf(last.event) === allOf(event) && askOf(last.event) === askOf(event)
        && sameSet(toOf(last.event), toOf(event))
      : false;

    if (event.kind === 'say') {
      let quote = null;
      if (!askOf(event) && aboutOf(event) != null) {
        for (let k = i - 1; k >= 0; k--) {
          if (askOf(listed[k]) && aboutOf(listed[k]) === aboutOf(event)) { quote = listed[k]; break; }
        }
      }
      const told = quote == null && last && last.type === 'finished' && fromOf(last.event) === fromOf(event);
      if (told) last.told = true;
      const under = quote != null && last && last.type === 'said' && (last.event === quote || last.quote === quote);
      if (under) last.answered = true;
      const settles = told && allOf(event);
      entries.push({
        type: 'said', id: event.id, event, quote, under, settles,
        goesOn: settles || (quote == null && same), answered: false,
      });
    } else if (event.kind === 'need') {
      entries.push({ type: 'asked', id: event.id, event, goesOn: same });
    } else if (event.kind === 'done') {
      const task = tasks.get(taskIdOf(event)) ?? (event.task && typeof event.task === 'object' ? event.task : null);
      if (!task) {
        entries.push({ type: 'note', id: event.id, event });
      } else {
        const count = [...tasks.values()].filter((t) => t.state === 'done' && t.time <= event.time).length;
        entries.push({ type: 'finished', id: event.id, event, task, count, total: tasks.size, told: false });
      }
    } else {
      entries.push({ type: 'note', id: event.id, event });
    }
  }
  answered(Infinity);
  return entries;
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

function gapFor(entry, style) {
  const bubbles = style === 'bubbles';
  if (entry.type === 'said' && entry.settles) return bubbles ? 12 : 7;
  if ((entry.type === 'said' || entry.type === 'asked') && entry.goesOn) return bubbles ? 5 : 10;
  if (entry.type === 'said' && entry.under) return RAIL_GAP;
  if (entry.type === 'note') return 12;
  return bubbles ? 18 : APART;
}

function timeOf(entry) {
  if (entry.type === 'pause' || entry.type === 'answered') return entry.time ?? null;
  if (entry.type === 'said' || entry.type === 'asked' || entry.type === 'finished' || entry.type === 'note') return entry.event?.time ?? null;
  return null;
}

function timedAt(before, entry) {
  const time = timeOf(entry), above = before ? timeOf(before) : null;
  if (time == null || above == null) return true;
  return Math.floor(time / 60000) !== Math.floor(above / 60000);
}

/** The faces a cell signs with: its agent's first mark. */
function glyph(agent, name, isYou = false) {
  const node = el('span', 'rm-glyph');
  node.append(avatarFor(agent, isYou, 22));
  node.dataset.agent = agent || '';
  return node;
}

function seatOfCell(room, cellId) {
  for (const seat of room.seats ?? []) if (room.cells && room.cells[seat.id] === cellId) return seat;
  return null;
}

export function createRoomTalk(ctx, roomId, options = {}) {
  const wrap = el('div', 'rm-talk-wrap');
  const scroller = el('div', 'rm-talk');
  const inner = el('div', 'rm-talk-inner');
  scroller.append(inner);

  const fab = el('button', 'rm-talk-fab');
  fab.type = 'button';
  fab.append(icon('arrowDown', 16));
  const fabCount = el('span', 'rm-talk-fab-count', '');
  fab.append(fabCount);
  fab.hidden = true;

  wrap.append(scroller, fab);

  let model = null, room = null;
  let entries = [];
  let seen = 0;
  let unread = 0;
  let away = false;
  let pinnedTop = null;
  const expanded = new Set();
  let clampPairs = [];
  let syncFrame = 0;
  let lastScrollerWidth = 0;

  const onEnter = (cellId) => {
    if (options.onEnter) options.onEnter(cellId);
  };

  function nameCell(cellId) {
    if (cellId === YOU) return L(ctx, 'hiveYou');
    const seat = seatOfCell(room, cellId);
    if (seat) return seat.name || seat.label || seat.agent || seat.id;
    const cell = (model.cells ?? []).find((c) => c.id === cellId);
    return cell?.name || cell?.label || cellId;
  }

  function isNews(e) {
    return e.type === 'finished' || e.type === 'asked' || (e.type === 'said' && fromOf(e.event) !== YOU);
  }

  function whoLine(entry, timed) {
    const event = entry.event;
    const bubbles = ctx.style === 'bubbles';
    const quote = entry.quote ?? null;
    let to;
    if (quote) to = bubbles && quote.from !== YOU ? [] : [quote.from];
    else if (event.kind === 'need') to = [YOU];
    else if (allOf(event)) to = [];
    else to = toOf(event);
    const you = to.length === 1 && to[0] === YOU;
    const answers = quote != null;
    const asks = event.kind === 'need';
    let key;
    if (to.length === 0) key = null;
    else if (you) key = answers ? 'roomRepliesYou' : asks ? 'roomAsksYou' : 'roomTellsYou';
    else key = answers ? 'roomReplies' : asks ? 'roomAsks' : 'roomTells';
    const speaker = nameCell(fromOf(event));
    let line;
    if (key) line = L(ctx, key, { who: speaker, to: to.map(nameCell).join('、') });
    else line = speaker;
    const wrapEl = el('button', 'rm-who');
    wrapEl.type = 'button';
    if (entry.event) {
      const target = fromOf(event);
      if (target && target !== YOU) wrapEl.addEventListener('click', () => onEnter(target));
    }
    const whoSeat = seatOfCell(room, fromOf(event));
    wrapEl.append(el('span', 'rm-who-face', avatarFor(whoSeat?.agent ?? fromOf(event), false, 20)));
    wrapEl.append(el('span', 'rm-who-sp', line));
    const about = [];
    const seat = seatOfCell(room, fromOf(event));
    if (room.spread && seat) {
      const host = (model.devices ?? []).find((d) => d.id === (seat.node ?? seat.host));
      if (host?.name) about.push(host.name);
    }
    if (about.length) wrapEl.append(el('span', 'rm-who-about', about.join(' · ')));
    return wrapEl;
  }

  function quoteLine(quote) {
    const line = el('div', 'rm-quote');
    line.append(glyph(seatOfCell(room, fromOf(quote))?.agent ?? '', nameCell(fromOf(quote)), fromOf(quote) === YOU));
    line.append(el('span', 'rm-quote-text', headlineOf(textOf(quote))));
    return line;
  }

  function filesRow(files) {
    const row = el('div', 'rm-files');
    for (const file of files) {
      const name = file.name || file.id || 'file';
      const size = Number.isFinite(file.size) ? `${Math.max(1, Math.round(file.size / 1024))} KB` : '';
      const chip = el('button', 'rm-file-chip');
      chip.type = 'button';
      chip.append(el('span', 'rm-file-name', name));
      if (size) chip.append(el('span', 'rm-file-size', size));
      chip.addEventListener('click', () => ctx.showFile?.(roomId, file));
      row.append(chip);
    }
    return row;
  }

  function filesOf(event) {
    const record = (room.records ?? []).find((r) => r.id === event.id);
    return record?.files ?? event.files ?? [];
  }

  function bodyText(event, entryId) {
    const text = textOf(event).trim();
    const norm = text.replace(/\r\n?/g, '\n');
    const br = norm.indexOf('\n');
    const head = (br >= 0 ? norm.slice(0, br) : norm).trim();
    const rest = br >= 0 ? norm.slice(br + 1).trim() : '';
    const box = el('div', 'rm-text-body');
    const lead = el('div', 'rm-lead');
    lead.append(markdown(head));
    box.append(lead);
    let toggle = null;
    if (rest) {
      const open = expanded.has(entryId);
      const hasHiddenCode = /```/.test(rest);
      let preview = null;
      if (open) {
        box.append(el('div', 'rm-rest', markdown(rest)));
      } else {
        const previewText = plainOf(rest);
        preview = el('p', 'rm-plain rm-rest is-clamped', previewText || (hasHiddenCode ? TR(ctx, '[代码块]', '[Code block]') : ''));
        preview.dataset.restPreview = entryId;
        if (hasHiddenCode) preview.dataset.hasHiddenCode = '1';
        box.append(preview);
      }
      toggle = el('button', 'rm-expand-toggle' + (open ? ' is-open' : ''));
      toggle.type = 'button';
      toggle.dataset.expandFor = entryId;
      toggle.hidden = !open && !hasHiddenCode;
      toggle.textContent = open ? L(ctx, 'roomLess') : L(ctx, 'roomWhole', { count: text.length });
      toggle.append(icon('chevron', 14));
      toggle.addEventListener('click', () => {
        const prevTop = scroller.scrollTop;
        if (expanded.has(entryId)) expanded.delete(entryId); else expanded.add(entryId);
        render();
        scroller.scrollTop = prevTop;
      });
      if (preview) clampPairs.push({ preview, toggle });
    }
    return { box, toggle };
  }

  function saidRow(entry, timed, first, now) {
    const event = entry.event;
    const mine = fromOf(event) === YOU;
    const bubbles = ctx.style === 'bubbles';
    const row = el('div', 'rm-entry ' + (mine ? 'rm-mine' : 'rm-theirs') + (bubbles ? ' rm-bubble-mode' : ' rm-page-mode'));
    row.dataset.id = entry.id;
    row.style.setProperty('margin-top', (first ? 0 : gapFor(entry, ctx.style)) + 'px');

    if (mine) {
      const holder = el('div', 'rm-mine-holder');
      const targets = !allOf(event)
        ? toOf(event).map((id) => seatOfCell(room, id) ?? (room.seats ?? []).find((s) => s.id === id)).filter(Boolean)
        : [];
      const block = el('div', 'rm-mine-block');
      if (targets.length) {
        const chips = el('div', 'rm-to-chips');
        for (const target of targets) {
          const badge = el('span', 'rm-to-badge rm-to-chip');
          badge.append(
            avatarFor(target.agent || target.id, false, 16),
            el('span', 'rm-to-chip-name', '@' + (target.name || target.label || target.agent || target.id)),
          );
          chips.append(badge);
        }
        block.append(chips);
      }
      block.append(markdown(textOf(event).trim()));
      const timeNode = bubbleTimeNode(event.time, now);
      if (timeNode) block.append(el('div', 'rm-bubble-foot', timeNode));
      holder.append(block);
      row.append(holder);
      const files = filesOf(event);
      if (files.length) row.append(filesRow(files));
      return row;
    }

    const head = !entry.goesOn || (bubbles && entry.settles);
    if (head) row.append(whoLine(entry, timed));

    const content = el('div', 'rm-theirs-body');
    if (entry.quote) content.append(quoteLine(entry.quote));
    const { box, toggle } = bodyText(event, entry.id);
    content.append(box);
    const timeNode = bubbleTimeNode(event.time, now);
    if (toggle || timeNode) {
      const foot = el('div', 'rm-bubble-foot');
      if (toggle) foot.append(toggle);
      if (timeNode) foot.append(timeNode);
      content.append(foot);
    }
    if (bubbles) { content.classList.add('rm-bubble'); }
    row.append(content);
    const files = filesOf(event);
    if (files.length) row.append(filesRow(files));
    return row;
  }

  function askedRow(entry, timed, now) {
    const event = entry.event;
    const row = el('div', 'rm-entry rm-asked');
    row.dataset.id = entry.id;
    row.style.setProperty('margin-top', gapFor(entry, ctx.style) + 'px');
    if (!entry.goesOn) row.append(whoLine(entry, timed));
    row.append(el('div', 'rm-asked-text', headlineOf(textOf(event))));
    const timeNode = bubbleTimeNode(event.time, now);
    if (timeNode) row.append(el('div', 'rm-bubble-foot rm-asked-foot', timeNode));
    return row;
  }

  function answeredRow(entry, now) {
    const row = el('div', 'rm-entry rm-answered');
    row.dataset.id = entry.id;
    row.style.setProperty('margin-top', APART + 'px');
    const block = el('div', 'rm-mine-block');
    block.append(markdown(String(entry.text ?? '').trim()));
    const timeNode = bubbleTimeNode(entry.time, now);
    if (timeNode) block.append(el('div', 'rm-bubble-foot', timeNode));
    row.append(block);
    return row;
  }

  function finishedRow(entry, timed, now) {
    const task = entry.task;
    const row = el('div', 'rm-entry rm-finished');
    row.dataset.id = entry.id;
    row.style.setProperty('margin-top', gapFor(entry, ctx.style) + 'px');
    const check = el('span', 'rm-finish-check', '✓');
    const body = el('div', 'rm-finish-body');
    const titleLine = el('div', 'rm-finish-line');
    titleLine.append(el('span', 'rm-finish-title', task.title || ''));
    if (entry.total > 1) titleLine.append(el('span', 'rm-finish-count', `${entry.count}/${entry.total}`));
    body.append(titleLine);
    const took = task.since != null ? entry.event.time - task.since : 0;
    const meta = [L(ctx, 'hiveMsgTaskDoneBy', { who: nameCell(fromOf(entry.event)) })];
    if (took >= 60000) meta.push(spanText(ctx, took));
    if ((task.made ?? []).length) meta.push(L(ctx, 'roomMadeCount', { count: task.made.length }));
    body.append(el('div', 'rm-finish-meta', meta.join(' · ')));
    const result = headlineOf(task.result ?? '');
    if (result) body.append(el('div', 'rm-finish-result', result));
    if ((task.made ?? []).length) body.append(madeChips(task));
    row.append(check, body);
    const timeNode = bubbleTimeNode(entry.event.time, now);
    if (timeNode) row.append(timeNode);
    return row;
  }

  function madeChips(task) {
    const row = el('div', 'rm-made');
    for (const made of task.made ?? []) {
      const name = String(made.path ?? '').split(/[\\/]/).pop() || made.path || 'file';
      const chip = el('button', 'rm-made-chip');
      chip.type = 'button';
      chip.textContent = name;
      chip.addEventListener('click', () => ctx.showFile?.(roomId, made, task.id));
      row.append(chip);
    }
    return row;
  }

  function noteRow(entry) {
    const event = entry.event;
    const kind = event.kind;
    let text;
    if (kind === 'claim') text = L(ctx, 'hiveClaimed', { task: textOf(event) });
    else if (kind === 'done') text = L(ctx, 'hiveFinished', { task: textOf(event) });
    else if (kind === 'back') text = L(ctx, 'hiveGaveBack', { task: textOf(event) });
    else if (kind === 'need') text = L(ctx, 'hiveAsksYou', { question: headlineOf(textOf(event)) });
    else if (kind === 'trouble') text = L(ctx, 'hiveTrouble', { reason: headlineOf(textOf(event)) });
    else if (kind === 'afresh') text = L(ctx, 'hiveAfresh');
    else text = textOf(event);
    const row = el('div', 'rm-entry rm-note');
    row.dataset.id = entry.id;
    row.style.setProperty('margin-top', '12px');
    row.append(glyph(seatOfCell(room, fromOf(event))?.agent ?? '', nameCell(fromOf(event)), fromOf(event) === YOU));
    row.append(el('span', 'rm-note-text' + (kind === 'trouble' ? ' rm-note-trouble' : kind === 'need' ? ' rm-note-need' : ''),
      `${nameCell(fromOf(event))} ${text}`));
    return row;
  }

  function syncExpandToggles() {
    if (!clampPairs.length) return;
    const prevTop = scroller.scrollTop;
    let changed = false;
    let reflowed = false;
    for (const { preview, toggle } of clampPairs) {
      let overflows = preview.dataset.hasHiddenCode === '1';
      if (!overflows) {
        const clampedH = preview.clientHeight || 0;
        const clampedScrollH = preview.scrollHeight || 0;
        if (clampedScrollH > clampedH + 1) {
          overflows = true;
        } else if (clampedH > 0 && preview.classList?.contains?.('is-clamped')) {
          const clampedRectH = typeof preview.getBoundingClientRect === 'function'
            ? (preview.getBoundingClientRect().height || clampedH)
            : clampedH;
          const baseH = Math.max(clampedH, clampedRectH);
          let unclampedH = baseH;
          preview.classList.remove('is-clamped');
          try {
            const unclampedRectH = typeof preview.getBoundingClientRect === 'function'
              ? (preview.getBoundingClientRect().height || 0)
              : 0;
            unclampedH = Math.max(preview.scrollHeight || 0, preview.clientHeight || 0, unclampedRectH);
          } finally {
            preview.classList.add('is-clamped');
          }
          reflowed = true;
          overflows = unclampedH > baseH + 1;
        }
      }
      const nextHidden = !overflows;
      if (toggle.hidden !== nextHidden) {
        toggle.hidden = nextHidden;
        changed = true;
      }
    }
    if (changed && !away) {
      scrollToBottom();
    } else if (reflowed && scroller.scrollTop !== prevTop) {
      scroller.scrollTop = prevTop;
    }
  }

  function scheduleSyncExpandToggles() {
    if (syncFrame) {
      const caf = typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
        ? window.cancelAnimationFrame.bind(window)
        : clearTimeout;
      caf(syncFrame);
      syncFrame = 0;
    }
    if (!clampPairs.length) return;
    const raf = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (fn) => setTimeout(fn, 0);
    syncFrame = raf(() => {
      syncFrame = 0;
      syncExpandToggles();
    });
  }

  function render() {
    if (!room) return;
    inner.textContent = '';
    clampPairs = [];
    const now = model.now ?? Date.now();
    let lastDay = null;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const timed = timedAt(i ? entries[i - 1] : null, entry);
      const t = timeOf(entry);
      const day = localDayKey(t);
      if (day && lastDay && day !== lastDay) {
        const sep = el('div', 'rm-entry rm-day-sep', el('span', '', formatDayLabel(ctx, t, now)));
        sep.dataset.day = day;
        inner.append(sep);
      }
      if (day) lastDay = day;
      let node = null;
      if (entry.type === 'pause') {
        const label = formatBubbleTime(entry.time, now);
        if (label) {
          node = el('div', 'rm-entry rm-pause', label);
          node.dataset.id = entry.id;
        }
      } else if (entry.type === 'said') node = saidRow(entry, timed, i === 0, now);
      else if (entry.type === 'asked') node = askedRow(entry, timed, now);
      else if (entry.type === 'answered') node = answeredRow(entry, now);
      else if (entry.type === 'finished') node = finishedRow(entry, timed, now);
      else node = noteRow(entry);
      if (node) inner.append(node);
    }
    scheduleSyncExpandToggles();
  }

  function setFab() {
    fab.hidden = !away;
    fabCount.hidden = unread <= 0;
    fabCount.textContent = unread > 99 ? '99+' : String(unread);
  }

  function scrollToBottom() {
    scroller.scrollTop = scroller.scrollHeight;
    pinnedTop = scroller.scrollTop;
  }

  function onScroll() {
    // A card or draft can shrink the list before our own scroll event fires.
    // Only a change in position should cancel the pending resize pin.
    const atBottom = scroller.scrollTop === pinnedTop || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    pinnedTop = null;
    if (atBottom) {
      away = false;
      seen = entries.length;
      if (unread) { unread = 0; }
    } else {
      away = true;
    }
    setFab();
  }

  scroller.addEventListener('scroll', onScroll, { passive: true });
  const widthObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      const width = scroller.clientWidth ?? 0;
      if (width !== lastScrollerWidth) {
        lastScrollerWidth = width;
        syncExpandToggles();
      }
    })
    : null;
  widthObserver?.observe(scroller);
  fab.addEventListener('click', () => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
  });

  function update(nextModel) {
    model = nextModel;
    room = (model.rooms ?? []).find((r) => r.id === roomId) ?? null;
    if (!room) { inner.textContent = ''; entries = []; return; }
    const wasBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    const prevTop = scroller.scrollTop;
    const beforeCount = entries.length;
    entries = roomEntries(room, model.events ?? []);
    render();
    if (wasBottom || beforeCount === 0) {
      scrollToBottom();
      seen = entries.length;
      unread = 0;
      away = false;
    } else {
      scroller.scrollTop = prevTop;
      if (entries.length > beforeCount) {
        for (let i = beforeCount; i < entries.length; i++) if (isNews(entries[i])) unread++;
      }
    }
    setFab();
    if (wasBottom || beforeCount === 0) setFab();
  }

  return {
    el: wrap,
    update,
    syncExpandToggles,
    destroy() {
      if (syncFrame) {
        const caf = typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
          ? window.cancelAnimationFrame.bind(window)
          : clearTimeout;
        caf(syncFrame);
        syncFrame = 0;
      }
      widthObserver?.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      inner.textContent = '';
    },
    scrollToBottom,
    atBottom(slack = 0) { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48 + slack; },
    wasAtBottom() { return !away; },
  };
}

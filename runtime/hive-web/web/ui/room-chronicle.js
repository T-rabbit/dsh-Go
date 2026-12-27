// A room read at a glance and read back: RoomDigest (where it stands in three parts) and
// RoomChronicle (its hours down an axis, the latest first). All worked out from the room's
// records or the precomputed room.digest / room.chronicle fields; nothing here touches model.
import { el, icon } from '../lib/dom.js';

/** Text from the shared dictionary; falls back to the key so a missing entry is visible. */
export function L(ctx, key, params) {
  return typeof ctx?.t === 'function' ? ctx.t(key, params ?? {}) : key;
}

export function TR(ctx, zh, en) {
  return typeof ctx?.tr === 'function' ? ctx.tr(zh, en) : ctx?.lang === 'en' ? en : zh;
}

/** What people call an agent (the phone's hiveAgentName). */
export function agentName(id, label) {
  if (id === 'dsh' || id === 'acp:dsh') return 'DSH';
  if (id === 'claude') return 'Claude';
  if (id === 'codex') return 'Codex';
  return label || id || '';
}

/** What people call a seat in a room (the phone's hiveSeatName). */
export function seatName(seat) {
  if (!seat) return '';
  return (seat.name && String(seat.name).trim()) || agentName(seat.agent, seat.label) || seat.id || '';
}

/** The first line of a text, without Markdown's marks (headlineOf). */
export function headline(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  return lines[0].replace(/^(?:#{1,6}|[-*>]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '');
}

/** "12 分钟前" — the phone's hiveAgo. */
export function hiveAgo(ctx, time, now) {
  const seconds = Math.floor((now - time) / 1000);
  if (seconds < 8) return L(ctx, 'hiveJustNow');
  if (seconds < 60) return L(ctx, 'hiveSecondsAgo', { count: seconds });
  if (seconds < 3600) return L(ctx, 'hiveMinutesAgo', { count: Math.floor(seconds / 60) });
  if (seconds < 86400) return L(ctx, 'hiveHoursAgo', { count: Math.floor(seconds / 3600) });
  return L(ctx, 'hiveDaysAgo', { count: Math.floor(seconds / 86400) });
}

/** "12 分钟", "1 小时 5 分" — the phone's roomSpan. */
export function roomSpan(ctx, from, to) {
  const minutes = Math.max(0, Math.floor((to - from) / 60000));
  if (minutes < 60) return L(ctx, 'roomSpanMinutes', { minutes });
  return L(ctx, 'roomSpanHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function clock(ctx, ms, now) {
  const at = new Date(ms);
  const today = new Date(now ?? Date.now());
  const hh = String(at.getHours()).padStart(2, '0');
  const mm = String(at.getMinutes()).padStart(2, '0');
  if (at.toDateString() === today.toDateString()) return `${hh}:${mm}`;
  return ctx?.lang === 'en'
    ? `${at.getMonth() + 1}/${at.getDate()} ${hh}:${mm}`
    : `${at.getMonth() + 1}月${at.getDate()}日 ${hh}:${mm}`;
}

function lineOf(item) {
  if (typeof item === 'string') return { lead: '', text: item };
  if (item && typeof item === 'object') {
    return { lead: item.lead ?? item.title ?? '', text: item.text ?? item.result ?? '' };
  }
  return { lead: '', text: String(item ?? '') };
}

function digestLine(ctx, item, kind) {
  const { lead, text } = lineOf(item);
  const mark = el('span', 'hw-digest-mark hw-digest-' + kind);
  if (kind === 'done') mark.append(icon('check', 13));
  const body = el('span', 'hw-digest-text');
  if (lead) body.append(el('span', 'hw-digest-lead', lead + (text ? '  ' : '')));
  if (text) body.append(text);
  const says = kind === 'yours' ? L(ctx, 'roomDigestYours') : kind === 'held' ? L(ctx, 'roomDigestStuck') : '';
  const row = el('div', 'hw-digest-line hw-digest-' + kind, mark, body);
  if (says) row.setAttribute('aria-label', says + '：' + (lead || text || ''));
  return row;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * The three-part digest: yours / held / done. Uses room.digest when the model provides it,
 * otherwise derives the same three lists from the room's tasks.
 */
export function renderDigest(ctx, room, expanded = {}) {
  let yours = listOf(room?.digest?.yours);
  let held = listOf(room?.digest?.held);
  let done = listOf(room?.digest?.done);
  if (!room?.digest) {
    const tasks = Array.isArray(room?.tasks) ? room.tasks : [];
    yours = tasks.filter((task) => task.state === 'need').map((task) => headline(task.question ?? '') || task.title || '');
    held = room?.paused ? [L(ctx, 'roomPaused')] : [];
    done = tasks.filter((task) => task.state === 'done').map((task) => task.title || headline(task.result ?? ''));
  }
  if (!yours.length && !held.length && !done.length) return null;

  const box = el('div', 'hw-digest');
  const paint = () => {
    box.replaceChildren();
    for (const line of yours) box.append(digestLine(ctx, line, 'yours'));
    for (const line of held) box.append(digestLine(ctx, line, 'held'));
    for (const line of expanded.digest ? done : done.slice(0, 3)) box.append(digestLine(ctx, line, 'done'));
    if (!expanded.digest && done.length > 3) {
      const more = el('button', 'hw-digest-more', `+${done.length - 3}`);
      more.type = 'button';
      more.addEventListener('click', () => { expanded.digest = true; paint(); });
      box.append(el('div', 'hw-digest-more-wrap', more));
    }
  };
  paint();
  return box;
}

const BURST = 5 * 60 * 1000;
const IDLE = 30 * 60 * 1000;
const FIRST = 8;

function eventLabel(ctx, event) {
  const title = event.title ?? event.text ?? '';
  switch (event.kind) {
    case 'claim': return L(ctx, 'hiveClaimed', { task: title });
    case 'done': return L(ctx, 'hiveFinished', { task: title });
    case 'back': return L(ctx, 'hiveGaveBack', { task: title });
    case 'need': return L(ctx, 'hiveAsksYou', { question: headline(title) });
    case 'trouble': return L(ctx, 'hiveTrouble', { reason: event.text ?? event.title ?? '' });
    case 'afresh': return L(ctx, 'hiveAfresh');
    default: return title;
  }
}

function toneOf(events) {
  let tone = '';
  for (const event of events) {
    if (event.kind === 'need') return 'accent';
    if (event.kind === 'trouble' || event.kind === 'back') tone = 'warning';
    else if (event.kind === 'done' && !tone) tone = 'honey';
  }
  return tone;
}

/** The same grouping the phone's RoomChronicle does: burst by kind within 5 min, gaps at 30 min. */
function fromEvents(room, model) {
  const events = (model?.events ?? []).filter((event) => event.room === room.id);
  if (!events.length) return [];
  const sorted = [...events].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const groups = [];
  for (const event of sorted) {
    const talk = event.kind === 'say';
    const last = groups[groups.length - 1];
    if (last && last.talk === talk && event.time - last.events[last.events.length - 1].time <= BURST) {
      last.events.push(event);
    } else {
      groups.push({ talk, events: [event] });
    }
  }
  const entries = groups.map((group) => ({
    gap: false,
    work: !group.talk,
    time: group.events[group.events.length - 1].time,
    start: group.events[0].time,
    count: group.events.length,
    events: group.events,
    tone: group.talk ? '' : toneOf(group.events),
  })).reverse();
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    out.push(entries[i]);
    if (i < entries.length - 1) {
      const gap = entries[i].start - entries[i + 1].time;
      if (gap >= IDLE) out.push({ gap: true, time: entries[i + 1].time, end: entries[i].start });
    }
  }
  return out;
}

function chronicleOf(room, model) {
  const pre = Array.isArray(room?.chronicle) ? room.chronicle : [];
  if (pre.length) {
    return pre.map((item) => item?.gap
      ? { gap: true, time: item.time ?? 0, end: item.end ?? item.time ?? 0, text: item.text ?? '' }
      : {
          gap: false,
          work: item.work !== false,
          time: item.time ?? item.end ?? 0,
          start: item.start ?? item.time ?? 0,
          end: item.end ?? item.time ?? 0,
          count: item.count ?? 0,
          text: item.text ?? '',
          by: item.by ?? '',
          tone: item.tone ?? '',
        });
  }
  return fromEvents(room, model);
}

function workBody(ctx, entry) {
  const box = el('div', 'hw-chron-lines');
  if (!entry.events) {
    const text = String(entry.text ?? '');
    if (text) for (const line of text.split('\n').filter(Boolean).slice(0, 4)) box.append(el('div', 'hw-chron-line', line));
    return box;
  }
  const lines = entry.events.filter((event) => event.kind !== 'step');
  const steps = entry.events.length - lines.length;
  if (!lines.length) return box;
  for (const event of lines.slice(-4).reverse()) {
    box.append(el('div', 'hw-chron-line', eventLabel(ctx, event)));
  }
  if (lines.length > 4 || steps > 0) {
    const tail = [];
    if (lines.length > 4) tail.push(`+${lines.length - 4}`);
    if (steps > 0) tail.push(L(ctx, 'roomChronicleSteps', { count: steps }));
    box.append(el('div', 'hw-chron-line hw-chron-line-more', tail.join(' · ')));
  }
  return box;
}

function talkBody(ctx, entry) {
  const box = el('div', 'hw-chron-lines');
  if (!entry.events) {
    const text = String(entry.text ?? '');
    if (text) box.append(el('div', 'hw-chron-line', text));
    return box;
  }
  for (const event of entry.events.slice(-3).reverse()) {
    box.append(el('div', 'hw-chron-line', headline(event.title ?? event.text ?? '')));
  }
  if (entry.events.length > 3) box.append(el('div', 'hw-chron-line hw-chron-line-more', `+${entry.events.length - 3}`));
  return box;
}

function subOf(ctx, entry) {
  if (entry.events) {
    if (entry.events.every((event) => event.kind === 'step')) return L(ctx, 'roomChronicleSteps', { count: entry.events.length });
    if (!entry.work) return L(ctx, 'roomChronicleSaid', { count: entry.events.length });
    const span = entry.time - entry.start;
    return span >= 60000 ? roomSpan(ctx, entry.start, entry.time) : '';
  }
  if (entry.count) {
    return entry.work ? L(ctx, 'roomChronicleSteps', { count: entry.count }) : L(ctx, 'roomChronicleSaid', { count: entry.count });
  }
  if (entry.work && entry.end - entry.time >= 60000) return roomSpan(ctx, entry.time, entry.end);
  return '';
}

/** The room's hours down an axis: latest first, bursts of five minutes, gaps of thirty dashed. */
export function renderChronicle(ctx, room, model = ctx?.model, expanded = {}) {
  const entries = chronicleOf(room, model);
  const box = el('div', 'hw-chron');
  if (!entries.length) return box;
  const now = model?.now ?? ctx?.model?.now ?? Date.now();

  const paint = () => {
    box.replaceChildren();
    const shown = expanded.chronicle ? entries : entries.slice(0, FIRST);
    for (let i = 0; i < shown.length; i++) {
      const entry = shown[i];
      if (entry.gap) {
        const text = entry.text || L(ctx, 'roomChronicleGap', { span: roomSpan(ctx, entry.time, entry.end) });
        box.append(el('div', 'hw-chron-gap', el('span', 'hw-chron-gap-rail'), el('span', 'hw-chron-gap-text', text)));
        continue;
      }
      const mark = el('span', 'hw-chron-mark ' + (entry.work ? 'is-work' : 'is-talk') + (entry.tone ? ' tone-' + entry.tone : ''));
      const sub = subOf(ctx, entry);
      const head = el('div', 'hw-chron-head',
        el('span', 'hw-chron-time', clock(ctx, entry.time, now)),
        sub ? el('span', 'hw-chron-sub', '· ' + sub) : null);
      const body = entry.work ? workBody(ctx, entry) : talkBody(ctx, entry);
      const row = el('div', 'hw-chron-row' + (i > 0 ? ' has-above' : '') + (i < shown.length - 1 || shown.length < entries.length ? ' has-below' : ''),
        el('span', 'hw-chron-rail', i > 0 ? el('i', 'hw-chron-line-up') : null, mark, i < shown.length - 1 || shown.length < entries.length ? el('i', 'hw-chron-line-down') : null),
        el('div', 'hw-chron-main', head, body));
      box.append(row);
    }
    if (shown.length < entries.length) {
      const more = el('button', 'hw-chron-more', L(ctx, 'roomChronicleMore', { count: entries.length - shown.length }));
      more.type = 'button';
      more.addEventListener('click', () => { expanded.chronicle = true; paint(); });
      box.append(more);
    }
  };
  paint();
  return box;
}

// 实时动态流：把 model.events 里值得读的那些按群聚起来。
// 规则照搬 hive_news.dart：claim 在同一个任务 done 之后不再提（「认领了」已无意义），
// 同一群的连续事件合成一段，跨群时在段首注明群名。

import { el, icon } from '../lib/dom.js';
import { t as l10nText } from '../lib/state/l10n.js';
import { avatarFor } from '../lib/brand.js';

/** 文案：优先 ctx.t(key, params)，退化到共享词典，再退化到 key 本身。 */
export function tx(ctx, key, params = {}) {
  if (ctx && typeof ctx.t === 'function') {
    try {
      const text = ctx.t(key, params);
      if (typeof text === 'string' && text !== key) return text;
    } catch { /* 词典没配好也继续往下退 */ }
  }
  try {
    const text = l10nText(ctx && ctx.lang === 'en' ? 'en' : 'zh', key, params);
    if (text !== key) return text;
  } catch { /* 同上 */ }
  return key;
}

export function listOf(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (value instanceof Map) return [...value.values()];
  if (typeof value === 'object') return Object.values(value);
  return [];
}

/** 一行摘要：去掉 markdown 记号，取第一行非空（headlineOf 的 JS 版）。 */
export function headlineOf(text) {
  const line = String(text ?? '').split('\n').map((each) => each.trim()).find(Boolean) ?? '';
  return line.replace(/^(?:#{1,6}|[-*>]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '');
}

/** 相对时间，「刚刚」「12 分钟前」。 */
export function ago(ctx, time, now) {
  const seconds = Math.floor((now - time) / 1000);
  if (seconds < 8) return tx(ctx, 'hiveJustNow');
  if (seconds < 60) return tx(ctx, 'hiveSecondsAgo', { count: seconds });
  if (seconds < 3600) return tx(ctx, 'hiveMinutesAgo', { count: Math.floor(seconds / 60) });
  if (seconds < 86400) return tx(ctx, 'hiveHoursAgo', { count: Math.floor(seconds / 3600) });
  return tx(ctx, 'hiveDaysAgo', { count: Math.floor(seconds / 86400) });
}

export function eventFrom(event) {
  return event?.by ?? event?.from ?? '';
}

export function whoOf(model, id, ctx) {
  if (id == null) return null;
  const cell = listOf(model && model.cells).find((each) => each.id === id);
  if (cell) return cell;
  if (id === 'you') return { id: 'you', name: ctx ? tx(ctx, 'hiveYou') : '你', isYou: true };
  return null;
}

export function eventText(ctx, event) {
  const head = event.title || headlineOf(event.text ?? '');
  switch (event.kind) {
    case 'say': return head;
    case 'claim': return tx(ctx, 'hiveClaimed', { task: event.text ?? '' });
    case 'done': return tx(ctx, 'hiveFinished', { task: event.text ?? '' });
    case 'back': return tx(ctx, 'hiveGaveBack', { task: event.text ?? '' });
    case 'need': return tx(ctx, 'hiveAsksYou', { question: headlineOf(event.text ?? '') });
    case 'trouble': return tx(ctx, 'hiveTrouble', { reason: headlineOf(event.text ?? '') });
    case 'afresh': return tx(ctx, 'hiveAfresh');
    case 'step': return event.text ?? '';
    default: return head;
  }
}

function newsKey(event) {
  return `${eventFrom(event)}|${event.room ?? ''}|${event.task ?? ''}`;
}

/** model.events 里值得讲的最新 most 条（新→旧）。 */
export function hiveNews(model, most = 24) {
  const events = listOf(model && model.events).slice().sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const finished = new Set(
    events.filter((event) => event.kind === 'done').map(newsKey),
  );
  return events
    .filter((event) => event.kind !== 'step')
    .filter((event) => event.kind !== 'claim' || !finished.has(newsKey(event)))
    .slice(0, most);
}

/** 相邻同群的事件合成一段。 */
export function hiveNewsRuns(model, events) {
  const runs = [];
  for (const event of events) {
    const roomId = event.room ?? null;
    const last = runs[runs.length - 1];
    if (last && last.roomId === roomId) last.events.push(event);
    else runs.push({ roomId, room: roomOf(model, roomId), events: [event] });
  }
  return runs;
}

function roomOf(model, id) {
  if (id == null) return null;
  return listOf(model && model.rooms).find((room) => room.id === id) ?? null;
}

function glyph(cell) {
  const node = el('span', 'hv-glyph');
  node.setAttribute('aria-hidden', 'true');
  node.append(avatarFor(cell?.agent ?? cell?.id ?? cell?.name, !!cell?.isYou, 20));
  if (cell && cell.isYou) node.classList.add('hv-glyph--you');
  return node;
}

/** 实时动态流（DOM 无 innerHTML，重绘交回调用方）。 */
export function renderNews(ctx, model, events, now, handlers = {}) {
  const { onOpen, onPick } = handlers;
  const root = el('div', 'hv-news');
  const runs = hiveNewsRuns(model, events);
  const manyRooms = listOf(model && model.rooms).length > 1;

  runs.forEach((run, index) => {
    const wrap = el('div', 'hv-news__run');
    if (index > 0) wrap.classList.add('hv-news__run--gap');

    if (run.room && manyRooms) {
      const head = el('button', 'hv-news__room');
      head.type = 'button';
      head.append(el('span', 'hv-news__roomname', run.room.title ?? run.room.id ?? ''));
      head.append(el('span', 'hv-news__roomtime', ago(ctx, run.events[0]?.time ?? now, now)));
      head.addEventListener('click', () => onOpen && onOpen(run.room.id));
      wrap.append(head);
    }

    for (const event of run.events) {
      const small = event.kind === 'claim' || event.kind === 'back' || event.kind === 'afresh';
      const row = el('button', 'hv-news__row');
      row.type = 'button';
      if (small) row.classList.add('hv-news__row--small');
      if (event.kind === 'need') row.classList.add('hv-news__row--need');
      if (event.kind === 'trouble') row.classList.add('hv-news__row--trouble');

      row.append(glyph(whoOf(model, eventFrom(event), ctx)));
      row.append(el('span', 'hv-news__text', eventText(ctx, event)));

      const toId = event.kind === 'say' && !event.all ? (event.to && event.to[0]) : null;
      if (toId) {
        const to = whoOf(model, toId, ctx);
        if (to) row.append(glyph(to));
      } else if (event.kind === 'done') {
        const mark = el('span', 'hv-news__done');
        mark.append(icon('check', 13));
        row.append(mark);
      }

      row.append(el('span', 'hv-news__time', ago(ctx, event.time ?? now, now)));
      row.addEventListener('click', () => {
        if (event.room != null) onOpen && onOpen(event.room);
        else onPick && onPick(eventFrom(event));
      });
      wrap.append(row);
    }
    root.append(wrap);
  });
  return root;
}

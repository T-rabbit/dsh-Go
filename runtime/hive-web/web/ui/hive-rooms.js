// 蜂巢首页的群卡：横向一排（宽屏在左栏竖排）。
// 四态进度条（open/doing/need/done）、成员在做什么、一行「现在最要紧的一句」、
// 以及群里的问句。规则照 hive_rooms.dart / hive_bits.dart 的 roomStatus。

import { el, icon } from '../lib/dom.js';
import { avatarFor } from '../lib/brand.js';
import { tx, ago, headlineOf, listOf } from './hive-news.js';

export function seatName(seat) {
  return seat ? String(seat.name ?? seat.label ?? seat.agent ?? '') : '';
}

export function seatById(room, seatId) {
  return listOf(room && room.seats).find((seat) => seat.id === seatId) ?? null;
}

export function taskProgress(task) {
  if (!task) return 0;
  if (task.state === 'done') return 1;
  const steps = Array.isArray(task.steps) ? task.steps.length : 0;
  if (!steps) return 0;
  return Math.min(1, Math.max(0, (Number(task.step) || 0) / steps));
}

/** 一个席位对应到地图上的格。 */
export function cellOfSeat(model, room, seat) {
  if (!seat) return null;
  const cells = listOf(model && model.cells);
  const mapped = room && room.cells ? room.cells[seat.id] : undefined;
  if (mapped != null) {
    const hit = cells.find((cell) => cell.id === mapped);
    if (hit) return hit;
  }
  const bySeat = cells.find((cell) => cell.seat === seat.id && (!cell.room || cell.room === room.id));
  if (bySeat) return bySeat;
  if (seat.key) {
    const byKey = cells.find((cell) => cell.key === seat.key);
    if (byKey) return byKey;
  }
  if (seat.session && seat.session.key) {
    const bySession = cells.find((cell) => cell.key === seat.session.key);
    if (bySession) return bySession;
  }
  return null;
}

/** 群里现在最要紧的一句话，和它是不是等人拍板。 */
export function roomStatus(ctx, room, model, now) {
  const tasks = listOf(room.tasks);
  if (room.question) return [tx(ctx, 'hiveWaitsOn', { task: room.question.title ?? '' }), true];
  if (room.paused) return [tx(ctx, 'hiveStopped'), false];
  const doing = tasks.filter((task) => task.state === 'doing')
    .sort((a, b) => taskProgress(b) - taskProgress(a));
  for (const task of doing) {
    const seat = seatById(room, task.who);
    const cell = cellOfSeat(model, room, seat);
    if (cell && Number(cell.still) > 0) {
      const minutes = Math.max(1, Math.floor((now - Number(cell.still)) / 60000));
      if (minutes >= 4) return [tx(ctx, 'hiveStillWho', { agent: seatName(seat), minutes }), true];
    }
  }
  if (room.each && doing.length) {
    return [tx(ctx, 'hiveThinking', { agents: doing.map((task) => seatName(seatById(room, task.who))).join('、') }), false];
  }
  if (doing.length) return [tx(ctx, 'hiveDoing', { agent: seatName(seatById(room, doing[0].who)), task: doing[0].title ?? '' }), false];
  if (tasks.length) {
    const done = room.done ?? tasks.filter((task) => task.state === 'done').length;
    return [done === tasks.length ? tx(ctx, 'hiveAllDone') : tx(ctx, 'hiveNobodyYet'), false];
  }
  const first = listOf(room.seats)[0];
  if (first) {
    const cell = cellOfSeat(model, room, first);
    if (cell && cell.busy) return [tx(ctx, 'hiveNoTasks', { agent: seatName(first) }), false];
  }
  const lastSay = lastSaid(room);
  return [lastSay ? headlineOf(lastSay.say) : '', false];
}

function lastSaid(room) {
  const records = listOf(room && room.records);
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i] && typeof records[i].say === 'string' && records[i].say) return records[i];
  }
  return null;
}

function nowText(ctx, cell, now) {
  if (!cell) return null;
  if (Number(cell.still) > 0) {
    return tx(ctx, 'hiveStill', { minutes: Math.max(1, Math.floor((now - Number(cell.still)) / 60000)) });
  }
  if (cell.doing) return cell.doing.title || cell.doing.name || tx(ctx, 'hiveBusy');
  return null;
}

function glyphFor(seat) {
  const node = el('span', 'hv-glyph hv-glyph--seat');
  node.setAttribute('aria-hidden', 'true');
  node.append(avatarFor(seat?.agent ?? seat?.id ?? seatName(seat), !!seat?.isYou, 18));
  return node;
}

/** 四态进度条：need 整条 accent；doing 至少露出一小截；done 满。 */
export function renderSegments(ctx, room) {
  const segs = el('div', 'hv-segs');
  segs.setAttribute('aria-hidden', 'true');
  for (const task of listOf(room.tasks)) {
    const state = task.state ?? 'open';
    const seg = el('span', `hv-seg hv-seg--${state}`);
    const fill = el('i', 'hv-seg__fill');
    let part = taskProgress(task);
    if (state === 'doing') part = Math.min(1, Math.max(0.12, part));
    if (state === 'need') part = 1;
    if (state === 'done') part = 1;
    fill.style.setProperty('width', `${Math.round(part * 100)}%`);
    seg.append(fill);
    segs.append(seg);
  }
  return segs;
}

/** 一张群卡。 */
export function renderRoomCard(ctx, room, model, now, handlers = {}) {
  const { onOpen, onSide } = handlers;
  const [status, mine] = roomStatus(ctx, room, model, now);
  const tasks = listOf(room.tasks);
  const seats = listOf(room.seats);
  const atWork = seats
    .map((seat) => ({ seat, cell: cellOfSeat(model, room, seat) }))
    .filter(({ cell }) => cell && cell.busy && !cell.waiting);
  const last = lastSaid(room);
  const speaker = last ? seatById(room, last.by) : null;
  const said = last ? headlineOf(last.say) : '';
  const done = room.done ?? tasks.filter((task) => task.state === 'done').length;

  const card = el('article', 'hv-room-card');
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-label', `${room.title ?? ''}，${status}`);

  const top = el('div', 'hv-room-card__top');
  top.append(el('span', 'hv-room-card__title', room.title ?? room.id ?? ''));
  top.append(el('span', 'hv-room-card__ago', ago(ctx, room.updatedAt ?? last?.time ?? now, now)));
  if (onSide) {
    const side = el('button', 'hv-room-card__side');
    side.type = 'button';
    side.setAttribute('aria-label', `${room.title ?? ''} · 侧栏`);
    side.append(icon('more', 18));
    side.addEventListener('click', (event) => { event.stopPropagation(); onSide(room.id); });
    top.append(side);
  }
  card.append(top);

  if (tasks.length) {
    const bar = el('div', 'hv-room-card__bar');
    bar.append(renderSegments(ctx, room));
    bar.append(el('span', 'hv-room-card__count', `${done}/${tasks.length}`));
    card.append(bar);
  }

  for (const { seat, cell } of atWork.slice(0, mine ? 1 : 2)) {
    const row = el('div', 'hv-room-card__work');
    row.append(glyphFor(seat));
    row.append(el('span', 'hv-room-card__worktext', nowText(ctx, cell, now) ?? cell.task?.title ?? tx(ctx, 'roomLiveThinking')));
    card.append(row);
  }

  if (mine || !last) {
    card.append(el('p', 'hv-room-card__status hv-room-card__status--mine', status));
  } else {
    const say = el('p', 'hv-room-card__status');
    const who = speaker ? seatName(speaker) : tx(ctx, 'hiveYou');
    say.append(el('strong', '', `${who}  `), said || status);
    card.append(say);
  }

  card.addEventListener('click', () => onOpen && onOpen(room.id));
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen && onOpen(room.id); }
  });
  return card;
}

/** 横向（窄屏）/竖排（宽屏左栏）的一列群卡。 */
export function renderRooms(ctx, model, now, handlers = {}) {
  const rooms = listOf(model && model.rooms);
  const root = el('div', 'hv-rooms');
  if (rooms.length === 1) root.classList.add('hv-rooms--single');
  for (const room of rooms) root.append(renderRoomCard(ctx, room, model, now, handlers));
  return root;
}

/** 还没有群 / 还没有 Agent 的空态。 */
export function renderFirstRoom(ctx, opts = {}) {
  const { nobody = false, onNew = null } = opts;
  const root = el('section', 'hv-first');
  root.append(el('h2', 'hv-first__title', nobody ? tx(ctx, 'hiveNoAgents') : tx(ctx, 'hiveEmptyTitle')));
  root.append(el('p', 'hv-first__text', nobody ? tx(ctx, 'hiveNoAgentsText') : tx(ctx, 'hiveEmptyText')));
  if (onNew) {
    const button = el('button', 'primary hv-first__new', tx(ctx, 'hiveNewRoom'));
    button.type = 'button';
    button.addEventListener('click', onNew);
    root.append(button);
  }
  return root;
}

// 蜂巢首页的群卡：横向一排（宽屏在左栏竖排）。
// 四态进度条（open/doing/need/done）、成员在做什么、一行「现在最要紧的一句」、
// 以及群里的问句。规则照 hive_rooms.dart / hive_bits.dart 的 roomStatus。

import { el, icon } from '../lib/dom.js';
import { avatarFor } from '../lib/brand.js';
import { tx, ago, headlineOf, listOf } from './hive-news.js';
import { hiveStillMinutes } from '../lib/state/hive-model.js';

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
      const minutes = hiveStillMinutes(Number(cell.still), now);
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
    return tx(ctx, 'hiveStill', { minutes: hiveStillMinutes(Number(cell.still), now) });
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

function createRoomCard(id, { onOpen, onSide }) {
  const card = el('article', 'hv-room-card');
  card.dataset.room = id;
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');

  const top = el('div', 'hv-room-card__top');
  top.append(el('span', 'hv-room-card__title'), el('span', 'hv-room-card__ago'));
  if (onSide) {
    const side = el('button', 'hv-room-card__side');
    side.type = 'button';
    side.append(icon('more', 18));
    side.addEventListener('click', (event) => { event.stopPropagation(); onSide(id); });
    top.append(side);
  }
  card.append(top, el('div', 'hv-room-card__body'));

  card.addEventListener('click', () => onOpen && onOpen(id));
  card.addEventListener('keydown', (event) => {
    if (event.target !== card) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen && onOpen(id); }
  });
  return card;
}

/** 同一房间只刷新文案与进度，保留正在按下的卡片和侧栏键。 */
export function renderRoomCard(ctx, room, model, now, handlers = {}, card = createRoomCard(room.id, handlers)) {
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

  card.setAttribute('aria-label', `${room.title ?? ''}，${status}`);
  card.querySelector('.hv-room-card__title').textContent = room.title ?? room.id ?? '';
  card.querySelector('.hv-room-card__ago').textContent = ago(ctx, room.updatedAt ?? last?.time ?? now, now);
  card.querySelector('.hv-room-card__side')?.setAttribute('aria-label', `${room.title ?? ''} · 侧栏`);
  const body = card.querySelector('.hv-room-card__body');
  body.replaceChildren();
  if (tasks.length) {
    const bar = el('div', 'hv-room-card__bar');
    bar.append(renderSegments(ctx, room));
    bar.append(el('span', 'hv-room-card__count', `${done}/${tasks.length}`));
    body.append(bar);
  }

  for (const { seat, cell } of atWork.slice(0, mine ? 1 : 2)) {
    const row = el('div', 'hv-room-card__work');
    row.append(glyphFor(seat));
    row.append(el('span', 'hv-room-card__worktext', nowText(ctx, cell, now) ?? cell.task?.title ?? tx(ctx, 'roomLiveThinking')));
    body.append(row);
  }

  if (mine || !last) {
    body.append(el('p', 'hv-room-card__status hv-room-card__status--mine', status));
  } else {
    const say = el('p', 'hv-room-card__status');
    const who = speaker ? seatName(speaker) : tx(ctx, 'hiveYou');
    say.append(el('strong', '', `${who}  `), said || status);
    body.append(say);
  }

  return card;
}

/** 横向（窄屏）/竖排（宽屏左栏）的一列群卡。 */
export function renderRooms(ctx, model, now, handlers = {}, root = el('div', 'hv-rooms')) {
  const rooms = listOf(model.rooms);
  root.classList.toggle('hv-rooms--single', rooms.length === 1);
  if (rooms.length === root.children.length && rooms.every((room, i) => room.id === root.children[i].dataset.room)) {
    rooms.forEach((room, i) => renderRoomCard(ctx, room, model, now, handlers, root.children[i]));
  } else {
    root.replaceChildren(...rooms.map((room) => renderRoomCard(ctx, room, model, now, handlers)));
  }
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

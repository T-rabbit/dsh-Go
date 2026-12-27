// What stands over a room's composer: how the tasks stand, and who is at what right now.
// They share one deck: the card behind shows its edge, a swipe up or down brings it forward,
// a tap lays it out upwards where it is. The round red key on the right stops everybody.
import { el, icon, syncChildren } from '../lib/dom.js';
import { renderLive } from './hive-live.js';
import { createRoomBoard } from './room-board.js';
import * as hiveModel from '../lib/state/hive-model.js';
import { agentIcon } from '../lib/brand.js';

const L = (ctx, key, params) => (typeof ctx.t === 'function' ? ctx.t(key, params ?? {}) : key);
const nowOf = (model) => model.now ?? Date.now();

function stuckOf(model, room) {
  const fn = hiveModel.stuck;
  if (typeof fn === 'function') {
    try { return fn(model, room, nowOf(model)); } catch { /* fall through */ }
  }
  if (room.paused) return null;
  if (nowOf(model) - (room.updatedAt ?? 0) < 90000) return null;
  if (room.question) return null;
  const busy = (model.cells ?? []).some((c) => c.busy && (c.room === room.id || c.room == null));
  if (busy) return null;
  return (room.tasks ?? []).find((t) => t.state !== 'done') ?? null;
}

function cellOfSeat(model, room, seat) {
  const id = room.cells?.[seat.id];
  return (model.cells ?? []).find((c) => c.id === id) ?? null;
}

function seatName(seat) {
  return seat?.name || seat?.label || seat?.agent || seat?.id || '';
}

function stillMinutes(still, now = Date.now()) {
  return Math.max(1, Math.round((now - still) / 60000));
}

/** `still` is a "last heard" epoch; 0/NaN/absent means no still signal (not the 1970 epoch). */
export function stillOf(cell) {
  const ts = Number(cell?.still);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

export function createRoomDock(ctx, roomId, options = {}) {
  const root = el('div', 'rm-dock');
  const stack = el('div', 'rm-dock-stack');
  const stop = el('button', 'rm-stop');
  stop.type = 'button';
  stop.setAttribute('aria-label', L(ctx, 'roomStopAll'));
  stop.title = L(ctx, 'roomStopAll');
  stop.append(icon('stop', 12));
  stop.hidden = true;
  stop.addEventListener('click', async () => {
    try { await ctx.call('room-stop', { room: roomId }); } catch { /* ctx.call already said why */ }
  });
  root.append(stack, stop);

  const board = createRoomBoard(ctx, roomId, { bare: true, answer: options.answer });
  let model = null, room = null;
  let front = null;
  let open = null;
  let down = null;

  const onEnter = (cell) => { if (options.onOpenCell) options.onOpenCell(cell); };

  function whoOf() {
    const who = [];
    for (const seat of room.seats ?? []) {
      const cell = cellOfSeat(model, room, seat);
      if (cell && cell.busy) who.push(cell);
    }
    return who;
  }

  function tasksLine() {
    const tasks = room.tasks ?? [];
    const done = room.done ?? tasks.filter((t) => t.state === 'done').length;
    const stuck = stuckOf(model, room);
    const silent = tasks.find((t) => t.state === 'doing' && stillOf(cellOfSeat(model, room, (room.seats ?? []).find((s) => s.id === t.who) ?? {})) !== null);
    let words;
    if (room.paused) words = L(ctx, 'roomPaused');
    else if (stuck) words = L(ctx, 'roomStuck', { task: stuck.title });
    else if (silent) words = L(ctx, 'hiveStillWho', {
      agent: seatName((room.seats ?? []).find((s) => s.id === silent.who)),
      minutes: stillMinutes(stillOf(cellOfSeat(model, room, (room.seats ?? []).find((s) => s.id === silent.who) ?? {})) ?? 0, nowOf(model)),
    });
    else if (room.question) words = L(ctx, 'roomSideTasks');
    else words = `${done}/${tasks.length} · ${L(ctx, 'roomBoard')}`;
    return { words, done, total: tasks.length };
  }

  function tasksCard(isFront) {
    const tasks = room.tasks ?? [];
    const { words, done, total } = tasksLine();
    const card = el('section', 'rm-dock-card' + (isFront ? ' rm-dock-front' : ' rm-dock-behind'));
    card.dataset.card = 'tasks';
    card.append(el('span', 'rm-dock-glyph', '☑'));
    card.append(el('span', 'rm-dock-detail rm-dock-words', words));
    const acc = el('span', 'rm-dock-acc', `${done}/${total}`);
    card.append(acc);
    card.append(segments(room, total));
    card.append(icon('chevron', 14));
    return card;
  }

  function liveCard(isFront, who) {
    const lead = who[0];
    const leadStill = stillOf(lead);
    const words = lead.waiting
      ? L(ctx, 'hiveWaitsForYou')
      : leadStill !== null
        ? L(ctx, 'hiveStill', { minutes: stillMinutes(leadStill, nowOf(model)) })
        : (lead.doing?.title || lead.doing?.name || L(ctx, 'roomLiveThinking'));
    const card = el('section', 'rm-dock-card' + (isFront ? ' rm-dock-front' : ' rm-dock-behind'));
    card.dataset.card = 'live';
    const glyph = el('span', 'rm-dock-glyph');
    glyph.append(agentIcon(lead.agent || lead.id, 20));
    glyph.dataset.agent = lead.agent || '';
    card.append(glyph);
    card.append(el('span', 'rm-dock-title', lead.name || ''));
    card.append(el('span', 'rm-dock-detail rm-dock-words', words));
    if (who.length > 1) card.append(el('span', 'rm-dock-acc', `+${who.length - 1}`));
    card.append(icon('chevron', 14));
    return card;
  }

  function segments(roomNow, total) {
    const box = el('span', 'rm-segments');
    for (const t of roomNow.tasks ?? []) {
      const seg = el('span', 'rm-seg rm-seg-' + (t.state || 'open'));
      const part = t.state === 'done' ? 1 : (t.steps?.length ? (t.step ?? 0) / t.steps.length : 0);
      seg.style.setProperty('--part', String(part));
      seg.style.setProperty('flex', '1');
      box.append(seg);
    }
    if (!total) box.hidden = true;
    return box;
  }

  function livePanel(who) {
    const box = el('div', 'rm-dock-expand rm-dock-live-expand');
    const live = renderLive(ctx, who, (cell) => onEnter(cell));
    if (live) box.append(live);
    const recent = el('div', 'rm-dock-recent');
    for (const cell of who) {
      const hist = (cell.history ?? []).slice(-3);
      for (const step of hist) {
        const line = el('div', 'rm-dock-step');
        line.append(el('span', 'rm-dock-step-name', step.name || ''));
        if (step.title) line.append(el('span', 'rm-dock-step-title', step.title));
        recent.append(line);
      }
    }
    if (recent.childNodes.length) box.append(recent);
    return box;
  }

  const tasksPanel = el('div', 'rm-dock-expand rm-dock-tasks-expand', board.el);

  function render() {
    const who = room ? whoOf() : [];
    const tasks = room?.tasks ?? [];
    const showTasks = room && (room.paused || tasks.length > 0 || stuckOf(model, room) != null);
    const showLive = who.length > 0;
    const names = [];
    if (showLive) names.push('live');
    if (showTasks) names.push('tasks');
    stack.hidden = !names.length;
    if (!names.length) {
      stack.textContent = '';
      stop.hidden = true;
      front = open = null;
      return;
    }
    if (!names.includes(front)) front = names[0];
    const cards = [];
    const others = names.filter((n) => n !== front);
    for (const other of others) {
      const card = other === 'live' ? liveCard(false, who) : tasksCard(false);
      card.addEventListener('click', () => { front = other; open = null; render(); });
      cards.push(card);
    }
    const card = front === 'live' ? liveCard(true, who) : tasksCard(true);
    card.addEventListener('click', (ev) => {
      if (ev.target instanceof Element && ev.target.closest('button, a, input, textarea')) return;
      open = open === front ? null : front;
      render();
    });
    cards.push(card);
    if (open === front) cards.push(front === 'live' ? livePanel(who) : tasksPanel);
    syncChildren(stack, cards);
    // The stop key is at hand while somebody works and nothing holds the room still.
    const stuck = stuckOf(model, room);
    const doing = tasks.some((t) => t.state === 'doing');
    stop.hidden = !((doing || who.length > 0) && !stuck && !room.paused);
  }

  stack.addEventListener('pointerdown', (ev) => { down = { y: ev.clientY, x: ev.clientX }; });
  stack.addEventListener('pointerup', (ev) => {
    if (!down) return;
    const dy = ev.clientY - down.y, dx = ev.clientX - down.x;
    down = null;
    if (Math.abs(dy) < 24 || Math.abs(dy) < Math.abs(dx)) return;
    if (!room) return;
    const names = [];
    if (whoOf().length > 0) names.push('live');
    if ((room.tasks ?? []).length > 0 || room.paused) names.push('tasks');
    if (names.length < 2) return;
    front = front === names[0] ? names[1] : names[0];
    open = null;
    render();
  });
  stack.addEventListener('pointercancel', () => { down = null; });

  function update(nextModel) {
    model = nextModel;
    room = (model.rooms ?? []).find((r) => r.id === roomId) ?? null;
    if (room) board.update(model);
    render();
  }

  return { el: root, update, destroy() { stack.textContent = ''; } };
}

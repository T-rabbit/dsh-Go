// Hive Web's derived state: a compact mirror of app/lib/state/hive_state.dart's
// HiveModel.of. Everything the hive page and the room pages show is worked out
// from raw data here, so the same records give the same answer now or at an
// earlier moment.
//
// buildModel(raw, { until, now }) takes raw data shaped like what a browser can
// see from the host's `hive` and `talk` feeds:
//   raw.devices: [{ id, name, agents: [{id, label}], sessions: [HiveSession],
//                   files?, defaultModes? }]       one per host's `here`
//   raw.rooms:   [{ id, host?, records: [record, ...] }]
//   raw.talk:    [{ time, from, to, kind, text, ask? }]
// Each may be an Array, a Map of values, or missing. `until` (ms) replays that
// moment: records and talk after it are left out and a task is read from its
// records, not from what the sessions do now.
//
// Returns { now, until, devices, agents, sessions, cells, rooms, events, talk }
// with the field lists in contracts.md. `rooms` and `events` are newest first.

import { RoomLog } from '../hive/room.js';
import { t as tr } from './l10n.js';

export const HIVE_EVENT_KINDS = ['say', 'claim', 'step', 'done', 'need', 'back', 'trouble', 'afresh'];

const list = value => value == null ? [] : Array.isArray(value) ? value : value instanceof Map ? [...value.values()] : typeof value === 'object' ? Object.values(value) : [];
const text = (value, fallback = '') => typeof value === 'string' ? value : value == null ? fallback : String(value);
const num = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;

/** The first line of [text], without Markdown's marks (peer_message.dart headlineOf). */
export function headline(input) {
  const line = String(input ?? '').split('\n').map(s => s.trim()).find(Boolean) ?? '';
  return line.replace(/^(?:#{1,6}|[-*>]|\d+[.)])\s+/, '').replaceAll('**', '').replaceAll('__', '').replaceAll('`', '');
}

/** How many whole minutes [since] has been quiet: at least 1 (hive_doing.dart hiveStillMinutes). */
export function hiveStillMinutes(since, now) {
  return Math.max(1, Math.floor((now - since) / 60_000));
}

/** "12 分钟", "1 小时 5 分": how long something has been going on (room_live.dart roomSpan). */
export function roomSpan(from, to, lang = 'zh') {
  const minutes = Math.floor((to - from) / 60_000);
  return minutes < 60 ? tr(lang, 'roomSpanMinutes', { minutes }) : tr(lang, 'roomSpanHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

export class HiveModel {
  constructor(fields) { Object.assign(this, fields); }

  static of(raw, options) { return buildModel(raw, options); }

  cell(id) { return this.cells.find(cell => cell.id === id) ?? null; }
  room(id) { return this.rooms.find(room => room.id === id) ?? null; }
}

export function buildModel(raw = {}, { until = null, now = Date.now() } = {}) {
  const devices = list(raw.devices).map((device, index) => {
    const id = text(device.id ?? device.host ?? index);
    const agents = list(device.agents).map(agent => typeof agent === 'string'
      ? { id: agent, label: agent }
      : { id: text(agent.id), label: text(agent.label ?? agent.id) });
    return { index, id, name: text(device.name ?? id), agents, sessions: list(device.sessions), files: device.files ?? null, defaultModes: device.defaultModes ?? {} };
  });
  const deviceIds = new Set(devices.map(device => device.id));

  const sessions = [];
  for (const device of devices) for (const source of device.sessions) {
    const s = source ?? {};
    sessions.push({
      key: text(s.key), agent: text(s.agent), label: text(s.label ?? s.agent), name: text(s.name ?? s.label ?? s.agent),
      ...(s.title != null ? { title: s.title } : {}),
      cwd: text(s.cwd), busy: s.busy === true, waiting: s.waiting === true, asks: list(s.asks),
      ...(s.doing ? { doing: s.doing } : {}), ...(s.still != null ? { still: s.still } : {}),
      ...(s.room != null ? { room: s.room } : {}), ...(s.seat != null ? { seat: s.seat } : {}),
      ...(s.mode != null ? { mode: s.mode } : {}), ...(s.model != null ? { model: s.model } : {}), ...(s.effort != null ? { effort: s.effort } : {}),
      ...(s.syntheticBypass === true ? { syntheticBypass: true } : {}),
      history: list(s.history), host: device.id,
    });
  }
  const sessionBySeat = new Map();
  for (const session of sessions) if (session.room != null && session.seat != null) sessionBySeat.set(`${session.room}/${session.seat}`, session);

  // ── rooms: what the records say, at `until` if given ──────────────────────
  const roomDrafts = list(raw.rooms).map((input, index) => {
    const id = text(input.id ?? input.room ?? index);
    const host = input.host ?? input.node ?? null;
    const log = new RoomLog(text(host ?? ''));
    for (const record of list(input.records)) log.know(record);
    const records = until == null ? log.all() : log.all().filter(record => num(record.time) <= until);
    const viewLog = new RoomLog(text(host ?? ''));
    for (const record of records) viewLog.know(record);

    const tasks = [...viewLog.board().values()].map(task => ({
      ...task,
      forSeat: task.for ?? null,
      progress: task.state === 'done' ? 1 : (task.steps?.length ? task.step / task.steps.length : 0),
    }));
    const seats = [...viewLog.seats().values()].map(seat => {
      const session = sessionBySeat.get(`${id}/${seat.id}`) ?? null;
      return { ...seat, label: text(seat.label ?? seat.agent), name: text(seat.name ?? ''), ...(session ? { key: session.key, session } : {}) };
    });
    for (const seat of seats) if (seat.session && seat.name) seat.session.name = seat.name;

    let finishedCount = 0;
    for (const record of records) if (Number.isFinite(record.finished)) finishedCount = record.finished;
    const done = tasks.filter(task => task.state === 'done').length;
    const allFinished = tasks.length > 0 && done === tasks.length && finishedCount >= tasks.length;
    const files = [];
    for (const record of records) for (const file of list(record.files)) {
      if (!file || file.id == null) continue;
      files.push({ id: file.id, name: text(file.name ?? file.id), mediaType: text(file.mediaType ?? 'application/octet-stream'), size: num(file.size), ...(file.width != null ? { width: file.width } : {}), ...(file.height != null ? { height: file.height } : {}), host: file.host ?? null, here: false });
    }
    const spread = new Set(seats.map(seat => seat.node)).size > 1;
    const away = spread ? seats.filter(seat => !deviceIds.has(seat.node)) : [];

    return {
      id, host: host ?? seats[0]?.node ?? '', title: text(viewLog.about?.title ?? ''), cwd: viewLog.about?.cwd ?? '',
      each: viewLog.about?.each === true, records, seats, tasks, paused: viewLog.paused, deleted: viewLog.deleted,
      finished: allFinished, over: tasks.length > 0 && done === tasks.length, done,
      question: tasks.find(task => task.state === 'need') ?? null,
      createdAt: records[0]?.time ?? 0, updatedAt: records[records.length - 1]?.time ?? 0,
      files, spread, away,
    };
  });

  // ── cells: one per agent and session, plus room seats that have none ───────
  const sessionCell = new Map();
  const found = [];
  for (const device of devices) for (const agent of device.agents) {
    const mine = sessions.filter(session => session.host === device.id && session.agent === agent.id);
    const working = mine.filter(session => session.busy || session.waiting || session.room != null);
    const primary = `${device.id}/${agent.id}`;
    found.push({ id: primary, device: device.index, agent: agent.id, name: agent.label || agent.id, session: working[0] ?? null });
    for (const [n, session] of working.entries()) {
      const cid = n === 0 ? primary : `${device.id}/${session.key}`;
      sessionCell.set(session.key, cid);
      if (n > 0) found.push({ id: cid, device: device.index, agent: agent.id, name: agent.label || agent.id, session });
    }
    for (const session of mine) if (!sessionCell.has(session.key)) sessionCell.set(session.key, primary);
  }
  for (const session of sessions) {
    if (sessionCell.has(session.key)) continue;
    sessionCell.set(session.key, `${session.host}/${session.agent}`);
    if (!found.some(f => f.id === sessionCell.get(session.key))) found.push({ id: sessionCell.get(session.key), device: devices.find(d => d.id === session.host)?.index ?? 0, agent: session.agent, name: session.label || session.agent, session });
  }

  const seatCell = new Map(); // cell id -> { room, seat }
  for (const room of roomDrafts) {
    room.cells = {};
    for (const seat of room.seats) {
      const session = sessionBySeat.get(`${room.id}/${seat.id}`);
      const cid = session
        ? (sessionCell.get(session.key) ?? `${seat.node ?? room.host}/${session.key}`)
        : `${room.host || seat.node}/room/${room.id}/${seat.id}`;
      room.cells[seat.id] = cid;
      seatCell.set(cid, { room, seat });
    }
  }

  const heldByCell = new Map();
  for (const room of roomDrafts) for (const seat of room.seats) {
    const task = room.tasks.find(t => t.who === seat.id && (t.state === 'doing' || t.state === 'need')) ?? null;
    if (task) heldByCell.set(room.cells[seat.id], { task, room: room.id });
  }

  const youName = tr('zh', 'hiveYou');
  const cells = [{ id: 'you', device: -1, host: '', agent: 'you', name: youName, label: youName, busy: false, waiting: false, asked: false, asks: [], history: [], isYou: true }];
  const seen = new Set(['you']);

  for (const f of found) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    const held = heldByCell.get(f.id);
    const seat = seatCell.get(f.id)?.seat ?? null;
    const session = until == null ? f.session : null;
    const device = devices[f.device];
    const mode = session?.mode ?? seat?.mode ?? device.defaultModes?.[f.agent] ?? null;
    const cwd = (typeof session?.cwd === 'string' && session.cwd !== '' ? session.cwd : null) ?? seat?.cwd ?? null;
    cells.push({
      id: f.id, device: f.device, host: device.id, agent: f.agent,
      name: seat?.name || f.name, label: seat?.label || f.name,
      ...(f.session?.key ? { key: f.session.key } : {}),
      busy: until == null ? session?.busy === true : held?.task?.state === 'doing',
      waiting: held?.task?.state === 'need' || (until == null && session?.waiting === true),
      asked: false,
      asks: until == null ? list(session?.asks) : [],
      ...(session?.doing ? { doing: session.doing } : {}),
      ...(session?.still != null ? { still: session.still } : {}),
      ...(held?.task ? { task: held.task } : {}),
      ...(held?.room || session?.room ? { room: held?.room ?? session.room } : {}),
      ...(seat?.id ?? session?.seat ? { seat: seat?.id ?? session?.seat } : {}),
      ...(mode != null ? { mode } : {}), ...(session?.model ?? seat?.model ? { model: session?.model ?? seat?.model } : {}),
      ...(session?.effort ?? seat?.effort ? { effort: session?.effort ?? seat?.effort } : {}),
      ...(cwd ? { cwd } : {}),
      history: list(session?.history), isYou: false,
    });
  }

  // Seats on a reachable device that no agent cell covers: read-only until woken.
  for (const room of roomDrafts) for (const seat of room.seats) {
    const cid = room.cells[seat.id];
    if (seen.has(cid)) continue;
    seen.add(cid);
    const held = heldByCell.get(cid);
    cells.push({
      id: cid, device: -1, host: room.host || seat.node, agent: seat.agent,
      name: seat.name || seat.label || seat.agent, label: seat.label ?? seat.agent,
      busy: until != null && held?.task?.state === 'doing',
      waiting: held?.task?.state === 'need', asked: false, asks: [],
      ...(held?.task ? { task: held.task } : {}), room: room.id, seat: seat.id, history: [], isYou: false,
      ...(seat.mode != null ? { mode: seat.mode } : {}), ...(seat.model != null ? { model: seat.model } : {}),
      ...(seat.effort != null ? { effort: seat.effort } : {}), ...(seat.cwd ? { cwd: seat.cwd } : {}),
    });
  }

  // ── talk, and who is being asked ──────────────────────────────────────────
  const talk = list(raw.talk)
    .filter(entry => until == null || num(entry.time) <= until)
    .map(entry => ({ time: num(entry.time), from: text(entry.from), to: text(entry.to), kind: text(entry.kind), text: text(entry.text), ...(entry.ask != null ? { ask: entry.ask } : {}) }))
    .sort((a, b) => a.time - b.time);
  const answered = new Set(talk.filter(entry => entry.kind === 'answer' || entry.kind === 'noAnswer').map(entry => entry.ask));
  const asked = new Set();
  if (until == null) for (const entry of talk) if (entry.kind === 'ask' && !answered.has(entry.ask)) asked.add(sessionCell.get(entry.to));
  for (const cell of cells) if (asked.has(cell.id) && cell.busy) cell.asked = true;

  // ── events from room records (hive_state.dart _eventsOf, compressed) ───────
  const events = [];
  for (const room of roomDrafts) {
    const seatToCell = room.cells;
    const cellOfSeat = seat => (seat === 'you' ? 'you' : seatToCell[seat]);
    for (const record of room.records) {
      const from = cellOfSeat(record.by);
      if (!from) continue;
      const push = (kind, textValue, extra = {}) => events.push({
        id: record.id, time: record.time ?? 0, kind, room: room.id, title: extra.title ?? '',
        by: extra.by ?? from, text: textValue, ...(extra.to ? { to: extra.to } : {}), ...(extra.task ? { task: extra.task } : {}),
        ...(extra.ask ? { ask: true } : {}), ...(extra.about ? { about: extra.about } : {}), ...(extra.all ? { all: true } : {}),
      });
      if (record.say) {
        const to = list(record.to).map(cellOfSeat).filter(Boolean);
        push('say', record.say, {
          ...(to.length ? { to } : {}), all: to.length === 0, ask: record.kind === 'ask', about: record.ask,
        });
        continue;
      }
      if (record.trouble != null) push('trouble', record.trouble);
      if (record.afresh) push('afresh', '');
      const change = record.change;
      const task = room.tasks.find(each => each.id === record.task);
      if (!change || !task) continue;
      const who = cellOfSeat(change.who) ?? cellOfSeat(task.who) ?? from;
      if (change.state === 'doing' && room.each) continue;
      if (change.state === 'done' && room.each) {
        push('say', task.result ?? '', { by: from, to: ['you'] });
      } else if (change.state === 'doing' && change.who != null) push('claim', task.title, { by: who, title: task.title, task: task.id });
      else if (change.state === 'done') push('done', task.title, { title: task.title, task: task.id });
      else if (change.state === 'need') push('need', change.question ?? task.title, { title: task.title, task: task.id });
      else if (change.state === 'open') push('back', task.title, { title: task.title, task: task.id });
      else if (change.state === undefined && Number.isInteger(change.step)) push('step', change.step < (task.steps?.length ?? 0) ? task.steps[change.step] : task.title, { title: task.title, task: task.id });
    }
  }
  events.sort((a, b) => b.time - a.time);
  for (const room of roomDrafts) room._events = events.filter(event => event.room === room.id);

  const agents = [];
  for (const device of devices) for (const agent of device.agents) agents.push({ id: agent.id, label: agent.label, host: device.id });

  const model = new HiveModel({
    now, until,
    devices: devices.map(device => ({ id: device.id, name: device.name, agents: device.agents.map(agent => agent.id), sessions: device.sessions.map(session => text(session.key)), files: device.files })),
    agents, sessions, cells, rooms: roomDrafts, events, talk,
  });
  for (const room of roomDrafts) {
    room.digest = deriveDigest(room, { model, now, lang: 'zh' });
    room.chronicle = deriveChronicle(room, { model });
  }
  return model;
}

// ── derived helpers (hive_state.dart / room_chronicle.dart) ─────────────────

/** How full the cell of [cell] stands (hive_comb.dart hiveLevel). */
export function hiveLevel(cell) {
  if (!cell?.task) return cell?.busy ? 0.1 : 0;
  const task = cell.task;
  return (task.step + 0.35) / ((task.steps?.length || 1) + 0.35);
}

/** Everything that waits for the person in [model] (hive_ask.dart hiveAsksOf). */
export function hiveAsksOf(model, { room = null, cell = null } = {}) {
  const out = [];
  for (const each of model.cells) {
    if (room != null && each.room !== room) continue;
    if (cell != null && each.id !== cell) continue;
    for (const ask of each.asks ?? []) out.push({
      id: ask.id, cell: each.id, agent: each.agent, name: each.name,
      where: '', permission: ask.kind === 'permission', title: ask.title,
      ...(ask.text != null ? { text: ask.text } : {}), options: ask.options ?? [], free: ask.free === true,
    });
  }
  return out;
}

/** Cells of [room] that stand still waiting for the person. */
export function heldUp(model, room) {
  return model.cells.filter(cell => cell.room === room.id && cell.waiting && cell.task?.state !== 'need' && room.cells?.[cell.seat] === cell.id);
}

/** Where [room] stands still with work left (hive_state.dart HiveModel.stuck). */
export function stuck(model, room, now) {
  if (room.paused || now - room.updatedAt < 90_000 || room.question != null || heldUp(model, room).length) return null;
  if (model.cells.some(cell => cell.room === room.id && cell.busy)) return null;
  const away = new Set((room.away ?? []).map(seat => seat.id));
  if (room.tasks.some(task => task.state === 'doing' && away.has(task.who))) return null;
  return room.tasks.find(task => task.state !== 'done') ?? null;
}

/** The cells that work with [id] in any room (hive_state.dart matesOf). */
export function matesOf(model, id) {
  const out = new Set();
  for (const room of model.rooms) {
    if (Object.values(room.cells ?? {}).includes(id)) for (const cellId of Object.values(room.cells)) out.add(cellId);
  }
  out.delete(id);
  return out;
}

export function busyCount(model) { return model.cells.filter(cell => cell.busy).length; }

/** "3 分钟没动静" once [session] has been quiet (null when it has not). */
export function isQuiet(session, now = Date.now()) {
  if (!(Number(session?.still) > 0)) return null;
  return tr('zh', 'hiveStill', { minutes: hiveStillMinutes(Number(session.still), now) });
}

/** RoomDigest — the few lines a room side panel leads with (room_chronicle.dart of). */
export function deriveDigest(room, { model = null, lang = 'zh', now = Date.now() } = {}) {
  const tasks = room.tasks ?? [];
  const seatName = id => room.seats?.find(seat => seat.id === id)?.name || room.seats?.find(seat => seat.id === id)?.label || '';
  const yours = [], held = [];
  for (const task of tasks) if (task.state === 'need') yours.push(headline(task.question) || task.title);
  if (model) for (const ask of hiveAsksOf(model, { room: room.id })) yours.push(`${ask.name}：${ask.title}`);
  if (model) for (const cell of heldUp(model, room)) if (!(cell.asks?.length)) yours.push(tr(lang, 'roomHeldUp', { agent: cell.name }));
  if (room.paused) held.push(tr(lang, 'roomPaused'));
  for (const task of tasks) if (task.state === 'doing') {
    const cellId = room.cells?.[task.who];
    const since = model?.cells.find(cell => cell.id === cellId)?.still;
    if (Number(since) > 0) held.push(tr(lang, 'roomDigestSilent', { agent: seatName(task.who), task: task.title, minutes: hiveStillMinutes(Number(since), now) }));
  }
  if (model) {
    const st = stuck(model, room, now);
    if (st) held.push(tr(lang, 'roomStuck', { task: st.title }));
  }
  if (room.away?.length) held.push(tr(lang, 'roomAway', { agents: room.away.map(seat => seat.name || seat.label).join('、') }));
  let waited = 0;
  for (const task of tasks) {
    if (task.state !== 'open') continue;
    const other = (task.needs ?? []).map(id => tasks.find(each => each.id === id)).find(each => each && each.state !== 'done');
    if (other && waited < 2) { held.push(tr(lang, 'roomDigestWaits', { task: task.title, other: other.title })); waited++; }
  }
  const done = tasks.filter(task => task.state === 'done').sort((a, b) => b.time - a.time)
    .map(task => task.title + (headline(task.result) ? ` — ${headline(task.result)}` : ''));
  return { yours, held, done };
}

/** RoomChronicle — bursts of talk and work, newest first (room_chronicle.dart _entries). */
export function deriveChronicle(room, { model = null } = {}) {
  const BURST = 5 * 60_000, IDLE = 30 * 60_000;
  const source = (room._events ?? []).slice().sort((a, b) => a.time - b.time);
  const groups = [];
  for (const event of source) {
    const talk = event.kind === 'say';
    const last = groups[groups.length - 1];
    if (last && last.talk === talk && event.time - last.events[last.events.length - 1].time <= BURST) last.events.push(event);
    else groups.push({ talk, events: [event] });
  }
  const nameOf = id => model?.cells.find(cell => cell.id === id)?.name || id;
  const out = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i], first = group.events[0], last = group.events[group.events.length - 1];
    const texts = group.events.filter(event => event.kind !== 'step').slice(-4).map(event => event.text || event.title).filter(Boolean);
    out.push({
      time: first.time, end: last.time, work: !group.talk,
      text: texts.length ? texts.join(' · ') : (group.events.length ? '' : ''),
      count: group.events.length, gap: false,
      by: [...new Set(group.events.map(event => nameOf(event.by)))].join('、'),
      events: group.events,
    });
    if (i > 0) {
      const gap = first.time - groups[i - 1].events[groups[i - 1].events.length - 1].time;
      if (gap >= IDLE) out.push({ time: groups[i - 1].events[groups[i - 1].events.length - 1].time, end: first.time, work: false, text: tr('zh', 'roomChronicleGap', { span: roomSpan(0, gap) }), count: 0, gap: true, by: '', events: [] });
    }
  }
  return out;
}

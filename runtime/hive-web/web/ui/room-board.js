// A room's tasks, pinned over what is said in it. One line each: how far, what, who. A tap
// opens one: its steps, what came of it, and a line to add a word for whoever does it, or
// whom to give it to while nobody has it. Also adds a task and answers a task's question.
import { el, icon, syncChildren } from '../lib/dom.js';
import { agoText } from './room-talk.js';
import { agentIcon } from '../lib/brand.js';
import { hiveStillMinutes } from '../lib/state/hive-model.js';

const L = (ctx, key, params) => (typeof ctx.t === 'function' ? ctx.t(key, params ?? {}) : key);

function segBar(box, room) {
  box.textContent = '';
  for (const task of room.tasks ?? []) {
    const seg = el('span', 'rm-seg rm-seg-' + (task.state || 'open'));
    const part = task.state === 'done' ? 1 : (task.steps?.length ? (task.step ?? 0) / task.steps.length : 0);
    seg.style.setProperty('--part', String(part));
    box.append(seg);
  }
}

function seatName(seat) {
  return seat?.name || seat?.label || seat?.agent || seat?.id || '';
}

function cellFor(model, room, seatId) {
  const id = room.cells?.[seatId];
  return (model.cells ?? []).find((c) => c.id === id) ?? null;
}

// The same question can appear above the composer, in the dock and in the desktop board.
export function createRoomAnswer(ctx, roomId) {
  const pending = new Set();
  return async (task, text) => {
    if (pending.has(task)) return false;
    pending.add(task);
    try { await ctx.call('room-answer', { room: roomId, task, text }); return true; }
    catch { return false; }
    finally { pending.delete(task); }
  };
}

/** A text row that sends on Enter or the send key. */
function inputRow(ctx, placeholder, onSubmit, onSent) {
  const row = el('div', 'rm-input-row');
  const input = el('input', 'rm-input');
  input.type = 'text';
  input.placeholder = placeholder;
  const send = el('button', 'rm-send-inline');
  send.type = 'button';
  send.setAttribute('aria-label', L(ctx, 'hiveSend'));
  send.append(icon('send', 14));
  const go = async () => {
    const draft = input.value;
    const text = draft.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    try {
      if (await onSubmit(text) && input.value === draft) {
        input.value = '';
        onSent?.();
      }
    } finally { send.disabled = false; }
  };
  send.addEventListener('click', go);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
  row.append(input, send);
  return row;
}

export function createRoomBoard(ctx, roomId, opts = {}) {
  const root = el('section', 'rm-board' + (opts.bare ? ' rm-board-bare' : ''));
  let model = null, room = null;
  let openId = null;
  let folded = !!opts.folded;
  const answer = opts.answer ?? createRoomAnswer(ctx, roomId);
  let rows = new Map();

  function taskInput(task, placeholder, submit) {
    const item = rows.get(task.id);
    item.submit = submit;
    item.editor ??= inputRow(ctx, placeholder, text => item.submit(text));
    item.editor.querySelector('input').placeholder = placeholder;
    return item.editor;
  }

  const call = async (op, params) => {
    try { await ctx.call(op, params); return true; } catch { return false; }
  };

  const progress = el('span', 'rm-board-progress');
  const segments = el('span', 'rm-segments');
  const foldBtn = el('button', 'rm-board-fold');
  if (!opts.bare) {
    foldBtn.type = 'button';
    foldBtn.append(icon('chevron', 14));
    foldBtn.addEventListener('click', () => { folded = !folded; render(); });
    root.append(el('div', 'rm-board-head', el('span', 'rm-board-title', L(ctx, 'roomBoard')), progress, foldBtn), segments);
  }

  // Keep the add editor mounted independently of the live task list, including during a submit.
  const list = el('div', 'rm-board-list');
  const addBtn = el('button', 'rm-add-task', icon('plus', 14), el('span', '', L(ctx, 'roomAddTask')));
  const addWrap = el('div', 'rm-board-add', addBtn);
  addBtn.type = 'button';
  addBtn.addEventListener('click', () => {
    const row = inputRow(ctx, L(ctx, 'roomNewTask'),
      title => call('room-add', { room: roomId, title }), () => addWrap.replaceChildren(addBtn));
    addWrap.replaceChildren(row);
    row.querySelector('input').focus();
  });
  root.append(list, addWrap);

  function render() {
    root.hidden = !room;
    if (!room) return;
    const tasks = room.tasks ?? [];
    if (!opts.bare) {
      const done = room.done ?? tasks.filter((t) => t.state === 'done').length;
      progress.textContent = L(ctx, 'roomProgress', { total: tasks.length, done });
      foldBtn.setAttribute('aria-expanded', String(!folded));
      segBar(segments, room);
    }
    addWrap.hidden = folded;
    list.hidden = folded || !tasks.length;
    // Reattaching even the same input commits an in-progress IME composition. Keep
    // every ancestor mounted until the task disappears or its editor changes role.
    rows = new Map(tasks.map(({ id, state }) => {
      const item = rows.get(id);
      return [id, item && item.state === state ? item : createRow(id, state)];
    }));
    if (!folded) syncChildren(list, tasks.map(task => taskRow(task, tasks)));
  }

  function createRow(id, state) {
    const row = el('button', 'rm-task-row');
    row.type = 'button';
    row.dataset.task = id;
    row.addEventListener('click', () => { openId = openId === id ? null : id; render(); });
    return { state, row, holder: el('div', 'rm-task-holder', row) };
  }

  function taskRow(task, tasks) {
    const { holder, row } = rows.get(task.id);
    const open = openId === task.id;
    row.classList.toggle('is-open', open);
    row.setAttribute('aria-expanded', String(open));
    const check = el('span', 'rm-task-check rm-task-check-' + (task.state || 'open'), task.state === 'done' ? '✓' : task.state === 'need' ? '!' : '');
    const title = el('span', 'rm-task-title', task.title || '');
    const stateText = stateOf(task, tasks);
    const state = el('span', 'rm-task-state' + (task.state === 'need' ? ' rm-task-state-need' : ''), stateText);
    row.replaceChildren(check, title, state);
    const seat = (room.seats ?? []).find((s) => s.id === task.who);
    if (seat) row.append(el('span', 'rm-task-seat', agentIcon(seat.agent, 16)));
    syncChildren(holder, open ? [row, taskMore(task)] : [row]);
    return holder;
  }

  function stateOf(task, tasks) {
    const now = model.now ?? Date.now();
    if (task.state === 'done') return agoText(ctx, task.time, now);
    if (task.state === 'need') return L(ctx, 'roomYourCall');
    if (task.state === 'doing') {
      const seat = (room.seats ?? []).find((s) => s.id === task.who);
      const cell = seat ? cellFor(model, room, seat.id) : null;
      if ((task.step ?? 0) > 0 && !(Number(cell?.still) > 0)) return `${task.step}/${task.steps?.length ?? 0}`;
      if (Number(cell?.still) > 0) return L(ctx, 'hiveStill', { minutes: hiveStillMinutes(Number(cell.still), now) });
      return L(ctx, 'hiveBusy');
    }
    const waits = (task.needs ?? []).map((id) => tasks.find((t) => t.id === id)).filter((t) => t && t.state !== 'done');
    return waits.length ? L(ctx, 'roomWaitsFor', { task: waits[0].title }) : L(ctx, 'roomNobody');
  }

  function taskMore(task) {
    const box = rows.get(task.id).more ??= el('div', 'rm-task-more');
    const children = [];
    if ((task.steps ?? []).length) {
      const list = el('ol', 'rm-steps');
      (task.steps ?? []).forEach((step, i) => {
        const li = el('li', 'rm-step' + (i < (task.step ?? 0) ? ' is-done' : i === (task.step ?? 0) && task.state === 'doing' ? ' is-now' : ''), step);
        list.append(li);
      });
      children.push(list);
    }
    if (task.details && task.state !== 'done') children.push(el('p', 'rm-task-details', task.details));
    if (task.result) children.push(el('p', 'rm-task-result', task.result));
    if (task.state === 'done' && task.since != null) {
      children.push(el('p', 'rm-task-took', L(ctx, 'roomTook', {
        agent: seatName((room.seats ?? []).find((s) => s.id === task.who)),
        minutes: Math.max(1, Math.floor((task.time - task.since) / 60000)),
      })));
    }
    if ((task.made ?? []).length) {
      const made = el('div', 'rm-made');
      for (const file of task.made) {
        const name = String(file.path ?? '').split(/[\\/]/).pop() || file.path || 'file';
        const chip = el('button', 'rm-made-chip');
        chip.type = 'button';
        chip.textContent = name;
        chip.title = file.path || name;
        chip.addEventListener('click', () => ctx.showFile?.(roomId, file, task.id));
        made.append(chip);
      }
      children.push(made);
    }

    if (task.state === 'need') children.push(questionBlock(task));
    if (task.state === 'open') {
      const assign = el('div', 'rm-assign');
      assign.append(el('span', 'rm-assign-label', L(ctx, 'roomGiveTo')));
      for (const seat of room.seats ?? []) {
        if ((room.tasks ?? []).some((t) => t.who === seat.id && (t.state === 'doing' || t.state === 'need'))) continue;
        const mark = el('button', 'rm-assign-mark');
        mark.type = 'button';
        mark.title = seatName(seat);
        mark.setAttribute('aria-label', seatName(seat));
        mark.append(agentIcon(seat.agent, 18));
        mark.addEventListener('click', () => call('room-assign', { room: roomId, task: task.id, to: seat.id }));
        assign.append(mark);
      }
      children.push(assign);
    }
    if (task.state === 'doing') {
      const seat = (room.seats ?? []).find((s) => s.id === task.who);
      if (seat) {
        children.push(taskInput(task, L(ctx, 'roomAddTo', { agent: seatName(seat) }), text =>
          call('room-say', { room: roomId, text: L(ctx, 'roomAbout', { task: task.title, text }), to: seat.id })));
      }
    }
    syncChildren(box, children);
    return box;
  }

  function questionBlock(task) {
    const box = rows.get(task.id).question ??= el('div', 'rm-question');
    const children = [el('p', 'rm-question-title', task.question || task.title || '')];
    const opts = Array.isArray(task.options) ? task.options : [];
    if (opts.length) {
      const choices = el('div', 'rm-choices');
      for (const option of opts) {
        const label = typeof option === 'string' ? option : option?.label ?? String(option);
        const btn = el('button', 'rm-choice');
        btn.type = 'button';
        btn.textContent = label;
        btn.addEventListener('click', () => answer(task.id, label));
        choices.append(btn);
      }
      children.push(choices);
    }
    children.push(taskInput(task, L(ctx, 'hiveAskOwnWords'), text => answer(task.id, text)));
    syncChildren(box, children);
    return box;
  }

  function update(nextModel) {
    model = nextModel;
    room = (model.rooms ?? []).find((r) => r.id === roomId) ?? null;
    render();
  }

  render();
  return { el: root, update, destroy() { root.textContent = ''; } };
}

export default createRoomBoard;

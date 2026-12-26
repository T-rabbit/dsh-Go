// A room's tasks, pinned over what is said in it. One line each: how far, what, who. A tap
// opens one: its steps, what came of it, and a line to add a word for whoever does it, or
// whom to give it to while nobody has it. Also adds a task and answers a task's question.
import { el, icon } from '../lib/dom.js';
import { agoText } from './room-talk.js';
import { agentIcon } from '../lib/brand.js';

const L = (ctx, key, params) => (typeof ctx.t === 'function' ? ctx.t(key, params ?? {}) : key);

function segBar(room) {
  const box = el('span', 'rm-segments');
  for (const task of room.tasks ?? []) {
    const seg = el('span', 'rm-seg rm-seg-' + (task.state || 'open'));
    const part = task.state === 'done' ? 1 : (task.steps?.length ? (task.step ?? 0) / task.steps.length : 0);
    seg.style.setProperty('--part', String(part));
    box.append(seg);
  }
  return box;
}

function seatName(seat) {
  return seat?.name || seat?.label || seat?.agent || seat?.id || '';
}

function cellFor(model, room, seatId) {
  const id = room.cells?.[seatId];
  return (model.cells ?? []).find((c) => c.id === id) ?? null;
}

/** A text row that sends on Enter or the send key. */
function inputRow(ctx, placeholder, onSubmit, focusKey, initial = '') {
  const row = el('div', 'rm-input-row');
  const input = el('input', 'rm-input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.value = initial;
  input.dataset.focusKey = focusKey;
  const send = el('button', 'rm-send-inline');
  send.type = 'button';
  send.setAttribute('aria-label', L(ctx, 'hiveSend'));
  send.append(icon('send', 14));
  const go = () => {
    const text = input.value.trim();
    if (!text) return;
    Promise.resolve(onSubmit(text)).then((ok) => { if (ok) input.value = ''; });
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
  let adding = false;
  let addText = '';
  const sayDraft = new Map();
  const answerDraft = new Map();
  let wantFocus = null;

  const call = async (op, params) => {
    try { await ctx.call(op, params); return true; } catch { return false; }
  };

  function render() {
    const active = document.activeElement;
    const activeKey = active && root.contains(active) ? active.dataset?.focusKey || null : null;
    root.textContent = '';
    if (!room) return;
    const tasks = room.tasks ?? [];
    const done = room.done ?? tasks.filter((t) => t.state === 'done').length;

    if (!opts.bare) {
      const head = el('div', 'rm-board-head');
      const title = el('span', 'rm-board-title', L(ctx, 'roomBoard'));
      const progress = el('span', 'rm-board-progress', L(ctx, 'roomProgress', { total: tasks.length, done }));
      const foldBtn = el('button', 'rm-board-fold');
      foldBtn.type = 'button';
      foldBtn.setAttribute('aria-expanded', String(!folded));
      foldBtn.append(icon('chevron', 14));
      foldBtn.addEventListener('click', () => { folded = !folded; render(); });
      head.append(title, progress, foldBtn);
      root.append(head);
      root.append(segBar(room));
      if (folded) return;
    }

    const list = el('div', 'rm-board-list');
    for (const task of tasks) list.append(taskRow(task, tasks));
    if (tasks.length) root.append(list);

    {
      const addWrap = el('div', 'rm-board-add');
      if (!adding) {
        const addBtn = el('button', 'rm-add-task');
        addBtn.type = 'button';
        addBtn.append(icon('plus', 14), el('span', '', L(ctx, 'roomAddTask')));
        addBtn.addEventListener('click', () => { adding = true; addText = ''; wantFocus = 'rm-add-task'; render(); });
        addWrap.append(addBtn);
      } else {
        const row = inputRow(ctx, L(ctx, 'roomNewTask'), async (text) => {
          const ok = await call('room-add', { room: roomId, title: text });
          if (ok) { adding = false; addText = ''; render(); }
          return ok;
        }, 'rm-add-task', addText);
        row.querySelector('input').addEventListener('input', (e) => { addText = e.target.value; });
        addWrap.append(row);
      }
      root.append(addWrap);
    }
    const wanted = activeKey || wantFocus;
    wantFocus = null;
    if (wanted) focusByKey(wanted);
  }

  function focusByKey(key) {
    for (const node of root.querySelectorAll('[data-focus-key]')) {
      if (node.dataset.focusKey === key) {
        node.focus();
        try { if (node.setSelectionRange && node.value != null) node.setSelectionRange(node.value.length, node.value.length); } catch { /* noop */ }
        return;
      }
    }
  }

  function taskRow(task, tasks) {
    const holder = el('div', 'rm-task-holder');
    const open = openId === task.id;
    const row = el('button', 'rm-task-row' + (open ? ' is-open' : ''));
    row.type = 'button';
    row.setAttribute('aria-expanded', String(open));
    row.dataset.task = task.id;
    const check = el('span', 'rm-task-check rm-task-check-' + (task.state || 'open'), task.state === 'done' ? '✓' : task.state === 'need' ? '!' : '');
    const title = el('span', 'rm-task-title', task.title || '');
    const stateText = stateOf(task, tasks);
    const state = el('span', 'rm-task-state' + (task.state === 'need' ? ' rm-task-state-need' : ''), stateText);
    row.append(check, title, state);
    const seat = (room.seats ?? []).find((s) => s.id === task.who);
    if (seat) row.append(el('span', 'rm-task-seat', agentIcon(seat.agent, 16)));
    row.addEventListener('click', () => { openId = openId === task.id ? null : task.id; render(); });
    holder.append(row);
    if (open) holder.append(taskMore(task, tasks));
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
      if (Number(cell?.still) > 0) return L(ctx, 'hiveStill', { minutes: Math.max(1, Math.round(Number(cell.still) / 60000)) });
      return L(ctx, 'hiveBusy');
    }
    const waits = (task.needs ?? []).map((id) => tasks.find((t) => t.id === id)).filter((t) => t && t.state !== 'done');
    return waits.length ? L(ctx, 'roomWaitsFor', { task: waits[0].title }) : L(ctx, 'roomNobody');
  }

  function taskMore(task, tasks) {
    const box = el('div', 'rm-task-more');
    if ((task.steps ?? []).length) {
      const list = el('ol', 'rm-steps');
      (task.steps ?? []).forEach((step, i) => {
        const li = el('li', 'rm-step' + (i < (task.step ?? 0) ? ' is-done' : i === (task.step ?? 0) && task.state === 'doing' ? ' is-now' : ''), step);
        list.append(li);
      });
      box.append(list);
    }
    if (task.details && task.state !== 'done') box.append(el('p', 'rm-task-details', task.details));
    if (task.result) box.append(el('p', 'rm-task-result', task.result));
    if (task.state === 'done' && task.since != null) {
      box.append(el('p', 'rm-task-took', L(ctx, 'roomTook', {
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
      box.append(made);
    }

    if (task.state === 'need') box.append(questionBlock(task));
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
      box.append(assign);
    }
    if (task.state === 'doing') {
      const seat = (room.seats ?? []).find((s) => s.id === task.who);
      if (seat) {
        const draft = sayDraft.get(task.id) ?? '';
        const row = inputRow(ctx, L(ctx, 'roomAddTo', { agent: seatName(seat) }), async (text) => {
          const ok = await call('room-say', { room: roomId, text: L(ctx, 'roomAbout', { task: task.title, text }), to: seat.id });
          if (ok) sayDraft.delete(task.id);
          return ok;
        }, 'rm-say-' + task.id, draft);
        row.querySelector('input').addEventListener('input', (e) => sayDraft.set(task.id, e.target.value));
        box.append(row);
      }
    }
    return box;
  }

  function questionBlock(task) {
    const box = el('div', 'rm-question');
    box.append(el('p', 'rm-question-title', task.question || task.title || ''));
    const opts = Array.isArray(task.options) ? task.options : [];
    if (opts.length) {
      const choices = el('div', 'rm-choices');
      for (const option of opts) {
        const label = typeof option === 'string' ? option : option?.label ?? String(option);
        const btn = el('button', 'rm-choice');
        btn.type = 'button';
        btn.textContent = label;
        btn.addEventListener('click', () => call('room-answer', { room: roomId, task: task.id, text: label }));
        choices.append(btn);
      }
      box.append(choices);
    }
    const draft = answerDraft.get(task.id) ?? '';
    const row = inputRow(ctx, L(ctx, 'hiveAskOwnWords'), async (text) => {
      const ok = await call('room-answer', { room: roomId, task: task.id, text });
      if (ok) answerDraft.delete(task.id);
      return ok;
    }, 'rm-answer-' + task.id, draft);
    row.querySelector('input').addEventListener('input', (e) => answerDraft.set(task.id, e.target.value));
    box.append(row);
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

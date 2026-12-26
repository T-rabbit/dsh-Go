// 蜂巢地图上点中一个格 / 一台设备后，从页脚长出来的那张面板。
// cell 面板：名字、状态、它在做的任务与步数、在做甚、进入对话；device 面板：该设备的格列表。
// 下拖可关（hive_panel.dart:178-185 的 Web 版）。

import { el, icon } from '../lib/dom.js';
import { tx, listOf } from './hive-news.js';
import { seatName } from './hive-rooms.js';

function cellStateText(ctx, cell) {
  if (cell.isYou) return tx(ctx, 'hiveOnline');
  if (cell.waiting) return tx(ctx, 'hiveWaitsForYou');
  if (cell.task) return cell.task.title ?? '';
  return cell.busy ? tx(ctx, 'hiveBusy') : tx(ctx, 'hiveIdle');
}

function doingText(doing) {
  if (!doing) return null;
  return doing.title || doing.name || tx(null, 'hiveBusy');
}

function closeButton(ctx, onClose) {
  const b = el('button', 'icon-btn hv-panel__close');
  b.type = 'button';
  b.setAttribute('aria-label', tx(ctx, 'hiveClose'));
  b.append(icon('close', 18));
  b.addEventListener('click', onClose);
  return b;
}

function cellBody(ctx, model, cell, now, opts) {
  const box = el('div', 'hv-panel__body');
  const task = cell.task ?? null;

  if (cell.waiting) {
    box.append(el('p', 'hv-panel__wait', tx(ctx, 'hiveWaitsForYou')));
  }
  if (cell.doing) {
    box.append(el('p', 'hv-panel__doing', `${tx(ctx, 'hiveBusy')} · ${doingText(cell.doing) ?? ''}`));
  }
  if (Number(cell.still) > 0) {
    const minutes = Math.max(1, Math.floor((now - Number(cell.still)) / 60000));
    box.append(el('p', 'hv-panel__still', tx(ctx, 'hiveStill', { minutes })));
  }
  if (task) {
    const t = el('div', 'hv-panel__task');
    t.append(el('div', 'hv-panel__tasktitle', task.title ?? ''));
    const steps = Array.isArray(task.steps) ? task.steps : [];
    if (steps.length) {
      t.append(el('div', 'hv-panel__steps', `${Number(task.step) || 0}/${steps.length}`));
      const list = el('ol', 'hv-panel__steplist');
      steps.forEach((step, index) => {
        const li = el('li', 'hv-panel__step');
        if (index < (Number(task.step) || 0)) li.classList.add('is-done');
        if (index === (Number(task.step) || 0)) li.classList.add('is-now');
        li.append(String(step));
        list.append(li);
      });
      t.append(list);
    }
    if (task.details) t.append(el('p', 'hv-panel__details', task.details));
    if (task.question) t.append(el('p', 'hv-panel__question', task.question));
    if (task.result) t.append(el('p', 'hv-panel__result', task.result));
    box.append(t);
  }
  if (Array.isArray(cell.asks) && cell.asks.length) {
    box.append(el('p', 'hv-panel__asks', `${tx(ctx, 'hiveAsksTitle')} · ${cell.asks.length}`));
  }

  const actions = el('div', 'hv-panel__actions');
  const key = cell.key ?? cell.session ?? null;
  if (key) {
    const open = el('button', 'primary hv-panel__open', tx(ctx, 'hiveOpenChat'));
    open.type = 'button';
    open.addEventListener('click', () => opts.onOpenSession && opts.onOpenSession(key));
    actions.append(open);
  }
  if (cell.room) {
    const room = listOf(model && model.rooms).find((each) => each.id === cell.room);
    const btn = el('button', 'hv-panel__room', room ? room.title ?? cell.room : cell.room);
    btn.type = 'button';
    btn.addEventListener('click', () => opts.onOpenRoom && opts.onOpenRoom(cell.room));
    actions.append(btn);
  }
  if (actions.childNodes.length) box.append(actions);
  return box;
}

function deviceBody(ctx, model, device, opts) {
  const box = el('div', 'hv-panel__body');
  const cells = listOf(model && model.cells).filter((cell) => cell.host === (device.id ?? device.host) && !cell.isYou);
  box.append(el('p', 'hv-panel__devinfo', `${cells.length} · ${device.agents ?? ''}`));
  const list = el('div', 'hv-panel__devcells');
  for (const cell of cells) {
    const item = el('button', 'hv-panel__devcell');
    item.type = 'button';
    item.append(el('span', 'hv-panel__devname', cell.name ?? cell.label ?? cell.agent ?? ''));
    item.append(el('span', 'hv-panel__devstate', cellStateText(ctx, cell)));
    item.addEventListener('click', () => opts.onPick && opts.onPick(cell.id));
    list.append(item);
  }
  box.append(list);
  return box;
}

export function createHivePanel(ctx) {
  const root = el('div', 'hv-panel');
  root.hidden = true;
  let state = { model: null, cell: null, device: null, now: 0, handlers: {} };
  let drag = null;

  function setTranslate(px) {
    root.style.setProperty('transform', `translateY(${Math.max(0, px)}px)`);
  }

  function onPointerDown(event) {
    if (!event.target || !event.target.closest || !event.target.closest('.hv-panel__grip')) return;
    drag = { id: event.pointerId, y: event.clientY };
    try { root.setPointerCapture(event.pointerId); } catch { /* 老浏览器 */ }
    root.classList.add('hv-panel--drag');
  }
  function onPointerMove(event) {
    if (!drag || drag.id !== event.pointerId) return;
    setTranslate(event.clientY - drag.y);
  }
  function onPointerUp(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    drag = null;
    root.classList.remove('hv-panel--drag');
    setTranslate(0);
    if (dy > 36) state.handlers.onClose && state.handlers.onClose();
  }

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerUp);

  function paint() {
    const { model, cell, device, now, handlers } = state;
    root.replaceChildren();
    if (!cell && !device) { root.hidden = true; return; }
    root.hidden = false;
    root.append(el('div', 'hv-panel__grip'));
    const head = el('div', 'hv-panel__head');
    const main = el('div', 'hv-panel__headmain');

    if (cell) {
      const subBits = [];
      if (cell.agent) subBits.push(cell.agent);
      const dev = listOf(model && model.devices).find((each) => (each.id ?? each.host) === cell.host);
      if (dev && dev.name) subBits.push(dev.name);
      subBits.push(cellStateText(ctx, cell));
      main.append(el('div', 'hv-panel__name', cell.name ?? cell.label ?? cell.agent ?? ''));
      main.append(el('div', 'hv-panel__sub', subBits.filter(Boolean).join(' · ')));
    } else {
      main.append(el('div', 'hv-panel__name', device.name ?? device.id ?? ''));
      main.append(el('div', 'hv-panel__sub', tx(ctx, 'hiveConnected')));
    }
    head.append(main, closeButton(ctx, () => handlers.onClose && handlers.onClose()));
    root.append(head);

    if (cell) root.append(cellBody(ctx, model, cell, now, handlers));
    else if (device) root.append(deviceBody(ctx, model, device, handlers));
  }

  function update(next) {
    state = { ...state, ...next, handlers: { ...state.handlers, ...(next.handlers ?? {}) } };
    paint();
  }

  return {
    el: root,
    update,
    destroy() {
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('pointercancel', onPointerUp);
      root.remove();
    },
  };
}

export default createHivePanel;

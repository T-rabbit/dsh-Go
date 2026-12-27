// 蜂巢地图上点中一个格 / 一台设备后，从页脚长出来的那张面板。
// 对齐手机端体验：展示 Agent 头像、权限徽章、状态、「新对话」按钮与快捷发送条；
// 下拖顶部把手可关，5 秒时钟刷新时保留输入框焦点与草稿。

import { el, icon } from '../lib/dom.js';
import { avatarFor } from '../lib/brand.js';
import { tx, listOf } from './hive-news.js';
import { TR } from './room-chronicle.js';

function modeLabel(ctx, mode) {
  switch (mode) {
    case 'default': return TR(ctx, '每次询问', 'Ask');
    case 'auto': return TR(ctx, '默认', 'Auto');
    case 'acceptEdits': return TR(ctx, '自动编辑', 'Accept edits');
    case 'plan': return TR(ctx, '计划', 'Plan');
    case 'read-only': return TR(ctx, '只读', 'Read-only');
    case 'bypassPermissions':
    case 'full-access': return TR(ctx, '完全访问', 'Full access');
    default: return mode ? String(mode) : TR(ctx, '默认', 'Default');
  }
}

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

function deviceAgentsText(device) {
  const list = Array.isArray(device?.agents) ? device.agents : [];
  return list
    .map((a) => (typeof a === 'string' ? a : (a?.label || a?.id || '')))
    .filter(Boolean)
    .join(' · ');
}

function closeButton(ctx, onClose) {
  const b = el('button', 'icon-btn hv-panel__close');
  b.type = 'button';
  b.setAttribute('aria-label', tx(ctx, 'hiveClose'));
  b.append(icon('close', 18));
  b.addEventListener('click', onClose);
  return b;
}

function buildCellBody(ctx, model, cell, now, opts) {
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

function buildDeviceBody(ctx, model, device, opts) {
  const box = el('div', 'hv-panel__body');
  const cells = listOf(model && model.cells).filter((cell) => cell.host === (device.id ?? device.host) && !cell.isYou);
  const summary = deviceAgentsText(device);
  box.append(el('p', 'hv-panel__devinfo', summary ? `${cells.length} · ${summary}` : String(cells.length)));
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
  const grip = el('div', 'hv-panel__grip');
  const headBox = el('div', 'hv-panel__head');
  const bodyBox = el('div', 'hv-panel__bodywrap');
  const composerBox = el('div', 'hv-panel__composer');
  composerBox.hidden = true;
  root.append(grip, headBox, bodyBox, composerBox);

  let state = { model: null, cell: null, device: null, now: 0, handlers: {} };
  let drag = null;
  let activeComposerId = null;
  let sending = false;
  const drafts = new Map();
  let composerInput = null;
  let composerSend = null;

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

  function syncSendState() {
    if (!composerSend || !composerInput) return;
    composerSend.disabled = sending || !composerInput.value.trim();
  }

  async function submitQuickSend() {
    const cell = state.cell;
    if (!cell || cell.isYou || !composerInput || sending) return;
    const text = composerInput.value.trim();
    if (!text) return;
    const handler = state.handlers.onQuickSend;
    if (typeof handler !== 'function') return;
    sending = true;
    syncSendState();
    try {
      await handler(cell, text);
      drafts.delete(cell.id);
      if (composerInput && activeComposerId === cell.id) composerInput.value = '';
    } catch {
      /* toast handled by caller */
    } finally {
      sending = false;
      syncSendState();
    }
  }

  function updateComposer(cell) {
    const wantId = cell && !cell.isYou ? cell.id : null;
    if (wantId === activeComposerId) {
      if (composerInput && cell) {
        const displayName = cell.name ?? cell.label ?? cell.agent ?? '';
        composerInput.placeholder = TR(ctx, `对 ${displayName} 说...`, `Message ${displayName}...`);
      }
      syncSendState();
      return;
    }
    activeComposerId = wantId;
    composerBox.replaceChildren();
    composerInput = null;
    composerSend = null;
    if (!wantId) {
      composerBox.hidden = true;
      return;
    }
    const displayName = cell.name ?? cell.label ?? cell.agent ?? '';
    const input = el('input', 'hv-panel__input');
    input.type = 'text';
    input.value = drafts.get(wantId) ?? '';
    input.placeholder = TR(ctx, `对 ${displayName} 说...`, `Message ${displayName}...`);
    input.setAttribute('aria-label', TR(ctx, `对 ${displayName} 发消息`, `Message ${displayName}`));
    input.addEventListener('input', () => {
      drafts.set(wantId, input.value);
      syncSendState();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void submitQuickSend();
      }
    });
    const sendBtn = el('button', 'hv-panel__send');
    sendBtn.type = 'button';
    sendBtn.setAttribute('aria-label', TR(ctx, '发送', 'Send'));
    sendBtn.append(icon('arrowUp', 16));
    sendBtn.addEventListener('click', () => void submitQuickSend());

    composerInput = input;
    composerSend = sendBtn;
    composerBox.append(input, sendBtn);
    composerBox.hidden = false;
    syncSendState();
  }

  function paint() {
    const { model, cell, device, now, handlers } = state;
    if (!cell && !device) {
      root.hidden = true;
      activeComposerId = null;
      composerBox.hidden = true;
      composerBox.replaceChildren();
      headBox.replaceChildren();
      bodyBox.replaceChildren();
      return;
    }
    root.hidden = false;
    headBox.replaceChildren();
    bodyBox.replaceChildren();

    const main = el('div', 'hv-panel__headmain');
    if (cell) {
      const avatar = el('div', 'hv-panel__avatar', avatarFor(cell.agent ?? cell.id, !!cell.isYou, 26));
      headBox.append(avatar);
      const displayName = cell.name ?? cell.label ?? cell.agent ?? '';
      main.append(el('div', 'hv-panel__name', displayName));

      const meta = el('div', 'hv-panel__meta');
      const dev = listOf(model && model.devices).find((each) => (each.id ?? each.host) === cell.host);
      if (dev && dev.name) meta.append(el('span', { class: 'hv-panel__device', title: dev.name }, dev.name));
      if (!cell.isYou) {
        meta.append(el('span', 'hv-panel__pill', modeLabel(ctx, cell.mode)));
      }
      const st = cellStateText(ctx, cell);
      if (st && (cell.isYou || cell.busy || cell.waiting || cell.task)) {
        meta.append(el('span', { class: 'hv-panel__status', title: st }, st));
      }
      main.append(meta);
      headBox.append(main);

      if (!cell.isYou) {
        const newBtn = el('button', 'hv-panel__new', TR(ctx, '新对话', 'New chat'));
        newBtn.type = 'button';
        newBtn.addEventListener('click', () => handlers.onNewChat && handlers.onNewChat(cell));
        headBox.append(newBtn);
      }
      headBox.append(closeButton(ctx, () => handlers.onClose && handlers.onClose()));
      bodyBox.append(buildCellBody(ctx, model, cell, now, handlers));
    } else {
      main.append(el('div', 'hv-panel__name', device.name ?? device.id ?? ''));
      main.append(el('div', 'hv-panel__sub', tx(ctx, 'hiveConnected')));
      headBox.append(main, closeButton(ctx, () => handlers.onClose && handlers.onClose()));
      bodyBox.append(buildDeviceBody(ctx, model, device, handlers));
    }

    updateComposer(cell);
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

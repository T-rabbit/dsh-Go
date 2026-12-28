// 「正在进行」的 live 条：一行一个在忙/等人的人。
// 首页的「正在进行」与群页的 RoomDock 共用这个部件（renderLive）。
// 形状对照 room_live.dart：格 + 名字（+ 任务 · 设备）+ 步骤计数 / 在做什么的一行。

import { el } from '../lib/dom.js';
import { tx } from './hive-news.js';
import { hiveStillMinutes as stillMinutes } from '../lib/state/hive-model.js';

/** hiveLevel（hive_comb.dart:71-75）：有任务的按步数，没任务的在忙给一点蜜。 */
export function hiveLevelOf(cell) {
  const task = cell && cell.task;
  if (!task) return cell && cell.busy ? 0.1 : 0;
  const steps = Array.isArray(task.steps) ? task.steps.length : 0;
  return ((Number(task.step) || 0) + 0.35) / ((steps || 1) + 0.35);
}

export { stillMinutes };

export function stillOf(cell) {
  const ts = Number(cell?.still);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

function doingText(doing) {
  if (!doing) return null;
  if (doing.title) return String(doing.title);
  if (doing.name) return String(doing.name);
  return null;
}

function spanText(ctx, from, to) {
  const minutes = Math.floor((to - from) / 60000);
  if (minutes < 60) return tx(ctx, 'roomSpanMinutes', { minutes });
  return tx(ctx, 'roomSpanHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function liveLine(ctx, raw, onSelect, opts) {
  const cell = raw && raw.cell ? raw.cell : raw;
  const task = (raw && raw.task) || cell.task || null;
  const now = opts.now ?? (ctx && ctx.model && ctx.model.now) ?? Date.now();
  const where = typeof opts.where === 'function' ? opts.where(raw)
    : (raw && typeof raw.where === 'string' ? raw.where : null);

  const cellStill = stillOf(cell);
  const words = cell.waiting
    ? tx(ctx, 'hiveWaitsForYou')
    : cellStill !== null
      ? tx(ctx, 'hiveStill', { minutes: stillMinutes(cellStill, now) })
      : (doingText(cell.doing) ?? tx(ctx, 'roomLiveThinking'));

  const line = el('button', 'hv-live__line');
  line.type = 'button';
  line.setAttribute('aria-label', `${cell.name ?? ''}，${words}`);

  const comb = el('span', 'hv-live__comb');
  comb.setAttribute('aria-hidden', 'true');
  comb.style.setProperty('--hv-level', String(Math.min(1, Math.max(0, hiveLevelOf(cell)))));
  if (cell.waiting) comb.classList.add('hv-live__comb--waiting');
  const combFill = el('span', 'hv-live__combfill');
  comb.append(combFill);
  line.append(comb);

  const main = el('span', 'hv-live__main');
  const head = el('span', 'hv-live__head');
  const name = el('span', 'hv-live__name', cell.name ?? cell.label ?? cell.agent ?? '');
  head.append(name);
  const aboutBits = [];
  if (task && task.title) aboutBits.push(task.title);
  if (where) aboutBits.push(where);
  if (aboutBits.length) head.append(el('span', 'hv-live__about', `  ${aboutBits.join(' · ')}`));
  head.append(el('span', 'hv-live__spacer'));
  if (task && Array.isArray(task.steps) && task.steps.length) {
    head.append(el('span', 'hv-live__steps', `${Number(task.step) || 0}/${task.steps.length}`));
  }
  main.append(head);

  const wordsRow = el('span', 'hv-live__words');
  if (cell.waiting) wordsRow.classList.add('hv-live__words--waiting');
  const dot = el('span', 'hv-live__dot');
  dot.setAttribute('aria-hidden', 'true');
  if (cell.waiting) dot.hidden = true;
  wordsRow.append(dot, el('span', 'hv-live__wordstext', words));
  const since = (task && task.since) ?? cell.since ?? null;
  if (since != null && now - since >= 60000) {
    wordsRow.append(el('span', 'hv-live__since', spanText(ctx, since, now)));
  }
  main.append(wordsRow);

  line.append(main);
  line.addEventListener('click', () => { if (typeof onSelect === 'function') onSelect(raw); });
  return line;
}

/**
 * 「正在进行」的条（供首页与群页共用）。
 * @param ctx 主代理的 ctx（用 ctx.t / ctx.lang）
 * @param items 每项是 cell 形状：{id,name,label?,agent?,busy,waiting,still?,doing?,task?,host?}
 * @param onSelect 点击时回到调用方（收到原始 item）
 * @param opts 可选：{now, where(item)}
 */
export function renderLive(ctx, items, onSelect, opts = {}) {
  const root = el('div', 'hv-live');
  const list = Array.isArray(items) ? items : [];
  for (const item of list) {
    if (!item) continue;
    root.append(liveLine(ctx, item, onSelect, opts));
  }
  return root;
}

export default renderLive;

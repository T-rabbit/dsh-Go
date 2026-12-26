import { el, button, icon } from '../lib/dom.js';
import { renderDigest, renderChronicle, seatName, L, TR, agentName } from './room-chronicle.js';
import { avatarFor } from '../lib/brand.js';

function roomOf(ctx, id) {
  return (ctx?.model?.rooms ?? []).find((room) => room.id === id) ?? null;
}
function section(ctx, title, body) { return el('section', 'hw-side-section', el('h3', 'hw-side-title', title), body); }
function timeUsed(ctx, room, model, started) {
  const minutes = Math.max(0, Math.floor(((room.over ? room.updatedAt : model.now) - started) / 60000));
  return minutes < 1 ? TR(ctx, '<1 分钟', '<1 min') : L(ctx, 'roomSpanMinutes', { minutes });
}
function closeButton(ctx, close) { const b = button(icon('close', 18), close, 'icon-btn hw-sheet-close'); b.setAttribute('aria-label', TR(ctx, '关闭', 'Close')); return b; }

export function openSide(ctx, roomId, onRecipient) {
  const shell = el('div', 'hw-side-sheet');
  const head = el('header', 'hw-side-head');
  const body = el('div', 'hw-side-scroll');
  shell.append(head, body);
  let close = () => {};
  const paint = (model = ctx?.model ?? {}) => {
    const room = (model.rooms ?? []).find((item) => item.id === roomId);
    if (!room) { body.replaceChildren(el('p', 'muted', TR(ctx, '找不到这个群。', 'Room not found.'))); return; }
    head.replaceChildren(el('div', 'hw-side-heading', el('h2', '', room.title || TR(ctx, '未命名群', 'Untitled room')), el('p', 'muted', room.each ? L(ctx, 'hiveHowEach') : L(ctx, 'hiveHowSplit'))), closeButton(ctx, close));
    const tasks = Array.isArray(room.tasks) ? room.tasks : [];
    const said = (room.records ?? []).filter((record) => record.say != null).length;
    const started = room.createdAt ?? room.records?.[0]?.time ?? model.now ?? Date.now();
    const figures = el('div', 'hw-side-figures', el('div', '', el('b', '', `${room.done ?? tasks.filter((t) => t.state === 'done').length}/${tasks.length}`), el('span', '', L(ctx, 'roomSideTasks'))), el('div', '', el('b', '', said), el('span', '', L(ctx, 'roomSideSaid'))), el('div', '', el('b', '', timeUsed(ctx, room, model, started)), el('span', '', L(ctx, 'roomSideTime'))));
    body.replaceChildren(figures);
    const digest = renderDigest(ctx, room); if (digest) body.append(section(ctx, L(ctx, 'roomDigestProgress'), digest));
    const members = el('div', 'hw-members');
    for (const seat of room.seats ?? []) {
      const name = seatName(seat); const row = el('div', 'hw-member-row');
      const main = button(el('span', 'hw-member-name', avatarFor(seat.agent, false, 20), name), () => {
        if (seat.session?.key || seat.key) ctx.go('session', seat.session?.key ?? seat.key);
        else if (ctx.openSeat) ctx.openSeat(roomId, seat.id);
      }, 'hw-member-main');
      row.append(main);
      const cfg = button(icon('settings', 15), () => ctx.openSeat ? ctx.openSeat(roomId, seat.id) : null, 'icon-btn'); cfg.setAttribute('aria-label', L(ctx, 'roomSeatConfigure')); row.append(cfg);
      const remove = button(icon('trash', 15), async () => { try { await ctx.call('room-seat-remove', { room: roomId, seat: seat.id }); } catch {} }, 'icon-btn danger'); remove.setAttribute('aria-label', L(ctx, 'roomSeatRemove')); row.append(remove);
      members.append(row);
    }
    const add = button('＋ ' + L(ctx, 'roomAddMember'), () => ctx.openNew ? ctx.openNew(roomId) : null, 'hw-side-action'); members.append(add);
    body.append(section(ctx, L(ctx, 'roomMembersTitle'), members));
    const made = (room.tasks ?? []).flatMap((task) => (task.made ?? []).map((file) => ({ ...file, task: task.id })));
    if (made.length) { const list = el('div', 'hw-file-list'); for (const file of made) list.append(button(file.path || file.name || '', () => ctx.showFile?.(roomId, file, file.task), 'hw-file-row')); body.append(section(ctx, L(ctx, 'roomMade'), list)); }
    if (room.files?.length) { const list = el('div', 'hw-file-list'); for (const file of room.files) list.append(button(file.name || '', () => ctx.showFile?.(roomId, file), 'hw-file-row')); body.append(section(ctx, L(ctx, 'roomSideFiles'), list)); }
    if (room.cwd) body.append(section(ctx, L(ctx, 'roomSideFolder'), el('code', 'hw-cwd', room.cwd)));
    const style = el('div', 'hw-style-pick'); for (const value of ['bubbles', 'page']) { const b = button(value === 'bubbles' ? TR(ctx, '气泡', 'Bubbles') : TR(ctx, '分页', 'Page'), () => ctx.setStyle?.(value), 'hw-style-option'); if (ctx.style === value) b.classList.add('is-selected'); style.append(b); } body.append(section(ctx, TR(ctx, '聊天样式', 'Chat style'), style));
    const chronicle = renderChronicle(ctx, room, model); if (chronicle.childNodes.length) body.append(section(ctx, L(ctx, 'roomChronicleTitle'), chronicle));
    const actions = el('div', 'hw-side-danger'); if (!room.paused && (room.seats ?? []).some((seat) => seat.session?.busy || seat.busy)) actions.append(button(L(ctx, 'roomStopAll'), async () => { await ctx.call('room-stop', { room: roomId }); }, 'danger')); actions.append(button(L(ctx, 'roomDelete'), async () => { await ctx.call('room-delete', { room: roomId }); close(); ctx.back?.(); }, 'danger')); body.append(actions);
  };
  close = ctx.modal(shell, 'hw-side-modal'); paint();
  const off = ctx.onModel?.((model) => paint(model));
  const oldClose = close; close = () => { off?.(); oldClose?.(); };
  return close;
}

import { el, button, icon } from '../lib/dom.js';
import { renderDigest, renderChronicle, seatName, L, TR } from './room-chronicle.js';
import { avatarFor } from '../lib/brand.js';

function section(ctx, title, body) { return el('section', 'hw-side-section', el('h3', 'hw-side-title', title), body); }
function timeUsed(ctx, room, model, started) {
  const minutes = Math.max(0, Math.floor(((room.over ? room.updatedAt : model.now) - started) / 60000));
  return minutes < 1 ? TR(ctx, '<1 分钟', '<1 min') : L(ctx, 'roomSpanMinutes', { minutes });
}

export function openSide(ctx, roomId, onRecipient) {
  const shell = el('div', 'hw-side-sheet');
  const head = el('header', 'hw-side-head');
  const body = el('div', 'hw-side-scroll');
  shell.append(head, body);
  const expanded = { digest: false, chronicle: false };
  const paint = (model = ctx?.model ?? {}) => {
    const room = (model.rooms ?? []).find((item) => item.id === roomId);
    if (!room) { body.replaceChildren(el('p', 'muted', TR(ctx, '找不到这个群。', 'Room not found.'))); return; }
    const scrollTop = body.scrollTop;
    const title = el('h2', '', room.title || TR(ctx, '未命名群', 'Untitled room'));
    title.title = title.textContent;
    head.replaceChildren(el('div', 'hw-side-heading', title, el('p', 'muted', room.each ? L(ctx, 'hiveHowEach') : L(ctx, 'hiveHowSplit'))));
    const tasks = Array.isArray(room.tasks) ? room.tasks : [];
    const said = (room.records ?? []).filter((record) => record.say != null).length;
    const started = room.createdAt ?? room.records?.[0]?.time ?? model.now ?? Date.now();
    const figures = el('div', 'hw-side-figures', el('div', '', el('b', '', `${room.done ?? tasks.filter((t) => t.state === 'done').length}/${tasks.length}`), el('span', '', L(ctx, 'roomSideTasks'))), el('div', '', el('b', '', said), el('span', '', L(ctx, 'roomSideSaid'))), el('div', '', el('b', '', timeUsed(ctx, room, model, started)), el('span', '', L(ctx, 'roomSideTime'))));
    body.replaceChildren(figures);
    const digest = renderDigest(ctx, room, expanded); if (digest) body.append(section(ctx, L(ctx, 'roomDigestProgress'), digest));
    const members = el('div', 'hw-members');
    for (const seat of room.seats ?? []) {
      const name = seatName(seat); const row = el('div', 'hw-member-row');
      const key = seat.session?.key || seat.key;
      const openSession = () => { close(); ctx.go('session', key); };
      const label = el('span', 'hw-member-label', (onRecipient ? '@' : '') + name);
      const main = button(el('span', 'hw-member-name', avatarFor(seat.agent, false, 20), label), () => {
        if (onRecipient) { close(); onRecipient(seat.id); }
        else if (key) openSession();
        else ctx.openSeat?.(roomId, seat.id);
      }, 'hw-member-main');
      main.title = label.textContent;
      row.append(main);
      if (onRecipient && key) {
        const session = button(icon('chevronRight', 16), openSession, 'icon-btn hw-member-session');
        session.title = TR(ctx, '查看会话', 'View session') + ' · ' + name;
        session.setAttribute('aria-label', session.title);
        row.append(session);
      }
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
    const style = el('div', 'hw-style-pick');
    for (const value of ['bubbles', 'page']) {
      const label = value === 'bubbles' ? TR(ctx, '气泡', 'Bubbles') : TR(ctx, '分页', 'Page');
      const b = button(label, () => {
        ctx.setStyle?.(value);
        for (const option of style.children) option.classList.toggle('is-selected', option === b);
      }, 'hw-style-option');
      if (ctx.style === value) b.classList.add('is-selected');
      style.append(b);
    }
    body.append(section(ctx, TR(ctx, '聊天样式', 'Chat style'), style));
    const chronicle = renderChronicle(ctx, room, model, expanded); if (chronicle.childNodes.length) body.append(section(ctx, L(ctx, 'roomChronicleTitle'), chronicle));
    const actions = el('div', 'hw-side-danger');
    const run = async op => {
      try { await ctx.call(op, { room: roomId }); } catch { return; }
      if (op === 'room-delete') { close(); ctx.back?.(); }
    };
    if (!room.paused && (room.seats ?? []).some(seat => seat.session?.busy || seat.busy)) {
      actions.append(button(L(ctx, 'roomStopAll'), () => run('room-stop'), 'danger'));
    }
    actions.append(button(L(ctx, 'roomDelete'), () => run('room-delete'), 'danger'));
    body.append(actions);
    body.scrollTop = scrollTop;
  };
  const off = ctx.onModel?.(paint);
  const close = ctx.modal(shell, 'hw-side-modal', off);
  paint();
  return close;
}

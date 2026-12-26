import { el, button, icon } from '../lib/dom.js';
import { L, TR, agentName, seatName } from './room-chronicle.js';

function valueOf(seat, key, fallback = '') { return seat?.[key] == null ? fallback : String(seat[key]); }
function field(label, input) { return el('label', 'hw-field-label', el('span', '', label), input); }

export function openSeat(ctx, roomId, seatId) {
  const room = (ctx.model?.rooms ?? []).find((item) => item.id === roomId);
  const seat = (room?.seats ?? []).find((item) => item.id === seatId);
  if (!seat) return () => {};
  const root = el('div', 'hw-seat-config');
  const name = el('input', 'hw-input'); name.value = valueOf(seat, 'name'); name.placeholder = seatName(seat);
  const model = el('input', 'hw-input'); model.value = valueOf(seat, 'model'); model.placeholder = TR(ctx, '默认模型', 'Default model');
  const effort = el('input', 'hw-input'); effort.value = valueOf(seat, 'effort'); effort.placeholder = TR(ctx, '思考深度（默认）', 'Effort (default)');
  const mode = el('select', 'hw-input'); for (const item of [['default', TR(ctx, '默认', 'Default')], ['auto', L(ctx, 'hiveModeAuto')], ['acceptEdits', TR(ctx, '自动编辑', 'Accept edits')], ['plan', L(ctx, 'hiveModePlan')], ['read-only', L(ctx, 'hiveModeReadOnly')], ['bypassPermissions', L(ctx, 'hiveModeBypass')], ['full-access', L(ctx, 'hiveModeBypass')]]) { const option = el('option', '', item[1]); option.value = item[0]; mode.append(option); } mode.value = valueOf(seat, 'mode', 'default');
  const cwd = el('input', 'hw-input'); cwd.value = valueOf(seat, 'cwd'); cwd.placeholder = L(ctx, 'roomMemberCwdPathHint');
  root.append(el('h2', '', L(ctx, 'roomSeatConfigureTitle', { name: seatName(seat) })), field(L(ctx, 'roomMemberNameLabel'), name), field(TR(ctx, '模型', 'Model'), model), field(TR(ctx, '思考深度', 'Reasoning effort'), effort), field(TR(ctx, '权限', 'Permissions'), mode), field(L(ctx, 'roomSideFolder'), cwd));
  const actions = el('div', 'hw-sheet-actions');
  actions.append(button(L(ctx, 'roomMemberSave'), async () => { const params = { room: roomId, seat: seatId, name: name.value.trim() || null, model: model.value.trim() || null, effort: effort.value.trim() || null, mode: mode.value, cwd: cwd.value.trim() || null }; try { await ctx.call('room-seat-config', params); close(); } catch (error) { ctx.toast?.(error?.message || String(error)); } }, 'primary'));
  actions.append(button(L(ctx, 'roomSeatRemove'), async () => { try { await ctx.call('room-seat-remove', { room: roomId, seat: seatId }); close(); } catch (error) { ctx.toast?.(error?.message || String(error)); } }, 'danger'));
  root.append(actions);
  const close = ctx.modal(root, 'hw-seat-modal'); return close;
}

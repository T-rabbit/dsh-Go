import { el, button } from '../lib/dom.js';
import { L, TR, seatName } from './room-chronicle.js';
import { collectRecentCwds, createDirPicker, createModelEffortControls, loadModelOptions } from './pickers.js';

function valueOf(seat, key, fallback = '') { return seat?.[key] == null ? fallback : String(seat[key]); }
function field(label, input) { return el('label', 'hw-field-label', el('span', '', label), input); }

export function openSeat(ctx, roomId, seatId) {
  const room = (ctx.model?.rooms ?? []).find((item) => item.id === roomId);
  const seat = (room?.seats ?? []).find((item) => item.id === seatId);
  if (!seat) return () => {};
  const root = el('div', 'hw-seat-config');
  const title = L(ctx, 'roomSeatConfigureTitle', { name: seatName(seat) });
  const name = el('input', 'hw-input'); name.value = valueOf(seat, 'name'); name.placeholder = seatName(seat);
  const modelEffort = createModelEffortControls(ctx, {
    agentId: seat.agent,
    modelValue: valueOf(seat, 'model'),
    effortValue: valueOf(seat, 'effort'),
    compact: false,
  });
  const mode = el('select', 'hw-input');
  for (const item of [
    ['default', TR(ctx, '默认', 'Default')],
    ['auto', L(ctx, 'hiveModeAuto')],
    ['acceptEdits', TR(ctx, '自动编辑', 'Accept edits')],
    ['plan', L(ctx, 'hiveModePlan')],
    ['read-only', L(ctx, 'hiveModeReadOnly')],
    ['bypassPermissions', L(ctx, 'hiveModeBypass')],
    ['full-access', L(ctx, 'hiveModeBypass')],
  ]) {
    const option = el('option', '', item[1]);
    option.value = item[0];
    mode.append(option);
  }
  mode.value = valueOf(seat, 'mode', 'default');
  const dirPicker = createDirPicker(ctx, {
    id: 'hive-seat-cwd',
    name: 'cwd',
    value: valueOf(seat, 'cwd'),
    placeholder: L(ctx, 'roomMemberCwdPathHint'),
    recentCwds: collectRecentCwds(ctx.model),
  });
  const cwdLabel = el('label', 'hw-field-label', el('span', '', L(ctx, 'roomSideFolder')));
  cwdLabel.htmlFor = 'hive-seat-cwd';

  root.append(
    field(L(ctx, 'roomMemberNameLabel'), name),
    modelEffort.el,
    field(TR(ctx, '权限', 'Permissions'), mode),
    cwdLabel,
    dirPicker.el,
  );
  const actions = el('div', 'hw-sheet-actions');
  const submit = async (op, params = {}) => {
    if (save.disabled) return;
    save.disabled = remove.disabled = true;
    try { await ctx.call(op, { room: roomId, seat: seatId, ...params }); close(); }
    catch { /* ctx.call already reported the failed or unconfirmed submission. */ }
    finally { save.disabled = remove.disabled = false; }
  };
  const save = button(L(ctx, 'roomMemberSave'), () => submit('room-seat-config', {
    name: name.value.trim() || null,
    model: modelEffort.getModel() || null,
    effort: modelEffort.getEffort() || null,
    mode: mode.value,
    cwd: dirPicker.getValue() || null,
  }), 'primary');
  const remove = button(L(ctx, 'roomSeatRemove'), () => submit('room-seat-remove'), 'danger');
  actions.append(save, remove);
  root.append(actions);
  const close = ctx.modal(root, 'hw-seat-modal', undefined, title);
  void loadModelOptions().then((catalog) => modelEffort.updateCatalog(catalog));
  return close;
}

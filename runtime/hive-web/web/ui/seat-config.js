import { el, button } from '../lib/dom.js';
import { L, TR, seatName } from './room-chronicle.js';
import { modeOptionsFor } from './hive-modes.js';
import { cellOfSeat } from './hive-rooms.js';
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
  const mode = el('select', 'hw-input hw-seat-mode');
  // A conversation brought into the room can already have its own permission mode.
  let baseline;
  let edited = false;
  mode.addEventListener('change', () => { edited = true; });
  function syncMode(model) {
    const latestRoom = model.rooms.find(item => item.id === roomId);
    const latest = latestRoom?.seats.find(item => item.id === seatId);
    if (!latest || latest.agent !== seat.agent || latest.node !== seat.node || latest.key !== seat.key) return;
    const current = latest.session?.mode ?? latest.mode ?? cellOfSeat(model, latestRoom, latest)?.mode;
    const { options, selected } = modeOptionsFor(ctx, seat.agent, current);
    if (baseline === selected.id) return;
    baseline = selected.id;
    if (edited) return;
    mode.replaceChildren(...options.map(({ id, label }) => {
      const option = el('option', '', label);
      option.value = id;
      return option;
    }));
    mode.value = baseline;
  }
  syncMode(ctx.model);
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
    try {
      const result = await ctx.call(op, { room: roomId, seat: seatId, ...params });
      if (params.mode && seat.session && !result?.reset && result?.seat?.mode === params.mode) {
        ctx.confirmSessionMode?.(seat.session, params.mode);
      }
      close();
    }
    catch { /* ctx.call already reported the failed or unconfirmed submission. */ }
    finally { save.disabled = remove.disabled = false; }
  };
  const save = button(L(ctx, 'roomMemberSave'), () => submit('room-seat-config', {
    name: name.value.trim() || null,
    model: modelEffort.getModel() || null,
    effort: modelEffort.getEffort() || null,
    ...(mode.value && mode.value !== baseline ? { mode: mode.value } : {}),
    cwd: dirPicker.getValue() || null,
  }), 'primary');
  const remove = button(L(ctx, 'roomSeatRemove'), () => submit('room-seat-remove'), 'danger');
  actions.append(save, remove);
  root.append(actions);
  const close = ctx.modal(root, 'hw-seat-modal', ctx.onModel?.(syncMode), title);
  void loadModelOptions().then((catalog) => modelEffort.updateCatalog(catalog));
  return close;
}

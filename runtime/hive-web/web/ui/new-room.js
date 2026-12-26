import { el, button } from '../lib/dom.js';
import { L, TR, agentName } from './room-chronicle.js';
import { agentIcon } from '../lib/brand.js';

const MAX = 16;
const modeDefault = (agent) => agent === 'codex' ? 'auto' : 'default';

/** Online agents from model.devices[].agents (ids) and model.agents ({id,label,host}). */
export function allAgents(model) {
  const rows = new Map();
  const add = (id, label, host, device) => {
    if (typeof id !== 'string' || !id) return;
    const key = `${host ?? ''}/${id}`;
    const existing = rows.get(key);
    if (existing) {
      if ((!existing.label || existing.label === existing.id) && typeof label === 'string' && label) existing.label = label;
      return;
    }
    rows.set(key, { id, label: typeof label === 'string' && label ? label : id, host: host ?? '', device: device ?? '' });
  };
  // model.agents carries friendly labels; model.devices[].agents is just ids.
  for (const agent of model?.agents ?? []) {
    if (typeof agent === 'string') add(agent, null, '', '');
    else if (agent && typeof agent.id === 'string') add(agent.id, agent.label, agent.host, '');
  }
  for (const device of model?.devices ?? []) {
    for (const agent of device.agents ?? []) {
      if (typeof agent === 'string') add(agent, null, device.id, device.name);
      else if (agent && typeof agent.id === 'string') add(agent.id, agent.label, device.id, device.name);
    }
  }
  return [...rows.values()];
}
function labelOf(agent) { return agent.label || agentName(agent.id, agent.label) || agent.id; }

export function openNew(ctx, roomId) {
  const adding = Boolean(roomId);
  const root = el('div', 'hw-new-room');
  const title = el('h2', '', adding ? L(ctx, 'roomAddMember') : L(ctx, 'hiveNewRoom'));
  const text = el('textarea', 'hw-new-prompt');
  text.id = 'hive-new-prompt'; text.name = 'text';
  text.rows = 3; text.placeholder = L(ctx, 'hiveNewRoomHint');
  const choices = el('div', 'hw-new-choices');
  const picked = new Map();
  const selectedSessions = new Set();
  let mode = 'split';
  const cwd = el('input', 'hw-input');
  cwd.id = 'hive-new-cwd'; cwd.name = 'cwd'; cwd.placeholder = L(ctx, 'hiveNewRoomWhere');
  const first = el('select', 'hw-input');
  first.id = 'hive-new-first'; first.name = 'first';
  const sessionBox = el('div', 'hw-new-sessions');
  const agents = allAgents(ctx.model ?? {});
  let sessionIndex = 0;

  const paintChoices = () => {
    choices.replaceChildren();
    agents.forEach((agent, index) => {
      const key = `${agent.host ?? ''}/${agent.id}`;
      const count = picked.get(key) ?? 0;
      const row = el('div', 'hw-new-choice');
      const id = `hive-new-agent-${index}`;
      const check = el('input');
      check.type = 'checkbox'; check.id = id; check.name = 'hive-new-agent'; check.value = key; check.checked = count > 0;
      check.addEventListener('change', () => { if (check.checked) picked.set(key, Math.max(1, count)); else picked.delete(key); paintChoices(); paintFirst(); });
      const name = el('span', 'hw-new-name', agentIcon(agent.id, 22), labelOf(agent));
      const nameLabel = el('label', '', name);
      nameLabel.htmlFor = id;
      const plus = button('＋', () => { if (([...picked.values()].reduce((a, b) => a + b, 0)) < MAX) picked.set(key, count + 1); paintChoices(); paintFirst(); }, 'icon-btn');
      plus.setAttribute('aria-label', TR(ctx, '再加一个席位', 'Add another seat'));
      const minus = button('−', () => { if (count <= 1) picked.delete(key); else picked.set(key, count - 1); paintChoices(); paintFirst(); }, 'icon-btn');
      minus.setAttribute('aria-label', TR(ctx, '减少一个席位', 'Remove one seat'));
      row.append(check, nameLabel, ...(count > 1 ? [el('small', 'muted', `×${count}`)] : []), minus, plus);
      choices.append(row);
    });
  };
  const chosenMembers = () => [...picked.entries()].flatMap(([key, count]) => {
    const i = key.indexOf('/');
    const host = i >= 0 ? key.slice(0, i) : '';
    const id = i >= 0 ? key.slice(i + 1) : key;
    const agent = agents.find((row) => row.id === id && String(row.host ?? '') === host) ?? agents.find((row) => row.id === id);
    return Array.from({ length: count }, () => ({ agent: agent?.id ?? id, host, label: labelOf(agent ?? { id }) }));
  });
  const paintFirst = () => {
    const members = chosenMembers();
    first.replaceChildren();
    for (const member of members) first.append(el('option', '', member.label));
    first.disabled = mode === 'each' || members.length < 2;
  };
  const sessions = (ctx.model?.sessions ?? []).filter((session) => !session.room);
  for (const session of sessions) {
    const row = el('label', 'hw-session-choice');
    const input = el('input');
    input.type = 'checkbox'; input.name = 'hive-new-session'; input.value = session.key; input.id = `hive-new-session-${sessionIndex++}`;
    input.addEventListener('change', () => input.checked ? selectedSessions.add(session.key) : selectedSessions.delete(session.key));
    row.append(input, el('span', '', session.title || session.name || session.key));
    sessionBox.append(row);
  }

  root.append(title);
  if (!adding) root.append(el('label', 'hw-field-label', L(ctx, 'hiveNewRoomHint')), text);
  root.append(el('h3', 'hw-new-subtitle', L(ctx, 'hiveNewRoomWho')), choices);
  if (sessions.length) root.append(el('details', 'hw-new-existing', el('summary', '', TR(ctx, '拉入已有会话', 'Add existing sessions')), sessionBox));
  if (!adding) {
    const modes = el('div', 'hw-new-modes');
    modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', L(ctx, 'hiveHow'));
    for (const [value, labelKey, aboutKey] of [['split', 'hiveHowSplit', 'hiveHowSplitAbout'], ['each', 'hiveHowEach', 'hiveHowEachAbout']]) {
      const label = el('label'); label.title = L(ctx, aboutKey);
      const radio = el('input');
      radio.type = 'radio'; radio.name = 'hive-new-mode'; radio.value = value; radio.checked = value === 'split'; radio.id = `hive-new-mode-${value}`;
      radio.addEventListener('change', () => { if (radio.checked) { mode = value; paintFirst(); } });
      label.append(radio, el('span', '', L(ctx, labelKey)));
      modes.append(label);
    }
    root.append(el('h3', 'hw-new-subtitle', L(ctx, 'hiveHow')), modes, el('label', 'hw-field-label', L(ctx, 'hiveNewRoomFirst')), first);
  }
  root.append(el('label', 'hw-field-label', L(ctx, 'hiveNewRoomWhere')), cwd);
  const actions = el('div', 'hw-sheet-actions');
  const submit = button(adding ? L(ctx, 'roomAddMemberAction') : L(ctx, 'hiveNewRoomStart'), async () => {
    const members = chosenMembers();
    let openedRoom = null;
    try {
      if (adding) {
        const specs = members.map((member) => ({ agent: member.agent, mode: modeDefault(member.agent) }));
        for (const key of selectedSessions) specs.push({ session: key, agent: key.split('/')[0] });
        if (!specs.length) return;
        await ctx.call('room-seat-add', { room: roomId, members: specs });
      } else {
        const specs = members.map((member, index) => ({ agent: member.agent, mode: modeDefault(member.agent), first: mode === 'split' && index === Number(first.selectedIndex || 0) }));
        for (const key of selectedSessions) specs.push({ session: key, agent: key.split('/')[0], first: false });
        const result = await ctx.call('room-open', { text: text.value.trim(), members: specs, cwd: cwd.value.trim() || undefined, each: mode === 'each', first: [] });
        openedRoom = result?.room ?? null;
      }
      close();
      if (openedRoom) ctx.go?.('room', openedRoom);
    } catch (error) { ctx.toast?.(error?.message || String(error)); }
  }, 'primary');
  actions.append(submit); root.append(actions);
  paintChoices(); paintFirst();
  const close = ctx.modal(root, 'hw-new-modal');
  return close;
}

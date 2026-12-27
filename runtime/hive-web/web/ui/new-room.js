import { el, button, icon } from '../lib/dom.js';
import { L, TR, agentName } from './room-chronicle.js';
import { agentIcon } from '../lib/brand.js';
import { collectRecentCwds, createDirPicker, createModelEffortControls, loadModelOptions } from './pickers.js';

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

export function openNew(ctx, roomId, opts = {}) {
  const adding = Boolean(roomId);
  const currentRoom = adding ? (ctx.model?.rooms ?? []).find((item) => item.id === roomId) : null;
  const root = el('div', 'hw-new-room');
  const title = el('h2', '', adding ? L(ctx, 'roomAddMember') : L(ctx, 'hiveNewRoom'));
  const text = el('textarea', 'hw-new-prompt');
  text.id = 'hive-new-prompt'; text.name = 'text';
  text.rows = 3; text.placeholder = L(ctx, 'hiveNewRoomHint');
  const choices = el('div', 'hw-new-choices');
  const picked = new Map();
  const seatPrefs = new Map(); // agentKey -> [{ name, model, effort, modelLabel }]
  const selectedSessions = new Set();
  let modelCatalog = null;
  let renderedControls = []; // [{ control, pref }]
  let mode = 'split';
  const dirPicker = createDirPicker(ctx, {
    id: 'hive-new-cwd',
    name: 'cwd',
    value: '',
    placeholder: adding ? (currentRoom?.cwd || L(ctx, 'hiveNewRoomWhere')) : L(ctx, 'hiveNewRoomWhere'),
    recentCwds: collectRecentCwds(ctx.model),
  });
  const first = el('select', 'hw-input');
  first.id = 'hive-new-first'; first.name = 'first';
  const sessionBox = el('div', 'hw-new-sessions');
  const agents = allAgents(ctx.model ?? {});
  let sessionIndex = 0;

  const ensureSeats = (key, count) => {
    let list = seatPrefs.get(key);
    if (!list) {
      list = [];
      seatPrefs.set(key, list);
    }
    while (list.length < count) {
      list.push({ name: '', model: '', effort: '', modelLabel: '' });
    }
    if (list.length > count) list.length = count;
    return list;
  };

  const limit = el('p', 'muted hw-seat-limit', TR(ctx, '每个群最多 ' + MAX + ' 个席位', 'Up to ' + MAX + ' seats per room'));
  limit.setAttribute('role', 'status');
  const totalSeats = () => {
    const existing = adding ? ctx.model.rooms.find(room => room.id === roomId)?.seats?.length ?? 0 : 0;
    return [...picked.values()].reduce((a, b) => a + b, existing + selectedSessions.size);
  };
  const updateLimit = () => {
    const full = totalSeats() >= MAX;
    limit.hidden = !full;
    for (const check of root.querySelectorAll('input[type="checkbox"]')) check.disabled = full && !check.checked;
    for (const plus of choices.querySelectorAll('.hw-seat-plus')) plus.disabled = full;
  };

  const chosenMembers = () => [...picked.entries()].flatMap(([key, count]) => {
    const i = key.indexOf('/');
    const host = i >= 0 ? key.slice(0, i) : '';
    const id = i >= 0 ? key.slice(i + 1) : key;
    const agent = agents.find((row) => row.id === id && String(row.host ?? '') === host) ?? agents.find((row) => row.id === id);
    const baseLabel = labelOf(agent ?? { id });
    const list = ensureSeats(key, count);
    return list.map((pref, seatIdx) => {
      const trimmedName = pref.name.trim();
      const displayName = trimmedName || (count > 1 ? `${baseLabel} #${seatIdx + 1}` : baseLabel);
      const firstLabel = pref.modelLabel ? `${displayName} · ${pref.modelLabel}` : displayName;
      return {
        agent: agent?.id ?? id,
        host,
        label: baseLabel,
        displayName,
        firstLabel,
        name: trimmedName || undefined,
        model: pref.model || undefined,
        effort: pref.effort || undefined,
      };
    });
  });

  const paintFirst = () => {
    const prevIndex = first.selectedIndex;
    const members = chosenMembers();
    first.replaceChildren();
    for (const member of members) first.append(el('option', '', member.firstLabel));
    if (members.length) {
      first.selectedIndex = prevIndex >= 0 && prevIndex < members.length ? prevIndex : 0;
    }
    first.disabled = mode === 'each' || members.length < 2;
  };

  const paintChoices = () => {
    choices.replaceChildren();
    renderedControls = [];
    agents.forEach((agent, index) => {
      const key = `${agent.host ?? ''}/${agent.id}`;
      const count = picked.get(key) ?? 0;
      const baseLabel = labelOf(agent);
      const row = el('div', 'hw-new-choice');
      const id = `hive-new-agent-${index}`;
      const check = el('input');
      check.type = 'checkbox'; check.id = id; check.name = 'hive-new-agent'; check.value = key; check.checked = count > 0;
      check.addEventListener('change', () => {
        if (check.checked) {
          if (totalSeats() >= MAX) { check.checked = false; updateLimit(); return; }
          const next = Math.max(1, count);
          picked.set(key, next);
          ensureSeats(key, next);
        } else {
          picked.delete(key);
        }
        paintChoices();
        paintFirst();
      });
      const name = el('span', 'hw-new-name', agentIcon(agent.id, 22), baseLabel);
      const nameLabel = el('label', '', name);
      nameLabel.htmlFor = id;
      const plus = button('＋', () => {
        if (totalSeats() < MAX) {
          const next = count + 1;
          picked.set(key, next);
          ensureSeats(key, next);
        }
        paintChoices();
        paintFirst();
      }, 'icon-btn hw-seat-plus');
      plus.setAttribute('aria-label', TR(ctx, '再加一个席位', 'Add another seat'));
      const minus = button('−', () => {
        if (count <= 1) {
          picked.delete(key);
        } else {
          const next = count - 1;
          picked.set(key, next);
          ensureSeats(key, next);
        }
        paintChoices();
        paintFirst();
      }, 'icon-btn');
      minus.setAttribute('aria-label', TR(ctx, '减少一个席位', 'Remove one seat'));
      row.append(check, nameLabel, ...(count > 1 ? [el('small', 'muted', `×${count}`)] : []), minus, plus);
      choices.append(row);

      if (count > 0) {
        const list = ensureSeats(key, count);
        const seatsWrap = el('div', 'hw-new-seats');
        list.forEach((seatPref, seatIdx) => {
          const card = el('div', 'hw-new-seat-card');
          const head = el('div', 'hw-seat-card-head');
          if (count > 1) {
            head.append(el('span', 'hw-seat-card-idx', `#${seatIdx + 1}`));
          }
          const nameInput = el('input', 'hw-input hw-seat-name-input');
          nameInput.type = 'text';
          nameInput.value = seatPref.name;
          nameInput.maxLength = 64;
          nameInput.placeholder = count > 1
            ? TR(ctx, `起个名字（默认 ${baseLabel} #${seatIdx + 1}）`, `Name (default ${baseLabel} #${seatIdx + 1})`)
            : TR(ctx, `起个名字（可选，默认 ${baseLabel}）`, `Name (optional, default ${baseLabel})`);
          nameInput.setAttribute('aria-label', TR(ctx, `${baseLabel} 席位 #${seatIdx + 1} 名字`, `${baseLabel} seat #${seatIdx + 1} name`));
          nameInput.addEventListener('input', () => {
            seatPref.name = nameInput.value;
            paintFirst();
          });
          head.append(nameInput);
          if (count > 1) {
            const delBtn = button(icon('close', 14), () => {
              list.splice(seatIdx, 1);
              if (list.length === 0) picked.delete(key);
              else picked.set(key, list.length);
              paintChoices();
              paintFirst();
            }, 'icon-btn hw-seat-card-del');
            delBtn.setAttribute('aria-label', TR(ctx, `移除席位 #${seatIdx + 1}`, `Remove seat #${seatIdx + 1}`));
            head.append(delBtn);
          }

          const controls = createModelEffortControls(ctx, {
            agentId: agent.id,
            modelValue: seatPref.model,
            effortValue: seatPref.effort,
            compact: true,
            onChange: ({ model, effort, modelLabel }) => {
              seatPref.model = model;
              seatPref.effort = effort;
              seatPref.modelLabel = modelLabel || '';
              paintFirst();
            },
          });
          if (modelCatalog) {
            controls.updateCatalog(modelCatalog);
            seatPref.modelLabel = controls.getModelLabel?.() || '';
          }
          renderedControls.push({ control: controls, pref: seatPref });
          card.append(head, controls.el);
          seatsWrap.append(card);
        });
        choices.append(seatsWrap);
      }
    });
    updateLimit();
  };

  const sessions = (ctx.model?.sessions ?? []).filter((session) => !session.room);
  for (const session of sessions) {
    const row = el('label', 'hw-session-choice');
    const input = el('input');
    input.type = 'checkbox'; input.name = 'hive-new-session'; input.value = session.key; input.id = `hive-new-session-${sessionIndex++}`;
    input.addEventListener('change', () => {
      if (input.checked && totalSeats() >= MAX) input.checked = false;
      if (input.checked) selectedSessions.add(session.key);
      else selectedSessions.delete(session.key);
      updateLimit();
    });
    row.append(input, el('span', '', session.title || session.name || session.key));
    sessionBox.append(row);
  }

  root.append(title);
  if (!adding) root.append(el('label', 'hw-field-label', L(ctx, 'hiveNewRoomHint')), text);
  root.append(el('h3', 'hw-new-subtitle', L(ctx, 'hiveNewRoomWho')), limit, choices);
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
  const cwdLabel = el('label', 'hw-field-label', el('span', '', L(ctx, 'hiveNewRoomWhere')));
  cwdLabel.htmlFor = 'hive-new-cwd';
  root.append(cwdLabel, dirPicker.el);
  const actions = el('div', 'hw-sheet-actions');
  const submit = button(adding ? L(ctx, 'roomAddMemberAction') : L(ctx, 'hiveNewRoomStart'), async () => {
    if (submit.disabled) return;
    // Other members may have joined while the sheet was open.
    if (totalSeats() > MAX) {
      updateLimit();
      limit.scrollIntoView({ block: 'nearest' });
      return;
    }
    const members = chosenMembers();
    const seenNames = new Set();
    for (const member of members) {
      if (!member.name) continue;
      const norm = member.name.toLowerCase();
      if (seenNames.has(norm)) {
        ctx.toast?.(TR(ctx, '成员名字不能重复，请修改后再创建', 'Member names must be unique'));
        return;
      }
      seenNames.add(norm);
    }
    const pickedCwd = dirPicker.getValue();
    let openedRoom = null;
    submit.disabled = true;
    try {
      if (adding) {
        const specs = members.map((member) => ({
          agent: member.agent,
          mode: modeDefault(member.agent),
          ...(member.name ? { name: member.name } : {}),
          ...(member.model ? { model: member.model } : {}),
          ...(member.effort ? { effort: member.effort } : {}),
          ...(pickedCwd ? { cwd: pickedCwd } : {}),
        }));
        for (const key of selectedSessions) specs.push({ session: key, agent: key.split('/')[0] });
        if (!specs.length) return;
        await ctx.call('room-seat-add', { room: roomId, members: specs });
      } else {
        const specs = members.map((member, index) => ({
          agent: member.agent,
          mode: modeDefault(member.agent),
          first: mode === 'split' && index === Number(first.selectedIndex || 0),
          ...(member.name ? { name: member.name } : {}),
          ...(member.model ? { model: member.model } : {}),
          ...(member.effort ? { effort: member.effort } : {}),
        }));
        for (const key of selectedSessions) specs.push({ session: key, agent: key.split('/')[0], first: false });
        const result = await ctx.call('room-open', { text: text.value.trim(), members: specs, cwd: pickedCwd || undefined, each: mode === 'each', first: [] });
        openedRoom = result?.room ?? null;
      }
      if (closed) return;
      close();
      if (openedRoom) ctx.go?.('room', openedRoom);
    } catch { /* ctx.call already reported the failed or unconfirmed submission. */ }
    finally { submit.disabled = false; }
  }, 'primary');
  actions.append(submit); root.append(actions);
  if (!adding && opts?.agent) {
    const wantedHost = opts.host != null ? String(opts.host) : null;
    const match = (wantedHost != null ? agents.find((a) => a.id === opts.agent && String(a.host ?? '') === wantedHost) : null)
      ?? agents.find((a) => a.id === opts.agent);
    if (match) {
      const preKey = `${match.host ?? ''}/${match.id}`;
      picked.set(preKey, 1);
      ensureSeats(preKey, 1);
    }
  }
  paintChoices(); paintFirst();
  let closed = false;
  const off = adding ? ctx.onModel?.(updateLimit) : null;
  const close = ctx.modal(root, 'hw-new-modal', () => { closed = true; off?.(); });
  void loadModelOptions().then((catalog) => {
    modelCatalog = catalog;
    for (const item of renderedControls) {
      item.control.updateCatalog(catalog);
      item.pref.modelLabel = item.control.getModelLabel?.() || '';
    }
    paintFirst();
  });
  return close;
}

import { L, TR } from './room-chronicle.js';

// Keep the native mode IDs in sync with agentKnownModes in agent_settings_state.dart.
export const defaultModeFor = agent => agent === 'codex' ? 'auto' : 'default';

function modesFor(ctx, agent) {
  const standard = { id: 'default', label: TR(ctx, '默认', 'Default') };
  const bypass = { id: 'bypassPermissions', label: L(ctx, 'hiveModeBypass') };
  const auto = { id: 'auto', label: TR(ctx, '自动', 'Auto') };
  const plan = { id: 'plan', label: L(ctx, 'hiveModePlan') };
  switch (agent) {
    case 'codex': return [
      { id: 'read-only', label: L(ctx, 'hiveModeReadOnly') },
      auto,
      { id: 'full-access', label: TR(ctx, '完全访问', 'Full access') },
    ];
    case 'claude': return [
      standard, { id: 'acceptEdits', label: TR(ctx, '自动编辑', 'Accept edits') }, plan, bypass,
    ];
    case 'acp:agy': return [
      standard, { id: 'accept-edits', label: TR(ctx, '接受编辑', 'Accept edits') }, auto, plan, bypass,
    ];
    default: return [standard, bypass];
  }
}

export function modeOptionsFor(ctx, agent, saved) {
  const options = modesFor(ctx, agent);
  const id = saved || defaultModeFor(agent);
  let selected = options.find(option => option.id === id);
  // A saved mode can outlive the backend that offered it. Never map it to a different grant.
  if (!selected) {
    selected = { id, label: TR(ctx, `当前值（${id}）`, `Current (${id})`) };
    options.push(selected);
  }
  return { options, selected };
}

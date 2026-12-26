import { el, button, icon } from '../lib/dom.js';
import { markdown } from './markdown.js';

const textOf = (event) => {
  if (!event) return '';
  if (event.type === 'user.message') return event.text ?? '';
  if (event.type === 'assistant.message') return (event.blocks ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
  if (event.type === 'tool.call') return event.presentation?.title || event.name || 'tool';
  if (event.type === 'tool.result') return event.text ?? event.output ?? '';
  return event.text ?? event.message ?? '';
};
const labelOf = (ctx, event) => ({
  'user.message': ctx.tr?.('你', 'You') ?? 'You',
  'assistant.message': ctx.tr?.('回复', 'Reply') ?? 'Reply',
  'tool.call': ctx.tr?.('工具调用', 'Tool call') ?? 'Tool call',
  'tool.result': ctx.tr?.('工具结果', 'Tool result') ?? 'Tool result',
  'turn.start': ctx.tr?.('开始一轮', 'Turn started') ?? 'Turn started',
  'turn.end': ctx.tr?.('结束一轮', 'Turn ended') ?? 'Turn ended',
}[event?.type] || event?.type || 'event');

function eventNode(ctx, event) {
  const type = event?.type || 'event';
  const body = textOf(event);
  const row = el('article', 'hw-session-event hw-event-' + type.replaceAll('.', '-'));
  row.append(el('div', 'hw-session-meta', el('b', '', labelOf(ctx, event)), event?.time ? el('time', '', new Date(event.time).toLocaleTimeString()) : null));
  if (type === 'tool.call') {
    const details = el('details', 'hw-tool-call'); details.open = false; const summary = el('summary', '', body); const args = event.argsJson ?? event.args ?? ''; details.append(summary, el('pre', '', typeof args === 'string' ? args : JSON.stringify(args, null, 2))); row.append(details);
  } else if (body) row.append(type === 'assistant.message' ? markdown(body) : el('p', '', body));
  return row;
}

export function mountSession(root, ctx, key) {
  const wrap = el('div', 'hw-session-view');
  const top = el('header', 'hw-session-head'); const back = button(icon('hive', 19), () => ctx.go('hive'), 'icon-btn'); back.setAttribute('aria-label', ctx.tr?.('返回蜂巢', 'Back to hive') ?? 'Back to hive'); const title = el('h2', '', key); top.append(back, title);
  const stream = el('div', 'hw-session-stream'); stream.setAttribute('aria-live', 'polite');
  wrap.append(top, stream); root.replaceChildren(wrap);
  let state = { events: [], loading: true, error: null, live: false };
  const paint = () => { stream.replaceChildren(); if (state.loading && !state.events.length) stream.append(el('p', 'muted', ctx.tr?.('正在读取…', 'Loading…') ?? 'Loading…')); if (state.error) stream.append(el('p', 'danger', state.error)); for (const event of state.events) stream.append(eventNode(ctx, event)); if (!state.loading && !state.events.length && !state.error) stream.append(el('p', 'muted', ctx.tr?.('暂无事件', 'No events yet') ?? 'No events yet')); };
  const onUpdate = (next) => { state = { ...state, ...(next || {}) }; paint(); };
  const unsubscribe = ctx.channel?.watchSession?.(key, onUpdate) ?? (() => {});
  paint();
  return { update(model) { if (model) title.textContent = model.sessions?.find((session) => session.key === key)?.title || key; }, destroy() { unsubscribe?.(); wrap.remove(); } };
}

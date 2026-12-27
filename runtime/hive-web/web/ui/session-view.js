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

function eventMeta(ctx, event) {
  return el('div', 'hw-session-meta', el('b', '', labelOf(ctx, event)),
    event?.time ? el('time', '', new Date(event.time).toLocaleTimeString()) : null);
}

function updateTool(row, event) {
  const args = event.argsJson ?? event.args ?? '';
  row.querySelector('summary').textContent = textOf(event);
  row.querySelector('pre').textContent = typeof args === 'string' ? args : JSON.stringify(args, null, 2);
}

function eventNode(ctx, event) {
  const type = event?.type || 'event';
  const body = textOf(event);
  const row = el('article', 'hw-session-event hw-event-' + type.replaceAll('.', '-'));
  row.append(eventMeta(ctx, event));
  if (type === 'tool.call') {
    row.append(el('details', 'hw-tool-call', el('summary'), el('pre')));
    updateTool(row, event);
  } else if (body) row.append(type === 'assistant.message' ? markdown(body) : el('p', '', body));
  return row;
}

export function mountSession(root, ctx, key) {
  const wrap = el('div', 'hw-session-view');
  const top = el('header', 'hw-session-head'); const back = button(icon('hive', 19), () => ctx.go('hive'), 'icon-btn'); back.setAttribute('aria-label', ctx.tr?.('返回蜂巢', 'Back to hive') ?? 'Back to hive'); const title = el('h2', '', key); top.append(back, title);
  const stream = el('div', 'hw-session-stream'); stream.setAttribute('aria-live', 'polite');
  const notice = el('p', 'muted');
  stream.append(notice);
  wrap.append(top, stream); root.replaceChildren(wrap);
  let state = { events: [], loading: true, error: null, live: false };
  const rows = [];
  const paint = () => {
    const { events, loading, error } = state;
    notice.hidden = !error && events.length > 0;
    notice.className = error ? 'danger' : 'muted';
    if (!notice.hidden) notice.textContent = error || (loading
      ? ctx.tr?.('正在读取…', 'Loading…') ?? 'Loading…'
      : ctx.tr?.('暂无事件', 'No events yet') ?? 'No events yet');

    // watchSession emits a shallow copy on append. A feed reset can replace or truncate it.
    while (rows.length > events.length) rows.pop().node.remove();
    events.forEach((event, i) => {
      const old = rows[i];
      if (old && (old.event === event || JSON.stringify(old.event) === JSON.stringify(event))) {
        old.event = event;
        return;
      }
      if (event?.type === 'tool.call' && event.id != null && old?.event?.type === event.type && old.event.id === event.id) {
        old.node.querySelector('.hw-session-meta').replaceWith(eventMeta(ctx, event));
        updateTool(old.node, event);
        old.event = event;
        return;
      }
      const node = eventNode(ctx, event);
      if (old) old.node.replaceWith(node);
      else stream.append(node);
      rows[i] = { event, node };
    });
  };
  const onUpdate = (next) => { state = { ...state, ...(next || {}) }; paint(); };
  const unsubscribe = ctx.channel?.watchSession?.(key, onUpdate) ?? (() => {});
  paint();
  return { update(model) { if (model) title.textContent = model.sessions?.find((session) => session.key === key)?.title || key; }, destroy() { unsubscribe?.(); wrap.remove(); } };
}

// What waits for the person, docked above the composer: a permission card (allow once, deny,
// always allow, deny with a reason) and a question card (its choices plus words of their own).
// renderAsks(ctx, sessions) builds the block for the asks of the given sessions.
import { el, icon, syncChildren } from '../lib/dom.js';
import { avatarFor } from '../lib/brand.js';

const L = (ctx, key, params) => (typeof ctx.t === 'function' ? ctx.t(key, params ?? {}) : key);

function firstOfKind(options, kinds) {
  for (const option of options) if (kinds.includes(option?.kind)) return option;
  return null;
}

function optionKinds(ask) {
  const options = Array.isArray(ask.options) ? ask.options : [];
  const once = firstOfKind(options, ['allow-once', 'allow_once'])
    ?? options.find((o) => String(o?.kind ?? '').startsWith('allow')) ?? null;
  const always = firstOfKind(options, ['allow-always', 'allow_always']);
  const reject = options.find((o) => String(o?.kind ?? '').startsWith('reject')) ?? null;
  const others = options.filter((o) => o !== once && o !== always && o !== reject);
  return { options, once, always, reject, others };
}

function askKeyOf(session, index) {
  return session.key ?? session.session?.key ?? session.cell?.key ?? session.askKey ?? `session-${index}`;
}

/** Gather the asks of many sessions into one list: {key, ask, name, agent, where}. */
function collect(ctx, sessions) {
  const list = Array.isArray(sessions) ? sessions : (sessions?.sessions ?? []);
  const found = [];
  for (let i = 0; i < list.length; i++) {
    const session = list[i] || {};
    const asks = Array.isArray(session.asks) ? session.asks : (session.session?.asks ?? []);
    if (!Array.isArray(asks) || !asks.length) continue;
    let where = '';
    if (session.room) {
      const room = (ctx.model?.rooms ?? []).find((r) => r.id === session.room);
      where = room?.title ?? '';
    }
    for (const ask of asks) {
      if (!ask) continue;
      found.push({
        key: askKeyOf(session, i),
        ask,
        name: session.name ?? session.label ?? session.agent ?? '',
        agent: session.agent ?? '',
        where,
      });
    }
  }
  return found;
}

export function createAsks(ctx, opts = {}) {
  let items = [];
  let cards = new Map();
  const root = el('div', 'rm-asks');
  root.hidden = true;

  let showAll = false;
  let approving = false;

  const call = async (key, ask, option, text) => {
    const params = { key, ask: ask.id };
    if (option !== undefined) params.option = option;
    if (text !== undefined) params.text = text;
    try { return await ctx.call('ask-answer', params); } catch { return false; }
  };

  function head(permissions) {
    const box = el('div', 'rm-asks-head');
    if (opts.titled !== false) {
      const title = el('span', 'rm-asks-title', L(ctx, 'hiveAsksTitle'));
      const count = el('span', 'rm-asks-count', String(items.length));
      box.append(title, count);
    }
    if (permissions.length >= 2) {
      const all = el('button', 'rm-asks-all');
      all.type = 'button';
      all.disabled = approving;
      all.textContent = L(ctx, 'hiveAsksApproveAllOnce', { count: permissions.length });
      all.addEventListener('click', async () => {
        if (approving) return;
        approving = true;
        for (const item of permissions) {
          const { once } = optionKinds(item.ask);
          if (!once) continue;
          await call(item.key, item.ask, once.id);
        }
        approving = false;
        layout();
      });
      box.append(all);
    }
    return box;
  }

  function permissionCard(item) {
    const { ask } = item;
    const { once, always, reject, others, options } = optionKinds(ask);
    const card = el('article', 'rm-ask rm-ask-permission');
    card.dataset.ask = ask.id;

    const top = el('div', 'rm-ask-head');
    top.append(el('span', 'rm-glyph', avatarFor(item.agent, false, 22)));
    top.append(el('span', 'rm-ask-name', item.name || ''));
    top.append(el('span', 'rm-ask-why', L(ctx, 'hiveAskWantsLeave')));
    if (item.where) top.append(el('span', 'rm-ask-where', item.where));
    card.append(top);

    card.append(el('div', 'rm-ask-title', ask.title || ''));
    if (ask.text) card.append(el('pre', 'rm-ask-text', ask.text));

    let busy = false;
    const answer = async (optionId, text) => {
      if (busy) return;
      busy = true;
      try { await call(item.key, ask, optionId, text); } finally { busy = false; }
    };

    if (options.length) {
      const extra = el('div', 'rm-choices');
      for (const option of others) {
        const chip = el('button', 'rm-choice');
        chip.type = 'button';
        chip.textContent = option?.label ?? String(option?.id ?? '');
        chip.addEventListener('click', () => answer(option?.id));
        extra.append(chip);
      }
      if (extra.childNodes.length) card.append(extra);
    }

    const actions = el('div', 'rm-ask-actions');
    let moreOpen = false;
    let rejecting = false;
    const more = el('div', 'rm-ask-more');
    more.hidden = true;

    const moreToggle = el('button', 'rm-ask-more-toggle');
    moreToggle.type = 'button';
    moreToggle.setAttribute('aria-label', 'more');
    moreToggle.append(icon('more', 16));
    moreToggle.hidden = !(always || reject || others.length);

    const rebuildMore = () => {
      more.textContent = '';
      more.hidden = !moreOpen;
      if (always) {
        const row = el('button', 'rm-ask-more-row');
        row.type = 'button';
        row.append(icon('check', 14), el('span', '', always.label ? always.label : L(ctx, 'hiveAskAlways')));
        row.addEventListener('click', () => answer(always.id));
        more.append(row);
      }
      if (reject) {
        const row = el('button', 'rm-ask-more-row');
        row.type = 'button';
        row.textContent = L(ctx, 'hiveAskRejectWithReason');
        row.addEventListener('click', () => { rejecting = !rejecting; rebuildMore(); });
        more.append(row);
        if (rejecting) {
          const wrap = el('div', 'rm-input-row');
          const input = el('input', 'rm-input');
          input.type = 'text';
          input.placeholder = L(ctx, 'hiveAskRejectReasonHint');
          const send = el('button', 'rm-send-inline');
          send.type = 'button';
          send.append(icon('send', 14));
          const submit = () => {
            const text = input.value.trim();
            if (text) answer(reject.id, text);
          };
          send.addEventListener('click', submit);
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
          wrap.append(input, send);
          more.append(wrap);
        }
      }
    };

    moreToggle.addEventListener('click', () => { moreOpen = !moreOpen; rebuildMore(); });
    actions.append(moreToggle);

    if (reject) {
      const deny = el('button', 'rm-btn rm-btn-deny');
      deny.type = 'button';
      deny.textContent = L(ctx, 'hiveAskDeny');
      deny.addEventListener('click', () => answer(reject.id));
      actions.append(deny);
    }
    if (once) {
      const allow = el('button', 'rm-btn rm-btn-allow');
      allow.type = 'button';
      allow.textContent = L(ctx, 'hiveAskAllow');
      allow.addEventListener('click', () => answer(once.id));
      actions.append(allow);
    }
    card.append(actions);
    card.append(more);
    rebuildMore();
    return card;
  }

  function questionCard(item) {
    const { ask } = item;
    const card = el('article', 'rm-ask rm-ask-question');
    card.dataset.ask = ask.id;
    const top = el('div', 'rm-ask-head');
    top.append(el('span', 'rm-glyph', avatarFor(item.agent, false, 22)));
    top.append(el('span', 'rm-ask-name', item.name || ''));
    top.append(el('span', 'rm-ask-why', L(ctx, 'hiveAskAsksYou')));
    if (item.where) top.append(el('span', 'rm-ask-where', item.where));
    card.append(top);
    card.append(el('div', 'rm-ask-title rm-ask-question-title', ask.title || ''));
    if (ask.text) card.append(el('p', 'rm-ask-para', ask.text));

    let busy = false;
    const answer = async (optionId, text) => {
      if (busy) return;
      busy = true;
      try { await call(item.key, ask, optionId, text); } finally { busy = false; }
    };

    const options = Array.isArray(ask.options) ? ask.options : [];
    if (options.length) {
      const choices = el('div', 'rm-choices');
      for (const option of options) {
        const chip = el('button', 'rm-choice');
        chip.type = 'button';
        chip.textContent = option?.label ?? String(option?.id ?? '');
        chip.addEventListener('click', () => answer(option?.id));
        choices.append(chip);
      }
      card.append(choices);
    }
    if (ask.free === true) {
      const wrap = el('div', 'rm-input-row');
      const input = el('input', 'rm-input');
      input.type = 'text';
      input.placeholder = L(ctx, 'hiveAskOwnWords');
      const send = el('button', 'rm-send-inline');
      send.type = 'button';
      send.append(icon('send', 14));
      const submit = () => { const text = input.value.trim(); if (text) answer(undefined, text); };
      send.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
      wrap.append(input, send);
      card.append(wrap);
    }
    return card;
  }

  function layout() {
    root.hidden = !items.length;
    const children = [];
    const permissions = items.filter((item) => item.ask.kind === 'permission');
    if (items.length && (opts.titled !== false || permissions.length >= 2)) children.push(head(permissions));
    const keyOf = item => JSON.stringify([item.key, item.ask.id]);
    // A newly inserted question can push a draft below the two-card preview.
    if (items.length <= 2) showAll = false;
    if (!showAll) showAll = items.slice(2).some(item => {
      const card = cards.get(keyOf(item))?.card;
      return card?.contains(document.activeElement) || card?.querySelector('input')?.value;
    });
    const shown = showAll ? items : items.slice(0, 2);
    const next = new Map();
    for (const item of shown) {
      const key = keyOf(item);
      const { ask } = item;
      const sig = JSON.stringify([ctx.lang, item.name, item.agent, item.where, ask.kind, ask.title, ask.text, ask.free, ask.options]);
      const old = cards.get(key);
      const card = old?.sig === sig ? old.card : ask.kind === 'permission' ? permissionCard(item) : questionCard(item);
      next.set(key, { sig, card });
      children.push(card);
    }
    cards = next;
    const more = items.length - shown.length;
    if (more > 0) {
      const toggle = el('button', 'rm-asks-more');
      toggle.type = 'button';
      toggle.textContent = L(ctx, 'hiveAsksMore', { count: more });
      toggle.addEventListener('click', () => { showAll = true; layout(); });
      children.push(toggle);
    }
    syncChildren(root, children);
  }

  return { el: root, update(sessions) { items = collect(ctx, sessions); layout(); } };
}

export function renderAsks(ctx, sessions, opts = {}) {
  const view = createAsks(ctx, opts);
  view.update(sessions);
  return view.el;
}

export default renderAsks;

// The room page: RoomHeader → RoomTalk → RoomDock → HiveAsks → RoomComposer; a wide screen
// puts RoomBoard beside the talk. One entry point: mountRoom(root, ctx, roomId).
import { el, icon } from '../lib/dom.js';
import { createRoomTalk } from './room-talk.js';
import { createRoomDock } from './room-dock.js';
import { createRoomAnswer, createRoomBoard } from './room-board.js';
import { createAsks } from './hive-asks.js';
import { agentIcon, avatarFor } from '../lib/brand.js';
import { bindDial } from './hive-dial.js';

const L = (ctx, key, params) => (typeof ctx.t === 'function' ? ctx.t(key, params ?? {}) : key);
const TR = (ctx, zh, en) => (typeof ctx.tr === 'function' ? ctx.tr(zh, en) : (ctx.lang === 'en' ? en : zh));

function seatName(seat) {
  return seat?.name || seat?.label || seat?.agent || seat?.id || '';
}

export const MENTION_TRIGGER_RE = /(?:^|[\s([{\u3000（【])@([^\s@]{0,24})$/;

const escapeRegex = (value) => String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function tailAliasOf(seat) {
  const name = seatName(seat).trim();
  if (!name) return '';
  const parts = name.split(/[-_·•/—–\s]+/).filter(Boolean);
  if (parts.length < 2) return '';
  const tail = parts[parts.length - 1];
  return tail && tail !== name ? tail : '';
}

export function findMentionTrigger(value, caret) {
  const text = String(value ?? '');
  const end = Number.isInteger(caret) ? Math.max(0, Math.min(caret, text.length)) : text.length;
  const before = text.slice(0, end);
  const match = MENTION_TRIGGER_RE.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  return { query, start: end - query.length - 1, end };
}

export function filterMentionSeats(seats, query) {
  const list = Array.isArray(seats) ? seats : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [...list];
  const scored = [];
  for (let i = 0; i < list.length; i++) {
    const seat = list[i];
    const name = seatName(seat).toLowerCase();
    const tail = tailAliasOf(seat).toLowerCase();
    const id = String(seat?.id ?? '').toLowerCase();
    const agent = String(seat?.agent ?? '').toLowerCase();
    const label = String(seat?.label ?? '').toLowerCase();
    const fields = [tail, name, id, label, agent].filter(Boolean);
    let rank = -1;
    for (const field of fields) {
      if (field === q) { rank = 0; break; }
      if (field.startsWith(q)) rank = rank === -1 ? 1 : Math.min(rank, 1);
      else if (field.includes(q)) rank = rank === -1 ? 2 : Math.min(rank, 2);
    }
    if (rank >= 0) scored.push({ seat, rank, index: i });
  }
  scored.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return scored.map((item) => item.seat);
}

export function mentionedSeatIds(text, seats, excludeRange = null) {
  let source = String(text ?? '');
  if (excludeRange && Number.isInteger(excludeRange.start) && Number.isInteger(excludeRange.end)) {
    source = source.slice(0, excludeRange.start) + ' ' + source.slice(excludeRange.end);
  }
  const picked = new Set();
  const list = Array.isArray(seats) ? seats : [];
  if (!source.includes('@') || !list.length) return picked;
  const tailCounts = new Map();
  for (const seat of list) {
    const tail = tailAliasOf(seat).toLowerCase();
    if (tail) tailCounts.set(tail, (tailCounts.get(tail) ?? 0) + 1);
  }
  const lowered = source.toLowerCase();
  for (const seat of list) {
    const tokens = new Set();
    const name = seatName(seat).trim().toLowerCase();
    if (name) tokens.add(name);
    const id = String(seat?.id ?? '').trim().toLowerCase();
    if (id) tokens.add(id);
    const tail = tailAliasOf(seat).toLowerCase();
    if (tail && tailCounts.get(tail) === 1) tokens.add(tail);
    for (const token of tokens) {
      const re = new RegExp(`(?:^|[\\s([{\\u3000（【])@${escapeRegex(token)}(?=$|[\\s,，.。!！?？:：;；)）\\]】])`, 'i');
      if (re.test(lowered)) {
        picked.add(seat.id);
        break;
      }
    }
  }
  return picked;
}

function seatOfCell(room, cellId) {
  for (const seat of room.seats ?? []) if (room.cells?.[seat.id] === cellId) return seat;
  return null;
}

function fileLimit(model, room) {
  const device = (model.devices ?? []).find((d) => d.id === (room.host ?? room.source?.id));
  const cap = device?.files ?? model.files?.[room.host ?? ''] ?? null;
  if (cap && typeof cap === 'object' && !Array.isArray(cap) && (cap.maxFiles || cap.maxFileBytes || cap.maxMessageBytes)) return cap;
  return null;
}

export function mountRoom(root, ctx, roomId) {
  let model = null;
  let room = null;
  let files = [];
  let sending = false;
  let headerSig = '';
  let asksSig = '';
  let waitsSig = '';
  let questionCard = null;
  let modalBoard = null;
  let unbindDial = null;

  const page = el('div', 'rm-page');
  const header = el('header', 'rm-header');
  const body = el('div', 'rm-body');
  const col = el('div', 'rm-col');
  const talkHost = el('div', 'rm-talk-host');
  const cards = el('div', 'rm-cards');
  const dockHost = el('div', 'rm-dock-host');
  const askCards = createAsks(ctx, { titled: false });
  const asksHost = el('div', 'rm-asks-host', askCards.el);
  const waitsHost = el('div', 'rm-waits-host');
  const composerHost = el('div', 'rm-composer-host');
  const boardHost = el('aside', 'rm-board-host');
  const missing = el('div', 'rm-missing');

  cards.append(dockHost, asksHost, waitsHost);
  col.append(talkHost, cards, composerHost);
  body.append(col, boardHost, missing);
  page.append(header, body);
  root.textContent = '';
  root.append(page);

  const talk = createRoomTalk(ctx, roomId, { onEnter: (cellId) => enterCell(cellId) });
  const answer = createRoomAnswer(ctx, roomId);
  const dock = createRoomDock(ctx, roomId, { answer, onOpenCell: (cell) => enterCell(cell?.id) });
  const board = createRoomBoard(ctx, roomId, { answer });
  talkHost.append(talk.el);
  dockHost.append(dock.el);
  boardHost.append(board.el);

  function enterCell(cellId) {
    if (!cellId || cellId === 'you') return;
    const cell = (model?.cells ?? []).find((c) => c.id === cellId);
    let key = cell?.key ?? null;
    if (!key) key = seatOfCell(room, cellId)?.key ?? null;
    if (key) ctx.go?.('session', key);
  }

  // ---- header ----

  function pickRecipient() {
    if (typeof ctx.openSide === 'function') {
      ctx.openSide(roomId, (seatId) => {
        const seat = (room?.seats ?? []).find((s) => s.id === seatId);
        if (seat) insertMention(seat);
        else input.focus();
      });
    }
  }

  function toggleStyle() {
    const next = ctx.style === 'bubbles' ? 'page' : 'bubbles';
    if (typeof ctx.setStyle === 'function') ctx.setStyle(next); else ctx.style = next;
    apply(model);
  }

  function openBoard() {
    const wrap = el('div', 'rm-board-modal');
    const modalBoardInst = createRoomBoard(ctx, roomId, { answer });
    modalBoardInst.el.querySelector('.rm-board-title').remove();
    wrap.append(modalBoardInst.el);
    if (model) modalBoardInst.update(model);
    modalBoard = modalBoardInst;
    if (typeof ctx.modal === 'function') ctx.modal(wrap, 'rm-board-modal-dialog', () => { modalBoard = null; }, L(ctx, 'roomBoard'));
    else wrap.remove();
  }

  function renderHeader() {
    // A live message must not replace the button under a held finger or close its dial.
    const seats = room.seats ?? [];
    const sig = JSON.stringify([room.title, seats.map(s => [s.id, s.agent, s.node, seatName(s)])]);
    if (sig === headerSig) return;
    headerSig = sig;
    header.textContent = '';
    unbindDial?.(); unbindDial = null;
    const back = el('button', 'icon-btn rm-head-back');
    back.type = 'button';
    back.setAttribute('aria-label', TR(ctx, '返回', 'Back'));
    back.append(icon('back', 20));
    back.addEventListener('click', () => ctx.back?.());
    header.append(back);
    const spread = new Set(seats.map((s) => s.node)).size > 1;
    const main = el('button', 'rm-head-main');
    main.type = 'button';
    main.addEventListener('click', () => pickRecipient());

    const line = el('div', 'rm-head-line');
    line.append(el('span', 'rm-head-title', room.title || room.id || ''));
    main.append(line);

    const sub = el('div', 'rm-head-sub');
    sub.append(el('span', 'rm-head-count', spread
      ? L(ctx, 'hiveCountsQuiet', { devices: new Set(seats.map((s) => s.node)).size, agents: seats.length })
      : L(ctx, 'roomMembers', { agents: seats.length })));
    main.append(sub);
    header.append(main);

    const members = el('button', 'rm-head-members');
    members.type = 'button';
    members.setAttribute('aria-label', L(ctx, 'roomMembersTitle'));
    const visible = seats.length > 5 ? 4 : seats.length;
    for (const seat of seats.slice(0, visible)) members.append(agentIcon(seat.agent || seat.id, 22));
    if (seats.length > visible) members.append(el('span', 'rm-head-extra', '+' + (seats.length - visible)));
    members.addEventListener('click', () => typeof ctx.openSide === 'function' ? ctx.openSide(roomId) : pickRecipient());
    header.append(members);
    unbindDial = bindDial(members, ctx, () => seats, (seatId) => {
      const seat = seats.find((s) => s.id === seatId);
      if (seat) insertMention(seat);
      else input.focus();
    });
  }

  function segments() {
    const box = el('span', 'rm-segments rm-head-segments');
    for (const task of room.tasks ?? []) {
      const seg = el('span', 'rm-seg rm-seg-' + (task.state || 'open'));
      seg.style.setProperty('--part', String(task.state === 'done' ? 1 : (task.steps?.length ? (task.step ?? 0) / task.steps.length : 0)));
      box.append(seg);
    }
    return box;
  }

  // ---- composer ----

  const composer = el('div', 'rm-composer');
  const mentionPop = el('div', 'rm-mention-pop');
  mentionPop.hidden = true;
  mentionPop.setAttribute('role', 'listbox');
  const fileTray = el('div', 'rm-composer-files');
  const crow = el('div', 'rm-composer-row');
  const attach = el('button', 'icon-btn rm-attach');
  const atBtn = el('button', 'rm-at');
  const input = el('textarea', 'rm-composer-input');
  const sendBtn = el('button', 'icon-btn primary rm-composer-send');
  const filePick = document.createElement('input');
  filePick.type = 'file';
  filePick.multiple = true;
  filePick.hidden = true;

  let mentionTrigger = null;
  let mentionMatches = [];
  let mentionIndex = 0;

  function closeMention() {
    mentionTrigger = null;
    mentionMatches = [];
    mentionIndex = 0;
    mentionPop.hidden = true;
    mentionPop.textContent = '';
    atBtn.className = 'rm-at';
  }

  function insertMention(seat, trigger = null) {
    const name = seatName(seat);
    if (!name) return;
    if (trigger) {
      const before = input.value.slice(0, trigger.start);
      const after = input.value.slice(trigger.end);
      const inserted = '@' + name + ' ';
      input.value = before + inserted + after;
      const pos = before.length + inserted.length;
      closeMention();
      input.focus();
      input.setSelectionRange?.(pos, pos);
      autoGrow();
      updateSendState();
      return;
    }
    const picked = mentionedSeatIds(input.value, room?.seats ?? []);
    if (!picked.has(seat.id)) {
      const start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
      const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
      const before = input.value.slice(0, start);
      const after = input.value.slice(end);
      const prefix = before.length > 0 && !/[\s\u3000]$/.test(before) ? ' ' : '';
      const inserted = prefix + '@' + name + ' ';
      input.value = before + inserted + after;
      const pos = before.length + inserted.length;
      input.setSelectionRange?.(pos, pos);
    }
    closeMention();
    input.focus();
    autoGrow();
    updateSendState();
  }

  function renderMentionPop() {
    if (!mentionTrigger || !mentionMatches.length) {
      closeMention();
      return;
    }
    if (mentionIndex >= mentionMatches.length) mentionIndex = 0;
    if (mentionIndex < 0) mentionIndex = mentionMatches.length - 1;
    const picked = mentionedSeatIds(input.value, room?.seats ?? [], mentionTrigger);
    mentionPop.textContent = '';
    mentionMatches.forEach((seat, idx) => {
      const active = idx === mentionIndex;
      const item = el('button', 'rm-mention-item' + (active ? ' is-active' : ''));
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      item.dataset.seatId = seat.id;
      const name = seatName(seat);
      item.append(avatarFor(seat.agent || seat.id, false, 20));
      item.append(el('span', 'rm-mention-name', name));
      const meta = seat.agent && seat.agent !== name ? seat.agent : (seat.id && seat.id !== name ? seat.id : '');
      if (meta) item.append(el('span', 'rm-mention-meta', meta));
      if (picked.has(seat.id)) item.append(el('span', 'rm-mention-picked', '✓'));
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', () => insertMention(seat, mentionTrigger));
      mentionPop.append(item);
    });
    mentionPop.hidden = false;
    atBtn.className = 'rm-at is-open';
    mentionPop.children[mentionIndex]?.scrollIntoView?.({ block: 'nearest' });
  }

  function updateMentionFromInput() {
    const seats = room?.seats ?? [];
    if (!seats.length) { closeMention(); return; }
    const caret = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
    const trigger = findMentionTrigger(input.value, caret);
    if (!trigger) { closeMention(); return; }
    const matches = filterMentionSeats(seats, trigger.query);
    if (!matches.length) { closeMention(); return; }
    const prevId = mentionMatches[mentionIndex]?.id;
    const keepIdx = prevId ? matches.findIndex((s) => s.id === prevId) : -1;
    mentionTrigger = trigger;
    mentionMatches = matches;
    mentionIndex = keepIdx >= 0 ? keepIdx : 0;
    renderMentionPop();
  }

  function moveMention(delta) {
    if (!mentionMatches.length) return;
    mentionIndex = (mentionIndex + delta + mentionMatches.length) % mentionMatches.length;
    renderMentionPop();
  }

  function buildComposer() {
    attach.type = 'button';
    attach.append(icon('plus', 18));
    attach.setAttribute('aria-label', L(ctx, 'hiveFilesAdd'));
    attach.addEventListener('click', () => filePick.click());

    mentionPop.addEventListener('mousedown', (e) => e.preventDefault());

    atBtn.type = 'button';
    atBtn.textContent = '@';
    atBtn.setAttribute('aria-label', TR(ctx, '选择对谁说', 'Choose who to tell'));
    atBtn.addEventListener('mousedown', (e) => e.preventDefault());
    atBtn.addEventListener('click', () => {
      if (!mentionPop.hidden && mentionTrigger && mentionTrigger.query === '') {
        closeMention();
        input.focus();
        return;
      }
      const start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
      const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
      const before = input.value.slice(0, start);
      const after = input.value.slice(end);
      const prefix = before.length > 0 && !/[\s([{\u3000（【]$/.test(before) ? ' ' : '';
      const inserted = prefix + '@';
      input.value = before + inserted + after;
      const pos = before.length + inserted.length;
      input.focus();
      input.setSelectionRange?.(pos, pos);
      autoGrow();
      updateSendState();
      updateMentionFromInput();
    });

    input.rows = 1;
    input.addEventListener('input', (e) => {
      autoGrow();
      updateSendState();
      if (!e?.isComposing) updateMentionFromInput();
    });
    input.addEventListener('click', () => updateMentionFromInput());
    input.addEventListener('keyup', (e) => {
      if (e?.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape') return;
      updateMentionFromInput();
    });
    input.addEventListener('compositionend', () => updateMentionFromInput());
    input.addEventListener('keydown', (e) => {
      if (!mentionPop.hidden && mentionMatches.length > 0 && !e.isComposing) {
        if (e.key === 'ArrowDown') { e.preventDefault(); moveMention(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); moveMention(-1); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(mentionMatches[mentionIndex], mentionTrigger); return; }
        if (e.key === 'Escape') { e.preventDefault(); closeMention(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendNow();
      }
    });

    sendBtn.type = 'button';
    sendBtn.append(icon('send', 18));
    sendBtn.setAttribute('aria-label', L(ctx, 'hiveSend'));
    sendBtn.addEventListener('click', sendNow);

    filePick.addEventListener('change', async () => {
      try {
        const picked = await ctx.pickFiles(filePick.files);
        if (picked?.length) { files.push(...picked); renderComposer(); }
      } catch { /* ctx.pickFiles says what went wrong */ }
      filePick.value = '';
    });

    crow.append(attach, atBtn, input, sendBtn);
    composer.append(fileTray, crow, filePick);
    return composer;
  }

  composerHost.append(composer);
  buildComposer();
  composerHost.append(mentionPop);

  // A short drag or a tap to stop momentum can synthesize a mouse press that
  // blurs the editor. Leave native scrolling, long-press selection and controls alone.
  function keepEditorFocus(event) {
    const active = document.activeElement;
    if (event.button !== 0 || !page.contains(active) || !active.matches('input, textarea, [contenteditable]')) return;
    if (event.target.closest('button, a, input, textarea, select, summary, label, [role="button"], [contenteditable]')) return;
    const touch = event.sourceCapabilities?.firesTouchEvents || window.matchMedia('(pointer: coarse)').matches;
    if (!touch) return;
    event.preventDefault();
  }
  page.addEventListener('mousedown', keepEditorFocus);
  function closeMentionOnOutsideClick(event) {
    if (!mentionPop.hidden && !composerHost.contains(event.target)) closeMention();
  }
  page.addEventListener('click', closeMentionOnOutsideClick);

  // The soft keyboard shrinks the visual viewport (often one frame later via viewport.js rAF):
  // pin the last line after layout settles using ResizeObserver + rAF so long talks stay at bottom.
  let pinFrame = 0;
  const schedulePinBottom = () => {
    if (pinFrame) return;
    const raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : (fn) => window.setTimeout(fn, 0);
    pinFrame = raf(() => {
      pinFrame = 0;
      if (talk.wasAtBottom() || talk.atBottom()) talk.scrollToBottom();
    });
  };
  const pinTalkOnKeyboard = () => {
    if (talk.wasAtBottom() || talk.atBottom()) schedulePinBottom();
  };
  // Wait for both scroll containers to settle after a keyboard or candidate bar resize.
  const showAnswer = () => {
    const field = document.activeElement;
    if (cards.contains(field) && field.matches('input, textarea')) field.scrollIntoView({ block: 'center' });
  };
  const talkResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (talk.wasAtBottom()) talk.scrollToBottom();
      showAnswer();
    })
    : null;
  talkResizeObserver?.observe(talk.el);
  talkResizeObserver?.observe(cards);
  cards.addEventListener('focusin', showAnswer);
  input.addEventListener('focus', pinTalkOnKeyboard);
  window.visualViewport?.addEventListener('resize', pinTalkOnKeyboard);

  function autoGrow() {
    // CSS caps this natural height as the keyboard changes, even without an input event.
    input.style.setProperty('height', 'auto');
    input.style.setProperty('height', input.scrollHeight + 'px');
  }

  function updateSendState() {
    const empty = !input.value.trim() && files.length === 0;
    sendBtn.disabled = sending || empty;
    sendBtn.classList.toggle('is-idle', empty);
  }

  function renderComposer() {
    if (!room) return;
    input.placeholder = L(ctx, 'hiveSayTo', { name: L(ctx, 'hiveEverybody') });
    atBtn.textContent = '@';
    atBtn.hidden = false;

    fileTray.textContent = '';
    fileTray.hidden = files.length === 0;
    files.forEach((file, index) => {
      const chip = el('span', 'rm-file-chip');
      chip.append(el('span', 'rm-file-name', file.name || 'file'));
      const drop = el('button', 'rm-file-drop');
      drop.type = 'button';
      drop.setAttribute('aria-label', L(ctx, 'hiveFilesRemove', { name: file.name || 'file' }));
      drop.textContent = '×';
      drop.addEventListener('click', () => { files.splice(index, 1); renderComposer(); });
      chip.append(drop);
      fileTray.append(chip);
    });

    attach.hidden = false; // the floating capsule always shows its round + key
    updateSendState();
  }

  async function sendNow() {
    if (!room || sending) return;
    const draft = input.value;
    const text = draft.trim();
    if (!text && files.length === 0) return;
    const sentFiles = new Set(files);
    const payload = { room: roomId, text: text || L(ctx, 'hiveFilesOnly') };
    if (files.length) payload.files = files.map((f) => ({ name: f.name, mediaType: f.mediaType, data: f.data }));
    closeMention();
    sending = true;
    if (document.activeElement === sendBtn) input.focus();
    updateSendState();
    try {
      await ctx.call('room-say', payload);
      // The next draft and its attachments can arrive before this acknowledgement.
      if (input.value === draft) {
        input.value = '';
        autoGrow();
      }
      files = files.filter(file => !sentFiles.has(file));
    } catch { /* ctx.call already showed the reason; keep what was typed */ }
    finally {
      sending = false;
      renderComposer();
    }
  }

  // ---- asks (session asks, room question, held up) ----

  function asksSessions() {
    return (model?.cells ?? []).filter((c) => c.room === roomId && Array.isArray(c.asks) && c.asks.length > 0);
  }

  function renderAsksBlock() {
    const sessions = asksSessions();
    const sig = JSON.stringify(sessions.map((s) => [s.key ?? s.id, (s.asks ?? []).map((a) => [a.id, a.kind, a.title, a.text, a.free, (a.options ?? []).map((o) => [o.id, o.label, o.kind])])]));
    if (sig === asksSig) return;
    asksSig = sig;
    asksHost.hidden = sessions.length === 0;
    askCards.update(sessions);
  }

  function roomQuestionCard({ id, rev, who }) {
    const card = el('article', 'rm-ask rm-ask-question rm-room-question');
    const seat = (room.seats ?? []).find(s => s.id === who);
    const top = el('div', 'rm-ask-head');
    top.append(el('span', 'rm-glyph', avatarFor(seat?.agent ?? '', false, 22)));
    top.append(el('span', 'rm-ask-name', seatName(seat)));
    top.append(el('span', 'rm-ask-why', L(ctx, 'hiveAskAsksYou')));
    const title = el('div', 'rm-ask-title rm-ask-question-title');
    const choices = el('div', 'rm-choices');
    let optionsSig;
    const row = el('div', 'rm-input-row');
    const free = el('input', 'rm-input');
    free.type = 'text';
    free.placeholder = L(ctx, 'hiveAskOwnWords');
    const send = el('button', 'rm-send-inline');
    send.type = 'button';
    send.setAttribute('aria-label', L(ctx, 'hiveSend'));
    send.append(icon('send', 14));
    const submit = async (choice) => {
      const draft = free.value;
      const text = choice ?? draft.trim();
      if (!text || send.disabled) return;
      for (const btn of card.querySelectorAll('button')) btn.disabled = true;
      try {
        if (await answer(id, text) && choice == null && free.value === draft) free.value = '';
      } finally { for (const btn of card.querySelectorAll('button')) btn.disabled = false; }
    };
    send.addEventListener('click', () => submit());
    free.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
    row.append(free, send);
    card.append(top, title, row);
    // A refresh of the same question can update its choices during composition.
    function update(task) {
      const text = task.question || task.title || '';
      if (title.textContent !== text) title.textContent = text;
      const options = Array.isArray(task.options) ? task.options : [];
      const sig = JSON.stringify(options);
      if (sig === optionsSig) return;
      optionsSig = sig;
      choices.replaceChildren();
      for (const option of options) {
        const label = typeof option === 'string' ? option : (option?.label ?? String(option));
        const chip = el('button', 'rm-choice', label);
        chip.type = 'button';
        chip.disabled = send.disabled;
        chip.addEventListener('click', () => submit(label));
        choices.append(chip);
      }
      if (options.length) card.insertBefore(choices, row);
      else choices.remove();
    }
    return { card, id, rev, who, update };
  }

  function renderWaits() {
    if (!room) return;
    const waiting = (model?.cells ?? []).filter((c) => c.room === roomId && c.waiting && c.task?.state !== 'need' && (c.asks?.length ?? 0) === 0);
    const question = room.question;
    if (!question || !questionCard || questionCard.id !== question.id || questionCard.rev !== question.rev || questionCard.who !== question.who) {
      questionCard?.card.remove();
      questionCard = question ? roomQuestionCard(question) : null;
      if (questionCard) waitsHost.append(questionCard.card);
    }
    questionCard?.update(question);
    const sig = JSON.stringify(waiting.map((c) => [c.id, c.name]));
    if (sig === waitsSig) return;
    waitsSig = sig;
    for (const btn of waitsHost.querySelectorAll('.rm-held')) btn.remove();
    const card = questionCard?.card ?? null;
    for (const cell of waiting) {
      const btn = el('button', 'rm-held');
      btn.type = 'button';
      btn.append(el('span', 'rm-held-text', L(ctx, 'roomHeldUp', { agent: cell.name || '' })));
      btn.append(el('span', 'rm-held-see', L(ctx, 'roomSee')));
      btn.addEventListener('click', () => enterCell(cell.id));
      waitsHost.insertBefore(btn, card);
    }
  }

  // ---- update ----

  function apply(nextModel) {
    model = nextModel ?? {};
    room = (model.rooms ?? []).find((r) => r.id === roomId) ?? null;
    if (!room) {
      unbindDial?.(); unbindDial = null;
      closeMention();
      headerSig = '';
      dock.update(model);
      body.hidden = true;
      missing.hidden = false;
      missing.textContent = TR(ctx, '这个群不在了', 'This room is gone');
      header.textContent = '';
      return;
    }
    body.hidden = false;
    missing.hidden = true;
    renderHeader();
    renderComposer();
    if (!mentionPop.hidden) updateMentionFromInput();
    talk.update(model);
    dock.update(model);
    board.update(model);
    renderAsksBlock();
    renderWaits();
    if (modalBoard) modalBoard.update(model);
  }

  apply(ctx.model ?? null);

  return {
    update(nextModel) { apply(nextModel); },
    destroy() {
      unbindDial?.();
      closeMention();
      page.removeEventListener('mousedown', keepEditorFocus);
      page.removeEventListener('click', closeMentionOnOutsideClick);
      cards.removeEventListener('focusin', showAnswer);
      talkResizeObserver?.disconnect();
      window.visualViewport?.removeEventListener('resize', pinTalkOnKeyboard);
      try { talk.destroy(); dock.destroy(); board.destroy(); } catch { /* noop */ }
      root.textContent = '';
    },
  };
}

export default mountRoom;

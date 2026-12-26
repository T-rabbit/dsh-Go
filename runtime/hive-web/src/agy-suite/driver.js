// antigravity-web-suite conversations as hive peers. There is no push stream: the
// driver polls ListConversations plus the transcript log and reports what changed.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join as joinPath } from 'node:path';
import { conversationService } from './conversation.js';
import { messages, transcript, userText, validId } from './transcript.js';

export const AGY_AGENT = 'agy';
export const AGY_PREFIX = 'agy/';
export const AGY_LABEL = 'Antigravity';

const RUNNING = 'RUN_STATE_RUNNING';
const running = row => row?.state?.runState === RUNNING;

function titleOf(row) {
  const title = row?.annotations?.title ?? row?.title;
  return typeof title === 'string' && title ? title : undefined;
}

function cwdOf(row) {
  const cwd = row?.metadata?.cwd ?? row?.metadata?.workspace ?? row?.cwd ?? row?.annotations?.cwd;
  return typeof cwd === 'string' && cwd ? cwd : undefined;
}

/**
 * A Peer Driver (peers.js) plus the agy-only helpers:
 * start(hub) begins polling, close() stops it, resolveConversation(id?) picks a bare
 * conversation id for a peer tool call. Creation needs a projectId; without one the
 * driver is read-only and open() only accepts an existing conversation.
 */
export function createAgyDriver({
  geminiRoot, container = 'antigravity-web-suite', dataRoot, projectId, transport, pollMs = 1000, logger,
} = {}) {
  if (typeof geminiRoot !== 'string' || !geminiRoot) throw new TypeError('createAgyDriver needs geminiRoot');

  const service = conversationService({ geminiRoot, container, transport });
  const stateFile = dataRoot ? joinPath(dataRoot, 'hive-web', 'agy-state.json') : undefined;
  const joined = new Set();                 // conversations the hive has opted into
  const delivered = new Map();              // conversation id -> delivery order
  const rows = new Map();                   // latest ListConversations snapshot, by id
  const states = new Map();                 // transcript cursors, by id
  const pending = new Map();                // id -> { id: delivery id, text }
  let hub, online = false, hubKey, closed = false, timer, ticking, deliveryOrder = 0;
  let loading;

  const keyOf = id => AGY_PREFIX + id;
  const bare = key => (typeof key === 'string' && key.startsWith(AGY_PREFIX) ? key.slice(AGY_PREFIX.length) : undefined);
  const emit = (name, ...args) => { try { hub?.peers?.[name]?.(...args); } catch (error) { logger?.warn?.(`agy: ${name} failed (${error?.message ?? error})`); } };

  async function loadState() {
    loading ??= (async () => {
      if (!stateFile) return;
      try {
        const saved = JSON.parse(await readFile(stateFile, 'utf8'));
        for (const id of saved.joined ?? []) if (validId(id)) joined.add(id);
        for (const [id, order] of saved.delivered ?? []) {
          if (validId(id) && Number.isFinite(order)) { delivered.set(id, order); deliveryOrder = Math.max(deliveryOrder, order); }
        }
      } catch { /* no state yet */ }
    })();
    return loading;
  }

  let saving = Promise.resolve();
  function save() {
    if (!stateFile) return Promise.resolve();
    const body = JSON.stringify({ joined: [...joined], delivered: [...delivered] });
    saving = saving.then(async () => {
      await mkdir(dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.new';
      await writeFile(tmp, body, { mode: 0o600 });
      await rename(tmp, stateFile);
    }).catch(error => logger?.warn?.(`agy: state not kept (${error?.message ?? error})`));
    return saving;
  }

  function view(id) {
    const row = rows.get(id);
    if (!row) return undefined;
    const title = titleOf(row), cwd = cwdOf(row);
    return {
      key: keyOf(id), agent: AGY_AGENT, label: AGY_LABEL, ...(title ? { title } : {}), cwd: cwd ?? '', busy: running(row),
    };
  }

  function adopt(found, list) {
    const nextKey = `${found.httpPort}:${found.csrfToken}`;
    if (hubKey !== undefined && hubKey !== nextKey) {
      states.clear(); pending.clear(); delivered.clear(); deliveryOrder = 0;   // another account: cursors and deliveries do not carry over
    }
    hubKey = nextKey; online = true;
    rows.clear();
    for (const [id, row] of list) rows.set(id, row);
  }

  async function refresh() {
    const { hub: found, rows: list } = await service.scan();
    adopt(found, list);
    return found;
  }

  // A transcript read is only for conversations already in the hive.
  async function baseline(id) {
    if (states.has(id)) return states.get(id);
    const state = { seen: new Map(), active: false, outcome: undefined, why: undefined };
    try { for (const row of await transcript(geminiRoot, id)) state.seen.set(row.step_index, JSON.stringify(row)); }
    catch { /* no transcript yet */ }
    states.set(id, state);
    return state;
  }

  function handleRow(id, state, row) {
    const key = keyOf(id);
    emit('alive', key);
    for (const call of row.tool_calls ?? []) {
      if (call?.name) emit('doing', key, call.name, JSON.stringify(call.args ?? {}));
    }
    if (row.type === 'USER_INPUT') {
      if (!state.active) { state.active = true; state.outcome = undefined; state.why = undefined; emit('started', key); }
      const waiting = pending.get(id);
      const said = userText(row.content).replace(/\s+/g, ' ').trim();
      if (waiting && said.includes(waiting.text.replace(/\s+/g, ' ').trim())) {
        pending.delete(id);
        emit('took', key, waiting.id);
      }
    } else if (row.type === 'PLANNER_RESPONSE') {
      if (typeof row.content === 'string' && row.content.trim()) emit('said', key, row.content);
    } else if (row.type === 'ERROR_MESSAGE') {
      state.outcome = 'failed'; state.why = row.error ?? row.content;
    }
    if (row.status === 'ERROR') { state.outcome = 'failed'; state.why ??= row.error; }
    if (row.status === 'CANCELED') state.outcome = 'stopped';
  }

  async function sync(id) {
    const state = await baseline(id);
    const list = await transcript(geminiRoot, id);
    let changed = false;
    for (const row of list) {
      const seen = JSON.stringify(row);
      if (state.seen.get(row.step_index) === seen) continue;
      state.seen.set(row.step_index, seen);
      changed = true;
      handleRow(id, state, row);
    }
    const row = rows.get(id);
    if (state.active && row && !running(row)) {
      state.active = false;
      emit('ended', keyOf(id), state.outcome ?? 'completed', state.why);
      emit('rested', keyOf(id));
    } else if (changed) emit('alive', keyOf(id));
  }

  async function poll() {
    if (closed) return;
    try {
      const { hub: found, rows: list } = await service.scan();
      if (closed) return;
      adopt(found, list);
      for (const id of joined) if (rows.has(id)) await sync(id);
    } catch (error) {
      online = false;
      logger?.debug?.(`agy: offline (${error?.message ?? error})`);
    }
  }

  function scheduled() {
    if (ticking) return ticking;
    ticking = poll().finally(() => { ticking = undefined; });
    return ticking;
  }

  async function start(owner) {
    hub = owner;
    closed = false;
    await loadState();
    for (const id of joined) await baseline(id);
    await poll();
    if (pollMs > 0) { timer = setInterval(scheduled, pollMs); timer.unref?.(); }
    return driver;
  }

  async function close() {
    closed = true;
    if (timer) clearInterval(timer);
    timer = undefined;
    if (ticking) await ticking.catch(() => {});
  }

  async function join(key) {
    const id = bare(key);
    if (!id || !validId(id)) throw new Error('invalid conversation key');
    await loadState();
    await refresh();
    if (!rows.has(id)) throw new Error('no such conversation');
    joined.add(id);
    await save();
    await baseline(id);
    return view(id);
  }

  async function open(agent, cwd, sessionId, options = {}) {
    if (agent !== AGY_AGENT) throw new Error(`there is no ${agent} agy session`);
    await loadState();
    if (sessionId) {
      const id = String(sessionId).startsWith(AGY_PREFIX) ? String(sessionId).slice(AGY_PREFIX.length) : String(sessionId);
      if (!validId(id)) throw new Error('invalid conversation id');
      const found = await refresh();
      if (!rows.has(id)) {
        // GetConversation answers with the conversation itself.
        const got = await service.get(found, id);
        const conversation = got?.conversation ?? got;
        if (conversation?.id !== id) throw new Error('no such conversation');
        rows.set(id, conversation);
      }
      joined.add(id);
      await save();
      await baseline(id);
      return keyOf(id);
    }
    if (!projectId) throw new Error('agy driver is read-only: projectId is not configured');
    const found = await refresh();
    const body = { projectId, ...(options.title ? { title: options.title } : {}), ...(options.tags ? { tags: options.tags } : {}) };
    const result = await service.create(found, body);
    const id = result?.conversation?.id ?? result?.id;
    if (!validId(id)) throw new Error('CreateConversation returned no conversation');
    joined.add(id);
    await save();
    await baseline(id);
    await poll();
    return keyOf(id);
  }

  // A new turn does not queue behind an old one; the language server takes the text as a user message.
  // No image item is known for SendUserCascadeMessage, so pictures are left to the paths in the words.
  async function deliver(key, deliveryId, text, images = []) {
    const id = bare(key);
    if (!id || !validId(id)) throw new Error('invalid conversation key');
    await loadState();
    if (!joined.has(id)) throw new Error('the conversation is not in the hive');
    const found = await refresh();
    await service.sendUserMessage(found, id, String(text ?? ''));
    pending.set(id, { id: deliveryId, text: String(text ?? '') });
    delivered.set(id, ++deliveryOrder);
    await save();
    return { accepted: true };
  }

  async function read(key) {
    const id = bare(key);
    if (!id || !validId(id) || !joined.has(id)) return undefined;
    return messages(await transcript(geminiRoot, id));
  }

  async function resolveConversation(explicitId) {
    await loadState();
    await refresh();
    if (explicitId !== undefined && explicitId !== null && String(explicitId).trim() !== '') {
      let id = String(explicitId).trim();
      if (id.startsWith(AGY_PREFIX)) id = id.slice(AGY_PREFIX.length);
      if (!validId(id)) throw new Error('invalid conversation_id');
      if (!joined.has(id) || !rows.has(id)) throw new Error(`conversation_id ${id} is not joined`);
      return id;
    }
    const live = [...joined].filter(id => rows.has(id) && running(rows.get(id)));
    if (live.length === 1) return live[0];
    if (live.length > 1) {
      throw new Error(`several conversations are running; pass conversation_id to choose one: ${live.join(', ')}`);
    }
    let last, order = -1;
    for (const [id, at] of delivered) if (joined.has(id) && rows.has(id) && at >= order) { order = at; last = id; }
    if (last) return last;
    throw new Error('no conversation is active; pass conversation_id to choose one');
  }

  const driver = {
    owns: key => typeof key === 'string' && key.startsWith(AGY_PREFIX),
    available: () => online,
    agents: async () => (online ? [{ id: AGY_AGENT, label: AGY_LABEL }] : []),
    sessions: () => [...joined].filter(id => rows.has(id)).map(view).filter(Boolean),
    describe: key => { const id = bare(key); return id && joined.has(id) ? view(id) : undefined; },
    idle: key => { const id = bare(key); return Boolean(id && joined.has(id) && rows.has(id) && !running(rows.get(id))); },
    open, join, deliver, read,
    // No stop API was found on the language server; failing is better than pretending.
    stop: async () => { throw new Error('agy driver cannot stop a conversation'); },
    start, close, resolveConversation,
    poll: scheduled,
  };
  return driver;
}

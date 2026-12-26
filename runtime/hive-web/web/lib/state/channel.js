// Browser side of `/dsh-go/v1/agent-backends/channel`: one same-origin WebSocket,
// a client HiveNode for the array frames (the link), request/reply ops, and
// per-session watches over the `s/<key>` feed.
//
//   const channel = createHiveChannel({ onStatus: s => {...} });
//   channel.connect();                       // auto retries every 2s
//   await channel.call('room-say', {...})    // {id, op, ...params} -> result
//   const off = channel.watchSession(key, update => {...});
//   channel.image(key, id)                   // /dsh-go/v1/agent-backends/image?key=&id=
//   channel.status                           // 'connecting' | 'online' | 'offline'
//
// After `{op:'ready',v:1}` it sends `{id, op:'link', node: <newId()>}`; the
// reply's `node` is the host node id (`channel.host`). Every array frame on
// this socket is then a HiveNode link frame, fed to the local Node.

import { newId } from '../hive/feed.js';
import { Node } from '../hive/node.js';

export const CHANNEL_PATH = '/dsh-go/v1/agent-backends/channel';
export const RETRY_MS = 2000;

export function channelUrl(location = globalThis.location) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${CHANNEL_PATH}`;
}

export function createHiveChannel(options = {}) {
  const channel = new HiveChannel(options);
  if (options?.ctx && typeof options.ctx === 'object') { try { options.ctx.channel = channel; } catch { /* read-only ctx */ } }
  return channel;
}

export class HiveChannel {
  status = 'connecting';
  host = null;
  node = null;

  #url; #WebSocket; #retryMs; #onStatus; #onReady;
  #ws = null; #link = null; #seq = 0; #pending = new Map(); #queue = [];
  #subs = new Set(); #timer = null; #closed = false; #opened = false; #linked = false;

  constructor({ url, onStatus = null, onReady = null, WebSocket = globalThis.WebSocket, retryMs = RETRY_MS } = {}) {
    this.#url = url ?? (typeof globalThis.location !== 'undefined' ? channelUrl(globalThis.location) : CHANNEL_PATH);
    this.#WebSocket = WebSocket;
    this.#retryMs = retryMs;
    this.#onStatus = onStatus;
    this.#onReady = onReady;
  }

  connect() {
    this.#closed = false;
    if (this.#ws) return this;
    this.#setStatus('connecting');
    let ws;
    try { ws = new this.#WebSocket(this.#url); } catch { this.#setStatus('offline'); this.#schedule(); return this; }
    this.#ws = ws;
    ws.addEventListener('open', () => { if (this.#ws === ws) { this.#opened = true; this.#flush(); } });
    ws.addEventListener('message', event => { if (this.#ws === ws) this.#onMessage(event?.data ?? event); });
    ws.addEventListener('close', () => { if (this.#ws === ws) this.#lost(); });
    ws.addEventListener('error', () => {});
    return this;
  }

  close() {
    this.#closed = true;
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
    try { this.#ws?.close(); } catch { /* already gone */ }
    this.#ws = null; this.#opened = false; this.#linked = false; this.#link = null;
    this.#setStatus('offline');
  }

  /** Calls an op and settles with its result; rejects with Error(code). */
  call(op, params = {}) {
    return this.#request(op, params);
  }

  /** Same as call, for fire-and-forget sites. */
  send(op, params = {}) {
    return this.#request(op, params);
  }

  /** Follow a feed (`<host>/s/<key>` etc.) through this connection. */
  subscribe(feed, onEntries, { epoch, after = 0, mark, done, onGone } = {}) {
    const record = { feed, onEntries, epoch, after, mark, done: done ?? after, onGone, cursor: after, sub: null };
    this.#subs.add(record);
    if (this.#linked) this.#bind(record);
    return () => {
      this.#subs.delete(record);
      record.sub?.close?.();
      record.sub = null;
    };
  }

  /** Watch one session: attach(feed) then follow its `s/<key>` feed. */
  watchSession(key, onUpdate) {
    let stopped = false;
    let events = [];
    let state = { events: [], loading: true, live: false };
    const emit = patch => { if (stopped) return; state = { ...state, ...patch }; onUpdate?.(state); };
    let unsubscribe = null;
    emit({});
    (async () => {
      try {
        const result = await this.call('attach', { key, feed: true });
        if (stopped) return;
        const feed = result?.feed ?? `${this.host}/s/${key}`;
        unsubscribe = this.subscribe(feed, (entries, change) => {
          if (stopped) return;
          if (change?.reset) events = [];
          for (const entry of entries ?? []) events.push(entry[1]);
          emit({ events: events.slice(), loading: false, live: true, error: undefined });
        });
        emit({ loading: false, live: true, error: undefined });
      } catch (error) {
        if (!stopped) emit({ loading: false, live: false, error: String(error?.message ?? error) });
      }
    })();
    return () => {
      if (stopped) return;
      stopped = true;
      unsubscribe?.(); unsubscribe = null;
      try { if (this.status === 'online') this.call('detach', { key }).catch(() => {}); } catch { /* already closed */ }
    };
  }

  /** The same-origin URL that serves an image attachment of [key]. */
  image(key, id) {
    return `/dsh-go/v1/agent-backends/image?key=${encodeURIComponent(key ?? '')}&id=${encodeURIComponent(id ?? '')}`;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  #setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.#onStatus?.(status);
  }

  #request(op, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(Object.assign(new Error('channel closed'), { code: 'closed' }));
      const id = String(++this.#seq);
      this.#pending.set(id, { resolve, reject });
      this.#sendMessage({ id, op, ...params });
    });
  }

  #sendMessage(message) {
    if (this.#ws && this.#opened) this.#ws.send(JSON.stringify(message));
    else this.#queue.push(message);
  }

  #flush() {
    const queue = this.#queue;
    this.#queue = [];
    for (const message of queue) this.#ws.send(JSON.stringify(message));
  }

  #onMessage(data) {
    if (typeof data !== 'string') return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (Array.isArray(message)) { this.#link?.receive(message); return; }
    if (message?.op === 'ready') { this.#linkRequest(); return; }
    if (message?.id == null) return;
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(Object.assign(new Error(String(message.error?.message ?? message.error ?? 'failed')), { code: message.error?.code ?? 'failed' }));
  }

  #linkRequest() {
    if (this.#linked) return;
    this.node ??= new Node(newId(), {});
    this.#request('link', { node: this.node.id }).then(result => {
      const host = result?.node;
      if (!host || !this.node || this.#linked) return;
      this.host = host;
      this.#link = this.node.link(host, frame => { if (this.#ws) this.#ws.send(JSON.stringify(frame)); });
      this.#linked = true;
      this.#setStatus('online');
      for (const record of this.#subs) this.#bind(record);
      this.#onReady?.(host);
    }).catch(() => { this.#lost(); });
  }

  #bind(record) {
    record.sub = this.node.subscribe(record.feed,
      { epoch: record.epoch, after: record.cursor ?? record.after ?? 0, mark: record.mark, done: record.cursor ?? record.done ?? 0 },
      (entries, change) => {
        if (change?.reset && change.epoch) record.epoch = change.epoch;
        const last = entries?.[entries.length - 1];
        if (last) { record.cursor = last[0]; record.mark = last[2]?.b; }
        record.onEntries?.(entries, change);
      },
      record.onGone ? { onGone: record.onGone } : {});
  }

  #lost() {
    this.#ws = null; this.#opened = false; this.#linked = false; this.#link = null; this.node = null; this.host = null;
    for (const pending of this.#pending.values()) pending.reject(Object.assign(new Error('channel offline'), { code: 'offline' }));
    this.#pending.clear();
    this.#queue = [];
    this.#setStatus('offline');
    this.#schedule();
  }

  #schedule() {
    if (this.#closed) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.#timer = null; this.connect(); }, this.#retryMs);
  }
}

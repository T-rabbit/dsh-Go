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
export const HANDSHAKE_MS = 15_000;
export const REQUEST_MS = 30_000;

export function channelUrl(location = globalThis.location) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${CHANNEL_PATH}`;
}

export function createHiveChannel(options = {}) {
  const channel = new HiveChannel(options);
  if (options?.ctx && typeof options.ctx === 'object') { try { options.ctx.channel = channel; } catch { /* read-only ctx */ } }
  return channel;
}

function failure(code, request) {
  const op = request?.op;
  const uncertain = !!request?.sent && (op === 'ask-answer' ||
    (op.startsWith('room-') && op !== 'room-file' && op !== 'room-made'));
  const message = 'channel ' + code + (uncertain ? '. Result unknown. Check before retrying.' : '');
  return Object.assign(new Error(message), { code, uncertain });
}

// Hold just the writer's cursor between links. In particular an empty reset
// rewinds to its own floor and must not inherit the old mark or position.
function unbind(record) {
  if (!record.sub) return;
  const { epoch, after, mark, done } = record.sub;
  record.from = { epoch, after, mark, done };
  record.sub.close();
  record.sub = null;
}

function publish(watch, patch) {
  watch.state = { ...watch.state, ...patch };
  for (const listener of watch.listeners) listener(watch.state);
}

export class HiveChannel {
  status = 'connecting';
  host = null;
  node = null;

  #url; #WebSocket; #retryMs; #onStatus; #onReady;
  #ws = null; #link = null; #seq = 0; #pending = new Map();
  #subs = new Set(); #watches = new Map(); #timer = null; #closed = false;

  constructor({ url, onStatus = null, onReady = null, WebSocket = globalThis.WebSocket, retryMs = RETRY_MS } = {}) {
    this.#url = url ?? (typeof globalThis.location !== 'undefined' ? channelUrl(globalThis.location) : CHANNEL_PATH);
    this.#WebSocket = WebSocket;
    this.#retryMs = retryMs;
    this.#onStatus = onStatus;
    this.#onReady = onReady;
  }

  connect() {
    if (this.#ws) return this;
    this.#closed = false;
    clearTimeout(this.#timer);
    this.#setStatus('connecting');
    let ws;
    try { ws = new this.#WebSocket(this.#url); } catch { this.#lost(); return this; }
    this.#ws = ws;
    // One deadline covers opening the transport, receiving ready and completing link.
    this.#timer = setTimeout(() => this.#lost('timeout'), HANDSHAKE_MS);
    ws.addEventListener('message', event => { if (this.#ws === ws) this.#onMessage(event.data); });
    ws.addEventListener('close', () => { if (this.#ws === ws) this.#lost(); });
    ws.addEventListener('error', () => { if (this.#ws === ws) this.#lost(); });
    return this;
  }

  close() {
    this.#closed = true;
    this.#lost('closed');
  }

  /** Calls an op and settles with its result; rejects with Error(code). */
  call(op, params = {}) {
    return this.#request(op, params);
  }

  /** Same as call, for fire-and-forget sites. */
  send(op, params = {}) {
    return this.#request(op, params);
  }

  /** Follow a feed through this connection, resuming from the last received position. */
  subscribe(feed, onEntries, { epoch, after = 0, mark, done, onGone } = {}) {
    const record = { feed, onEntries, from: { epoch, after, mark, done }, onGone };
    this.#subs.add(record);
    if (this.#link) this.#bind(record);
    return () => {
      this.#subs.delete(record);
      unbind(record);
    };
  }

  /** A host owns one attachment per session key and socket, shared by its viewers. */
  watchSession(key, onUpdate) {
    let watch = this.#watches.get(key);
    if (!watch) {
      watch = { key, listeners: new Set(), state: { events: [], loading: true, live: false } };
      watch.onEntries = (entries, { reset }) => {
        const events = reset ? [] : watch.state.events.slice();
        for (const [, event] of entries) events.push(event);
        publish(watch, { events });
      };
      this.#watches.set(key, watch);
    }
    watch.listeners.add(onUpdate);
    onUpdate(watch.state);
    if (this.#link && !watch.sub && !watch.attaching) this.#attach(watch);
    return () => {
      if (!watch.listeners.delete(onUpdate) || watch.listeners.size) return;
      if (this.#watches.get(key) !== watch) return;
      this.#watches.delete(key);
      if (watch.sub) {
        unbind(watch);
        this.#detach(key);
      }
    };
  }

  async #attach(watch) {
    const { key } = watch;
    const node = this.node;
    watch.attaching = true;
    if (watch.host !== this.host) {
      watch.host = this.host;
      watch.from = undefined;
      watch.state = { ...watch.state, events: [] };
    }
    if (!watch.state.loading) publish(watch, { loading: true, live: false, error: undefined });
    if (this.#watches.get(key) !== watch) return;
    let result, error;
    try { result = await this.call('attach', { key, feed: true }); }
    catch (err) { error = err; }
    if (node !== this.node) return;
    watch.attaching = false;
    if (this.#watches.get(key) !== watch) {
      // A late detach is key-scoped and would cancel a newer visit to this session.
      if (!this.#watches.has(key) && (!error || error.code === 'timeout')) this.#detach(key);
      return;
    }
    if (error) {
      if (error.code === 'timeout') this.#detach(key);
      publish(watch, { loading: false, live: false, error: error.message });
      return;
    }
    watch.feed = result?.feed ?? this.host + '/s/' + key;
    this.#bind(watch);
    publish(watch, { loading: false, live: true, error: undefined });
  }

  #detach(key) {
    this.call('detach', { key }).catch(() => {});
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

  #request(op, params) {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(failure('closed'));
      const id = String(++this.#seq);
      const request = { op, resolve, reject, data: JSON.stringify({ ...params, id, op }) };
      // Pending is also the queue. Expiring or closing removes unsent work too.
      request.timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(failure('timeout', request));
      }, REQUEST_MS);
      this.#pending.set(id, request);
      if (this.#link || op === 'link') this.#send(request);
    });
  }

  #send(request) {
    request.sent = true;
    try { this.#ws.send(request.data); }
    catch { this.#lost(); }
    request.data = null;
  }

  #onMessage(data) {
    if (typeof data !== 'string') return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (Array.isArray(message)) { this.#link?.receive(message); return; }
    if (message?.op === 'ready') { this.#linkRequest(); return; }
    const pending = this.#pending.get(message?.id);
    if (!pending?.sent) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(Object.assign(new Error(String(message.error?.message ?? message.error ?? 'failed')), { code: message.error?.code ?? 'failed' }));
  }

  async #linkRequest() {
    if (this.node) return;
    const node = this.node = new Node(newId());
    const ws = this.#ws;
    let result;
    try { result = await this.#request('link', { node: node.id }); }
    catch { if (this.#ws === ws) this.#lost(); return; }
    if (this.#ws !== ws) return;
    if (!result?.node) return this.#lost();
    clearTimeout(this.#timer);
    this.host = result.node;
    this.#link = node.link(this.host, frame => ws.send(JSON.stringify(frame)));
    for (const request of this.#pending.values()) if (!request.sent) this.#send(request);
    if (this.#ws !== ws) return;
    this.#setStatus('online');
    // Let the store drop feeds belonging to the previous host before rebinding.
    this.#onReady?.(this.host);
    for (const record of this.#subs) if (!record.sub) this.#bind(record);
    for (const watch of this.#watches.values()) if (!watch.attaching && !watch.sub) this.#attach(watch);
  }

  #bind(record) {
    record.sub = this.node.subscribe(record.feed, record.from, record.onEntries, { onGone: record.onGone });
  }

  #lost(code = 'offline') {
    clearTimeout(this.#timer);
    const ws = this.#ws;
    this.#ws = null;
    this.#link?.down();
    this.#link = null;
    this.host = this.node = null;
    try { ws?.close(); } catch { /* already gone */ }
    for (const request of this.#pending.values()) {
      clearTimeout(request.timer);
      request.reject(failure(code, request));
    }
    this.#pending.clear();
    for (const record of this.#subs) unbind(record);
    for (const watch of this.#watches.values()) {
      unbind(watch);
      watch.attaching = false;
      publish(watch, { loading: false, live: false, error: failure(code).message });
    }
    this.#setStatus('offline');
    if (this.#closed) {
      this.#subs.clear();
      this.#watches.clear();
    } else {
      this.#timer = setTimeout(() => this.connect(), this.#retryMs);
    }
  }
}

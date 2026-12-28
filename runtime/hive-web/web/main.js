// Hive Web app shell: auth gate → channel → raw feed store → routes → top bar.
// Everything is native ES modules. No HTML strings, no inline script/style.
import { el, button, icon } from './lib/dom.js';
import { parseRoute as parseHash, routeHash } from './lib/route.js';
import { HiveChannel } from './lib/state/channel.js';
import { buildModel } from './lib/state/hive-model.js';
import { nextTheme, readFront, writeFront } from './lib/state/hive-front.js';
import { readTalkStyle, writeTalkStyle } from './lib/state/hive-talk-style.js';
import { t as translate } from './lib/state/l10n.js';
import { mountHive } from './ui/hive-page.js';
import { mountRoom } from './ui/room-page.js';
import { mountSession } from './ui/session-view.js';
import { mountLogin } from './ui/login-view.js';
import { openSide } from './ui/room-side.js';
import { openNew } from './ui/new-room.js';
import { openSeat } from './ui/seat-config.js';
import { guardFormClose, installViewportSync } from './lib/viewport.js';

const app = document.getElementById('app');
const front = readFront();
let lang = front.lang || 'zh';
let theme = front.theme || 'auto';
let style = readTalkStyle();
const modelListeners = new Set();
const openModals = new Set();

const raw = {
  host: null,
  devices: new Map(), // id -> here body
  rooms: new Map(),   // id -> { id, host, records: Map<id, record>, title, cwd, synced }
  talk: [],
};
const roomSubs = new Map(); // id -> [unsubscribe...]
let feedSubs = [];        // hive / talk unsubscribe
let modelTimer = null;

const ctx = {
  model: buildModel({}),
  lang,
  style,
  channel: null,
  t(key, params) { return translate(ctx.lang, key, params || {}); },
  tr(zh, en) { return ctx.lang === 'en' ? en : zh; },
  to(key, params) { return translate(ctx.lang, key, params); },
  at(until) { return snapshot(until); },
  call(op, params) {
    return ctx.channel.call(op, params || {}).catch(error => {
      ctx.toast(requestMessage(error));
      throw error;
    });
  },
  toast,
  go,
  back() { if (location.hash && location.hash !== '#/hive') history.back(); else go('hive'); },
  modal: openModal,
  onModel(listener) { modelListeners.add(listener); return () => modelListeners.delete(listener); },
  confirmSessionMode(session, mode) {
    const device = raw.devices.get(session.host);
    const bound = device?.sessions?.find(item => item.key === session.key && item.room === session.room && item.seat === session.seat);
    if (!bound) return;
    if (bound.mode !== mode) {
      const sessions = device.sessions.map(item => item === bound ? { ...item, mode } : item);
      raw.devices.set(session.host, { ...device, sessions });
    }
    refreshModel();
  },
  openSide(roomId, onRecipient) { return openSide(ctx, roomId, onRecipient); },
  openNew(roomId, opts) { return openNew(ctx, roomId, opts); },
  openSeat(roomId, seatId) { return openSeat(ctx, roomId, seatId); },
  setStyle(next) { style = next; ctx.style = next; writeTalkStyle(next); currentView?.update?.(ctx.model); },
  async pickFiles(files) {
    const list = Array.from(files || []);
    return Promise.all(list.map(async file => ({
      name: file.name, mediaType: file.type || 'application/octet-stream', data: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    })));
  },
  showFile(roomId, file, taskId) { return showFile(roomId, file, taskId); },
};

// ── raw store: hive feed → here + room index → per-room record feeds ────────

function snapshot(until = null) {
  return buildModel({
    devices: [...raw.devices.values()],
    rooms: [...raw.rooms.values()].filter(room => !room.deleted).map(room => ({
      id: room.id, host: room.host, records: [...room.records.values()],
    })),
    talk: raw.talk,
  }, { until });
}

function refreshModel() {
  clearTimeout(modelTimer);
  modelTimer = null;
  ctx.model = snapshot();
  for (const listener of [...modelListeners]) { try { listener(ctx.model); } catch { /* a closed view */ } }
  currentView?.update?.(ctx.model);
  updateTop();
}

function scheduleModel() {
  if (!modelTimer) modelTimer = setTimeout(refreshModel, 30);
}

function resetHive() {
  raw.devices.clear();
  raw.rooms.clear();
  for (const list of roomSubs.values()) for (const unsub of list) try { unsub(); } catch { /* gone */ }
  roomSubs.clear();
}

function resetStore() {
  for (const unsub of feedSubs) try { unsub(); } catch { /* gone */ }
  feedSubs = [];
  resetHive();
  raw.host = null; raw.talk = [];
}

function subscribeRoom(id) {
  if (roomSubs.has(id) || !raw.host) return;
  const room = raw.rooms.get(id);
  if (!room) return;
  // A record can appear in the legacy window, the full log and the live feed.
  // A new epoch replaces only its own contribution to the merged history.
  const sources = new Map(['', '/log', '/live'].map(part => [part, new Map()]));
  const subs = [];
  for (const [part, source] of sources) {
    subs.push(ctx.channel.subscribe(`${raw.host}/t/${id}${part}`, (entries, change) => {
      if (raw.rooms.get(id) !== room) return;
      if (change?.reset && source.size) {
        source.clear();
        room.records.clear();
        for (const other of sources.values()) {
          for (const [key, record] of other) room.records.set(key, record);
        }
      }
      for (const [, record] of entries) {
        if (record?.id === undefined || record.at === undefined) continue;
        source.set(record.id, record);
        room.records.set(record.id, record);
      }
      scheduleModel();
    }));
  }
  roomSubs.set(id, subs);
}

function onHiveEntries(entries, change) {
  if (change?.reset) resetHive();
  for (const entry of entries || []) {
    const body = entry?.[1];
    if (!body || typeof body !== 'object') continue;
    if (body.here && typeof body.here === 'object') {
      raw.devices.set(body.here.id, body.here);
    }
    if (typeof body.room === 'string' || typeof body.room === 'number') {
      const id = String(body.room);
      if (body.deleted === true) {
        raw.rooms.delete(id);
        for (const u of roomSubs.get(id) || []) try { u(); } catch {}
        roomSubs.delete(id);
      } else {
        const room = raw.rooms.get(id) ?? { id, host: raw.host, records: new Map(), title: '', cwd: '' };
        room.host = raw.host;
        if (typeof body.title === 'string') room.title = body.title;
        if (typeof body.cwd === 'string') room.cwd = body.cwd;
        raw.rooms.set(id, room);
        subscribeRoom(id);
      }
    }
  }
  scheduleModel();
}

function onTalkEntries(entries, change) {
  if (change?.reset) raw.talk = [];
  for (const entry of entries || []) {
    const body = entry?.[1];
    if (body && typeof body === 'object') raw.talk.push(body);
  }
  scheduleModel();
}

function ensureFeeds(host) {
  if (raw.host === host) return;
  if (raw.host !== null) resetStore();
  raw.host = host;
  feedSubs.push(ctx.channel.subscribe(`${host}/hive`, onHiveEntries));
  feedSubs.push(ctx.channel.subscribe(`${host}/talk`, onTalkEntries));
  scheduleModel();
}

// ── top bar, connection status, routing ─────────────────────────────────────

const shell = el('div', 'app-shell');
const bar = el('header', 'app-bar');
const menuBtn = el('button', 'app-circle app-menu-btn');
menuBtn.type = 'button'; menuBtn.setAttribute('aria-label', '菜单');
menuBtn.append(icon('menu', 20));
const titles = el('div', 'app-title-wrap');
const titleEl = el('div', 'app-title', '');
const subEl = el('div', 'app-sub', '');
titles.append(titleEl, subEl);
const plusBtn = el('button', 'app-circle app-plus-btn');
plusBtn.type = 'button'; plusBtn.setAttribute('aria-label', '开新群');
plusBtn.append(icon('plus', 22));
const conn = el('span', 'app-conn');
const connDot = el('i', 'dot'); connDot.setAttribute('aria-hidden', 'true');
const connText = el('span', '');
conn.append(connDot, connText);
bar.append(menuBtn, titles, plusBtn);
const viewHost = el('main', 'app-view');
shell.append(bar, viewHost);
app.replaceChildren(shell);

let currentView = null;
let currentRoute = null;

function rerender() {
  currentView?.destroy?.();
  currentView = null;
  viewHost.replaceChildren();
  currentRoute = parseHash();
  try {
    if (currentRoute.name === 'room') currentView = mountRoom(viewHost, ctx, currentRoute.id);
    else if (currentRoute.name === 'session') currentView = mountSession(viewHost, ctx, currentRoute.key);
    else currentView = mountHive(viewHost, ctx);
    currentView?.update?.(ctx.model);
  } catch (error) {
    viewHost.append(el('p', 'card danger', `页面加载失败：${error?.message || error}`));
  }
  updateTop();
}

function go(to, id) { location.hash = routeHash(to, id); }

function updateTheme() {
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = theme;
}

function updateTop() {
  document.documentElement.lang = ctx.lang === 'en' ? 'en' : 'zh-CN';
  shell.dataset.route = currentRoute?.name || 'hive';
  setConn(conn.dataset.status || 'offline');
  const m = ctx.model;
  if (currentRoute?.name === 'room') {
    const room = m.room?.(currentRoute.id);
    titleEl.textContent = room?.title || ctx.t('desktopHiveRooms');
    subEl.textContent = room ? `${room.seats?.length ?? 0} ${ctx.tr('位成员', 'members')}` : '';
  } else if (currentRoute?.name === 'session') {
    const s = m.sessions?.find(item => item.key === currentRoute.key);
    titleEl.textContent = s?.title || s?.name || currentRoute.key;
    subEl.textContent = s?.label || '';
  } else {
    const devices = (m.devices ?? []).length;
    const agents = (m.agents ?? []).length || Math.max(0, (m.cells ?? []).length - 1);
    titleEl.textContent = ctx.t('hiveTitle');
    subEl.textContent = ctx.t('hiveCountsQuiet', { devices, agents });
  }
  document.title = `${titleEl.textContent || '蜂巢'} · DSH Go 蜂巢`;
}

function menuRow(label, value, onClick) {
  const row = el('button', 'app-menu-row');
  row.type = 'button';
  row.append(el('span', '', label), el('span', 'app-menu-hint', value));
  if (typeof onClick === 'function') row.addEventListener('click', onClick);
  return row;
}

function openMenu() {
  const box = el('div', 'app-menu');
  box.append(el('h2', '', ctx.tr('菜单', 'Menu')));
  let close;
  const themeName = theme === 'auto' ? ctx.tr('跟随系统', 'Auto') : theme === 'dark' ? ctx.tr('深色', 'Dark') : ctx.tr('浅色', 'Light');
  box.append(menuRow(ctx.tr('主题', 'Theme'), themeName, () => {
    theme = nextTheme(theme, Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
    writeFront({ theme }); updateTheme(); close?.();
  }));
  box.append(menuRow(ctx.tr('语言', 'Language'), ctx.lang === 'zh' ? '中文' : 'English', () => {
    lang = lang === 'zh' ? 'en' : 'zh'; ctx.lang = lang; writeFront({ lang }); close?.(); rerender();
  }));
  const statusRow = el('div', 'app-menu-row', el('span', '', ctx.tr('连接', 'Connection')), conn);
  box.append(statusRow);
  close = openModal(box, 'app-menu-modal');
  return close;
}

menuBtn.addEventListener('click', openMenu);
plusBtn.addEventListener('click', () => ctx.openNew && ctx.openNew());
window.addEventListener('hashchange', () => {
  for (const close of [...openModals].reverse()) close();
  rerender();
});

function setConn(status) {
  conn.dataset.status = status;
  connText.textContent = status === 'online' ? ctx.tr('在线', 'online') : status === 'connecting' ? ctx.tr('连接中…', 'connecting…') : ctx.tr('离线', 'offline');
}

// ── modal, toast, files ─────────────────────────────────────────────────────

function requestMessage(error) {
  if (error?.uncertain) return error.code === 'timeout'
    ? ctx.tr('请求超时，提交结果未知，请先核对再重试。', 'Request timed out. Check the result before submitting again.')
    : ctx.tr('连接已断开，提交结果未知，请先核对再重试。', 'Disconnected. Check the result before submitting again.');
  if (error?.code === 'timeout') return ctx.tr('请求超时，请重试。', 'Request timed out. Please retry.');
  return error?.message || String(error);
}

function toast(text) {
  const node = el('div', 'hw-toast', String(text));
  node.setAttribute('role', 'status');
  // A native modal covers even a fixed body child with a higher z-index.
  const dialogs = document.body.querySelectorAll('dialog[open]');
  const host = dialogs[dialogs.length - 1] ?? document.body;
  host.append(node);
  setTimeout(() => node.remove(), 2600);
}

function openModal(content, className = '', onClose, title) {
  const dialog = document.createElement('dialog');
  dialog.className = 'hw-modal' + (className ? ' ' + className : '');
  const closer = document.createElement('button');
  closer.type = 'button'; closer.className = 'hw-modal-close'; closer.setAttribute('aria-label', ctx.tr('关闭', 'Close'));
  closer.append(icon('close', 18));
  if (title) {
    // Keep the close target outside the scrollport when the keyboard pans a form.
    dialog.classList.add('hw-form-modal');
    dialog.setAttribute('aria-label', title);
    content.classList.add('hw-form-body');
    dialog.append(el('header', 'hw-form-head', el('h2', { title }, title), closer), content);
    guardFormClose(dialog, content, closer);
  } else dialog.append(closer, content);
  const close = () => {
    // Native close events can arrive after a button, cancel or route change already cleaned up.
    if (!openModals.delete(close)) return;
    if (dialog.open) dialog.close();
    dialog.remove();
    onClose?.();
  };
  dialog.addEventListener('close', close);
  closer.addEventListener('click', close);
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  openModals.add(close);
  document.body.append(dialog);
  try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
  return close;
}

function bytesToBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function base64ToBytes(data) {
  const binary = atob(String(data || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function showFile(roomId, file, taskId) {
  try {
    const task = taskId ?? file?.task;
    const path = file?.path ?? file?.name;
    const result = task
      ? await ctx.channel.call('room-made', { room: roomId, task, path })
      : await ctx.channel.call('room-file', { room: roomId, file: file?.id });
    const bytes = base64ToBytes(result.data);
    const type = result.mediaType || 'application/octet-stream';
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const box = el('div', 'hw-file-preview');
    box.append(el('h2', 'hw-file-name', result.name || file?.name || 'file'));
    if (type.startsWith('image/')) {
      const img = document.createElement('img'); img.src = url; img.alt = result.name || ''; img.className = 'hw-file-image';
      box.append(img);
    } else {
      box.append(el('p', 'muted', `${type} · ${result.size ?? bytes.length} B`));
    }
    const link = el('a', 'primary hw-file-download', ctx.tr('下载', 'Download'));
    link.href = url; link.download = result.name || file?.name || 'file';
    box.append(link);
    return ctx.modal(box, 'hw-file-modal', () => URL.revokeObjectURL(url));
  } catch (error) { toast(requestMessage(error)); }
}

// ── boot ────────────────────────────────────────────────────────────────────

async function boot() {
  try {
    const response = await fetch('/api/auth/status', { cache: 'no-store', credentials: 'same-origin' });
    if (response.status === 401) {
      const loginCtx = { lang, tr: (zh, en) => (lang === 'en' ? en : zh), t: (key, params) => translate(lang, key, params || {}) };
      mountLogin(app, loginCtx);
      return;
    }
    if (!response.ok) throw new Error(`auth status ${response.status}`);
  } catch (error) {
    app.replaceChildren(el('div', 'app-boot', `无法连接 hive-web：${error?.message || error}`));
    return;
  }
  ctx.lang = lang; ctx.style = style;
  updateTheme();
  const channel = new HiveChannel({
    onStatus: status => { setConn(status); },
    onReady: host => { ensureFeeds(host); },
  });
  ctx.channel = channel;
  setConn(channel.status);
  window.addEventListener('beforeunload', () => channel.close(), { once: true });
  rerender();
  channel.connect();
}

installViewportSync();
boot();

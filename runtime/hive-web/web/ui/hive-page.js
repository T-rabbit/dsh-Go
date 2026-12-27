// 蜂巢首页：计数 → 六边形地图 + 最近 1 小时 → 等你决定 → 正在进行 → 群卡 → 动态 → 空态。
// 宽屏（≥960px）三栏：左「等你决定 + 群卡」，中「地图 + 时间轴」，右「动态」。
//
// mountHive(root, ctx) → { update(model), destroy() }。
// 页面只读 ctx.model（当前）与 ctx.at(until)（回放快照）；不改 model 上的任何东西。

import { el, icon } from '../lib/dom.js';
import { createHiveMap } from './hive-map.js';
import { createTimeline } from './hive-timeline.js';
import { createHivePanel } from './hive-panel.js';
import { renderLive } from './hive-live.js';
import { renderRooms, renderFirstRoom } from './hive-rooms.js';
import { hiveNews, renderNews, tx, ago, listOf } from './hive-news.js';
import { createAsks } from './hive-asks.js';

const SPAN = 3600 * 1000;
const WIDE_MIN = 960;

function countBusy(model) {
  return listOf(model && model.cells).filter((cell) => cell.busy).length;
}

function agentCount(model) {
  const agents = listOf(model && model.agents);
  if (agents.length) return agents.length;
  return Math.max(0, listOf(model && model.cells).length - 1);
}

function deviceName(model, host) {
  const device = listOf(model && model.devices).find((each) => (each.id ?? each.host) === host);
  return device ? device.name ?? device.id : null;
}

function sectionLabel(text, count, className) {
  const node = el('div', `hv-label ${className}`);
  node.append(el('span', 'hv-label__text', text));
  if (count != null) node.append(el('span', 'hv-label__count', String(count)));
  return node;
}

export function mountHive(root, ctx) {
  const page = el('div', 'hv-page');
  const cols = el('div', 'hv-cols');

  const left = el('div', 'hv-col hv-col--left');
  const center = el('div', 'hv-col hv-col--center');
  const right = el('div', 'hv-col hv-col--right');

  const title = el('h1', 'hv-title', tx(ctx, 'hiveTitle'));
  title.hidden = true;
  const counts = el('div', 'hv-counts');
  counts.hidden = true; // app-bar already shows "N 台设备 · M 个 Agent" and its + button
  const newButton = el('button', 'hv-new');
  newButton.type = 'button';
  newButton.setAttribute('aria-label', tx(ctx, 'hiveNewRoom'));
  newButton.append(icon('plus', 18));
  newButton.addEventListener('click', () => ctx.openNew && ctx.openNew());
  counts.append(el('span', 'hv-counts__text'), newButton);

  const askCards = createAsks(ctx);
  const asksHost = el('div', 'hv-asks', askCards.el);
  const waitsHost = el('div', 'hv-waits');
  const waiting = el('div', 'hv-waiting', asksHost, waitsHost);
  const roomsLabel = sectionLabel(tx(ctx, 'desktopHiveRooms') === 'desktopHiveRooms' ? ctx.tr('群', 'Rooms') : tx(ctx, 'desktopHiveRooms'), 0, 'hv-label--rooms');
  const roomsRow = el('div', 'hv-rooms');
  const roomsHost = el('div', 'hv-rooms-host', roomsRow);
  left.append(title, counts, waiting, roomsLabel, roomsHost);

  const mapHost = el('div', 'hv-map-host');
  const timelineHost = el('div', 'hv-tl-host');
  const liveLabel = sectionLabel(tx(ctx, 'hiveNowTitle'), 0, 'hv-label--live');
  const liveHost = el('div', 'hv-live-host');
  const emptyHost = el('div', 'hv-empty-host');
  center.append(mapHost, timelineHost, liveLabel, liveHost, emptyHost);

  const newsLabel = sectionLabel(tx(ctx, 'desktopHiveActivity') === 'desktopHiveActivity' ? ctx.tr('动态', 'Activity') : tx(ctx, 'desktopHiveActivity'), null, 'hv-label--news');
  const newsHost = el('div', 'hv-news-host');
  right.append(newsLabel, newsHost);

  cols.append(left, center, right);

  const panelHost = el('div', 'hv-panel-host');
  page.append(cols, panelHost);
  root.append(page);

  const map = createHiveMap(ctx, {
    onPick: (id) => pickCell(id),
    onPickDevice: (host) => pickDevice(host),
  });
  mapHost.append(map.el);

  const timeline = createTimeline(ctx, {
    onSeek: (part) => seek(part),
    onRelease: () => release(),
    onLive: () => goLive(),
  });
  timelineHost.append(timeline.el);

  const panel = createHivePanel(ctx);
  panelHost.append(panel.el);

  let live = ctx.model ?? null;
  let head = null;
  let picked = null;
  let device = null;
  let now = (live && Number.isFinite(live.now)) ? live.now : Date.now();
  let clockTimer = 0;
  let playTimer = 0;
  const waitingSig = {};
  let destroyed = false;
  let wide = typeof matchMedia === 'function' ? matchMedia(`(min-width: ${WIDE_MIN}px)`).matches : false;

  const wideQuery = typeof matchMedia === 'function' ? matchMedia(`(min-width: ${WIDE_MIN}px)`) : null;
  const onWide = () => { wide = !!(wideQuery && wideQuery.matches); if (!destroyed) render(); };
  if (wideQuery && wideQuery.addEventListener) wideQuery.addEventListener('change', onWide);

  function view() {
    if (head == null) return live;
    try {
      const snapshot = ctx.at ? ctx.at(head) : null;
      if (snapshot) return snapshot;
    } catch { /* 回放不可用时退回当前 */ }
    return live;
  }

  function findCell(model, id) {
    return listOf(model && model.cells).find((cell) => cell.id === id) ?? null;
  }

  function pickCell(id) {
    if (id == null) { picked = null; device = null; render(); return; }
    if (picked === id) {
      const cell = findCell(live, id) ?? findCell(view(), id);
      const key = cell && (cell.key ?? cell.session);
      if (key && ctx.go) { ctx.go('session', key); return; }
      picked = null; render(); return;
    }
    picked = id; device = null; render();
  }

  function pickDevice(host) {
    if (device === host) device = null;
    else { device = host; picked = null; }
    render();
  }

  function seek(part) {
    if (playTimer) { clearInterval(playTimer); playTimer = 0; }
    const p = Math.min(1, Math.max(0, part));
    head = p > 0.985 ? null : now - Math.round((1 - p) * SPAN);
    render();
  }

  function stopPlay() { if (playTimer) { clearInterval(playTimer); playTimer = 0; } }

  function release() {
    stopPlay();
    if (head == null) return;
    playTimer = setInterval(() => {
      if (head == null) { stopPlay(); return; }
      const next = head + 100 * 100;
      if (next >= now) { head = null; stopPlay(); }
      else head = next;
      render();
    }, 100);
  }

  function goLive() { stopPlay(); head = null; render(); }

  function atWorkList(model, liveNow) {
    const asked = new Set();
    if (head == null) {
      for (const cell of listOf(live.cells)) if (Array.isArray(cell.asks) && cell.asks.length) asked.add(cell.id);
      for (const room of listOf(live.rooms)) {
        const who = room.question?.who;
        if (who == null) continue;
        const bySeat = room.cells ? room.cells[who] : null;
        if (bySeat) asked.add(bySeat);
      }
    }
    const busy = listOf(model.cells).filter((cell) => !cell.isYou && (cell.busy || cell.waiting) && !asked.has(cell.id));
    busy.sort((a, b) => (a.waiting ? 0 : 1) - (b.waiting ? 0 : 1));
    const apart = new Set(busy.map((cell) => cell.host)).size > 1;
    return busy.map((cell) => ({ ...cell, where: apart ? deviceName(model, cell.host) : null }));
  }

  function renderWaiting(model) {
    if (head != null) {
      waitingSig.waits = 'replay';
      waiting.hidden = true;
      return;
    }
    const sessions = listOf(model.sessions);
    const rooms = listOf(model.rooms);
    const asking = sessions.filter((s) => s.asks?.length);
    const held = sessions.filter((s) => s.waiting && !s.asks?.length);
    const questions = rooms.filter((room) => room.question);
    // 待答输入和跳转按钮独立刷新，时钟或其他房间的待办变化都不应打断输入。
    const asks = JSON.stringify([ctx.lang, asking.map((s) => [
      s.key, s.name ?? s.label, s.agent, s.room, rooms.find((r) => r.id === s.room)?.title,
      s.asks.map((a) => [a.id, a.kind, a.title, a.text, a.free, a.options]),
    ])]);
    const waits = JSON.stringify([ctx.lang,
      held.map((s) => [s.key, s.name ?? s.label]),
      questions.map(({ id, title, question: q }) => [id, title, q.id, q.rev, q.title, q.options]),
    ]);
    if (asks === waitingSig.asks && waits === waitingSig.waits) return;
    waiting.hidden = !asking.length && !held.length && !questions.length;
    if (asks !== waitingSig.asks) {
      // Keep a visible answer in reach when another card moves ahead of it. If the
      // person scrolled away while typing, leave their reading position alone.
      const field = document.activeElement;
      const rect = asksHost.contains(field) && field.type === 'text' ? field.getBoundingClientRect() : null;
      const visible = rect && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === field;
      askCards.update(asking);
      if (visible && field === document.activeElement && field.getBoundingClientRect().top !== rect.top) {
        field.scrollIntoView({ block: 'nearest' });
      }
      waitingSig.asks = asks;
    }
    if (waits === waitingSig.waits) return;
    waitingSig.waits = waits;
    waitsHost.replaceChildren();
    for (const session of held) {
      const row = el('button', 'hv-question hv-question--wait');
      row.type = 'button';
      row.append(el('span', 'hv-question__title', tx(ctx, 'hiveWaitsForYou')));
      row.append(el('span', 'hv-question__room', session.name ?? session.label ?? ''));
      row.addEventListener('click', () => ctx.go && ctx.go('session', session.key));
      waitsHost.append(row);
    }
    for (const room of questions) {
      const row = el('button', 'hv-question');
      row.type = 'button';
      row.append(el('span', 'hv-question__title', tx(ctx, 'hiveWaitsOn', { task: room.question.title ?? '' })));
      row.append(el('span', 'hv-question__room', room.title ?? ''));
      row.addEventListener('click', () => ctx.go && ctx.go('room', room.id));
      waitsHost.append(row);
    }
  }

  function renderLiveBlock(model) {
    const items = atWorkList(model, now);
    liveLabel.hidden = items.length === 0;
    liveHost.replaceChildren();
    if (!items.length) return;
    liveLabel.querySelector('.hv-label__count').textContent = String(items.length);
    const list = renderLive(ctx, items, (item) => pickCell(item && item.id), { now, where: (item) => item.where ?? null });
    liveHost.append(list);
  }

  function renderNewsBlock(model) {
    const news = hiveNews(model);
    newsLabel.hidden = news.length === 0;
    newsHost.replaceChildren();
    if (news.length) {
      newsHost.append(renderNews(ctx, model, news, now, {
        onOpen: (id) => ctx.go && ctx.go('room', id),
        onPick: (id) => pickCell(id),
      }));
    }
    return news;
  }

  function render() {
    if (destroyed) return;
    const model = view();
    if (!model) return;

    // 计数
    const devices = listOf(model.devices).length;
    const agents = agentCount(model);
    const busy = countBusy(model);
    const countsText = counts.querySelector('.hv-counts__text');
    countsText.textContent = busy > 0
      ? tx(ctx, 'hiveCounts', { devices, agents, busy })
      : tx(ctx, 'hiveCountsQuiet', { devices, agents });
    counts.classList.toggle('hv-counts--dim', picked != null || device != null);

    renderWaiting(model);
    const news = renderNewsBlock(model);

    // 群卡
    const rooms = listOf(model.rooms);
    roomsLabel.hidden = rooms.length === 0;
    roomsHost.hidden = rooms.length === 0;
    roomsLabel.querySelector('.hv-label__count').textContent = String(rooms.length);
    renderRooms(ctx, model, now, {
      onOpen: (id) => ctx.go && ctx.go('room', id),
      onSide: (id) => ctx.openSide && ctx.openSide(id),
    }, roomsRow);

    renderLiveBlock(model);

    // 空态：没有群也没有动态时。只在状态变化时替换节点，别让 5s 的时钟重建按钮。
    const emptyKind = news.length === 0 && rooms.length === 0 ? (agentCount(live) === 0 ? 'nobody' : 'empty') : '';
    if ((emptyHost.dataset.kind || '') !== emptyKind) {
      emptyHost.dataset.kind = emptyKind;
      emptyHost.replaceChildren();
      if (emptyKind) {
        emptyHost.append(renderFirstRoom(ctx, {
          nobody: emptyKind === 'nobody',
          onNew: emptyKind === 'nobody' ? null : () => ctx.openNew && ctx.openNew(),
        }));
      }
    }

    if (picked != null && !findCell(model, picked)) picked = null;
    if (device != null && !listOf(model.devices).some((each) => (each.id ?? each.host) === device)) device = null;

    map.update({ model, picked, device, roomy: wide, cover: 0 });
    timeline.update({
      times: listOf(live && live.events).map((event) => event.time),
      now,
      head,
      span: SPAN,
    });

    const cell = picked == null ? null : findCell(model, picked);
    const deviceObj = device == null ? null : listOf(model.devices).find((each) => (each.id ?? each.host) === device) ?? null;
    panel.update({
      model, cell, device: deviceObj, now,
      handlers: {
        onClose: () => { picked = null; device = null; render(); },
        onPick: (id) => pickCell(id),
        onOpenSession: (key) => ctx.go && ctx.go('session', key),
        onOpenRoom: (id) => ctx.go && ctx.go('room', id),
        onNewChat: (targetCell) => {
          picked = null;
          device = null;
          render();
          ctx.openNew && ctx.openNew(null, { agent: targetCell.agent, host: targetCell.host });
        },
        onQuickSend: async (targetCell, message) => {
          const mode = targetCell.mode || (targetCell.agent === 'codex' ? 'auto' : 'default');
          const result = await ctx.call('room-open', {
            text: message,
            members: [{ agent: targetCell.agent, mode, first: true }],
            cwd: targetCell.cwd || undefined,
            each: false,
            first: [],
          });
          picked = null;
          device = null;
          render();
          if (result?.room) ctx.go && ctx.go('room', result.room);
        },
      },
    });
  }

  function update(model) {
    if (destroyed) return;
    if (model) live = model;
    now = (live && Number.isFinite(live.now)) ? live.now : Date.now();
    render();
  }

  clockTimer = setInterval(() => {
    if (destroyed || head != null) return;
    now = Date.now();
    render();
  }, 5000);

  if (live) render();

  return {
    update,
    destroy() {
      destroyed = true;
      if (clockTimer) clearInterval(clockTimer);
      stopPlay();
      if (wideQuery && wideQuery.removeEventListener) wideQuery.removeEventListener('change', onWide);
      map.destroy();
      timeline.destroy();
      panel.destroy();
      page.remove();
    },
  };
}

export default mountHive;

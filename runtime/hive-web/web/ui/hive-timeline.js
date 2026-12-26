// 最近 1 小时：地图下面一条 48 柱的细带，什么时候在忙一眼看出。
// 柱子的分桶与高度是 hive_timeline.dart 的原式：bar = 47 - floor((now - time) / span * 48)；
// 高 = max(wide, (5 + count / most * room) * up)，up = 1 + 0.55·近·exp(-off²/9)。
// 拖/点 seek，松手由页面 100× 自动回放；「回到现在」回 live。

import { el } from '../lib/dom.js';
import { tx, ago } from './hive-news.js';

export const TIMELINE_BARS = 48;
export const TIMELINE_HEIGHT = 40;

/** 48 个桶里各有几次事件（与 hive_timeline.dart:_counts 同式）。 */
export function timelineCounts(times, now, span) {
  const counts = new Array(TIMELINE_BARS).fill(0);
  if (!(span > 0)) return counts;
  for (const time of times ?? []) {
    const bar = TIMELINE_BARS - 1 - Math.floor(((now - time) / span) * TIMELINE_BARS);
    if (bar >= 0 && bar < TIMELINE_BARS) counts[bar] += 1;
  }
  return counts;
}

/** 0..1：head 在带上的位置（head == null 是「现在」）。 */
export function timelinePart(head, now, span) {
  if (head == null) return 1;
  if (!(span > 0)) return 1;
  return Math.min(1, Math.max(0, 1 - (now - head) / span));
}

export function createTimeline(ctx, handlers = {}) {
  const root = el('div', 'hv-tl');
  const strip = el('div', 'hv-tl__strip');
  strip.setAttribute('role', 'slider');
  strip.setAttribute('tabindex', '0');
  strip.setAttribute('aria-label', tx(ctx, 'hiveLastHour'));

  const barsHost = el('div', 'hv-tl__bars');
  const slots = [];
  for (let i = 0; i < TIMELINE_BARS; i += 1) {
    const slot = el('span', 'hv-tl__slot');
    const bar = el('i', 'hv-tl__bar');
    slot.append(bar);
    barsHost.append(slot);
    slots.push({ slot, bar });
  }
  strip.append(barsHost);

  const tip = el('div', 'hv-tl__tip');
  strip.append(tip);

  const side = el('div', 'hv-tl__side');
  const quiet = el('span', 'hv-tl__quiet', tx(ctx, 'hiveLastHour'));
  const back = el('button', 'hv-tl__back', tx(ctx, 'hiveBackToNow'));
  back.type = 'button';
  back.hidden = true;
  side.append(quiet, back);
  root.append(strip, side);

  let state = { times: [], now: Date.now(), head: null, span: 3600000 };
  let held = false;

  const partOf = () => timelinePart(state.head, state.now, state.span);

  function seekAtClientX(clientX) {
    const box = strip.getBoundingClientRect();
    if (!box.width) return;
    const part = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    if (typeof handlers.onSeek === 'function') handlers.onSeek(part);
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    held = true;
    try { strip.setPointerCapture(event.pointerId); } catch { /* old browsers */ }
    seekAtClientX(event.clientX);
    event.preventDefault();
  }
  function onPointerMove(event) {
    if (!held) return;
    seekAtClientX(event.clientX);
  }
  function onPointerUp() {
    if (!held) return;
    held = false;
    if (typeof handlers.onRelease === 'function') handlers.onRelease();
  }
  function onKeyDown(event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 / 12 : 1 / 12;
    const to = Math.min(1, Math.max(0, partOf() + step));
    if (typeof handlers.onSeek === 'function') handlers.onSeek(to);
    if (typeof handlers.onRelease === 'function') handlers.onRelease();
  }

  strip.addEventListener('pointerdown', onPointerDown);
  strip.addEventListener('pointermove', onPointerMove);
  strip.addEventListener('pointerup', onPointerUp);
  strip.addEventListener('pointercancel', onPointerUp);
  strip.addEventListener('keydown', onKeyDown);
  back.addEventListener('click', () => {
    if (typeof handlers.onLive === 'function') handlers.onLive();
  });

  function update(next) {
    state = { ...state, ...next };
    const { times = [], now, head, span } = state;
    const counts = timelineCounts(times, now, span);
    const part = partOf();
    const near = head == null ? 0 : 1;
    const most = Math.max(4, ...counts);
    const height = strip.clientHeight || TIMELINE_HEIGHT;
    const stepPx = (strip.clientWidth || 320) / TIMELINE_BARS;
    const wide = Math.min(4, stepPx * 0.52);
    const room = Math.max(4, height - 13 - 13);

    for (let i = 0; i < TIMELINE_BARS; i += 1) {
      const { slot, bar } = slots[i];
      const count = counts[i];
      const off = i + 0.5 - part * TIMELINE_BARS;
      const up = 1 + 0.55 * near * Math.exp((-(off * off)) / 9);
      const tall = count === 0 ? wide * 0.72 : Math.max(wide, (5 + (count / most) * room) * up);
      bar.style.setProperty('height', `${tall.toFixed(2)}px`);
      slot.classList.toggle('hv-tl__slot--zero', count === 0);
      slot.classList.toggle('hv-tl__slot--ahead', near > 0.01 && off > 0);
      slot.dataset.count = String(count);
    }

    root.classList.toggle('hv-tl--past', head != null);
    strip.setAttribute('aria-valuemin', '0');
    strip.setAttribute('aria-valuemax', '100');
    strip.setAttribute('aria-valuenow', String(Math.round(part * 100)));
    strip.setAttribute('aria-valuetext', ago(ctx, head ?? now, now));

    tip.textContent = ago(ctx, head ?? now, now);
    tip.style.setProperty('left', `${Math.min(1, Math.max(0, part)) * 100}%`);
    tip.hidden = head == null;
    back.hidden = head == null;
  }

  update(state);

  return {
    el: root,
    update,
    destroy() {
      strip.removeEventListener('pointerdown', onPointerDown);
      strip.removeEventListener('pointermove', onPointerMove);
      strip.removeEventListener('pointerup', onPointerUp);
      strip.removeEventListener('pointercancel', onPointerUp);
      strip.removeEventListener('keydown', onKeyDown);
      root.remove();
    },
  };
}

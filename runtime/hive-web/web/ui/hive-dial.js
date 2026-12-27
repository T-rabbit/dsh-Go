import { el } from '../lib/dom.js';
import { agentIcon } from '../lib/brand.js';

const HOLD = 180;
const ANGLE_FROM = 6 * Math.PI / 180;
const ANGLE_TO = 84 * Math.PI / 180;

export function bindDial(button, ctx, getSeats, onSelect) {
  if (!button) return () => {};
  let timer = null, down = null, moved = false, selected = null, layer = null;
  const seats = () => getSeats().filter(Boolean);
  const clearTimer = () => { clearTimeout(timer); timer = null; };
  const dismissOutside = (event) => {
    if (!button.contains(event.target) && !layer.contains(event.target)) close();
  };
  function close() {
    clearTimer();
    document.removeEventListener('pointerdown', dismissOutside, true);
    document.removeEventListener('keydown', keyHandler);
    layer?.remove();
    layer = down = selected = null;
    moved = false;
  }
  function pick(index) {
    const seat = seats()[index];
    close();
    if (seat) onSelect?.(seat.id);
  }
  function make() {
    const list = seats();
    if (layer || !list.length) return;
    const rect = button.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const count = list.length;
    const radius = Math.max(92, (count - 1) * 56 / (ANGLE_TO - ANGLE_FROM));
    const vv = window.visualViewport;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    // The arc pivots at the members key. A long arc would put recipients off screen.
    const grid = count > 5 || radius + 26 > Math.min(cx, bottom - cy);
    layer = el('div', grid ? 'hw-dial hw-dial--grid' : 'hw-dial');
    layer.style.setProperty('--dial-right', window.innerWidth - rect.right + 'px');
    layer.style.setProperty('--dial-top', cy + 'px');
    list.forEach((seat, index) => {
      const item = el('button', 'hw-dial-item');
      item.type = 'button';
      item.title = seat.name || seat.label || seat.agent || seat.id;
      item.append(agentIcon(seat.agent || seat.id, 30));
      if (grid) item.append(el('span', 'hw-dial-name', item.title));
      else {
        const angle = count === 1 ? (ANGLE_FROM + ANGLE_TO) / 2 : ANGLE_FROM + (ANGLE_TO - ANGLE_FROM) * index / (count - 1);
        item.style.setProperty('--dial-x', cx - Math.cos(angle) * radius + 'px');
        item.style.setProperty('--dial-y', cy + Math.sin(angle) * radius + 'px');
      }
      item.addEventListener('mouseenter', () => { selected = index; });
      item.addEventListener('click', () => pick(index));
      layer.append(item);
    });
    document.body.append(layer);
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', keyHandler);
  }
  function hit(event) {
    if (layer.classList.contains('hw-dial--grid')) {
      const item = document.elementFromPoint(event.clientX, event.clientY)?.closest('.hw-dial-item');
      return item ? Array.from(layer.children).indexOf(item) : null;
    }
    const rect = button.getBoundingClientRect();
    const dx = event.clientX - rect.left - rect.width / 2, dy = event.clientY - rect.top - rect.height / 2;
    if (Math.hypot(dx, dy) < 35) return null;
    const angle = Math.atan2(dy, -dx);
    if (angle < ANGLE_FROM - .35 || angle > ANGLE_TO + .35) return null;
    const last = layer.children.length - 1;
    return Math.max(0, Math.min(last, Math.round((angle - ANGLE_FROM) / (ANGLE_TO - ANGLE_FROM) * last)));
  }
  function downHandler(event) {
    if (event.button === 2) { event.preventDefault(); make(); return; }
    if (event.button !== 0) return;
    down = { x: event.clientX, y: event.clientY };
    moved = false;
    clearTimer();
    timer = setTimeout(make, HOLD);
  }
  function moveHandler(event) {
    if (!down) return;
    moved ||= Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10;
    if (!layer) return;
    selected = hit(event);
    Array.from(layer.children).forEach((node, i) => node.classList.toggle('is-focus', i === selected));
  }
  function upHandler(event) {
    clearTimer();
    if (layer && moved) pick(hit(event));
    down = null;
  }
  function keyHandler(event) {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.target === button && (event.key === 'Enter' || event.key === ' ') && selected != null) {
      event.preventDefault();
      pick(selected);
    }
  }
  // A held release also generates a click on the key. Keep the dial above the room.
  const skipHeldClick = event => { if (layer) event.stopImmediatePropagation(); };
  const preventMenu = event => event.preventDefault();
  button.addEventListener('click', skipHeldClick, true);
  button.addEventListener('pointerdown', downHandler);
  button.addEventListener('pointermove', moveHandler);
  button.addEventListener('pointerup', upHandler);
  button.addEventListener('pointercancel', close);
  button.addEventListener('contextmenu', preventMenu);
  return () => {
    close();
    button.removeEventListener('click', skipHeldClick, true);
    button.removeEventListener('pointerdown', downHandler);
    button.removeEventListener('pointermove', moveHandler);
    button.removeEventListener('pointerup', upHandler);
    button.removeEventListener('pointercancel', close);
    button.removeEventListener('contextmenu', preventMenu);
  };
}

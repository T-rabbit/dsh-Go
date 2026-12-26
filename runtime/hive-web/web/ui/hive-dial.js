import { el, icon } from '../lib/dom.js';
import { agentIcon } from '../lib/brand.js';

const HOLD = 180;
const ANGLE_FROM = 6 * Math.PI / 180;
const ANGLE_TO = 84 * Math.PI / 180;

export function bindDial(button, ctx, getSeats, onSelect) {
  if (!button) return () => {};
  let timer = null; let down = null; let open = false; let moved = false; let selected = null; let layer = null;
  const seats = () => (typeof getSeats === 'function' ? getSeats() : []).filter(Boolean);
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const close = () => { clearTimer(); open = false; selected = null; moved = false; layer?.remove(); layer = null; };
  const make = () => {
    if (layer) return;
    layer = el('div', 'hw-dial');
    const list = seats(); const count = Math.max(1, list.length); const radius = Math.max(92, (count - 1) * 52 / Math.max(0.01, ANGLE_TO - ANGLE_FROM));
    list.forEach((seat, index) => { const angle = count === 1 ? (ANGLE_FROM + ANGLE_TO) / 2 : ANGLE_FROM + (ANGLE_TO - ANGLE_FROM) * index / (count - 1); const item = el('button', 'hw-dial-item'); item.type = 'button'; item.title = seat.name || seat.label || seat.agent || seat.id || ''; item.append(agentIcon(seat.agent || seat.id, 30)); item.style.setProperty('--dial-x', `${-Math.cos(angle) * radius}px`); item.style.setProperty('--dial-y', `${Math.sin(angle) * radius}px`); item.addEventListener('mouseenter', () => { selected = index; }); item.addEventListener('click', () => { onSelect?.(seat.id); close(); }); layer.append(item); });
    document.body.append(layer);
  };
  const hit = (event) => {
    if (!layer) return null;
    const rect = button.getBoundingClientRect(); const cx = rect.left + rect.width / 2; const cy = rect.top + rect.height / 2; const dx = event.clientX - cx; const dy = event.clientY - cy; const distance = Math.hypot(dx, dy); if (distance < 35) return null; const angle = Math.atan2(dy, -dx); if (angle < ANGLE_FROM - .35 || angle > ANGLE_TO + .35) return null; const list = seats(); return list.length < 2 ? 0 : Math.max(0, Math.min(list.length - 1, Math.round((angle - ANGLE_FROM) / (ANGLE_TO - ANGLE_FROM) * (list.length - 1))));
  };
  const downHandler = (event) => { if (event.button === 2) { event.preventDefault(); open = true; make(); return; } if (event.button !== 0) return; down = { x: event.clientX, y: event.clientY }; moved = false; clearTimer(); timer = setTimeout(() => { timer = null; open = true; make(); }, HOLD); };
  const moveHandler = (event) => { if (!down) return; moved = moved || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10; if (open) { const index = hit(event); selected = index; [...(layer?.children ?? [])].forEach((node, i) => node.classList.toggle('is-focus', i === index)); } };
  const upHandler = (event) => { clearTimer(); if (open && moved) { const index = hit(event); const seat = seats()[index]; if (seat) onSelect?.(seat.id); close(); } else if (open) { /* held release keeps wheel open */ } down = null; };
  const cancel = () => { down = null; close(); };
  const keyHandler = (event) => { if (!open) return; if (event.key === 'Escape') { event.preventDefault(); close(); } else if ((event.key === 'Enter' || event.key === ' ') && selected != null) { event.preventDefault(); const seat = seats()[selected]; if (seat) onSelect?.(seat.id); close(); } };
  const contextmenuHandler = (event) => event.preventDefault();
  button.addEventListener('pointerdown', downHandler); button.addEventListener('pointermove', moveHandler); button.addEventListener('pointerup', upHandler); button.addEventListener('pointercancel', cancel); button.addEventListener('contextmenu', contextmenuHandler); button.addEventListener('keydown', keyHandler);
  return () => { close(); button.removeEventListener('pointerdown', downHandler); button.removeEventListener('pointermove', moveHandler); button.removeEventListener('pointerup', upHandler); button.removeEventListener('pointercancel', cancel); button.removeEventListener('contextmenu', contextmenuHandler); button.removeEventListener('keydown', keyHandler); };
}

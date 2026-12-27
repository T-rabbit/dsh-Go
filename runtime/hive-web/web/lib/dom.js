// Small DOM helpers shared by all hive-web views. No HTML string is ever parsed.
export function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  let rest = children;
  if (className && typeof className === 'object' && !Array.isArray(className)) {
    for (const [key, value] of Object.entries(className)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class' || key === 'className') node.className = String(value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'style' && typeof value === 'object') { for (const [k, v] of Object.entries(value)) node.style.setProperty(k, String(v)); }
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    className = '';
  }
  if (typeof className === 'string' && className) node.className = className;
  const add = child => {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) { for (const item of child) add(item); return; }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  };
  for (const child of rest) add(child);
  return node;
}

export function button(label, onClick, className = '') {
  const node = el('button', className || 'hw-button', typeof label === 'string' ? label : '');
  node.type = 'button';
  if (typeof label !== 'string' && label instanceof Node) node.append(label);
  if (typeof onClick === 'function') node.addEventListener('click', onClick);
  return node;
}

// Moving a focused subtree with append/insertBefore ends IME composition. Move its siblings instead.
export function syncChildren(parent, elements) {
  const wanted = new Set(elements);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  let next = parent.firstElementChild;
  for (const child of elements) {
    if (child === next || child.contains(document.activeElement)) next = child.nextElementSibling;
    else parent.insertBefore(child, next);
  }
}

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  send: 'M4 20l16-8L4 4v6l10 2-10 2z',
  users: 'M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8M22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75',
  check: 'M20 6L9 17l-5-5',
  stop: 'M7 7h10v10H7z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevron: 'M6 9l6 6 6-6',
  download: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
  moon: 'M20 14.5A8.5 8.5 0 019.5 4 8.5 8.5 0 1020 14.5z',
  sun: 'M12 17a5 5 0 100-10 5 5 0 000 10zM12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42',
  globe: 'M12 22a10 10 0 100-20 10 10 0 000 20zM2 12h20M12 2a15.3 15.3 0 010 20M12 2a15.3 15.3 0 000 20',
  hive: 'M12 2l5 3v6l5 3v6l-5 3-5-3-5 3-5-3v-6l5-3V5z M12 8v4',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.34 1.88l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.7 1.7 0 00-1.88-.34 1.7 1.7 0 00-1 1.56V21a2 2 0 11-4 0v-.09a1.7 1.7 0 00-1-1.56 1.7 1.7 0 00-1.88.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.7 1.7 0 00.34-1.88 1.7 1.7 0 00-1.56-1H3a2 2 0 110-4h.09a1.7 1.7 0 001.56-1 1.7 1.7 0 00-.34-1.88l-.06-.06a2 2 0 112.83-2.83l.06.06a1.7 1.7 0 001.88.34H9a1.7 1.7 0 001-1.56V3a2 2 0 114 0v.09a1.7 1.7 0 001 1.56 1.7 1.7 0 001.88-.34l.06-.06a2 2 0 112.83 2.83l-.06.06a1.7 1.7 0 00-.34 1.88V9a1.7 1.7 0 001.56 1H21a2 2 0 110 4h-.09a1.7 1.7 0 00-1.56 1z',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6',
  paperclip: 'M21.4 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48',
  arrowDown: 'M12 5v14M19 12l-7 7-7-7',
  play: 'M6 4l14 8-14 8z',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  chevronRight: 'M9 6l6 6-6 6',
  refresh: 'M20 11a8 8 0 10-2.34 5.66L20 19M20 11V5m0 6h-6',
};
export function icon(name, size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.hive); svg.append(path); return svg;
}
export function clear(node) { while (node.firstChild) node.firstChild.remove(); }
export function timeAgo(ms, now = Date.now()) {
  if (!ms) return '';
  const d = Math.max(0, now - ms);
  if (d < 60_000) return `${Math.max(1, Math.round(d / 1000))} 秒前`;
  if (d < 3_600_000) return `${Math.round(d / 60_000)} 分钟前`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)} 小时前`;
  return `${Math.round(d / 86_400_000)} 天前`;
}

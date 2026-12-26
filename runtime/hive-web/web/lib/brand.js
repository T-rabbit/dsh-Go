// Official agent artwork used everywhere an agent appears. The PNGs are copied
// from app/assets/agents/ (dsh.png whale, antigravity.png rainbow A, …). Users get
// a drawn portrait instead of a letter glyph; unknown agents get a neutral robot.
const FILES = {
  dsh: 'dsh.png', 'dsh-desktop': 'dsh.png', antigravity: 'antigravity.png', agy: 'antigravity.png',
  claude: 'claude.png', codex: 'codex.png', gemini: 'gemini.png', goose: 'goose.png',
  opencode: 'opencode.png', pi: 'pi.png', qwen: 'qwen.png',
};
const NAMES = {
  dsh: 'DSH', 'dsh-desktop': 'DSH Desktop', antigravity: 'Antigravity', agy: 'Antigravity',
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', goose: 'Goose', opencode: 'OpenCode', pi: 'Pi', qwen: 'Qwen',
};

/** Normalise an agent id (dsh, dsh-desktop, acp:agy, antigravity, claude…) to its artwork slug. */
export function agentSlug(id) {
  let raw = String(id ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (FILES[raw]) return FILES[raw] === 'antigravity.png' ? 'antigravity' : raw.replace('-desktop', '');
  const tail = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw;
  if (tail === 'agy' || tail === 'antigravity' || tail.startsWith('antigravity')) return 'antigravity';
  if (tail.startsWith('dsh')) return 'dsh';
  for (const slug of ['claude', 'codex', 'gemini', 'goose', 'opencode', 'pi', 'qwen']) if (tail.includes(slug)) return slug;
  return null;
}

export function agentIconUrl(id) {
  const slug = agentSlug(id);
  return slug ? `/assets/agents/${FILES[slug]}` : '/assets/agents/generic.svg';
}
export const userIconUrl = '/assets/user.svg';

export function agentLabel(id, fallback = '') {
  const slug = agentSlug(id);
  return (fallback && String(fallback).trim()) || (slug && NAMES[slug]) || String(id ?? '');
}

/** An <img> of the official agent artwork. Usage: agentIcon('dsh', 24). */
export function agentIcon(id, size = 20, className = '') {
  const img = document.createElement('img');
  img.src = agentIconUrl(id);
  img.alt = '';
  img.width = size; img.height = size;
  img.draggable = false;
  img.className = `agent-icon ${className}`.trim();
  img.dataset.agent = agentSlug(id) ?? 'generic';
  return img;
}

/** The person's drawn portrait (not an agent). */
export function userIcon(size = 20, className = '') {
  const img = document.createElement('img');
  img.src = userIconUrl;
  img.alt = '';
  img.width = size; img.height = size;
  img.draggable = false;
  img.className = `agent-icon user-icon ${className}`.trim();
  img.dataset.agent = 'you';
  return img;
}

/** For a cell/seat event: the person gets the portrait, an agent its official icon. */
export function avatarFor(id, isYou = false, size = 20) {
  return isYou ? userIcon(size) : agentIcon(id, size);
}

/** A faint brand tint for rings/badges; artwork itself stays in its own colours. */
export function agentTint(id) {
  const slug = agentSlug(id);
  return slug ? `var(--agent-${slug})` : 'var(--muted)';
}

export const AGENT_SLUGS = Object.keys(FILES);

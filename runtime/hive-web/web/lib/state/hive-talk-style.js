// How the talk in a room is set: down the page with a line from a question to
// its answer (`page`), or in bubbles that quote what they answer (`bubbles`).
// Kept per device in localStorage (hive_talk_style.dart, same storage key).

export const TALK_STYLES = ['bubbles', 'page'];
export const TALK_STYLE_KEY = 'hive_talk_style_v1';

function storage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function readTalkStyle() {
  try {
    const kept = storage()?.getItem(TALK_STYLE_KEY);
    return TALK_STYLES.includes(kept) ? kept : 'bubbles';
  } catch { return 'bubbles'; }
}

export function writeTalkStyle(style) {
  if (TALK_STYLES.includes(style)) {
    try { storage()?.setItem(TALK_STYLE_KEY, style); } catch { /* storage is best effort */ }
  }
  return readTalkStyle();
}

export const readStyle = readTalkStyle;
export const writeStyle = writeTalkStyle;

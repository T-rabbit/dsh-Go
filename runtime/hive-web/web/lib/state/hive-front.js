// Small localStorage-backed preferences shared by the hive views: language and
// theme. Storage failures (private mode, no localStorage) fall back to defaults.

const LANG_KEY = 'hive_lang_v1';
const THEME_KEY = 'hive_theme_v1';

export const LANGS = ['zh', 'en'];
export const THEMES = ['auto', 'light', 'dark'];

function storage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function read(key) {
  try { return storage()?.getItem(key) ?? null; } catch { return null; }
}

function write(key, value) {
  try {
    if (value == null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
  } catch { /* storage is best effort */ }
}

export function defaultLang() {
  try {
    const lang = globalThis.navigator?.language ?? 'zh';
    return String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch { return 'zh'; }
}

/** First click from auto flips the currently visible appearance, not to a no-op. */
export function nextTheme(theme, systemDark = false) {
  if (theme === 'auto') return systemDark ? 'light' : 'dark';
  if (theme === 'dark') return 'light';
  return 'auto';
}

export function readLang() {
  const kept = read(LANG_KEY);
  return LANGS.includes(kept) ? kept : defaultLang();
}

export function writeLang(lang) {
  if (LANGS.includes(lang)) write(LANG_KEY, lang);
  return readLang();
}

export function readTheme() {
  const kept = read(THEME_KEY);
  return THEMES.includes(kept) ? kept : 'auto';
}

export function writeTheme(theme) {
  if (THEMES.includes(theme)) write(THEME_KEY, theme);
  return readTheme();
}

/** `{lang, theme}` — the main agent applies theme as document.documentElement.dataset.theme. */
export function readFront() {
  return { lang: readLang(), theme: readTheme() };
}

export function writeFront(patch = {}) {
  if (patch.lang !== undefined) writeLang(patch.lang);
  if (patch.theme !== undefined) writeTheme(patch.theme);
  return readFront();
}

export function clearFront() {
  write(LANG_KEY, null); write(THEME_KEY, null);
  return readFront();
}

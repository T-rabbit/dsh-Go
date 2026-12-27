// Mirror visualViewport into CSS custom properties so mobile soft keyboards (IME) keep
// the room composer, hive panel, bottom sheets, and toasts above the keyboard on both
// iOS Safari (visual-only resize) and Android Chrome (interactive-widget=resizes-content).

const KEYBOARD_MIN = 100;
const SCALE_EPS = 0.05;
const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit',
]);

function isEditable(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
  if (tag === 'INPUT') {
    const type = String(el.type || 'text').toLowerCase();
    return !NON_TEXT_INPUTS.has(type) && !el.readOnly && !el.disabled;
  }
  return Boolean(el.isContentEditable);
}

// Chromium can retarget a tap to the close button and move the subsequent click.
// Judge the original press before the keyboard or form has a chance to move.
export function guardFormClose(dialog, content, closer) {
  let protectedPress = false;
  const start = event => {
    if (event.isPrimary === false || event.touches?.length > 1) return;
    const { clientX: x, clientY: y } = event.changedTouches?.[0] ?? event;
    const inside = r => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    protectedPress = false;
    const button = closer.getBoundingClientRect();
    if (inside(button)) return;
    const body = content.getBoundingClientRect();
    if (x < body.left || x >= body.right || y >= body.bottom) return;
    // Blank space beneath the button includes the rounded corners of the editor.
    if (y < body.top) protectedPress = y >= button.bottom;
    else if (content.contains(event.target)) protectedPress = event.target === content || isEditable(event.target);
    else protectedPress = [...content.querySelectorAll('input, textarea')]
      .some(field => isEditable(field) && inside(field.getBoundingClientRect()));
  };
  const reset = () => { protectedPress = false; };
  dialog.addEventListener('pointerdown', start, true);
  dialog.addEventListener('touchstart', start, { capture: true, passive: true });
  dialog.addEventListener('pointercancel', reset, true);
  dialog.addEventListener('touchcancel', reset, true);
  dialog.addEventListener('mousedown', event => {
    if (protectedPress && (event.target === content || !content.contains(event.target))) event.preventDefault();
  }, true);
  dialog.addEventListener('click', event => {
    // Keyboard and assistive activation have no pointer click count.
    if (protectedPress && (event.detail || event.pointerType) && (closer.contains(event.target) || event.target === dialog)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    reset();
  }, true);
}

export function installViewportSync(win = globalThis.window, doc = globalThis.document) {
  const vv = win?.visualViewport;
  if (!vv || !doc?.documentElement) return () => {};
  const root = doc.documentElement;
  const raf = win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : (fn) => win.setTimeout(fn, 0);
  const cancel = id => win.cancelAnimationFrame ? win.cancelAnimationFrame(id) : win.clearTimeout?.(id);
  let frame = 0;
  let revealFrame = 0;
  const touch = !win.matchMedia || win.matchMedia('(any-pointer: coarse)').matches || win.navigator?.maxTouchPoints > 0;
  const heights = new Map();
  let lastWidth = 0;
  let baselineHeight = 0;
  let keyboard = false;
  let editableFocused = isEditable(doc.activeElement);

  const apply = () => {
    frame = 0;
    if (revealFrame) { cancel(revealFrame); revealFrame = 0; }
    const scale = vv.scale ?? 1;
    if (Number.isFinite(scale) && Math.abs(scale - 1) > SCALE_EPS) return;

    const width = Math.round(win.innerWidth || 0);
    const innerH = Math.round(win.innerHeight || 0);
    const appH = Math.max(0, Math.round(vv.height));
    const appTop = Math.max(0, Math.round(vv.offsetTop ?? 0));

    const kbInset = Math.max(0, Math.round(innerH - vv.height - (vv.offsetTop ?? 0)));
    if (!lastWidth || Math.abs(width - lastWidth) > 40) {
      // Android can rotate straight into an already reduced layout viewport. For
      // a first visit to that orientation, the previous width is its unoccluded height.
      baselineHeight = keyboard && editableFocused ? heights.get(width) ?? lastWidth : 0;
      lastWidth = width;
    }
    baselineHeight = Math.max(baselineHeight, innerH, appH);
    keyboard = touch && (kbInset > KEYBOARD_MIN || (editableFocused && baselineHeight - appH > KEYBOARD_MIN));
    if (touch && !keyboard && !kbInset) heights.set(lastWidth, baselineHeight);

    root.style.setProperty('--app-h', `${appH}px`);
    root.style.setProperty('--app-top', `${appTop}px`);
    root.style.setProperty('--kb-inset', `${kbInset}px`);
    root.classList?.toggle?.('is-kb', keyboard);

    const shell = doc.querySelector?.('.app-shell');
    shell?.classList?.toggle?.('is-kb', keyboard);

    if (keyboard && shell?.dataset?.route === 'room' && win.scrollY) {
      win.scrollTo?.(0, 0);
    }
    const field = doc.activeElement;
    if (keyboard && editableFocused && field?.closest?.('dialog, .hw-modal')) {
      // A native dialog and its inner scrollport settle after the viewport variables change.
      revealFrame = raf(() => {
        revealFrame = 0;
        if (!frame && doc.activeElement === field) field.scrollIntoView({ block: 'nearest' });
      });
    } else if (keyboard && editableFocused && field?.closest?.('.hv-waiting, .hw-login')) {
      field.scrollIntoView({ block: 'nearest' });
    }
  };

  const schedule = () => {
    if (frame) return;
    frame = raf(apply);
  };

  const onFocusIn = (event) => {
    editableFocused = isEditable(event?.target ?? doc.activeElement);
    schedule();
  };
  const onFocusOut = () => {
    editableFocused = isEditable(doc.activeElement);
    schedule();
  };

  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  win.addEventListener('resize', schedule);
  doc.addEventListener?.('focusin', onFocusIn);
  doc.addEventListener?.('focusout', onFocusOut);
  apply();

  return () => {
    if (frame) cancel(frame);
    if (revealFrame) cancel(revealFrame);
    vv.removeEventListener?.('resize', schedule);
    vv.removeEventListener?.('scroll', schedule);
    win.removeEventListener?.('resize', schedule);
    doc.removeEventListener?.('focusin', onFocusIn);
    doc.removeEventListener?.('focusout', onFocusOut);
  };
}

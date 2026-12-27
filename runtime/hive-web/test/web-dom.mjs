// Small, layout-free DOM for exercising the native views under node:test. Removing an
// ancestor clears focus, just as it would in a browser during a live feed update.
export function installDOM(t) {
  class Node extends EventTarget {
    className = '';
    childNodes = [];
    dataset = {};
    listeners = {};
    value = '';
    scrollTop = 0;
    classList = { add() {}, toggle() {} };
    style = { setProperty(key, value) { this[key] = value; } };
    constructor(tag) { super(); this.tagName = tag; }
    get children() { return this.childNodes.filter(child => child.tagName); }
    get firstElementChild() { return this.children[0] ?? null; }
    get nextElementSibling() {
      const siblings = this.parentNode.children;
      return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get textContent() { return this.data ?? this.childNodes.map(node => node.textContent).join(''); }
    set textContent(text) { this.replaceChildren(...(text ? [String(text)] : [])); }
    contains(node) { return node === this || this.childNodes.some(child => child.contains(node)); }
    append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
    insertBefore(node, before) {
      if (!(node instanceof Node)) node = document.createTextNode(String(node));
      node.remove();
      node.parentNode = this;
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    }
    remove() {
      if (!this.parentNode) return;
      if (this.contains(document.activeElement)) document.activeElement = null;
      const siblings = this.parentNode.childNodes;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    }
    replaceWith(node) { this.parentNode.insertBefore(node, this); this.remove(); }
    replaceChildren(...nodes) {
      for (const child of [...this.childNodes]) child.remove();
      this.scrollTop = 0;
      this.append(...nodes);
    }
    querySelectorAll(selector) {
      const matches = node => selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1))
        : selector === 'input[type="checkbox"]' ? node.type === 'checkbox' : node.tagName === selector;
      return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    closest(tags) { return tags.split(', ').includes(this.tagName) ? this : this.parentNode?.closest(tags); }
    getContext() { return { setTransform() {} }; }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(type, fn) { this.listeners[type] = fn; super.addEventListener(type, fn); }
    focus() { document.activeElement = this; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    scrollIntoView() {}
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  }
  const previous = { Node: globalThis.Node, Element: globalThis.Element, document: globalThis.document, window: globalThis.window };
  t.after(() => Object.assign(globalThis, previous));
  const document = Object.assign(new EventTarget(), {
    activeElement: null, createElement: tag => new Node(tag), createElementNS: (_, tag) => new Node(tag),
    createTextNode: data => Object.assign(new Node(), { data }),
  });
  Object.assign(globalThis, { Node, Element: Node, document, window: {} });
}

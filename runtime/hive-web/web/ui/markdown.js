// Markdown for hive talk, built from DOM nodes only. Every piece of the source becomes a
// text node (never parsed as HTML); links are limited to http(s) and relative targets.
import { el } from '../lib/dom.js';

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^\s)]+\))/g;

/** An href we are willing to put on an anchor: http(s), or something relative. */
export function safeHref(url) {
  const href = String(url ?? '').trim();
  if (!href) return null;
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith('//') || SCHEME.test(href)) return null;
  return href;
}

function addInline(parent, text, depth = 0) {
  const source = String(text ?? '');
  if (depth >= 8) {
    parent.append(document.createTextNode(source));
    return;
  }
  // Use a per-call regex so recursive calls never reset the outer loop's lastIndex.
  const re = new RegExp(INLINE.source, 'g');
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    if (match.index > last) parent.append(document.createTextNode(source.slice(last, match.index)));
    const token = match[0];
    if (token.startsWith('`')) {
      parent.append(el('code', 'md-code-inline', token.slice(1, -1)));
    } else if (token.startsWith('**') || token.startsWith('__')) {
      const strong = el('strong', 'md-strong');
      addInline(strong, token.slice(2, -2), depth + 1);
      parent.append(strong);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const href = link ? safeHref(link[2]) : null;
      if (!link || href === null) {
        parent.append(document.createTextNode(token));
      } else {
        const anchor = el('a', 'md-link');
        anchor.href = href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        addInline(anchor, link[1], depth + 1);
        parent.append(anchor);
      }
    }
    last = match.index + token.length;
    if (re.lastIndex === match.index) re.lastIndex += 1;
  }
  if (last < source.length) parent.append(document.createTextNode(source.slice(last)));
}

const BULLET = /^\s{0,4}([-*+])\s+(.*)$/;
const ORDERED = /^\s{0,4}\d+[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const FENCE = /^\s{0,3}```(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}(?:---+|\*\*\*+|___+)\s*$/;

function blockStart(line) {
  return FENCE.test(line) || HEADING.test(line) || BULLET.test(line) || ORDERED.test(line) || QUOTE.test(line) || RULE.test(line);
}

/** `text` as a node: fenced code, headings, lists, quotes and paragraphs, inline marks inside. */
export function markdown(text) {
  const root = el('div', 'md');
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (!line.trim()) { at++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      at++;
      while (at < lines.length && !/^\s{0,3}```\s*$/.test(lines[at])) body.push(lines[at++]);
      if (at < lines.length) at++;
      const code = el('code', 'md-code-body');
      code.textContent = body.join('\n');
      const pre = el('pre', 'md-code');
      const lang = fence[1].trim();
      if (lang) pre.dataset.lang = lang;
      pre.append(code);
      root.append(pre);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      const node = el('h' + level, 'md-heading md-h' + level);
      addInline(node, heading[2]);
      root.append(node);
      at++;
      continue;
    }

    if (BULLET.test(line)) {
      const list = el('ul', 'md-list');
      while (at < lines.length && BULLET.test(lines[at])) {
        const item = el('li', 'md-li');
        addInline(item, BULLET.exec(lines[at])[2]);
        list.append(item);
        at++;
      }
      root.append(list);
      continue;
    }

    if (ORDERED.test(line)) {
      const list = el('ol', 'md-list md-list-ol');
      while (at < lines.length && ORDERED.test(lines[at])) {
        const item = el('li', 'md-li');
        addInline(item, ORDERED.exec(lines[at])[1]);
        list.append(item);
        at++;
      }
      root.append(list);
      continue;
    }

    if (QUOTE.test(line)) {
      const block = el('blockquote', 'md-quote');
      while (at < lines.length && QUOTE.test(lines[at])) {
        if (block.childNodes.length) block.append(document.createTextNode('\n'));
        addInline(block, QUOTE.exec(lines[at])[1]);
        at++;
      }
      root.append(block);
      continue;
    }

    if (RULE.test(line)) {
      root.append(el('hr', 'md-rule'));
      at++;
      continue;
    }

    const para = [];
    while (at < lines.length && lines[at].trim() && !blockStart(lines[at])) para.push(lines[at++]);
    const p = el('p', 'md-p');
    addInline(p, para.join('\n'));
    root.append(p);
  }
  return root;
}

/** The first line of `text` without markdown marks: what a glance shows. */
export function headlineOf(text) {
  const line = String(text ?? '').split('\n').map((each) => each.trim()).find((each) => each.length > 0) ?? '';
  return line.replace(/^(?:#{1,6}|[-*>]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '');
}

/** `text` reduced to its plain lines for a folded preview: code blocks dropped, line breaks kept. */
export function plainOf(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => headlineOf(line).replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1'))
    .filter((line) => line.length > 0)
    .join('\n');
}

export default markdown;

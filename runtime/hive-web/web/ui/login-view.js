import { el, button } from '../lib/dom.js';
import { parseRoute, routeHash } from '../lib/route.js';

export function mountLogin(root, ctx) {
  const tr = (zh, en) => typeof ctx?.tr === 'function' ? ctx.tr(zh, en) : zh;
  const form = el('form', 'hw-login');
  const mark = el('div', 'hw-login-mark', '⌬');
  const title = el('h1', '', tr('进入蜂巢', 'Enter Hive'));
  const subtitle = el('p', 'muted', tr('输入访问令牌以继续。', 'Enter your access token to continue.'));
  const input = el('input', 'hw-login-input'); input.type = 'password'; input.autocomplete = 'current-password'; input.placeholder = tr('访问令牌', 'Access token'); input.required = true;
  const submit = button(tr('继续', 'Continue'), null, 'primary'); submit.type = 'submit';
  form.append(mark, title, subtitle, input, submit);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const token = input.value.trim();
    if (!token) return;
    // The login redirect returns to /. Carry the requested view in the browser fragment.
    const route = parseRoute(location);
    const resume = route.name === 'hive' ? '' : routeHash(route.name, route.id ?? route.key);
    location.href = '/login?token=' + encodeURIComponent(token) + resume;
  });
  root.replaceChildren(form);
  return { destroy() { form.remove(); } };
}

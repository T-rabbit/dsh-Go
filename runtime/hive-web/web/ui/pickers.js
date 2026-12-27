// Reusable model, reasoning-effort, and working-directory pickers for Hive Web sheets.
// Zero external dependencies; uses TR() instead of adding keys to l10n.js.
import { el, button, icon } from '../lib/dom.js';
import { TR } from './room-chronicle.js';

const CUSTOM = '__custom__';

let modelInflight = null;
let presetCache = null;

/** Fetches /api/options/models fresh (backend caches for 5s); deduplicates concurrent calls. */
export async function loadModelOptions(force = false) {
  if (!force && modelInflight) return modelInflight;
  modelInflight = (async () => {
    try {
      const resp = await fetch('/api/options/models' + (force ? '?refresh=1' : ''), {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data && typeof data === 'object') return data;
    } catch { /* fall back to manual input */ }
    return { agents: {} };
  })();
  try { return await modelInflight; }
  finally { modelInflight = null; }
}

async function fetchDir(path = '', { hidden = false } = {}) {
  const qs = new URLSearchParams();
  if (path) qs.set('path', path);
  if (hidden) qs.set('hidden', '1');
  const query = qs.toString();
  const resp = await fetch('/api/options/dirs' + (query ? `?${query}` : ''), {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(body?.error?.message || `HTTP ${resp.status}`);
  }
  if (Array.isArray(body?.presets)) presetCache = body.presets;
  return body;
}

async function loadDirPresets() {
  if (presetCache) return presetCache;
  try {
    const data = await fetchDir('');
    return Array.isArray(data?.presets) ? data.presets : [];
  } catch {
    return [];
  }
}

function shortLabel(path) {
  const clean = String(path || '').replace(/\/+$/, '');
  if (!clean) return '/';
  const parts = clean.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '/';
}

function shortenText(text, max = 30) {
  const s = String(text || '').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function conciseModelId(id) {
  const s = String(id || '').trim();
  const slash = s.indexOf('/');
  return slash > 0 && slash < s.length - 1 ? s.slice(slash + 1) : s;
}

/** Collects unique recent working directories from the live hive model. */
export function collectRecentCwds(model) {
  const counts = new Map();
  const add = (value) => {
    const cwd = typeof value === 'string' ? value.trim() : '';
    if (!cwd) return;
    counts.set(cwd, (counts.get(cwd) ?? 0) + 1);
  };
  for (const room of model?.rooms ?? []) {
    add(room?.cwd);
    for (const seat of room?.seats ?? []) add(seat?.cwd);
  }
  for (const session of model?.sessions ?? []) add(session?.cwd);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cwd]) => cwd);
}

/** Opens an interactive folder browser modal backed by GET /api/options/dirs. */
export function openDirBrowser(ctx, { initialPath = '', onPick } = {}) {
  const box = el('div', 'hw-dir-browser');
  const title = el('h2', '', TR(ctx, '选择工作目录', 'Choose working directory'));
  const currentCode = el('code', 'hw-dir-current', initialPath || '…');
  const presetsRow = el('div', 'hw-dir-presets');
  const crumbsRow = el('div', 'hw-dir-crumbs');
  const toolbar = el('div', 'hw-dir-toolbar');
  const upBtn = button(icon('arrowUp', 16), () => { if (state.parent) void load(state.parent); }, 'icon-btn hw-dir-up');
  upBtn.setAttribute('aria-label', TR(ctx, '上级目录', 'Parent directory'));
  const filter = el('input', 'hw-input hw-dir-filter');
  filter.type = 'search';
  filter.placeholder = TR(ctx, '筛选当前子目录…', 'Filter folders…');
  const hiddenToggle = el('input');
  hiddenToggle.type = 'checkbox';
  const hiddenLabel = el('label', 'hw-dir-hidden', hiddenToggle, el('span', '', TR(ctx, '隐藏目录', 'Hidden')));
  toolbar.append(upBtn, filter, hiddenLabel);

  const list = el('div', 'hw-dir-list');
  const footer = el('div', 'hw-sheet-actions');
  let close = () => {};
  const state = { path: initialPath || '', parent: null, entries: [], truncated: false, presets: [], loading: false };

  const pickBtn = button(TR(ctx, '选择当前目录', 'Use this folder'), () => {
    if (!state.path) return;
    onPick?.(state.path);
    close();
  }, 'primary');
  footer.append(button(TR(ctx, '取消', 'Cancel'), () => close()), pickBtn);

  box.append(title, currentCode, presetsRow, crumbsRow, toolbar, list, footer);

  const renderPresets = () => {
    presetsRow.replaceChildren();
    for (const preset of state.presets) {
      const chip = button(preset.label || shortLabel(preset.path), () => void load(preset.path), 'hw-dir-chip');
      chip.title = preset.path;
      if (state.path === preset.path) chip.classList.add('is-active');
      presetsRow.append(chip);
    }
    presetsRow.hidden = state.presets.length === 0;
  };

  const renderCrumbs = () => {
    crumbsRow.replaceChildren();
    const rootBtn = button('/', () => void load('/'), 'hw-dir-crumb');
    if (state.path === '/') rootBtn.classList.add('is-current');
    crumbsRow.append(rootBtn);
    const parts = String(state.path || '').split('/').filter(Boolean);
    let acc = '';
    parts.forEach((part, idx) => {
      acc += '/' + part;
      const target = acc;
      crumbsRow.append(el('span', 'hw-dir-sep', '/'));
      const b = button(part, () => void load(target), 'hw-dir-crumb');
      if (idx === parts.length - 1) b.classList.add('is-current');
      crumbsRow.append(b);
    });
  };

  const renderList = () => {
    list.replaceChildren();
    if (state.loading) {
      list.append(el('div', 'hw-dir-empty', TR(ctx, '正在读取目录…', 'Loading…')));
      return;
    }
    const q = filter.value.trim().toLowerCase();
    const visible = q ? state.entries.filter(item => item.name.toLowerCase().includes(q)) : state.entries;
    if (!visible.length) {
      list.append(el('div', 'hw-dir-empty', q ? TR(ctx, '没有匹配的子目录', 'No matching folders') : TR(ctx, '此目录下没有子目录', 'No subfolders here')));
      return;
    }
    for (const entry of visible) {
      const row = button(
        el('span', 'hw-dir-row-inner', icon('folder', 16), el('span', 'hw-dir-row-name', entry.name), icon('chevronRight', 15)),
        () => void load(entry.path),
        'hw-dir-row',
      );
      row.title = entry.path;
      list.append(row);
    }
    if (state.truncated) {
      list.append(el('div', 'hw-dir-empty', TR(ctx, '目录较多，仅显示前 200 项，可用筛选查找', 'Showing first 200 folders; use filter to narrow')));
    }
  };

  const load = async (path) => {
    state.loading = true;
    pickBtn.disabled = true;
    renderList();
    try {
      const data = await fetchDir(path, { hidden: hiddenToggle.checked });
      state.path = data.path;
      state.parent = data.parent ?? null;
      state.entries = Array.isArray(data.entries) ? data.entries : [];
      state.truncated = Boolean(data.truncated);
      state.presets = Array.isArray(data.presets) ? data.presets : [];
      currentCode.textContent = state.path;
      upBtn.disabled = !state.parent;
      pickBtn.disabled = false;
      filter.value = '';
      renderPresets();
      renderCrumbs();
    } catch (err) {
      if (path) {
        ctx.toast?.(err?.message || String(err));
        if (state.path !== path) { state.loading = false; pickBtn.disabled = !state.path; renderList(); return; }
        try {
          const data = await fetchDir('', { hidden: hiddenToggle.checked });
          state.path = data.path;
          state.parent = data.parent ?? null;
          state.entries = Array.isArray(data.entries) ? data.entries : [];
          state.truncated = Boolean(data.truncated);
          state.presets = Array.isArray(data.presets) ? data.presets : [];
          currentCode.textContent = state.path;
          upBtn.disabled = !state.parent;
          pickBtn.disabled = false;
          renderPresets();
          renderCrumbs();
        } catch (err2) {
          ctx.toast?.(err2?.message || String(err2));
        }
      } else {
        ctx.toast?.(err?.message || String(err));
      }
    } finally {
      state.loading = false;
      renderList();
    }
  };

  filter.addEventListener('input', renderList);
  hiddenToggle.addEventListener('change', () => void load(state.path));

  close = ctx.modal(box, 'hw-dir-modal');
  void load(initialPath || '');
  return close;
}

/** Creates an editable working-directory input paired with quick-pick chips and a folder browser button. */
export function createDirPicker(ctx, { id, name, value = '', placeholder = '', recentCwds = [], onChange } = {}) {
  const wrap = el('div', 'hw-dir-picker');
  const fieldRow = el('div', 'hw-dir-field');
  const input = el('input', 'hw-input');
  if (id) input.id = id;
  if (name) input.name = name;
  input.value = value || '';
  input.placeholder = placeholder || '';
  input.autocomplete = 'off';

  const browseBtn = button(
    el('span', 'hw-dir-browse-inner', icon('folder', 15), el('span', '', TR(ctx, '浏览', 'Browse'))),
    () => openDirBrowser(ctx, { initialPath: input.value.trim(), onPick: (next) => setValue(next) }),
    'hw-dir-browse-btn',
  );
  fieldRow.append(input, browseBtn);

  const chips = el('div', 'hw-dir-chips');
  let presetItems = [];

  const renderChips = () => {
    chips.replaceChildren();
    const seen = new Set();
    const items = [];
    for (const path of recentCwds) {
      const p = String(path || '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      items.push({ path: p, label: shortLabel(p) });
    }
    for (const preset of presetItems) {
      const p = String(preset?.path || '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      items.push({ path: p, label: preset.label || shortLabel(p) });
    }
    const cur = input.value.trim();
    for (const item of items.slice(0, 8)) {
      const chip = button(item.label, () => setValue(cur === item.path ? '' : item.path), 'hw-dir-chip');
      chip.title = item.path;
      if (cur === item.path) chip.classList.add('is-active');
      chips.append(chip);
    }
    chips.hidden = chips.childNodes.length === 0;
  };

  const setValue = (next) => {
    input.value = next || '';
    renderChips();
    onChange?.(input.value.trim());
  };

  input.addEventListener('input', () => {
    renderChips();
    onChange?.(input.value.trim());
  });

  wrap.append(fieldRow, chips);
  renderChips();
  void loadDirPresets().then((presets) => {
    presetItems = presets;
    renderChips();
  });

  return {
    el: wrap,
    input,
    getValue: () => input.value.trim(),
    setValue,
  };
}

const EFFORT_LABELS = {
  off: '关闭',
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'max',
  ultra: '超高',
  persistent: 'persistent',
};

function labelEffort(effort, fallback = '') {
  if (!effort) return fallback;
  return EFFORT_LABELS[effort] ?? effort;
}

/** Resolves a raw modelId (including AGY tier variants in effortModelMap) back to base model + tier. */
function resolveModelAndEffort(models, rawModelId, rawEffort) {
  if (!rawModelId) return { entry: null, modelId: '', effort: rawEffort || '' };
  for (const m of models ?? []) {
    if (m?.effortModelMap && typeof m.effortModelMap === 'object') {
      for (const [tier, mappedId] of Object.entries(m.effortModelMap)) {
        if (mappedId === rawModelId) {
          return { entry: m, modelId: m.id, effort: rawEffort || tier };
        }
      }
    }
  }
  const direct = (models ?? []).find(m => m.id === rawModelId) ?? null;
  return { entry: direct, modelId: rawModelId, effort: rawEffort || '' };
}

/**
 * Creates paired Model and Reasoning Effort selects with native optgroup support,
 * clean single-line labels, AGY effortModelMap mapping, and custom text fallback.
 */
export function createModelEffortControls(ctx, {
  agentId,
  modelValue = '',
  effortValue = '',
  compact = false,
  onChange,
} = {}) {
  const wrap = el('div', compact ? 'hw-picker-grid is-compact' : 'hw-picker-grid');
  const modelSelect = el('select', 'hw-input hw-picker-select');
  const modelCustom = el('input', 'hw-input hw-custom-input');
  modelCustom.placeholder = TR(ctx, '输入模型 ID', 'Enter model ID');
  modelCustom.hidden = true;

  const effortSelect = el('select', 'hw-input hw-picker-select');
  const effortCustom = el('input', 'hw-input hw-custom-input');
  effortCustom.placeholder = TR(ctx, '输入思考深度', 'Enter reasoning effort');
  effortCustom.hidden = true;

  const modelBox = compact
    ? el('label', 'hw-picker-cell', el('span', 'hw-picker-tag', TR(ctx, '模型', 'Model')), modelSelect, modelCustom)
    : el('label', 'hw-field-label', el('span', '', TR(ctx, '模型', 'Model')), modelSelect, modelCustom);
  const effortBox = compact
    ? el('label', 'hw-picker-cell', el('span', 'hw-picker-tag', TR(ctx, '思考深度', 'Effort')), effortSelect, effortCustom)
    : el('label', 'hw-field-label', el('span', '', TR(ctx, '思考深度', 'Reasoning effort')), effortSelect, effortCustom);
  wrap.append(modelBox, effortBox);

  let info = null;
  let curModel = String(modelValue || '').trim();
  let curEffort = String(effortValue || '').trim();
  let customModelMode = false;
  let customEffortMode = false;
  let resolvedInitial = false;
  let userTouched = false;

  const modelsList = () => (Array.isArray(info?.models) ? info.models : []);

  const activeModelEntry = () => {
    if (customModelMode) return null;
    const models = modelsList();
    if (curModel) return resolveModelAndEffort(models, curModel, '').entry;
    if (info?.defaultModel) return resolveModelAndEffort(models, info.defaultModel, '').entry;
    return null;
  };

  const rawSelectedEffort = () => (customEffortMode ? effortCustom.value.trim() : (effortSelect.value === CUSTOM ? effortCustom.value.trim() : effortSelect.value.trim()));
  const rawSelectedModel = () => (customModelMode ? modelCustom.value.trim() : (modelSelect.value === CUSTOM ? modelCustom.value.trim() : modelSelect.value.trim()));

  const getModel = () => {
    const selModel = rawSelectedModel();
    const selEffort = rawSelectedEffort();
    if (customModelMode) return selModel;
    const models = modelsList();
    const entry = selModel
      ? resolveModelAndEffort(models, selModel, '').entry
      : (info?.defaultModel ? resolveModelAndEffort(models, info.defaultModel, '').entry : null);
    if (entry?.effortModelMap && Object.keys(entry.effortModelMap).length) {
      if (!selModel && !selEffort) return '';
      const targetEffort = selEffort || entry.defaultEffort || '';
      return entry.effortModelMap[targetEffort] || entry.id;
    }
    return selModel;
  };

  const getEffort = () => {
    const selModel = rawSelectedModel();
    const selEffort = rawSelectedEffort();
    if (!customModelMode) {
      const models = modelsList();
      const entry = selModel
        ? resolveModelAndEffort(models, selModel, '').entry
        : (info?.defaultModel ? resolveModelAndEffort(models, info.defaultModel, '').entry : null);
      if (entry?.effortModelMap && Object.keys(entry.effortModelMap).length) {
        return '';
      }
    }
    return selEffort;
  };

  const getModelLabel = () => {
    const selModel = rawSelectedModel();
    if (!selModel) return "";
    if (customModelMode) return conciseModelId(selModel);
    const entry = resolveModelAndEffort(modelsList(), selModel, "").entry;
    return entry?.label || conciseModelId(selModel);
  };

  const emit = () => {
    curModel = rawSelectedModel();
    curEffort = rawSelectedEffort();
    onChange?.({ model: getModel(), effort: getEffort(), modelLabel: getModelLabel() });
  };

  const renderEfforts = () => {
    const entry = activeModelEntry();
    const hasPerModelEfforts = Array.isArray(entry?.efforts);
    let effortList = [];
    if (hasPerModelEfforts) {
      effortList = entry.efforts.map(e => (typeof e === 'string' ? { id: e, label: labelEffort(e, e) } : e));
    } else if (Array.isArray(info?.efforts)) {
      effortList = info.efforts;
    }

    const noEfforts = info !== null && effortList.length === 0 && !curEffort && !customEffortMode;
    if (noEfforts) {
      effortSelect.replaceChildren();
      const opt = el('option', '', TR(ctx, '默认（无独立思考档）', 'Default (fixed)'));
      opt.value = '';
      effortSelect.append(opt);
      effortSelect.disabled = true;
      effortCustom.hidden = true;
      effortBox.hidden = compact;
      return;
    }

    effortBox.hidden = false;
    effortSelect.disabled = false;
    effortSelect.replaceChildren();

    const effDefaultId = entry?.defaultEffort || info?.defaultEffort || '';
    const defaultLabel = effDefaultId
      ? TR(ctx, `默认（${labelEffort(effDefaultId, effDefaultId)}）`, `Default (${effDefaultId})`)
      : TR(ctx, '默认思考深度', 'Default effort');
    const defOpt = el('option', '', defaultLabel);
    defOpt.value = '';
    effortSelect.append(defOpt);

    const seen = new Set();
    for (const item of effortList) {
      const id = typeof item === 'string' ? item : item?.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const opt = el('option', '', (typeof item === 'object' && item?.label) || labelEffort(id, id));
      opt.value = id;
      effortSelect.append(opt);
    }

    if (curEffort && !seen.has(curEffort) && !customEffortMode) {
      const keep = el('option', '', labelEffort(curEffort, curEffort));
      keep.value = curEffort;
      effortSelect.append(keep);
    }

    const customOpt = el('option', '', TR(ctx, '手动输入…', 'Custom…'));
    customOpt.value = CUSTOM;
    effortSelect.append(customOpt);

    if (customEffortMode) {
      effortSelect.value = CUSTOM;
      effortCustom.hidden = false;
      effortCustom.value = curEffort;
    } else {
      effortSelect.value = curEffort;
      effortCustom.hidden = true;
    }
  };

  const renderModels = () => {
    const models = modelsList();
    modelSelect.replaceChildren();

    const resolvedDefault = info?.defaultModel ? resolveModelAndEffort(models, info.defaultModel, '') : null;
    const defLabel = resolvedDefault?.entry?.label || (info?.defaultModel ? conciseModelId(info.defaultModel) : '');
    const defText = defLabel
      ? TR(ctx, `默认（${shortenText(defLabel, 24)}）`, `Default (${shortenText(defLabel, 24)})`)
      : TR(ctx, '默认模型', 'Default model');
    const defOpt = el('option', '', defText);
    defOpt.value = '';
    modelSelect.append(defOpt);

    const seen = new Set();
    const hasGroups = models.some(m => typeof m?.group === 'string' && m.group.trim());
    if (hasGroups) {
      const groupBuckets = new Map();
      for (const m of models) {
        if (!m?.id || seen.has(m.id)) continue;
        seen.add(m.id);
        const gName = (typeof m.group === 'string' && m.group.trim()) || TR(ctx, '其他', 'Other');
        let bucket = groupBuckets.get(gName);
        if (!bucket) { bucket = []; groupBuckets.set(gName, bucket); }
        bucket.push(m);
      }
      for (const [gName, items] of groupBuckets.entries()) {
        const og = document.createElement('optgroup');
        og.label = gName;
        for (const m of items) {
          const opt = el('option', '', m.label || m.id);
          opt.value = m.id;
          og.append(opt);
        }
        modelSelect.append(og);
      }
    } else {
      for (const m of models) {
        if (!m?.id || seen.has(m.id)) continue;
        seen.add(m.id);
        const opt = el('option', '', m.label || m.id);
        opt.value = m.id;
        modelSelect.append(opt);
      }
    }

    if (curModel && !seen.has(curModel) && !customModelMode) {
      const keep = el('option', '', conciseModelId(curModel));
      keep.value = curModel;
      modelSelect.append(keep);
    }

    const customOpt = el('option', '', TR(ctx, '手动输入模型…', 'Custom model…'));
    customOpt.value = CUSTOM;
    modelSelect.append(customOpt);

    if (customModelMode) {
      modelSelect.value = CUSTOM;
      modelCustom.hidden = false;
      modelCustom.value = curModel;
    } else {
      modelSelect.value = curModel;
      modelCustom.hidden = true;
    }
  };

  modelSelect.addEventListener('change', () => {
    userTouched = true;
    if (modelSelect.value === CUSTOM) {
      customModelMode = true;
      modelCustom.hidden = false;
      modelCustom.value = curModel;
      modelCustom.focus();
    } else {
      customModelMode = false;
      modelCustom.hidden = true;
      curModel = modelSelect.value;
      // Clear effort if the newly selected model doesn't support it.
      const entry = activeModelEntry();
      if (curEffort && Array.isArray(entry?.efforts) && entry.efforts.length && !entry.efforts.includes(curEffort)) {
        curEffort = '';
        customEffortMode = false;
      } else if (curEffort && Array.isArray(entry?.efforts) && entry.efforts.length === 0) {
        curEffort = '';
        customEffortMode = false;
      }
    }
    renderEfforts();
    emit();
  });
  modelCustom.addEventListener('input', () => { userTouched = true; emit(); });

  effortSelect.addEventListener('change', () => {
    userTouched = true;
    if (effortSelect.value === CUSTOM) {
      customEffortMode = true;
      effortCustom.hidden = false;
      effortCustom.value = curEffort;
      effortCustom.focus();
    } else {
      customEffortMode = false;
      effortCustom.hidden = true;
      curEffort = effortSelect.value;
    }
    emit();
  });
  effortCustom.addEventListener('input', () => { userTouched = true; emit(); });

  const updateCatalog = (catalog) => {
    const agents = catalog?.agents ?? {};
    info = agents[agentId] ?? null;
    if (!resolvedInitial && !userTouched && curModel) {
      const resolved = resolveModelAndEffort(modelsList(), curModel, curEffort);
      curModel = resolved.modelId;
      curEffort = resolved.effort;
      resolvedInitial = true;
    }
    renderModels();
    renderEfforts();
  };

  renderModels();
  renderEfforts();

  return {
    el: wrap,
    updateCatalog,
    getModel,
    getEffort,
    getModelLabel,
  };
}

/**
 * 类型下拉浮层（评审 D-2 / FR-C6 / FR-C11）
 *
 * 下拉是独立的行内 DOM 浮层，绝不注入只读编辑器内容 —— 这是 AC-39 的前提：
 * 复制/下载取 IR 序列化结果，界面控件不可能污染输出。
 *
 * FR-C11：值数量 > 50 时降级为「类型调整面板」列表。
 *
 * 长列表只渲染可见页，保留搜索控件和焦点。行身份使用内部路径，展示采用 JSONPath。
 */

import { fieldPath, TypeEdits } from './typeFields.js';
import { showTypeBatch } from './typeBatch.js';
import { previewText } from './nodeText.js';
import type { ConvertResult, ValueSlot } from '../core/index.js';
import { closeOpenSelect, decorateSelect, releaseSelect } from './select.js';

import { isOverrideType, type OverrideType } from './stateValidation.js';
export { isOverrideType, type OverrideType } from './stateValidation.js';

interface FieldActions {
  current(): boolean;
  locate(slot: ValueSlot): void;
}

export interface TypePanelHandle {
  overrides(): Map<string, OverrideType>;
  /** 按路径写入覆盖（放大页继承 AC-33 时使用） */
  setOverride(path: string, t: OverrideType): void;
  render(host: HTMLElement, r: ConvertResult, onChange: () => void, actions?: FieldActions): void;
  openBatch(): void;
  release(): void;
  clear(): void;
}

const TYPE_LABEL: Record<string, string> = {
  string: '字符串',
  number: '数字',
  boolean: '布尔',
  null: 'null',
};

const PANEL_THRESHOLD = 50; // FR-C11
const PAGE_SIZE = 20;       // v1.6 / N08

/** 原生 select 值被改写后，同步自绘触发器的文案（不派发 change，避免回环） */
function syncSelectVisual(sel: HTMLSelectElement): void {
  const valueEl = sel.parentElement?.querySelector<HTMLElement>('.sel__value');
  if (valueEl) valueEl.textContent = sel.options[sel.selectedIndex]?.textContent ?? '';
}

export function createTypePanel(): TypePanelHandle {
  const edits = new TypeEdits();
  const map = edits.overrides;
  let revision = 0;
  let actions: FieldActions | undefined;
  let undo: HTMLButtonElement;
  let bulk: HTMLButtonElement;
  let page = 0;
  let query = '';
  let expanded = false;
  let result: ConvertResult | undefined;
  let rerun: () => void;
  let host: HTMLElement;
  let rows: HTMLElement;
  let heading: HTMLButtonElement;
  let search: HTMLInputElement;
  let prev: HTMLButtonElement;
  let next: HTMLButtonElement;
  let info: HTMLElement;
  let tools: HTMLElement;
  let clear: HTMLButtonElement;
  let visible: ValueSlot[] = [];
  let paths = new Map<string, string>();

  function displayPath(slot: ValueSlot): string {
    const cached = paths.get(slot.path);
    if (cached) return cached;
    const path = fieldPath(result?.ir, slot.path);
    // 路径包含转义时可远长于原始内容。限制展示缓存，避免一次搜索常驻整份展开文本。
    if (paths.size < 4096 && path.length <= 1024) paths.set(slot.path, path);
    return path;
  }

  function refresh(): void {
    revision++;
    updateHeading();
    rerun();
  }

  function openBatch(): void {
    if (!result?.ir || !result.values.length || host.hidden) return;
    const currentRevision = revision;
    const ir = result.ir;
    const current = () => revision === currentRevision && !host.hidden && result?.ir === ir && (actions?.current() ?? true);
    showTypeBatch({
      result, overrides: map, displayPath, current,
      apply(slots, target) {
        if (!current()) return;
        if (edits.set(slots.map(slot => slot.path), target)) refresh();
      },
    }, bulk);
  }

  function choose(slot: ValueSlot): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.className = 'typedrop';
    sel.setAttribute('aria-label', previewText(displayPath(slot), 400) + ' 的类型');
    const infer = document.createElement('option');
    infer.value = 'infer';
    infer.textContent = `推断（${TYPE_LABEL[slot.inferred]}）`;
    sel.appendChild(infer);
    for (const t of ['string', 'number', 'boolean', 'null']) {
      const o = document.createElement('option');
      o.value = t;
      o.textContent = TYPE_LABEL[t];
      sel.appendChild(o);
    }
    const path = slot.path;
    const cur = map.get(path);
    sel.value = cur ?? 'infer';
    sel.addEventListener('change', () => {
      if (sel.value !== 'infer' && !isOverrideType(sel.value)) return;
      if (!host.contains(sel) || host.hidden || !edits.set([path], sel.value)) return;
      // v1.6 / N08：DOM 不再随覆盖变化重建，先就地同步触发器文案
      syncSelectVisual(sel);
      refresh();
      sel.parentElement?.querySelector<HTMLButtonElement>('.sel__trigger')?.focus();
    });
    return sel;
  }

  function button(text: string, action: () => void): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'btn btn--ghost btn--xs';
    element.textContent = text;
    element.addEventListener('click', action);
    return element;
  }

  function initialize(): void {
    heading = button('', () => { expanded = !expanded; updateHeading(); });
    heading.className = 'typepanel__head';
    const summary = document.createElement('div');
    summary.className = 'typepanel__summary';
    bulk = button('批量调整', openBatch);
    bulk.classList.add('typepanel__batch');
    undo = button('撤销', () => {
      if (!edits.undo()) return;
      refresh();
      heading.focus();
    });
    undo.classList.add('typepanel__undo');
    undo.setAttribute('aria-label', '撤销上一次类型调整');
    summary.append(heading, undo, bulk);
    const note = document.createElement('div');
    note.className = 'typepanel__note';
    note.textContent = '点击 $.a[0].b 等路径定位原值，选择推断可恢复单个字段。';
    tools = document.createElement('div');
    tools.className = 'typepanel__tools';
    search = document.createElement('input');
    search.type = 'search';
    search.className = 'typepanel__search';
    search.placeholder = '按路径筛选';
    search.setAttribute('aria-label', '按路径筛选值');
    search.addEventListener('input', () => {
      query = search.value.trim().toLowerCase();
      page = 0;
      updateRows();
    });
    prev = button('上一页', () => { page--; updateRows(); });
    next = button('下一页', () => { page++; updateRows(); });
    info = document.createElement('span');
    info.className = 'typepanel__page';
    tools.append(search, prev, info, next);
    rows = document.createElement('div');
    rows.className = 'typepanel__list';
    clear = button('清除覆盖', () => {
      if (!edits.set(map.keys(), 'infer')) return;
      refresh();
      undo.focus();
    });
    host.replaceChildren(summary, note, tools, rows, clear);
    visible = [];
  }

  function updateHeading(): void {
    const count = result?.values.length ?? 0;
    heading.textContent = (expanded ? '▾ ' : '▸ ') + '类型调整 · '
      + (map.size ? '已覆盖 ' + map.size + '/' + count : count + ' 个值')
      + (count > PANEL_THRESHOLD ? ' · 分页' : '');
    heading.setAttribute('aria-expanded', String(expanded));
    host.classList.toggle('is-collapsed', !expanded);
    clear.disabled = !map.size;
    undo.hidden = !edits.canUndo;
  }

  function updateRows(): void {
    const slots = result?.values ?? [];
    const large = slots.length > PANEL_THRESHOLD;
    const filtered = query ? slots.filter(slot => slot.path.toLowerCase().includes(query)
      || (query.startsWith('$') && displayPath(slot).toLowerCase().includes(query))) : slots;
    const pages = large ? Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)) : 1;
    page = Math.min(Math.max(page, 0), pages - 1);
    tools.hidden = !large;
    prev.disabled = page === 0;
    next.disabled = page === pages - 1;
    info.textContent = (page + 1) + '/' + pages;
    const batch = large ? filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) : filtered;
    const changed = !batch.length || visible.length !== batch.length || batch.some((v, i) =>
      visible[i].path !== v.path || visible[i].inferred !== v.inferred ||
      rows.children[i]?.querySelector('.typepanel__path')?.textContent !== previewText(displayPath(v), 400));
    if (changed) {
      closeOpenSelect();
      for (const sel of Array.from(rows.querySelectorAll<HTMLSelectElement>('select.typedrop'))) releaseSelect(sel);
      rows.replaceChildren();
      if (!batch.length) {
        rows.append('无匹配字段', button('清空筛选', () => {
          search.value = query = '';
          updateRows();
          search.focus();
        }));
      }
      for (const [index, slot] of batch.entries()) {
        const row = document.createElement('div');
        row.className = 'typepanel__row';
        row.dataset.path = slot.path;
        const field = button('', () => {
          if (actions?.current()) actions.locate(visible[index]);
        });
        field.className = 'typepanel__field';
        field.disabled = !actions;
        const path = document.createElement('span');
        path.className = 'typepanel__path';
        path.textContent = previewText(displayPath(slot), 400);
        field.title = '定位原值 ' + path.textContent;
        const value = document.createElement('span');
        value.className = 'typepanel__value';
        field.append(path, value);
        const select = choose(slot);
        row.append(field, select);
        rows.appendChild(row);
        decorateSelect(select, '');
      }
    }
    visible = batch;
    for (const [index, row] of Array.from(rows.querySelectorAll<HTMLElement>('.typepanel__row')).entries()) {
      const slot = batch[index];
      const raw = previewText(slot.raw, 90);
      const value = row.querySelector<HTMLElement>('.typepanel__value')!;
      value.textContent = slot.node.k === 'str' ? JSON.stringify(raw) : raw;
      const override = map.get(row.dataset.path!);
      const failed = slot.path === result?.error?.overridePath;
      row.classList.toggle('is-overridden', !!override);
      row.classList.toggle('is-invalid', failed);
      const select = row.querySelector<HTMLSelectElement>('select.typedrop')!;
      select.value = override ?? 'infer';
      syncSelectVisual(select);
      const trigger = row.querySelector<HTMLButtonElement>('.sel__trigger')!;
      trigger.setAttribute('aria-invalid', String(failed));
      trigger.setAttribute('aria-label', select.getAttribute('aria-label') + '，' + select.selectedOptions[0].textContent);
    }
    updateHeading();
  }

  function render(container: HTMLElement, r: ConvertResult, onChange: () => void, fieldActions?: FieldActions): void {
    actions = fieldActions;
    if (host !== container || !container.contains(heading)) {
      host = container;
      initialize();
    }
    if (result?.values !== r.values) {
      paths = new Map();
      edits.forget();
      revision++;
      if (map.size && !r.valueIndexOmitted) {
        // FR-C8：仅在重新解析输入时核对路径，内存开销与已调整字段数相关。
        const missing = new Set(map.keys());
        for (const slot of r.values) {
          missing.delete(slot.path);
          if (missing.size === 0) break;
        }
        for (const path of missing) map.delete(path);
      }
    }
    result = r;
    rerun = onChange;
    host.hidden = !r.values.length;
    if (r.values.length <= PANEL_THRESHOLD) search.value = query = '';
    if (r.status === 'error') {
      expanded = true;
      const path = r.error?.overridePath;
      if (path !== undefined && !visible.some(slot => slot.path === path)) {
        search.value = query = '';
        page = Math.floor(r.values.findIndex(slot => slot.path === path) / PAGE_SIZE);
      }
    }
    updateRows();
    rows.querySelector('.is-invalid')?.scrollIntoView?.({ block: 'nearest' });
  }

  /** 输入失效即释放隐藏面板的上一份树。保留按路径记录的设置以供新文档核对。 */
  function release(): void {
    revision++;
    edits.forget();
    actions = undefined;
    if (!result) return;
    result = undefined;
    paths.clear();
    visible = [];
    for (const sel of Array.from(rows.querySelectorAll<HTMLSelectElement>('select.typedrop'))) releaseSelect(sel);
    rows.replaceChildren();
    host.hidden = true;
  }

  return {
    overrides: () => map,
    setOverride(path, t) {
      map.set(path, t);
    },
    render,
    openBatch,
    release,
    clear() {
      release();
      map.clear();
      query = '';
      page = 0;
      if (search) search.value = '';
    },
  };
}

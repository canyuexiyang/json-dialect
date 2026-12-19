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

import { formatPath, type PathSegment } from '../core/path.js';
import { keyToString, type JVal } from '../core/ir.js';
import type { ConvertResult, ValueSlot } from '../core/index.js';
import { closeOpenSelect, decorateSelect, releaseSelect } from './select.js';

export type OverrideType = 'string' | 'number' | 'boolean' | 'null';

/** SessionState 里的 override 是 string，需收窄 */
export function isOverrideType(v: string): v is OverrideType {
  return v === 'string' || v === 'number' || v === 'boolean' || v === 'null';
}

export interface TypePanelHandle {
  overrides(): Map<string, OverrideType>;
  /** 按路径写入覆盖（放大页继承 AC-33 时使用） */
  setOverride(path: string, t: OverrideType): void;
  render(host: HTMLElement, r: ConvertResult, onChange: () => void): void;
  clear(): void;
  retain(paths: Set<string>): void;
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
  const map = new Map<string, OverrideType>();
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

  // 查询全部展示路径时，每个对象只索引一次，重复键按实际出现顺序取值。
  const children = new WeakMap<JVal, Map<string, JVal[]>>();
  function child(node: JVal | undefined, key: string, occurrence: number): JVal | undefined {
    if (node?.k !== 'obj') return;
    let index = children.get(node);
    if (!index) {
      index = new Map();
      for (const entry of node.entries) {
        const name = keyToString(entry.key);
        const values = index.get(name);
        if (values) values.push(entry.val);
        else index.set(name, [entry.val]);
      }
      children.set(node, index);
    }
    return index.get(key)?.[occurrence];
  }

  function displayPath(slot: ValueSlot): string {
    const cached = paths.get(slot.path);
    if (cached) return cached;
    let node = result?.ir;
    const segments: PathSegment[] = [];
    const ordinals: number[] = [];
    const tokens = slot.path.split('/').slice(1);
    for (const [i, token] of tokens.entries()) {
      const occurrence = Number(token.match(/#(\d+)$/)?.[1] ?? 0);
      const key = token.replace(/#\d+$/, '').replace(/~2/g, '#').replace(/~1/g, '/').replace(/~0/g, '~');
      if (node?.k === 'arr') {
        segments.push({ kind: 'index', index: Number(key) });
        node = node.items[Number(key)];
      } else {
        segments.push({ kind: 'key', key, occurrence });
        if (occurrence) ordinals.push(occurrence + 1);
        if (i < tokens.length - 1) node = child(node, key, occurrence);
      }
    }
    const path = formatPath(segments) + (ordinals.length ? ' · 第 ' + ordinals.join(' / ') + ' 项' : '');
    paths.set(slot.path, path);
    return path;
  }

  function choose(slot: ValueSlot): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.className = 'typedrop';
    sel.setAttribute('aria-label', displayPath(slot) + ' 的类型');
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
    const cur = map.get(slot.path);
    sel.value = cur ?? 'infer';
    sel.addEventListener('change', () => {
      if (sel.value === 'infer') map.delete(slot.path);
      else map.set(slot.path, sel.value as OverrideType);
      // v1.6 / N08：DOM 不再随覆盖变化重建，先就地同步触发器文案
      syncSelectVisual(sel);
      rerun();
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
    const note = document.createElement('div');
    note.className = 'typepanel__note';
    note.textContent = '按 $.a[0].b 定位，选择推断可恢复单个字段。';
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
    clear = button('清除覆盖', () => { map.clear(); rerun(); });
    host.replaceChildren(heading, note, tools, rows, clear);
    visible = [];
  }

  function updateHeading(): void {
    const count = result?.values.length ?? 0;
    heading.textContent = (expanded ? '▾ ' : '▸ ') + '类型调整 · ' + count + ' 个值'
      + (map.size ? ' · 已覆盖 ' + map.size : '') + (count > PANEL_THRESHOLD ? ' · 已降级为分页' : '');
    heading.setAttribute('aria-expanded', String(expanded));
    host.classList.toggle('is-collapsed', !expanded);
    clear.disabled = !map.size;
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
      rows.children[i]?.querySelector('.typepanel__path')?.textContent !== displayPath(v));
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
      for (const slot of batch) {
        const row = document.createElement('div');
        row.className = 'typepanel__row';
        row.dataset.path = slot.path;
        const path = document.createElement('span');
        path.className = 'typepanel__path';
        path.textContent = path.title = displayPath(slot);
        const select = choose(slot);
        row.append(path, select);
        rows.appendChild(row);
        decorateSelect(select);
      }
    }
    visible = batch;
    for (const row of Array.from(rows.querySelectorAll<HTMLElement>('.typepanel__row'))) {
      const override = map.get(row.dataset.path!);
      row.classList.toggle('is-overridden', !!override);
      const select = row.querySelector<HTMLSelectElement>('select.typedrop')!;
      select.value = override ?? 'infer';
      syncSelectVisual(select);
    }
    updateHeading();
  }

  function render(container: HTMLElement, r: ConvertResult, onChange: () => void): void {
    if (host !== container || !container.contains(heading)) {
      host = container;
      initialize();
    }
    if (result !== r) paths = new Map();
    result = r;
    rerun = onChange;
    host.hidden = !r.values.length;
    if (r.values.length <= PANEL_THRESHOLD) search.value = query = '';
    if (r.status === 'error') expanded = true;
    updateRows();
  }

  return {
    overrides: () => map,
    setOverride(path, t) {
      map.set(path, t);
    },
    render,
    clear() {
      map.clear();
      query = '';
      page = 0;
      if (search) search.value = '';
      // 离开转换页/清空文档后，隐藏的控件不应继续持有上一份 IR 和值索引。
      if (result) {
        result = undefined;
        paths.clear();
        visible = [];
        for (const sel of Array.from(rows.querySelectorAll<HTMLSelectElement>('select.typedrop'))) releaseSelect(sel);
        rows.replaceChildren();
        host.hidden = true;
      }
    },
    retain(paths) {
      for (const path of map.keys()) if (!paths.has(path)) map.delete(path);
    },
  };
}

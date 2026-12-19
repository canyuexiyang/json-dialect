import { JSON_NUMBER } from '../core/decimal.js';
import { hasCondition, type NumericTest, type TableColumn, type TableFilter } from '../core/table.js';
import { describeSpecial } from '../core/unicode.js';
import { makeButton } from './dialogs.js';
import { previewText } from './nodeText.js';
import { CELL_LABELS, columnLabel, description } from './tableColumns.js';

const COMPARE: Record<NumericTest, string> = { gt: '>', gte: '≥', eq: '=', lte: '≤', lt: '<' };
const MAX_PINNED = 8;

function same(a: TableFilter, b: TableFilter): boolean {
  return a.column === b.column && a.kind === b.kind && !!a.exact === !!b.exact &&
    a.text === b.text && a.numeric === b.numeric;
}

function labelOf(filter: TableFilter, columns: readonly TableColumn[]): string {
  const name = filter.column === undefined ? '任意字段' : columnLabel(columns[filter.column]);
  const typedValue = filter.exact && filter.kind !== 'any';
  const type = filter.kind === 'any' || typedValue || filter.numeric ? '' : ' ' + CELL_LABELS[filter.kind];
  let value = '';
  if (filter.numeric) value = ' ' + COMPARE[filter.numeric] + ' ' + previewText(filter.text, 64);
  else if (filter.exact || filter.text) {
    const text = previewText(filter.text, 64);
    const quoted = filter.kind === 'any' || filter.kind === 'string' || !filter.exact;
    value = (typedValue ? ' = ' : filter.exact ? ' 等于 ' : ' 包含 ') + (quoted ? JSON.stringify(text) : text);
  }
  return describeSpecial(name + type + value);
}

/** 每个固定条件保留列号、类型与原值。按钮文本只用于展示，不参与匹配。 */
export function tableFilters(
  host: HTMLElement,
  hint: HTMLElement,
  apply: (wait?: boolean) => void,
  composing: () => void,
) {
  host.innerHTML = '<div><select class="tool-field" aria-label="筛选字段" data-column></select>' +
    '<select class="tool-field" aria-label="筛选类型" data-kind></select></div>' +
    '<div><select class="tool-field" aria-label="匹配方式" data-match>' +
    '<option value="contains">包含</option><option value="equals">等于</option></select>' +
    '<input type="search" class="tool-field" aria-label="筛选值" placeholder="当前层的值" autocomplete="off" spellcheck="false"></div>';
  const column = host.querySelector<HTMLSelectElement>('[data-column]')!;
  const kind = host.querySelector<HTMLSelectElement>('[data-kind]')!;
  const match = host.querySelector<HTMLSelectElement>('[data-match]')!;
  const search = host.querySelector('input')!;
  for (const [key, sign] of Object.entries(COMPARE)) match.add(new Option('数值 ' + sign, key));
  const pin = makeButton('固定', 'btn record-table__pin');
  pin.setAttribute('aria-label', '固定条件并继续筛选');
  const reset = makeButton('重置', 'btn btn--ghost record-table__reset');
  reset.title = '清除全部筛选条件，保留选列';
  host.append(pin, reset);
  const group = document.createElement('div');
  group.className = 'record-table__pinned';
  group.hidden = true;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '已固定的条件，全部同时满足。点击一项可移除');
  host.before(group);
  const fixed: TableFilter[] = [];
  let all: readonly TableColumn[] = [];
  let shown: readonly TableColumn[] = [];
  let composingText = false;

  function read(): TableFilter {
    return {
      column: column.value ? Number(column.value) : undefined,
      kind: kind.value as TableFilter['kind'],
      exact: !match.disabled && match.value === 'equals',
      text: search.disabled ? '' : search.value,
      numeric: !match.disabled && Object.hasOwn(COMPARE, match.value) ? match.value as NumericTest : undefined,
    };
  }

  function drawPinned(): void {
    group.hidden = !fixed.length;
    group.replaceChildren();
    if (!fixed.length) return;
    const description = document.createElement('span');
    description.textContent = '已固定 ' + fixed.length;
    const pinned = document.createElement('div');
    group.append(description, pinned);
    fixed.forEach((filter, i) => {
      const text = labelOf(filter, all);
      const item = makeButton('', 'btn btn--xs');
      const label = document.createElement('bdi');
      label.textContent = text;
      item.append(label, ' ×');
      item.title = '移除条件 · ' + text;
      item.setAttribute('aria-label', item.title);
      item.addEventListener('click', () => {
        fixed.splice(i, 1);
        drawPinned();
        apply();
        const buttons = group.querySelectorAll('button');
        (buttons[i] ?? buttons[i - 1] ?? column).focus();
      });
      pinned.append(item);
    });
    pinned.scrollTop = pinned.scrollHeight;
  }

  function refreshKinds(): void {
    const previous = kind.value;
    const field = column.value ? all[Number(column.value)] : undefined;
    kind.replaceChildren(new Option('全部类型', 'any'));
    for (const [key, label] of Object.entries(CELL_LABELS)) {
      if (key === 'missing' && !field) continue;
      const count = field?.counts[key as keyof TableColumn['counts']];
      kind.add(new Option(label + (count === undefined ? '' : ' · ' + count), key));
    }
    kind.value = previous || 'any';
    if (!kind.value) kind.value = 'any';
  }

  function describe(columns: readonly TableColumn[]): boolean {
    shown = columns;
    const includeText = !['array', 'object', 'missing', 'null', 'empty'].includes(kind.value);
    if (!includeText) search.value = '';
    search.disabled = match.disabled = !includeText;
    const active = read();
    const field = active.column === undefined ? undefined : all[active.column];
    const invalid = !!active.numeric && !JSON_NUMBER.test(active.text);
    const duplicate = fixed.some(f => same(f, active));
    const full = fixed.length >= MAX_PINNED;
    pin.disabled = composingText || invalid || duplicate || full || !hasCondition(active);
    pin.title = full ? '最多固定 ' + MAX_PINNED + ' 个条件' : duplicate ? '已固定相同条件' :
      '固定当前条件，再添加其他条件。同时满足所有条件的行才会保留。';
    const rule = active.numeric ? '按精确十进制数值比较，只匹配数字。' :
      active.exact ? '等于按原值区分大小写，留空匹配空字符串。' : '包含不区分大小写，只匹配当前层的值。';
    match.title = rule;
    search.placeholder = !includeText ? '已按类型筛选' : active.numeric ? '例如 1.2e3' : active.exact ? '完整值' : '当前层的值';
    if (invalid) search.setAttribute('aria-invalid', 'true');
    else search.removeAttribute('aria-invalid');
    hint.classList.toggle('is-invalid', invalid);
    const hidden = fixed.some(f => f.column !== undefined && !shown.includes(all[f.column]));
    const note = field && !shown.includes(field) ? '正在筛选隐藏列 · ' : hidden ? '固定条件含隐藏列 · ' :
      !field && shown.length !== all.length ? '筛选包含隐藏列。' : '';
    const message = invalid ? '请输入完整的 JSON 数字，例如 -3.5 或 1e4。' :
      note + (active.numeric ? rule : field ? '全表 · ' + description(field) :
        includeText ? rule : '只检查当前层的字段。');
    if (hint.textContent !== message) hint.textContent = message;
    return !invalid;
  }

  function clearLive(): void {
    column.value = search.value = '';
    refreshKinds();
    kind.value = 'any';
    match.value = 'contains';
  }

  function save(filter: TableFilter): boolean {
    if (fixed.some(f => same(f, filter))) return true;
    if (!hasCondition(filter) || fixed.length >= MAX_PINNED) return false;
    fixed.push(filter);
    drawPinned();
    return true;
  }

  function setField(field: TableColumn): void {
    column.value = String(field.id);
    refreshKinds();
    apply();
    (search.disabled ? kind : search).focus();
  }

  column.addEventListener('change', () => { refreshKinds(); apply(); });
  kind.addEventListener('change', () => {
    if (kind.value !== 'number' && Object.hasOwn(COMPARE, match.value)) match.value = 'contains';
    apply();
  });
  match.addEventListener('change', () => {
    if (Object.hasOwn(COMPARE, match.value)) kind.value = 'number';
    apply();
  });
  search.addEventListener('input', event => {
    composingText = (event as InputEvent).isComposing;
    if (!composingText) apply(true);
    else { pin.disabled = true; composing(); }
  });
  search.addEventListener('compositionend', () => { composingText = false; apply(true); });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); apply(); }
  });
  pin.addEventListener('click', () => {
    if (!describe(shown) || !save(read())) return;
    clearLive();
    apply();
    column.focus();
  });
  reset.addEventListener('click', () => {
    fixed.length = 0;
    drawPinned();
    clearLive();
    apply();
    search.focus();
  });

  return {
    start(columns: readonly TableColumn[]) {
      all = columns;
      column.add(new Option('全部字段', ''));
      for (const field of all) column.add(new Option(columnLabel(field), String(field.id)));
      refreshKinds();
      describe(all);
      host.hidden = false;
    },
    setField,
    describe,
    add(filter: TableFilter) {
      if (!save(filter)) return;
      apply();
    },
    focus: () => search.focus(),
    get conditions() { return [...fixed, read()]; },
    get column() { return read().column; },
    get full() { return fixed.length >= MAX_PINNED; },
    disable() { group.inert = host.inert = true; },
  };
}

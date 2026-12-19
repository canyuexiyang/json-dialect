import { profileColumn, valueFilter, type ColumnProfile, type ColumnValue } from '../core/columnProfile.js';
import type { CellKind, TableColumn, TableFilter, TableRow } from '../core/table.js';
import { describeSpecial } from '../core/unicode.js';
import { createDialog, makeButton } from './dialogs.js';
import { previewText } from './nodeText.js';
import { createPagedList } from './pagedList.js';
import { SliceTask } from './sliceTask.js';
import { CELL_LABELS, columnLabel } from './tableColumns.js';
import './tableProfile.css';

interface ProfileSource {
  rows: readonly TableRow[];
  columns: readonly TableColumn[];
  selected: number;
  full: boolean;
  current(): boolean;
  add(condition: TableFilter): void;
}

function* matchingValues(values: readonly ColumnValue[], scope: string, query: string) {
  if (scope === 'all' && query === '') return values;
  const matches: ColumnValue[] = [];
  const needle = query.toLowerCase();
  for (let i = 0; i < values.length; i++) {
    if (i && i % 512 === 0) yield i;
    const item = values[i];
    if (scope === 'repeated' && item.count === 1 || scope === 'single' && item.count > 1) continue;
    if (needle && !item.text.toLowerCase().includes(needle)) continue;
    matches.push(item);
  }
  return matches;
}

function display(value: ColumnValue, limit = 120): string {
  const text = previewText(value.text, limit);
  return value.kind === 'string' ? describeSpecial(JSON.stringify(text)) : text;
}

/** 从当前行集合下钻，不把省略后的展示值或输入控件中的换行用作过滤条件。 */
export function showTableProfile(source: ProfileSource, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog profile', '字段分布', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>字段分布</h2></header>' +
    '<div class="profile__head"><label>统计字段 <select class="tool-field" aria-label="统计字段"></select></label><span></span></div>' +
    '<div class="profile__types" role="group" aria-label="按类型继续筛选"></div>' +
    '<div class="profile__range" hidden></div>' +
    '<p class="profile__summary" role="status"></p>' +
    '<div class="profile__filters"><input class="tool-field" type="search" aria-label="搜索取值" spellcheck="false" autocomplete="off" placeholder="搜索实际值">' +
      '<select class="tool-field" aria-label="出现频次"><option value="all">全部取值</option>' +
        '<option value="repeated">重复出现</option><option value="single">只出现一次</option></select></div>' +
    '<div class="profile__caption"><span></span><span>次数 · 占当前行</span></div>' +
    '<div class="profile__list" role="listbox" tabindex="0" aria-label="字段取值和频次"></div>' +
    '<p class="profile__empty" hidden></p><pre role="region" tabindex="0" aria-label="所选取值"></pre>' +
    '<p class="profile__hint"></p>' +
    '<footer class="tool-dialog__foot"><nav aria-label="取值分页"><span></span></nav></footer>';
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const field = find<HTMLSelectElement>('.profile__head select');
  source.columns.forEach(column => field.add(new Option(columnLabel(column), String(column.id))));
  field.value = String(source.selected);
  find('.profile__head span').textContent = '当前 ' + source.rows.length + ' 行';
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  find('header').append(close);
  const types = find('.profile__types');
  const range = find('.profile__range');
  const summary = find('.profile__summary');
  const search = find<HTMLInputElement>('.profile__filters input');
  const scope = find<HTMLSelectElement>('.profile__filters select');
  const caption = find('.profile__caption span');
  const host = find('.profile__list');
  const empty = find('.profile__empty');
  const preview = find('pre');
  const hint = find('.profile__hint');
  const nav = find('footer nav');
  const back = makeButton('上页', 'btn btn--xs');
  const next = makeButton('下页', 'btn btn--xs');
  nav.prepend(back);
  nav.append(next);
  const apply = makeButton('按此值筛选', 'btn btn--primary profile__apply');
  find('footer').append(apply);
  const task = new SliceTask();
  let profile: ColumnProfile | undefined;
  let selected: ColumnValue | undefined;

  function valid(): boolean {
    if (!el.open) return false;
    if (source.current()) return true;
    task.cancel();
    types.inert = apply.disabled = field.disabled = search.disabled = scope.disabled = true;
    hint.textContent = '数据已变化，请重新打开表格。';
    return false;
  }

  function add(filter: TableFilter): void {
    if (source.full || !valid()) return;
    dialog.close();
    source.add(filter);
  }

  function useSelected(): void {
    if (selected && profile && !apply.disabled) add(valueFilter(profile.column, selected));
  }

  function draw(row: HTMLElement, value: ColumnValue): void {
    const name = document.createElement('span');
    name.textContent = CELL_LABELS[value.kind];
    const text = document.createElement('code');
    text.textContent = display(value);
    const count = document.createElement('strong');
    count.textContent = String(value.count);
    const percent = document.createElement('span');
    const share = value.count / source.rows.length * 100;
    percent.textContent = share < 0.1 ? '<0.1%' : share.toFixed(1) + '%';
    const bar = document.createElement('i');
    bar.setAttribute('aria-hidden', 'true');
    bar.style.inlineSize = share + '%';
    row.append(name, text, count, percent, bar);
  }

  function activate(value?: ColumnValue): void {
    selected = value;
    apply.disabled = source.full || !value;
    preview.hidden = !value;
    preview.textContent = value ? display(value, 480) + (value.text.length > 480 ? '（已截短，按完整值筛选）' : '') : '';
    const { number, pages } = list.position;
    nav.hidden = pages < 2;
    find('nav span').textContent = number + ' / ' + pages;
    back.disabled = number <= 1;
    next.disabled = number === pages;
  }

  const list = createPagedList<ColumnValue>(host, 'profile-value-', 32, draw, activate, useSelected);

  function filterValues(): void {
    if (!profile || !valid()) return;
    const all = profile.values;
    apply.disabled = true;
    host.inert = nav.inert = true;
    task.run(matchingValues(all, scope.value, search.value), matches => {
      if (!valid()) return;
      host.inert = nav.inert = false;
      list.update(matches);
      empty.hidden = matches.length > 0;
      empty.textContent = all.length ? '没有匹配的取值，请调整筛选。' : '只有缺失项或容器，可使用上方类型筛选。';
      caption.textContent = '取值 ' + matches.length + ' / ' + all.length;
    }, done => { if (valid()) caption.textContent = '已查找 ' + done + ' 种'; });
  }

  function render(result: ColumnProfile): void {
    if (!valid()) return;
    profile = result;
    search.disabled = scope.disabled = !result.values.length;
    for (const kind of Object.keys(CELL_LABELS) as CellKind[]) {
      const count = result.counts[kind];
      if (!count) continue;
      const label = kind === 'empty' ? '其中空串' : CELL_LABELS[kind];
      const button = makeButton(label + ' ' + count, 'btn btn--xs');
      button.title = '筛选 ' + CELL_LABELS[kind] + ' · ' + count + ' 行';
      button.dataset.kind = kind;
      button.disabled = source.full;
      button.addEventListener('click', () => add({ column: result.column.id, kind, text: '' }));
      types.append(button);
    }
    range.hidden = result.min === undefined;
    if (result.min !== undefined) {
      for (const [label, value] of [['最小', result.min], ['最大', result.max!]]) {
        const part = document.createElement('span');
        const code = document.createElement('code');
        code.textContent = previewText(value, 60);
        code.title = previewText(value, 480);
        part.append(label + ' ', code);
        range.append(part);
      }
    }
    summary.textContent = '标量 ' + result.scalars + ' 个 · 取值 ' + result.values.length + ' 种 · 重复出现 ' + result.repeated + ' 种';
    hint.textContent = source.full ? '固定条件已满，可关闭分布窗口后移除一条。' :
      '按类型和完整值分组，数字区分写法。点上方类型或选取值可继续筛选。';
    filterValues();
  }

  function load(): void {
    if (!valid()) return;
    profile = undefined;
    list.update([]);
    types.replaceChildren();
    range.replaceChildren();
    range.hidden = true;
    empty.hidden = false;
    empty.textContent = '正在统计…';
    hint.textContent = summary.textContent = caption.textContent = '';
    search.disabled = scope.disabled = true;
    search.value = '';
    scope.value = 'all';
    task.run(profileColumn(source.rows, source.columns[Number(field.value)]), render,
      done => { if (valid()) summary.textContent = '已统计 ' + done + ' / ' + source.rows.length + ' 行'; });
  }

  field.addEventListener('change', load);
  search.addEventListener('input', filterValues);
  scope.addEventListener('change', filterValues);
  search.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'ArrowDown' || host.hidden || host.inert) return;
    event.preventDefault();
    host.focus();
  });
  back.addEventListener('click', () => list.page(-1));
  next.addEventListener('click', () => list.page(1));
  apply.addEventListener('click', useSelected);
  el.addEventListener('close', () => task.cancel(), { once: true });
  dialog.show(field);
  load();
}

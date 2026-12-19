import { type JVal } from '../core/ir.js';
import { type PathNode, valueKindOf, valueTextOf } from '../core/path.js';
import {
  buildTable, filterTable, selectColumns, type RecordTable, type TableColumn, type TableFilter, type TableRow,
} from '../core/table.js';
import { copyStructureValue, openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton } from './dialogs.js';
import { previewPath, previewText, TYPE_LABEL } from './nodeText.js';
import { showRecordExport, type RecordSelection } from './recordExport.js';
import { SliceTask } from './sliceTask.js';
import { CELL_LABELS, chooseColumns, columnLabel, description } from './tableColumns.js';
import { renderTableGrid, type SelectedCell } from './tableGrid.js';
import './table.css';

const ROWS_PER_PAGE = 40;
const COLUMNS_PER_PAGE = 12;
interface TableSource extends Pick<RecordSelection, 'current' | 'notice' | 'label' | 'replace' | 'batch'> {
  outerOnly?: boolean;
  records: readonly PathNode[];
  nodeText(node: JVal, limit?: number): string;
  inspect(node: PathNode, locate: boolean): void;
}

export function showRecordTable(source: TableSource, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog record-table', '表格查看', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>表格查看</h2></header>' +
    '<div class="record-table__summary"><code></code><strong role="status"></strong></div>' +
    '<div class="record-table__filters" hidden>' +
      '<div><select class="tool-field" aria-label="筛选字段" data-column></select>' +
      '<select class="tool-field" aria-label="筛选类型" data-kind></select></div>' +
      '<div><select class="tool-field" aria-label="匹配方式" data-match>' +
      '<option value="contains">包含</option><option value="equals">等于</option></select>' +
      '<input type="search" class="tool-field" aria-label="筛选值" placeholder="当前层的值" autocomplete="off" spellcheck="false"></div>' +
    '</div>' +
    '<p class="record-table__hint"></p>' +
    '<nav class="record-table__columns" aria-label="表格列分页" hidden><span></span></nav>' +
    '<div class="table-grid" hidden></div>' +
    '<section class="record-table__detail" aria-label="当前单元格" hidden>' +
      '<div><code></code><span></span></div><pre></pre>' +
      '<div class="record-table__actions"><span role="status"></span></div>' +
    '</section>' +
    '<footer class="tool-dialog__foot" hidden><nav aria-label="表格行分页"><span></span></nav></footer>';
  const close = makeButton('关闭');
  const columnsButton = makeButton('选择列', 'btn record-table__choose');
  columnsButton.hidden = true;
  el.querySelector('header')!.append(columnsButton, close);
  el.querySelector('.record-table__summary code')!.textContent = source.label;
  const stats = el.querySelector<HTMLElement>('[role=status]')!;
  const filters = el.querySelector<HTMLElement>('.record-table__filters')!;
  const column = filters.querySelector<HTMLSelectElement>('[data-column]')!;
  const kind = filters.querySelector<HTMLSelectElement>('[data-kind]')!;
  const match = filters.querySelector<HTMLSelectElement>('[data-match]')!;
  const search = filters.querySelector('input')!;
  const reset = makeButton('重置', 'btn btn--ghost record-table__reset');
  filters.append(reset);
  const hint = el.querySelector<HTMLElement>('.record-table__hint')!;
  const grid = el.querySelector<HTMLElement>('.table-grid')!;
  const detail = el.querySelector<HTMLElement>('.record-table__detail')!;
  const path = detail.querySelector('code')!;
  const type = detail.querySelector('span')!;
  const preview = detail.querySelector('pre')!;
  const feedback = detail.querySelector<HTMLElement>('[role=status]')!;
  const copy = makeButton('复制值', 'btn btn--ghost record-table__copy');
  const inspect = makeButton('查看节点', 'btn btn--ghost record-table__inspect');
  const locate = makeButton('定位原文', 'btn record-table__locate');
  el.querySelector('.record-table__actions')!.append(copy, inspect, locate);
  const footer = el.querySelector('footer')!;
  const extract = makeButton('提取', 'btn btn--primary record-table__extract');
  footer.append(extract);
  const columnsNav = el.querySelector<HTMLElement>('.record-table__columns')!;
  const rowsNav = footer.querySelector('nav')!;
  const firstCols = makeButton('前一组', 'btn btn--ghost btn--xs');
  const nextCols = makeButton('后一组', 'btn btn--ghost btn--xs');
  columnsNav.append(firstCols, nextCols);
  const prev = makeButton('上页');
  const next = makeButton('下页');
  rowsNav.prepend(prev);
  rowsNav.append(next);

  let data: RecordTable;
  let shown: readonly TableColumn[] = [];
  let rows: readonly TableRow[] = [];
  let rowPage = 0;
  let colPage = 0;
  let selected: SelectedCell | undefined;
  let timer: number | undefined;
  let revision = 0;
  const task = new SliceTask();

  function stop(): void {
    revision++;
    task.cancel();
    window.clearTimeout(timer);
  }

  function current(): boolean {
    if (el.open && source.current()) return true;
    stop();
    hint.textContent = '文档或选取范围已变更，请重新打开表格。';
    hint.classList.add('is-error');
    filters.inert = grid.inert = detail.inert = footer.inert = columnsNav.inert = true;
    columnsButton.disabled = extract.disabled = true;
    el.removeAttribute('aria-busy');
    return false;
  }

  function busy(value: boolean): void {
    if (value) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
    grid.inert = detail.inert = footer.inert = columnsNav.inert = value;
    columnsButton.disabled = extract.disabled = value;
  }

  function selectCell(cell?: SelectedCell): void {
    selected = cell;
    detail.hidden = !cell;
    feedback.textContent = '';
    if (!cell) return;
    const { row, ref, column: field } = cell;
    const nested = ref?.node.k === 'obj' || ref?.node.k === 'arr';
    const repeated = field?.repeated ? ' #' + (field.occurrence + 1) : '';
    path.textContent = previewPath(ref ?? row.ref) + repeated;
    type.textContent = ref ? TYPE_LABEL[valueKindOf(ref.node)] : '字段缺失';
    copy.textContent = nested ? '复制节点' : '复制值';
    copy.disabled = !ref;
    inspect.textContent = ref ? '查看节点' : '查看整行';
    locate.textContent = source.outerOnly ? '定位外层' : ref ? '定位原文' : '定位整行';
    if (ref) {
      const text = source.nodeText(ref.node, 800);
      preview.textContent = text + (ref.node.span.end - ref.node.span.start > 800 ? '…' : '');
    } else {
      preview.textContent = '该行没有字段 ' + columnLabel(field!);
    }
  }

  function readFilter(): TableFilter {
    return {
      column: column.value ? Number(column.value) : undefined,
      kind: kind.value as TableFilter['kind'],
      exact: !match.disabled && match.value === 'equals',
      text: search.disabled ? '' : search.value,
    };
  }

  function describeFilters(): void {
    const includeText = !['array', 'object', 'missing', 'null', 'empty'].includes(kind.value);
    if (!includeText) search.value = '';
    search.disabled = match.disabled = !includeText;
    const active = readFilter();
    const field = active.column === undefined ? undefined : data.columns[active.column];
    const rule = active.exact ? '等于按原值区分大小写，留空匹配空字符串。' : '包含不区分大小写，只匹配当前层的值。';
    search.placeholder = !includeText ? '已按类型筛选' : active.exact ? '完整值' : '当前层的值';
    hint.textContent = field
      ? (shown.includes(field) ? '' : '正在筛选隐藏列 · ') + description(field)
      : (shown.length === data.columns.length ? '' : '筛选包含隐藏列。') + (includeText ? rule : '只检查当前层的字段。');
    match.title = rule;
  }

  function refreshKinds(): void {
    const previous = kind.value;
    const field = column.value ? data.columns[Number(column.value)] : undefined;
    kind.replaceChildren(new Option('全部类型', 'any'));
    for (const [key, label] of Object.entries(CELL_LABELS)) {
      if (key === 'missing' && !field) continue;
      const count = field?.counts[key as keyof TableColumn['counts']];
      kind.add(new Option(label + (count === undefined ? '' : ' · ' + count), key));
    }
    kind.value = previous || 'any';
    if (!kind.value) kind.value = 'any';
  }

  function render(): void {
    if (!current()) return;
    busy(false);
    stats.textContent = rows.length + ' / ' + data.rows.length + ' 行';
    columnsButton.textContent = '选列 ' + shown.length + '/' + data.columns.length;
    const firstRow = rowPage * ROWS_PER_PAGE;
    const firstCol = colPage * COLUMNS_PER_PAGE;
    const visibleCols = shown.slice(firstCol, firstCol + COLUMNS_PER_PAGE);
    columnsNav.hidden = shown.length <= COLUMNS_PER_PAGE;
    columnsNav.querySelector('span')!.textContent = '第 ' + (firstCol + 1) + '–' + (firstCol + visibleCols.length) + ' 列，共 ' + shown.length + ' 列';
    firstCols.disabled = !colPage;
    nextCols.disabled = firstCol + COLUMNS_PER_PAGE >= shown.length;
    const pages = Math.ceil(rows.length / ROWS_PER_PAGE);
    prev.disabled = !rowPage;
    next.disabled = rowPage + 1 >= pages;
    rowsNav.querySelector('span')!.textContent = (pages ? rowPage + 1 : 0) + ' / ' + pages;
    extract.disabled = !rows.length;
    extract.textContent = '提取 ' + rows.length + ' 行';
    extract.title = '提取筛选后的全部 ' + rows.length + ' 行，保留所选的 ' + shown.length + ' 列';
    renderTableGrid(grid, rows.slice(firstRow, firstRow + ROWS_PER_PAGE), visibleCols, readFilter().column, field => {
      column.value = String(field.id);
      refreshKinds();
      applyFilter();
      (search.disabled ? kind : search).focus();
    }, selectCell);
  }

  function progress(done: number): void {
    if (!current()) return;
    stats.textContent = '已处理 ' + done + ' / ' + source.records.length;
  }

  function applyFilter(wait = false): void {
    if (!current()) return;
    stop();
    busy(true);
    describeFilters();
    stats.textContent = '正在筛选…';
    const run = () => task.run(filterTable(data, readFilter()), result => {
      rows = result;
      rowPage = 0;
      render();
    }, progress);
    if (wait) timer = window.setTimeout(run, 150);
    else run();
  }

  function ready(result: RecordTable): void {
    data = result;
    shown = data.columns;
    rows = data.rows;
    // 初次按行数定高，后续筛选保持窗口位置，避免输入时点位跳动。
    el.style.setProperty('--table-lines', String(Math.max(4, Math.min(rows.length, 15))));
    if (shown.length <= 4) el.classList.add('is-narrow');
    column.add(new Option('全部字段', ''));
    for (const field of shown) column.add(new Option(columnLabel(field), String(field.id)));
    refreshKinds();
    describeFilters();
    filters.hidden = footer.hidden = grid.hidden = columnsButton.hidden = false;
    render();
    search.focus();
  }

  close.addEventListener('click', dialog.close);
  el.addEventListener('close', stop, { once: true });
  column.addEventListener('change', () => { refreshKinds(); applyFilter(); });
  kind.addEventListener('change', () => applyFilter());
  match.addEventListener('change', () => applyFilter());
  search.addEventListener('input', event => {
    if (!(event as InputEvent).isComposing) applyFilter(true);
    else { stop(); busy(true); }
  });
  search.addEventListener('compositionend', () => applyFilter(true));
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); applyFilter(); }
  });
  reset.title = '清除筛选条件，保留选列';
  reset.addEventListener('click', () => {
    column.value = search.value = '';
    refreshKinds();
    kind.value = 'any';
    match.value = 'contains';
    applyFilter();
    search.focus();
  });
  columnsButton.addEventListener('click', () => {
    if (!current() || grid.inert) return;
    chooseColumns(data.columns, shown, columnsButton, picked => {
      if (!current()) return;
      revision++;
      shown = picked;
      colPage = 0;
      describeFilters();
      render();
    });
  });
  firstCols.addEventListener('click', () => { if (colPage > 0) { colPage--; render(); } });
  nextCols.addEventListener('click', () => { if ((colPage + 1) * COLUMNS_PER_PAGE < shown.length) { colPage++; render(); } });
  prev.addEventListener('click', () => { if (rowPage > 0) { rowPage--; render(); } });
  next.addEventListener('click', () => { if ((rowPage + 1) * ROWS_PER_PAGE < rows.length) { rowPage++; render(); } });
  copy.addEventListener('click', async () => {
    if (grid.inert || !current() || !selected?.ref) return;
    const cell = selected;
    const { node } = selected.ref;
    const text = node.k === 'obj' || node.k === 'arr' ? source.nodeText(node) : valueTextOf(node);
    const result = await copyStructureValue(text);
    if (cell !== selected || grid.inert || !current()) return;
    feedback.textContent = result.ok ? '已复制' : result.message;
    if (!result.ok && result.method === 'manual' && text) openStructureCopy(text, '手动复制', copy);
  });
  function openCell(locate: boolean): void {
    if (grid.inert || !current() || !selected) return;
    const ref = selected.ref ?? selected.row.ref;
    dialog.close();
    source.inspect(ref, locate);
  }
  inspect.addEventListener('click', () => openCell(false));
  locate.addEventListener('click', () => openCell(true));
  extract.addEventListener('click', () => {
    if (grid.inert || !current() || !rows.length) return;
    const token = revision;
    const all = shown.length === data.columns.length;
    const warnings = source.notice ? [source.notice] : [];
    if (!all) warnings.push('只提取所选列。缺失字段不填值，空行保留为 {}。');
    if (!all && shown.some(field => field.repeated)) warnings.push('同名字段按所选的出现次序取值。');
    const ids = new Set(shown.map(field => field.id));
    showRecordExport({
      title: '提取表格',
      fileStem: 'rows',
      label: source.label + ' · ' + rows.length + ' / ' + data.rows.length + ' 行 · ' + shown.length + ' / ' + data.columns.length + ' 列',
      notice: warnings.join(' '),
      records: all ? rows : selectColumns(rows, ids),
      current: () => token === revision && !grid.inert && current(),
      replace: text => { dialog.close(); source.replace(text); },
      batch: source.batch,
    }, extract);
  });

  dialog.show(close);
  busy(true);
  task.run(buildTable(source.records), result => {
    if (!current()) return;
    if (result.ok) ready(result);
    else {
      busy(false);
      hint.classList.add('is-error');
      hint.textContent = result.message;
      stats.textContent = '';
    }
  }, progress);
}

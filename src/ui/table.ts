import { type JVal } from '../core/ir.js';
import { type PathNode, valueKindOf, valueTextOf } from '../core/path.js';
import {
  buildTable, filterTable, selectColumns, type RecordTable, type TableColumn, type TableRow,
} from '../core/table.js';
import { copyStructureValue, openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton } from './dialogs.js';
import { previewPath, TYPE_LABEL } from './nodeText.js';
import { showRecordExport, type RecordSelection } from './recordExport.js';
import { SliceTask } from './sliceTask.js';
import { chooseColumns, columnLabel } from './tableColumns.js';
import { tableFilters } from './tableFilters.js';
import { showTableProfile } from './tableProfile.js';
import { renderTableGrid, tableScroller, type SelectedCell } from './tableGrid.js';
import './table.css';

const ROWS_PER_PAGE = 40;
const COLUMNS_PER_PAGE = 12;
interface TableSource extends Pick<RecordSelection, 'current' | 'notice' | 'label' | 'replace' | 'batch'> {
  outerOnly?: boolean;
  recordLabel?(node: PathNode): string | undefined;
  records: readonly PathNode[];
  nodeText(node: JVal, limit?: number): string;
  inspect(node: PathNode, locate: boolean): void;
}

export function showRecordTable(source: TableSource, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog record-table', '表格查看', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>表格查看</h2></header>' +
    '<div class="record-table__summary"><code></code><strong role="status"></strong></div>' +
    '<div class="record-table__filters" hidden></div>' +
    '<p class="record-table__hint" aria-live="polite"></p>' +
    '<nav class="record-table__columns" aria-label="表格列分页" hidden><span></span></nav>' +
    '<div class="table-grid" hidden></div>' +
    '<section class="record-table__detail" aria-label="当前单元格" hidden>' +
      '<div><code></code><span></span></div><pre></pre>' +
      '<div class="record-table__actions"><span role="status"></span></div>' +
    '</section>' +
    '<footer class="tool-dialog__foot" hidden><nav aria-label="表格行分页"><span></span></nav></footer>';
  const close = makeButton('关闭');
  const columnsButton = makeButton('选择列', 'btn record-table__choose');
  const profile = makeButton('字段分布', 'btn record-table__profile');
  profile.hidden = columnsButton.hidden = true;
  el.querySelector('header')!.append(profile, columnsButton, close);
  el.querySelector('.record-table__summary code')!.textContent = source.label;
  const stats = el.querySelector<HTMLElement>('[role=status]')!;
  const filters = el.querySelector<HTMLElement>('.record-table__filters')!;
  const hint = el.querySelector<HTMLElement>('.record-table__hint')!;
  const grid = el.querySelector<HTMLElement>('.table-grid')!;
  const scroll = tableScroller(grid, el.querySelector<HTMLElement>('.record-table__summary')!);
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
  const bar = tableFilters(filters, hint, applyFilter, () => { stop(); busy(true); });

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
    bar.disable();
    grid.inert = detail.inert = footer.inert = columnsNav.inert = scroll.nav.inert = true;
    profile.disabled = columnsButton.disabled = extract.disabled = true;
    el.removeAttribute('aria-busy');
    return false;
  }

  function busy(value: boolean): void {
    if (value) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
    grid.inert = detail.inert = footer.inert = columnsNav.inert = scroll.nav.inert = value;
    profile.disabled = columnsButton.disabled = extract.disabled = value;
  }

  function selectCell(cell?: SelectedCell): void {
    selected = cell;
    detail.hidden = !cell;
    feedback.textContent = '';
    if (!cell) return;
    const { row, ref, column: field } = cell;
    const nested = ref?.node.k === 'obj' || ref?.node.k === 'arr';
    const repeated = field?.repeated ? ' #' + (field.occurrence + 1) : '';
    const origin = source.recordLabel?.(ref ?? row.ref);
    path.textContent = previewPath(ref ?? row.ref) + repeated + (origin ? ' · ' + origin : '');
    path.title = path.textContent;
    type.textContent = ref ? TYPE_LABEL[valueKindOf(ref.node)] : '字段缺失';
    copy.textContent = nested ? '复制节点' : '复制值';
    copy.disabled = !ref;
    inspect.textContent = ref ? '查看节点' : '查看整行';
    locate.textContent = origin ? '返回记录' : source.outerOnly ? '定位外层' : ref ? '定位原文' : '定位整行';
    if (ref) {
      const text = source.nodeText(ref.node, 800);
      preview.textContent = text + (ref.node.span.end - ref.node.span.start > 800 ? '…' : '');
    } else {
      preview.textContent = '该行没有字段 ' + columnLabel(field!);
    }
  }

  function render(): void {
    if (!current()) return;
    busy(false);
    const invalid = hint.classList.contains('is-invalid');
    stats.textContent = invalid ? '等待有效数字' : rows.length + ' / ' + data.rows.length + ' 行';
    columnsButton.textContent = '选列 ' + shown.length + '/' + data.columns.length;
    const firstRow = rowPage * ROWS_PER_PAGE;
    const firstCol = colPage * COLUMNS_PER_PAGE;
    const visibleCols = shown.slice(firstCol, firstCol + COLUMNS_PER_PAGE);
    columnsNav.hidden = !rows.length || shown.length <= COLUMNS_PER_PAGE;
    columnsNav.querySelector('span')!.textContent = '第 ' + (firstCol + 1) + '–' + (firstCol + visibleCols.length) + ' 列，共 ' + shown.length + ' 列';
    firstCols.disabled = !colPage;
    nextCols.disabled = firstCol + COLUMNS_PER_PAGE >= shown.length;
    const pages = Math.ceil(rows.length / ROWS_PER_PAGE);
    prev.disabled = !rowPage;
    next.disabled = rowPage + 1 >= pages;
    rowsNav.querySelector('span')!.textContent = (pages ? rowPage + 1 : 0) + ' / ' + pages;
    profile.disabled = extract.disabled = !rows.length;
    extract.textContent = '提取 ' + rows.length + ' 行';
    extract.title = '提取筛选后的全部 ' + rows.length + ' 行，保留所选的 ' + shown.length + ' 列';
    renderTableGrid(grid, rows.slice(firstRow, firstRow + ROWS_PER_PAGE), visibleCols, bar.column, bar.setField,
      selectCell, invalid ? '补全数字后将显示匹配的行。' : undefined);
    scroll.refresh();
  }

  function progress(done: number): void {
    if (!current()) return;
    stats.textContent = '已处理 ' + done + ' / ' + source.records.length;
  }

  function applyFilter(wait = false): void {
    if (!current()) return;
    stop();
    busy(true);
    if (!bar.describe(shown)) {
      rows = [];
      rowPage = 0;
      render();
      return;
    }
    stats.textContent = '正在筛选…';
    const run = () => task.run(filterTable(data, bar.conditions), result => {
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
    bar.start(data.columns);
    footer.hidden = grid.hidden = columnsButton.hidden = profile.hidden = false;
    render();
    bar.focus();
  }

  close.addEventListener('click', dialog.close);
  el.addEventListener('close', () => { stop(); scroll.destroy(); }, { once: true });
  profile.addEventListener('click', () => {
    if (!current() || grid.inert || !rows.length) return;
    const token = revision;
    const valid = () => token === revision && !grid.inert && current();
    showTableProfile({
      rows, columns: data.columns, selected: bar.column ?? selected?.column?.id ?? shown[0].id,
      full: bar.full, current: valid,
      add: filter => { if (valid()) bar.add(filter); },
    }, profile);
  });
  columnsButton.addEventListener('click', () => {
    if (!current() || grid.inert) return;
    chooseColumns(data.columns, shown, columnsButton, picked => {
      if (!current()) return;
      revision++;
      shown = picked;
      colPage = 0;
      bar.describe(shown);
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
      replace: source.replace && (text => { dialog.close(); source.replace!(text); }),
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

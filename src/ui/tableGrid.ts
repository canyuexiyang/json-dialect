import { valueKindOf, type PathNode } from '../core/path.js';
import { cellReference, type TableColumn, type TableRow } from '../core/table.js';
import { makeButton } from './dialogs.js';
import { nodePreview } from './nodeText.js';
import { CELL_LABELS, columnLabel, description } from './tableColumns.js';

export interface SelectedCell {
  row: TableRow;
  column?: TableColumn;
  ref?: PathNode;
}

/** 一页内只让当前单元格进入 Tab 顺序，方向键移动，表头可直接作为筛选字段。 */
export function renderTableGrid(
  host: HTMLElement,
  rows: readonly TableRow[],
  columns: readonly TableColumn[],
  selectedColumn: number | undefined,
  onColumn: (column: TableColumn) => void,
  onCell: (cell?: SelectedCell) => void,
  emptyMessage = '没有匹配行，请调整筛选条件。',
): void {
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.textContent = emptyMessage;
    host.replaceChildren(empty);
    onCell();
    return;
  }
  const table = document.createElement('table');
  table.setAttribute('aria-label', '记录明细');
  const header = table.createTHead().insertRow();
  const first = document.createElement('th');
  first.scope = 'col';
  first.textContent = '序号';
  first.title = '筛选前的序号，从 1 开始';
  header.appendChild(first);
  for (const column of columns) {
    const th = document.createElement('th');
    th.scope = 'col';
    const button = makeButton('', 'table-grid__field');
    const name = document.createElement('span');
    name.textContent = columnLabel(column);
    button.append(name);
    const counts = column.counts;
    if (counts.number && !counts.string && !counts.boolean && !counts.array && !counts.object) {
      button.classList.add('is-numeric');
    }
    button.title = '按此字段筛选 · ' + description(column);
    button.setAttribute('aria-label', '按 ' + columnLabel(column) + ' 筛选');
    button.setAttribute('aria-pressed', String(column.id === selectedColumn));
    button.addEventListener('click', () => onColumn(column));
    th.appendChild(button);
    header.appendChild(th);
  }

  let active: HTMLButtonElement | undefined;
  function activate(button: HTMLButtonElement, cell: SelectedCell): void {
    if (active === button) return;
    if (active) {
      active.tabIndex = -1;
      active.removeAttribute('aria-current');
    }
    active = button;
    active.tabIndex = 0;
    active.setAttribute('aria-current', 'true');
    onCell(cell);
  }

  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    const label = String(row.index + 1);
    const head = document.createElement('th');
    head.scope = 'row';
    const item = makeButton(label, 'table-grid__index');
    item.tabIndex = -1;
    item.setAttribute('aria-label', '第 ' + label + ' 条完整记录');
    const selectRow = () => activate(item, { row, ref: row.ref });
    item.addEventListener('focus', selectRow);
    item.addEventListener('click', selectRow);
    head.appendChild(item);
    tr.appendChild(head);
    for (const column of columns) {
      const td = tr.insertCell();
      const ref = cellReference(row, column);
      const kind = ref ? valueKindOf(ref.node) : 'missing';
      const display = ref ? nodePreview(ref) : '缺失';
      const button = makeButton('', 'table-grid__cell');
      const labelText = document.createElement('span');
      labelText.textContent = display;
      button.append(labelText);
      button.tabIndex = -1;
      button.dataset.kind = kind;
      button.setAttribute('aria-label', '第 ' + label + ' 条 · ' + columnLabel(column) + ' · ' + CELL_LABELS[kind] +
        (ref && kind !== 'null' ? ' ' + display : ''));
      const select = () => activate(button, { row, column, ref });
      button.addEventListener('focus', select);
      button.addEventListener('click', select);
      td.appendChild(button);
      if (!active) select();
    }
  }

  body.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.shiftKey || !(event.target instanceof HTMLButtonElement)) return;
    const td = event.target.closest('td, th') as HTMLTableCellElement;
    const row = td.parentElement as HTMLTableRowElement;
    let vertical = row.sectionRowIndex;
    let horizontal = td.cellIndex;
    switch (event.key) {
      case 'ArrowDown': vertical++; break;
      case 'ArrowUp': vertical--; break;
      case 'ArrowLeft': horizontal--; break;
      case 'ArrowRight': horizontal++; break;
      case 'Home':
        horizontal = 0;
        if (event.metaKey || event.ctrlKey) vertical = 0;
        break;
      case 'End':
        horizontal = columns.length;
        if (event.metaKey || event.ctrlKey) vertical = rows.length - 1;
        break;
      default: return;
    }
    event.preventDefault();
    const button = body.rows[vertical]?.cells[horizontal]?.querySelector('button');
    if (!button) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  });
  host.replaceChildren(table);
  host.scrollTop = 0;
  host.scrollLeft = 0;
}

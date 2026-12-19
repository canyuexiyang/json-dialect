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

/**
 * 侧栏和触控板隐藏滚动条时，表头可能恰好在一列的边界被裁切。
 * 只在当前这组列溢出时显示横移入口，横移与选中单元格、选列导出彼此独立。
 */
export function tableScroller(grid: HTMLElement, summary: HTMLElement) {
  const nav = document.createElement('nav');
  nav.className = 'record-table__scroll';
  nav.hidden = true;
  nav.setAttribute('aria-label', '查看左右隐藏列');
  const left = makeButton('←', 'btn btn--xs');
  const right = makeButton('→', 'btn btn--xs');
  left.setAttribute('aria-label', left.title = '向左查看表格列');
  right.setAttribute('aria-label', right.title = '向右查看表格列');
  nav.append(left, right);
  summary.appendChild(nav);

  function update(): void {
    const max = grid.scrollWidth - grid.clientWidth;
    nav.hidden = max <= 1;
    // 到达边缘后保留键盘焦点。当前可操作性与原生横向滚动同步。
    left.setAttribute('aria-disabled', String(grid.scrollLeft <= 1));
    right.setAttribute('aria-disabled', String(grid.scrollLeft >= max - 1));
  }

  function move(direction: number): void {
    const button = direction < 0 ? left : right;
    if (grid.inert || button.getAttribute('aria-disabled') === 'true') return;
    const sticky = grid.querySelector('th')?.clientWidth ?? 0;
    // 下一屏保留少量重叠，避免跳过被固定序号遮挡的片段。
    grid.scrollLeft += direction * Math.max(32, grid.clientWidth - sticky - 24);
    update();
  }

  left.addEventListener('click', () => move(-1));
  right.addEventListener('click', () => move(1));
  grid.addEventListener('scroll', update, { passive: true });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : undefined;
  return {
    nav,
    refresh() {
      observer?.disconnect();
      observer?.observe(grid);
      const table = grid.querySelector('table');
      if (table) observer?.observe(table);
      update();
    },
    destroy() {
      observer?.disconnect();
      grid.removeEventListener('scroll', update);
    },
  };
}

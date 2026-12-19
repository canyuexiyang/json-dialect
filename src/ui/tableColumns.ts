import type { CellKind, TableColumn } from '../core/table.js';
import { describeSpecial } from '../core/unicode.js';
import { createDialog, makeButton } from './dialogs.js';
import { previewText, TYPE_LABEL } from './nodeText.js';

export const CELL_LABELS: Record<CellKind, string> = {
  ...TYPE_LABEL, null: 'null', missing: '缺失', empty: '空字符串',
};

/** 绝不依赖显示名称作身份。重复后缀与字段名可能相似，空白、控制字符用引号明确表示。 */
export function columnLabel(column: TableColumn): string {
  const key = previewText(column.key, 96);
  const display = /^[\p{L}\p{N}_$.-]+$/u.test(key) ? key : JSON.stringify(key);
  return describeSpecial(display) + (column.repeated ? ' #' + (column.occurrence + 1) : '');
}

export function description(column: TableColumn): string {
  const parts: string[] = [];
  const { counts } = column;
  for (const kind of Object.keys(CELL_LABELS) as CellKind[]) {
    const count = counts[kind];
    if (kind === 'empty' || !count) continue;
    let text = CELL_LABELS[kind] + ' ' + count;
    if (kind === 'string' && counts.empty) text += '（空 ' + counts.empty + '）';
    parts.push(text);
  }
  return parts.join(' · ');
}

export function chooseColumns(
  columns: readonly TableColumn[],
  shown: readonly TableColumn[],
  trigger: HTMLElement,
  apply: (selected: TableColumn[]) => void,
): void {
  const dialog = createDialog('tool-dialog columns', '选择表格列', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>选择列</h2></header>' +
    '<div class="columns__tools"><input type="search" class="tool-field" placeholder="按字段名查找" aria-label="查找字段" autocomplete="off" spellcheck="false"></div>' +
    '<p class="columns__hint">统计范围为全部记录。所选列同时用于查看和提取。</p>' +
    '<div class="columns__choices" role="group" aria-label="可选列"></div>' +
    '<p class="columns__empty" hidden>没有匹配的字段</p>' +
    '<footer class="tool-dialog__foot"><span role="status"></span></footer>';
  const search = el.querySelector('input')!;
  const count = el.querySelector('footer span')!;
  const empty = el.querySelector<HTMLElement>('.columns__empty')!;
  const list = el.querySelector<HTMLElement>('.columns__choices')!;
  const select = makeButton('全选');
  const clear = makeButton('清空');
  const cancel = makeButton('取消');
  const confirm = makeButton('应用', 'btn btn--primary');
  confirm.classList.add('columns__apply');
  el.querySelector('header')!.append(cancel);
  el.querySelector('.columns__tools')!.append(select, clear);
  el.querySelector('footer')!.append(confirm);
  const initial = new Set(shown);
  const options = columns.map(column => {
    const label = document.createElement('label');
    const field = document.createElement('input');
    field.type = 'checkbox';
    field.value = String(column.id);
    field.checked = initial.has(column);
    const title = document.createElement('strong');
    title.textContent = columnLabel(column);
    const info = document.createElement('span');
    info.textContent = description(column);
    label.append(field, title, info);
    list.append(label);
    return { label, field, column };
  });
  function update(): void {
    const total = options.filter(item => item.field.checked).length;
    count.textContent = '已选 ' + total + ' / ' + columns.length + ' 列';
    confirm.disabled = !total;
  }
  function searchOptions(): void {
    const needle = search.value.toLowerCase();
    let visible = 0;
    for (const { label, column } of options) {
      label.hidden = !!needle && !column.key.toLowerCase().includes(needle);
      if (!label.hidden) visible++;
    }
    select.textContent = needle ? '选中匹配' : '全选';
    clear.textContent = needle ? '取消匹配' : '清空';
    empty.hidden = visible !== 0;
    select.disabled = clear.disabled = !visible;
    list.scrollTop = 0;
  }
  function setVisible(checked: boolean): void {
    for (const { label, field } of options) if (!label.hidden) field.checked = checked;
    update();
  }
  search.addEventListener('input', searchOptions);
  list.addEventListener('change', update);
  select.addEventListener('click', () => setVisible(true));
  clear.addEventListener('click', () => setVisible(false));
  cancel.addEventListener('click', dialog.close);
  confirm.addEventListener('click', () => {
    const selected = options.filter(item => item.field.checked).map(item => item.column);
    if (!selected.length) return;
    dialog.close();
    apply(selected);
  });
  update();
  dialog.show(search);
}

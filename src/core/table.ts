import type { JVal } from './ir.js';
import { compareDecimals, decimalOrder, JSON_NUMBER } from './decimal.js';
import { pathNodeChildren, valueKindOf, type PathNode, type ValueKind } from './path.js';

/**
 * 对象数组或查询结果 → 只读稀疏表。
 * 列身份是「解码后的字段名 + 本行第几次出现」。每行只存原有字段对应的列号，
 * 不创建 rows × columns 的矩阵。保留原节点，方便定位、复制和按原顺序提取。
 */
export const MAX_TABLE_COLUMNS = 512;
const CHUNK = 512;
type ObjectValue = Extract<JVal, { k: 'obj' }>;
export type CellKind = ValueKind | 'missing' | 'empty';
export interface TableColumn {
  id: number;
  key: string;
  occurrence: number;
  repeated: boolean;
  counts: Record<CellKind, number>;
}
export interface TableRow {
  index: number;
  ref: PathNode;
  node: ObjectValue;
  /** entries（原始顺序）→ 列序号。 */
  ids: readonly number[];
}
export interface RecordTable {
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
}
type TableResult = ({ ok: true } & RecordTable) | { ok: false; message: string };
export type NumericTest = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';
export interface TableFilter {
  /** 省略时在所有列中找匹配项（包含未展示列）。 */
  column?: number;
  kind: CellKind | 'any';
  text: string;
  exact?: boolean;
  /** 仅数字单元格，按十进制数值比较。等于文本仍按原始拼写比较。 */
  numeric?: NumericTest;
}

export function emptyCounts(rows: number): TableColumn['counts'] {
  return { number: 0, string: 0, boolean: 0, null: 0, object: 0, array: 0, missing: rows, empty: 0 };
}

export function* buildTable(items: readonly PathNode[]): Generator<number, TableResult> {
  if (!items.length) return { ok: false, message: '此处没有可查看的记录' };
  const byKey = new Map<string, TableColumn[]>();
  const columns: TableColumn[] = [];
  const rows: TableRow[] = [];
  const occurrences = new Map<string, number>();
  for (let index = 0; index < items.length; index++) {
    const ref = items[index];
    const { node } = ref;
    if (node.k !== 'obj') {
      return { ok: false, message: '第 ' + (index + 1) + ' 项不是对象。表格要求每项都是对象，可用结构浏览查看混合数据。' };
    }
    occurrences.clear();
    const ids: number[] = [];
    for (const { key, val } of node.entries) {
      if (key.k !== 'str') return {
        ok: false,
        message: '第 ' + (index + 1) + ' 项含非字符串字段名，请先转换为 JSON 并检查键名冲突。',
      };
      const name = key.value;
      const occurrence = occurrences.get(name) ?? 0;
      occurrences.set(name, occurrence + 1);
      let group = byKey.get(name);
      if (!group) byKey.set(name, group = []);
      let column = group[occurrence];
      if (!column) {
        if (columns.length >= MAX_TABLE_COLUMNS) return {
          ok: false,
          message: '超过 ' + MAX_TABLE_COLUMNS + ' 列，无法完整展示。请先用路径查询缩小范围。',
        };
        if (occurrence) group[0].repeated = true;
        column = {
          id: columns.length, key: name, occurrence, repeated: occurrence > 0,
          counts: emptyCounts(items.length),
        };
        columns.push(column);
        group.push(column);
      }
      ids.push(column.id);
      column.counts.missing--;
      column.counts[valueKindOf(val)]++;
      if (val.k === 'str' && !val.value.length) column.counts.empty++;
    }
    rows.push({ index, ref, node, ids });
    if (rows.length % CHUNK === 0 && rows.length < items.length) yield rows.length;
  }
  if (!columns.length) return { ok: false, message: '记录都是空对象，没有可展示的字段' };
  return { ok: true, rows, columns };
}

/** 缺失和 null 不等价，不能用 ?? 补值。 */
export function cellReference(row: TableRow, column: TableColumn): PathNode | undefined {
  const index = row.ids.indexOf(column.id);
  return index < 0 ? undefined : pathNodeChildren(row.ref)[index];
}

export function scalarText(node: JVal): string | undefined {
  switch (node.k) {
    case 'num': return node.raw;
    case 'bool': return node.value ? 'true' : 'false';
    case 'null': return 'null';
    case 'str': return node.value;
    default: return undefined;
  }
}

/**
 * 组合条件必须命中同一个单元格。文本只搜索当前层标量，嵌套对象、数组可通过类型筛选。
 * 「包含」不区分大小写，不裁剪首尾空白；「等于」比较完整原始字符，区分大小写。
 */
function rowTest(filter: TableFilter): (row: TableRow) => boolean {
  const { column, kind, exact, numeric } = filter;
  const needle = exact || numeric ? filter.text : filter.text.toLowerCase();
  const threshold = numeric && JSON_NUMBER.test(needle) ? decimalOrder(needle) : undefined;
  function matches(node: JVal): boolean {
    if (kind === 'empty') {
      if (node.k !== 'str' || node.value.length !== 0) return false;
    } else if (kind !== 'any' && kind !== valueKindOf(node)) return false;
    if (numeric) {
      if (node.k !== 'num' || !threshold) return false;
      const order = compareDecimals(decimalOrder(node.raw), threshold);
      switch (numeric) {
        case 'gt': return order > 0;
        case 'gte': return order >= 0;
        case 'eq': return !order;
        case 'lte': return order <= 0;
        case 'lt': return order < 0;
      }
    }
    if (!needle && !exact) return true;
    const value = scalarText(node);
    if (value === undefined) return false;
    return exact ? value === needle : value.toLowerCase().includes(needle);
  }
  if (kind === 'missing') return row => column !== undefined && !row.ids.includes(column);
  if (column === undefined) return row => row.node.entries.some(entry => matches(entry.val));
  return row => {
    const index = row.ids.indexOf(column);
    return index >= 0 && matches(row.node.entries[index].val);
  };
}

export function hasCondition(filter: TableFilter): boolean {
  return filter.kind !== 'any' || !!filter.text || !!filter.exact || !!filter.numeric;
}

/** 多个条件在同一行求交，单个条件的类型和内容必须在同一格。原始顺序与行号不变。 */
export function* filterTable(
  table: RecordTable,
  filter: TableFilter | readonly TableFilter[],
): Generator<number, readonly TableRow[]> {
  const filters: readonly TableFilter[] = Array.isArray(filter) ? filter : [filter as TableFilter];
  if (filters.some(f => f.column !== undefined && !table.columns[f.column])) return [];
  const tests = filters.filter(hasCondition).map(rowTest);
  if (!tests.length) return table.rows;
  const result: TableRow[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    if (tests.every(matches => matches(row))) result.push(row);
    if ((i + 1) % CHUNK === 0 && i + 1 < table.rows.length) yield i + 1;
  }
  return result;
}

/** 筛选行不变，按每行原文顺序取列。若所选字段在该行都缺失，保留一个空对象。 */
export function selectColumns(rows: readonly TableRow[], ids: ReadonlySet<number>): readonly { node: ObjectValue }[] {
  if (!ids.size) return [];
  return rows.map(({ node, ids: positions }) => {
    if (positions.every(id => ids.has(id))) return { node };
    return { node: { ...node, entries: node.entries.filter((_, i) => ids.has(positions[i])) } };
  });
}

import { compareDecimals, decimalOrder, type DecimalOrder } from './decimal.js';
import { valueKindOf, type ValueKind } from './path.js';
import { emptyCounts, scalarText, type TableColumn, type TableFilter, type TableRow } from './table.js';

export interface ColumnValue {
  kind: Exclude<ValueKind, 'array' | 'object'>;
  text: string;
  count: number;
}

export interface ColumnProfile {
  column: TableColumn;
  rows: number;
  counts: TableColumn['counts'];
  values: readonly ColumnValue[];
  /** 至少出现两次的取值种数。 */
  repeated: number;
  scalars: number;
  min?: string;
  max?: string;
}

/** 统计值与反查使用相同的类型和文本。保留有意义的空白以及数值的不同写法。 */
export function valueFilter(column: TableColumn, entry: ColumnValue): TableFilter {
  return { column: column.id, kind: entry.kind, exact: true, text: entry.text };
}

/**
 * 在当前筛选结果内只分析指定列。按值类型分桶，避免把数字 0、字符串 "0" 和 false 混为一谈。
 * 数值范围按十进制精确比较。频次相同时维持首次出现顺序。
 */
export function* profileColumn(rows: readonly TableRow[], column: TableColumn): Generator<number, ColumnProfile> {
  const counts = emptyCounts(rows.length);
  const values: ColumnValue[] = [];
  const bucket = new Map<ColumnValue['kind'], Map<string, ColumnValue>>();
  let repeated = 0, scalars = 0;
  let min: string | undefined, max: string | undefined;
  let lower: DecimalOrder | undefined, upper: DecimalOrder | undefined;
  for (let i = 0; i < rows.length; i++) {
    if (i && i % 512 === 0) yield i;
    const row = rows[i];
    const index = row.ids.indexOf(column.id);
    if (index < 0) continue;
    counts.missing--;
    const node = row.node.entries[index].val;
    const kind = valueKindOf(node);
    counts[kind]++;
    if (kind === 'object' || kind === 'array') continue;
    scalars++;
    const text = scalarText(node)!;
    if (kind === 'string' && text === '') counts.empty++;
    let group = bucket.get(kind);
    if (!group) bucket.set(kind, group = new Map());
    const previous = group.get(text);
    if (previous) {
      if (++previous.count === 2) repeated++;
      continue;
    }
    const entry = { kind, text, count: 1 };
    group.set(text, entry);
    values.push(entry);
    if (kind === 'number') {
      const order = decimalOrder(text);
      if (!lower || compareDecimals(order, lower) < 0) { min = text; lower = order; }
      if (!upper || compareDecimals(order, upper) > 0) { max = text; upper = order; }
    }
  }
  values.sort((a, b) => b.count - a.count);
  return { column, rows: rows.length, counts, values, repeated, scalars, min, max };
}

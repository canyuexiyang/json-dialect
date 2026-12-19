/** 批量类型调整只生成计划，不修改输入、原树或现有覆盖。 */
import type { JVal, ValueType } from './ir.js';
import type { ConvertResult, ValueSlot } from './index.js';
import { overriddenValue } from './overrides.js';
import { queryDocument } from './query.js';

export type FieldType = Exclude<ValueType, 'infer'>;
export type TypeFilter = {
  scope: 'key' | 'path' | 'overrides' | 'all';
  expression: string;
  inferred?: FieldType;
  target: ValueType;
};

export type TypePlan = {
  ok: true;
  /** 仅包含需要新增、替换或撤销覆盖的值，文档顺序。 */
  changes: ValueSlot[];
  invalid: ValueSlot[];
  unchanged: number;
  excluded: number;
  containers: number;
} | { ok: false; message: string };

/** 按原始字符串键精确匹配。数字键 1 与字符串键 "1" 不能在此混用。 */
function* byName(root: JVal, key: string): Generator<number, JVal[]> {
  const matches: JVal[] = [];
  let inspected = 0;
  function* visit(node: JVal): Generator<number> {
    if (++inspected % 4096 === 0) yield inspected;
    if (node.k === 'obj') {
      for (const entry of node.entries) {
        if (entry.key.k === 'str' && entry.key.value === key) matches.push(entry.val);
        if (entry.val.k === 'arr' || entry.val.k === 'obj') yield* visit(entry.val);
        else if (++inspected % 4096 === 0) yield inspected;
      }
    } else if (node.k === 'arr') {
      for (const item of node.items) {
        if (item.k === 'arr' || item.k === 'obj') yield* visit(item);
        else if (++inspected % 4096 === 0) yield inspected;
      }
    }
  }
  yield* visit(root);
  return matches;
}

export function* planTypes(
  source: Pick<ConvertResult, 'values' | 'ir' | 'outputLang' | 'valueIndexOmitted'>,
  overrides: ReadonlyMap<string, FieldType>,
  filter: TypeFilter,
): Generator<number, TypePlan> {
  const { values, ir, outputLang } = source;
  const { scope, expression, inferred, target } = filter;
  if (!ir || !values.length || source.valueIndexOmitted) return { ok: false, message: '当前文档没有可调整的值' };
  const changes: ValueSlot[] = [];
  const invalid: ValueSlot[] = [];
  let excluded = 0;
  let unchanged = 0;
  let containers = 0;
  let matches: Set<JVal> | undefined;
  if (scope === 'key' || scope === 'path') {
    let selected: readonly JVal[];
    if (scope === 'key') {
      selected = yield* byName(ir, expression);
    } else {
      try {
        selected = queryDocument(ir, expression).map(item => item.node);
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : '路径无效' };
      }
    }
    matches = new Set();
    for (let i = 0; i < selected.length; i++) {
      const node = selected[i];
      if (node.k === 'obj' || node.k === 'arr') containers++;
      else matches.add(node);
      if ((i + 1) % 4096 === 0) yield i + 1;
    }
  }
  for (let i = 0; i < values.length; i++) {
    if (i && i % 1024 === 0) yield i;
    const slot = values[i];
    if (matches && !matches.has(slot.node)) continue;
    const current = overrides.get(slot.path);
    if (scope === 'overrides' && !current) continue;
    if (inferred && slot.inferred !== inferred) { excluded++; continue; }
    if (target !== 'infer' && !overriddenValue(slot, target, outputLang)) invalid.push(slot);
    else if ((current ?? 'infer') === target) unchanged++;
    else changes.push(slot);
  }
  return { ok: true, invalid, changes, excluded, unchanged, containers };
}

import type { JVal, ValueType } from './ir.js';
import type { OutputLang } from './types.js';
import type { ValueSlot } from './parse/engine.js';
import type { TypeOverride } from './serialize/toPython.js';
import { normalizeNumber } from './escape.js';
import { ParseError, type Deadline } from './errors.js';

/** 失败时保留内部路径，便于重复键和筛选列表精确定位。 */
export class OverrideError extends ParseError {
  readonly path: string;

  constructor(slot: ValueSlot, type: ValueType) {
    const { span } = slot.node;
    const label = slot.path.length > 120 ? '…' + slot.path.slice(-120) : slot.path || '$';
    super('bad_value', span.line, span.col, label + ' 不能转换为' + (type === 'number' ? '数字' : '布尔值'), span);
    this.path = slot.path;
  }
}

/** 预览和实际应用走同一条链路。数字保留精度，不能转换的值由调用者明确提示。 */
export function overriddenValue(slot: ValueSlot, type: ValueType, outLang: OutputLang): JVal | undefined {
  const { node } = slot;
  const { span } = node;
  switch (type) {
    case 'infer': return node;
    case 'string': {
      // Map 前导零、Python 进制等保留原始拼写。布尔和空值使用目标语言文字。
      const python = outLang === 'python';
      let value = slot.raw;
      if (node.k === 'bool') value = python ? node.value ? 'True' : 'False' : node.value ? 'true' : 'false';
      else if (node.k === 'null') value = python ? 'None' : 'null';
      return { k: 'str', value, span };
    }
    case 'number':
      if (node.k === 'num') return node;
      if (node.k === 'bool') return { k: 'num', raw: node.value ? '1' : '0', span };
      try {
        return { k: 'num', raw: normalizeNumber(slot.raw.trim()), span };
      } catch { return; }
    case 'boolean': {
      if (node.k === 'bool') return node;
      if (node.k === 'num') return { k: 'bool', value: !/^-?0+(?:\.0+)?(?:e[+-]?\d+)?$/i.test(node.raw), span };
      const raw = slot.raw.trim().toLowerCase();
      if (raw === 'true' || raw === 'false') return { k: 'bool', value: raw === 'true', span };
      return;
    }
    case 'null': return { k: 'null', span };
  }
}

/** 覆盖绑定解析得到的节点，所有目标格式共用；原始 IR 与原始值保持不变。 */
export function applyOverrides(
  ir: JVal,
  values: ValueSlot[],
  overrides?: TypeOverride,
  deadline?: Deadline,
  outLang: OutputLang = 'json',
): JVal {
  if (!overrides?.size) return ir;
  const replacements = new Map<JVal, JVal>();
  for (const slot of values) {
    deadline?.check();
    const type = overrides.get(slot.path);
    if (!type) continue;
    const replacement = overriddenValue(slot, type, outLang);
    if (!replacement) throw new OverrideError(slot, type);
    if (replacement !== slot.node) replacements.set(slot.node, replacement);
  }
  if (!replacements.size) return ir;
  // 只复制通向实际改动值的容器；同级未变子树保持节点身份。
  function walk(node: JVal): JVal {
    deadline?.check();
    const replacement = replacements.get(node);
    if (replacement) return replacement;
    if (node.k === 'obj') {
      let entries: typeof node.entries | undefined;
      for (let i = 0; i < node.entries.length; i++) {
        const entry = node.entries[i];
        const val = walk(entry.val);
        if (val !== entry.val) (entries ??= node.entries.slice())[i] = { key: entry.key, val };
      }
      return entries ? { ...node, entries } : node;
    }
    if (node.k === 'arr') {
      let items: JVal[] | undefined;
      for (let i = 0; i < node.items.length; i++) {
        const item = walk(node.items[i]);
        if (item !== node.items[i]) (items ??= node.items.slice())[i] = item;
      }
      return items ? { ...node, items } : node;
    }
    return node;
  }
  return walk(ir);
}

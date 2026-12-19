import { keyToString, type JVal, type ObjEntry } from './ir.js';
import { encodeJsonString, encodePythonString } from './escape.js';
import type { OutputLang, SourceFormat } from './types.js';
import type { Mark } from './lexer.js';
import type { DuplicateInfo } from './fixLog.js';
import type { Deadline } from './errors.js';

/** 重复项和首次出现的键均引用原 IR，此处坐标不包括日志前缀。 */
export interface KeyIssue {
  kind: 'duplicate' | 'collision';
  first: ObjEntry;
  current: ObjEntry;
  name: string;
}

/** Python 数值键的相等规则也适用于布尔值与元组元素。 */
function pythonKeyIdentity(key: JVal, deadline?: Deadline): string {
  deadline?.check();
  switch (key.k) {
    case 'bool':
      return key.value ? 'n1' : 'n0';
    case 'num': {
      // 整数文本保持精度。浮点比较沿用 Python 的双精度求值语义。
      if (!/[.eE]/.test(key.raw)) return 'n' + (key.raw === '-0' ? '0' : key.raw);
      const value = Number(key.raw);
      return 'n' + (Number.isInteger(value) ? BigInt(value).toString() : String(value));
    }
    case 'arr':
      return '(' + key.items.map((item) => pythonKeyIdentity(item, deadline)).join(',') + ')';
    case 'str':
      return 's' + JSON.stringify(key.value);
    case 'null':
      return 'None';
    case 'obj':
      return keyToString(key, deadline);
  }
}

/**
 * 转换时生成摘要与修正记录。按需打开逐项检查时，沿用同一套源键相等、目标键冲突规则。
 * 两个通道均保持对象作用域和输入次序，避免将不同对象中的同名键报告为重复。
 */
export function collectKeyDiagnostics(
  ir: JVal,
  source: SourceFormat,
  target: OutputLang,
  options: { marks?: Mark[]; deadline?: Deadline; onIssue?(issue: KeyIssue): void } = {},
): DuplicateInfo | undefined {
  const { marks, deadline, onIssue } = options;
  const keys: string[] = [];
  let count = 0;
  function walk(node: JVal): void {
    deadline?.check();
    if (node.k === 'arr') for (const item of node.items) walk(item);
    if (node.k !== 'obj') return;
    const sourceKeys = new Map<string, { name: string; count: number; first: ObjEntry }>();
    const targetKeys = (source !== 'python' || target !== 'python') && node.entries.some(({ key }) => key.k !== 'str')
      ? new Map<string, { ids: Set<string>; first: ObjEntry }>()
      : undefined;
    for (const current of node.entries) {
      const { key, val } = current;
      const name = keyToString(key, deadline);
      const identity = source === 'python' && key.k !== 'str'
        ? pythonKeyIdentity(key, deadline)
        : key.k + ':' + name;
      const existing = sourceKeys.get(identity);
      if (existing) {
        existing.count++;
        onIssue?.({ kind: 'duplicate', first: existing.first, current, name });
      } else sourceKeys.set(identity, { name, count: 1, first: current });

      if (targetKeys) {
        const { line, col } = key.span;
        const encodeKey = target === 'python' ? encodePythonString : encodeJsonString;
        if (key.k !== 'str') {
          marks?.push({ type: 'nonstring_key', line, col, before: name, after: encodeKey(name, deadline) });
        }
        const originals = targetKeys.get(name);
        if (originals && !originals.ids.has(identity)) {
          onIssue?.({ kind: 'collision', first: originals.first, current, name });
          marks?.push({ type: 'key_collision', line, col, before: name, after: encodeKey(name, deadline) });
          originals.ids.add(identity);
        } else if (!originals) {
          targetKeys.set(name, { ids: new Set([identity]), first: current });
        }
      }
      walk(val);
    }
    for (const value of sourceKeys.values()) {
      if (value.count > 1) {
        keys.push(value.name);
        count += value.count - 1;
      }
    }
  }
  walk(ir);
  return count === 0 ? undefined : { count, keys, ...(source === 'python' && target !== 'python' ? { source } : {}) };
}

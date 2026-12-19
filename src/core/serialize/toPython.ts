import { ParseError, type Deadline } from '../errors.js';
import { pythonNumber } from '../pythonInteger.js';
import { OutputBuilder } from '../limits.js';

/**
 * IR → Python 字面量序列化（FR-A8–A10、§7.2 引号选择算法）
 *
 * 输出必须可被 ast.literal_eval 求值（FR-A10）—— 这是交叉验证的硬标准。
 */

import type { JVal } from '../ir.js';
import { keyToString } from '../ir.js';
import { encodePythonString } from '../escape.js';

export interface SerializeOptions {
  compact?: boolean;
  deadline?: Deadline;
  preserveTypes?: boolean;
  onLongInteger?(node: Extract<JVal, { k: 'num' }>, written: string): void;
  indent?: number;
}

/** 应用手动类型覆盖（FR-C7/C8）：按路径替换值的类型 */
export type TypeOverride = Map<string, 'string' | 'number' | 'boolean' | 'null'>;

export function toPython(
  ir: JVal,
  opts: SerializeOptions = {},
): string {
  const compact = opts.compact ?? false;
  const step = opts.indent ?? 2;
  const out = new OutputBuilder();
  const indents: string[] = [''];
  const indent = (depth: number) => indents[depth] ??= ' '.repeat(depth * step);

  function walk(node: JVal, depth: number): void {
    const n = node;
    opts.deadline?.check();
    if ((n.k === 'obj' || n.k === 'arr') && depth >= 200) {
      throw new ParseError('unsupported_value', n.span.line, n.span.col, 'Python 字面量的容器嵌套不能超过 200 层', n.span);
    }
    switch (n.k) {
      case 'obj': {
        if (n.entries.length === 0) {
          out.push('{}');
          return;
        }
        out.push('{');
        if (!compact) out.push('\n');
        n.entries.forEach((e, i) => {
          if (i > 0) {
            out.push(compact ? ', ' : ',');
            if (!compact) out.push('\n');
          }
          if (!compact) out.push(indent(depth + 1));
          if (opts.preserveTypes) walk(e.key, depth + 1);
          else out.push(encodePythonString(keyToString(e.key, opts.deadline), opts.deadline));
          out.push(': ');
          walk(e.val, depth + 1);
        });
        if (!compact) {
          out.push('\n');
          out.push(indent(depth));
        }
        out.push('}');
        return;
      }
      case 'arr': {
        const tuple = opts.preserveTypes && n.tuple;
        if (n.items.length === 0) {
          out.push(tuple ? '()' : '[]');
          return;
        }
        out.push(tuple ? '(' : '[');
        if (!compact) out.push('\n');
        n.items.forEach((it, i) => {
          if (i > 0) {
            out.push(compact ? ', ' : ',');
            if (!compact) out.push('\n');
          }
          if (!compact) out.push(indent(depth + 1));
          walk(it, depth + 1);
        });
        if (tuple && n.items.length === 1) out.push(',');
        if (!compact) {
          out.push('\n');
          out.push(indent(depth));
        }
        out.push(tuple ? ')' : ']');
        return;
      }
      case 'str':
        out.push(encodePythonString(n.value, opts.deadline));
        return;
      case 'num': {
        const written = pythonNumber(n.raw, n.span, opts.deadline);
        if (written !== n.raw) opts.onLongInteger?.(n, written);
        out.push(written);
        return;
      }
      case 'bool':
        out.push(n.value ? 'True' : 'False');
        return;
      case 'null':
        out.push('None');
        return;
    }
  }

  walk(ir, 0);
  return out.finish();
}

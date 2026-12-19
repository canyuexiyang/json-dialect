import type { Deadline } from '../errors.js';
import { OutputBuilder } from '../limits.js';

/**
 * IR → 标准 JSON 序列化（FR-E1 2空格缩进 / FR-E3 压缩 / FR-A11 / FR-A7）
 *
 * 压缩只去除结构空白，绝不触碰字符串内部（FR-A14）。
 */

import type { JVal } from '../ir.js';
import { keyToString } from '../ir.js';
import { encodeJsonString } from '../escape.js';

export interface SerializeOptions {
  /** true = 压缩成一行；false = 2 空格缩进 */
  compact?: boolean;
  /**
   * v1.11 / FR-Z3：真正的最小字节输出（去逗号/冒号后空格）。
   * 独立于「压缩」——压缩保持历史行为不变，最小化须显式开启。
   */
  minify?: boolean;
  deadline?: Deadline;
  indent?: number;
  /** 可选的更小输出上限，例如要求能完整展示的预览。 */
  maxUnits?: number;
}

export function toJson(ir: JVal, opts: SerializeOptions = {}): string {
  const compact = opts.compact ?? false;
  const step = opts.indent ?? 2;
  // 最小化隐含单行，且去除结构分隔符后的空格
  const minify = opts.minify === true;
  const inline = compact || minify;
  const sep = minify ? ',' : (compact ? ', ' : ',');
  const colon = minify ? ':' : ': ';
  const out = new OutputBuilder(opts.maxUnits);
  const indents: string[] = [''];
  const indent = (depth: number) => indents[depth] ??= ' '.repeat(depth * step);

  function walk(node: JVal, depth: number): void {
    opts.deadline?.check();
    switch (node.k) {
      case 'obj': {
        if (node.entries.length === 0) {
          out.push('{}');
          return;
        }
        out.push('{');
        if (!inline) out.push('\n');
        node.entries.forEach((e, i) => {
          if (i > 0) {
            out.push(sep);
            if (!inline) out.push('\n');
          }
          if (!inline) out.push(indent(depth + 1));
          out.push(encodeJsonString(keyToString(e.key, opts.deadline), opts.deadline));
          out.push(colon);
          walk(e.val, depth + 1);
        });
        if (!inline) {
          out.push('\n');
          out.push(indent(depth));
        }
        out.push('}');
        return;
      }
      case 'arr': {
        if (node.items.length === 0) {
          out.push('[]');
          return;
        }
        out.push('[');
        if (!inline) out.push('\n');
        node.items.forEach((it, i) => {
          if (i > 0) {
            out.push(sep);
            if (!inline) out.push('\n');
          }
          if (!inline) out.push(indent(depth + 1));
          walk(it, depth + 1);
        });
        if (!inline) {
          out.push('\n');
          out.push(indent(depth));
        }
        out.push(']');
        return;
      }
      case 'str':
        out.push(encodeJsonString(node.value, opts.deadline));
        return;
      case 'num':
        out.push(node.raw); // FR-A11 原始 token 透传
        return;
      case 'bool':
        out.push(node.value ? 'true' : 'false');
        return;
      case 'null':
        out.push('null');
        return;
    }
  }

  walk(ir, 0);
  return out.finish();
}

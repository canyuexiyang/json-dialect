import type { JVal } from './ir.js';
import { toJson } from './serialize/toJson.js';
import { Deadline, TimeoutError } from './errors.js';
import { MAX_BATCH_LINES, MAX_DOCUMENT_DEPTH, MAX_DOCUMENT_TOKENS, OutputBuilder, ProcessingLimitError } from './limits.js';

export type RecordFormat = 'json' | 'ndjson';
export interface JsonShape {
  duplicateKeys: number;
  nonStringKeys: number;
  tuples: number;
  maxDepth: number;
  tokens: number;
}

export function emptyShape(): JsonShape {
  return { duplicateKeys: 0, nonStringKeys: 0, tuples: 0, maxDepth: 0, tokens: 0 };
}

/** 统计将要导出的子树。仅检查实际选中的内容，不受同一文档中其他分支影响。 */
export function inspectJson(node: JVal, shape: JsonShape, depth = 0, deadline?: Deadline): void {
  deadline?.check();
  shape.maxDepth = Math.max(shape.maxDepth, depth);
  if (node.k === 'obj') {
    const keys = new Set<string>();
    // 容器两端、每项的键和冒号、项间逗号。值在递归时计入。
    const n = node.entries.length;
    shape.tokens += 2 + 2 * n + Math.max(0, n - 1);
    for (const { key, val } of node.entries) {
      if (key.k !== 'str') shape.nonStringKeys++;
      else if (keys.has(key.value)) shape.duplicateKeys++;
      else keys.add(key.value);
      inspectJson(val, shape, depth + 1, deadline);
    }
  } else if (node.k === 'arr') {
    if (node.tuple) shape.tuples++;
    shape.tokens += 2 + Math.max(0, node.items.length - 1);
    for (const item of node.items) inspectJson(item, shape, depth + 1, deadline);
  } else {
    shape.tokens++;
  }
}

export type RecordExport =
  | { ok: false; message: string }
  | { ok: true; text: string; count: number; shape: JsonShape; replaceBlocked?: string };

/** 结果中的数字和键顺序取自 IR。不经 JS 对象或 Number，避免吞掉重复字段和长整数。 */
export function* serializeRecords(
  records: readonly { node: JVal }[],
  format: RecordFormat,
): Generator<number, RecordExport> {
  const count = records.length;
  if (!count) return { ok: false, message: '没有可提取的匹配项' };
  const array = format === 'json';
  const output = new OutputBuilder();
  const shape = emptyShape();
  const deadline = new Deadline(Date.now() + 3000);
  if (array) {
    output.push('[\n');
    // 两个方括号、项间逗号和每个元素前的一段缩进（词法器将其视为 ws）。
    shape.tokens = 2 + (count - 1) + count;
  }
  try {
    for (let i = 0; i < count; i++) {
      const { node } = records[i];
      inspectJson(node, shape, array ? 1 : 0, deadline);
      if (shape.nonStringKeys) return {
        ok: false,
        message: '第 ' + (i + 1) + ' 个匹配项含非字符串键。请先转换到 JSON，检查键名冲突后从输出区提取。',
      };
      if (array) output.push('  ');
      output.push(toJson(node, { minify: true, deadline }));
      output.push(array && i < count - 1 ? ',\n' : '\n');
      // UI 可让出主线程或中途停止。进度只给数量，不暴露半成品。
      if ((i + 1) % 256 === 0 && i + 1 < count) yield i + 1;
    }
    if (array) output.push(']\n');
    deadline.check(true);
    const result: RecordExport = { ok: true, text: output.finish(), count, shape };
    if (array && (shape.maxDepth > MAX_DOCUMENT_DEPTH || shape.tokens > MAX_DOCUMENT_TOKENS)) {
      result.replaceBlocked = '生成的数组超出单份文档的解析范围。可复制或下载完整结果。';
    } else if (!array && count > MAX_BATCH_LINES) {
      result.replaceBlocked = '超过单批 100,000 行的处理上限。可复制或下载完整结果。';
    }
    return result;
  } catch (error) {
    if (error instanceof TimeoutError) return { ok: false, message: '提取超时，请缩小查询范围后重试' };
    if (error instanceof ProcessingLimitError) return { ok: false, message: '提取结果过大，请缩小查询范围后重试' };
    throw error;
  }
}

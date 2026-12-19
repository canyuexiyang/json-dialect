/**
 * 只有本地 Worker 与页面交换树时才使用此格式。直接 postMessage 大型对象图会在
 * 主线程同步重建每个节点、Span、键值对和 ValueSlot，取消后也可能卡住下一次编辑。
 * 按先序传递固定宽度的元数据，并把原始数字与字符串单独保存。不经过 UTF-8 转码。
 */
import type { ConvertResult, JVal, ValueSlot } from '../core/index.js';
import { inferredType } from '../core/parse/valueIndex.js';
import { processText, type TextRequest, type TextResult } from '../core/process.js';
import { renderDocument, type RenderOptions, type Rendered } from '../core/render.js';

const enum Tag { Object, Array, Tuple, String, Number, True, False, Null }
const WIDTH = 6; // 节点类型、起止偏移、行、列、子项数
const HAS_SLOT = 1 << 8;

export interface PackedConversion {
  kind: 'packed';
  result: Omit<ConvertResult, 'ir' | 'values'>;
  records: Uint32Array;
  text: string[];
}

export type WorkerRequest = Exclude<TextRequest, { kind: 'render' }>
  | { kind: 'render'; document: PackedConversion; options: RenderOptions };
export type WorkerResponse = TextResult | PackedConversion | { kind: 'failed' } | { kind: 'rendered'; result: Rendered };

/** 复用结构时只给线程发送 IR、类型和输出参数，不传输入原文、日志前缀和上次输出。 */
export function prepareWorker(request: TextRequest): WorkerRequest {
  if (request.kind !== 'render') return request;
  const { source, outputLang, values, ir, valueIndexOmitted, stats, locked } = request.document;
  // 调整少量字段时不必在主线程展开所有共享的父路径。保留节点顺序以匹配先序传输。
  const overrides = request.options.overrides;
  const selected = overrides?.size ? values.filter(slot => overrides.has(slot.path)) : [];
  const document = packConversion({
    source, outputLang, values: selected, ir, valueIndexOmitted, stats, locked, output: '', fixes: [], status: 'ok',
  });
  return { kind: 'render', document, options: request.options };
}

export function processWorker(request: WorkerRequest): WorkerResponse {
  if (request.kind === 'render') {
    const source = unpackConversion(request.document);
    return { kind: 'rendered', result: renderDocument(source, request.options) };
  }
  const response = processText(request);
  if (response.kind === 'convert' && response.result.ir) return packConversion(response.result);
  return response;
}

function nodeCount(node: JVal): number {
  let size = 1;
  if (node.k === 'obj') {
    for (const { key, val } of node.entries) size += nodeCount(key) + nodeCount(val);
  } else if (node.k === 'arr') {
    for (const item of node.items) size += nodeCount(item);
  }
  return size;
}

export function packConversion(response: ConvertResult): PackedConversion {
  const { ir, values, ...result } = response;
  if (!ir) throw new Error('缺少文档结构');
  const records = new Uint32Array(nodeCount(ir) * WIDTH);
  const text: string[] = [];
  let pos = 0;
  let next = 0;
  function write(node: JVal): void {
    const at = pos;
    pos += WIDTH;
    records[at + 1] = node.span.start;
    records[at + 2] = node.span.end;
    records[at + 3] = node.span.line;
    records[at + 4] = node.span.col;
    switch (node.k) {
      case 'obj':
        records[at] = Tag.Object;
        records[at + 5] = node.entries.length;
        for (const { key, val } of node.entries) { write(key); write(val); }
        return;
      case 'arr':
        records[at] = node.tuple ? Tag.Tuple : Tag.Array;
        records[at + 5] = node.items.length;
        for (const item of node.items) write(item);
        return;
      case 'str': records[at] = Tag.String; text.push(node.value); break;
      case 'num': records[at] = Tag.Number; text.push(node.raw); break;
      case 'bool': records[at] = node.value ? Tag.True : Tag.False; break;
      case 'null': records[at] = Tag.Null; break;
    }
    // 只给实际的值保留路径。键（包括 Python 元组内的值）不占用类型调整槽位。
    const slot = values[next];
    if (slot?.node === node) {
      records[at] |= HAS_SLOT;
      text.push(slot.path, slot.raw);
      next++;
    }
  }
  write(ir);
  if (next !== values.length) throw new Error('值索引与文档不一致');
  return { kind: 'packed', records, text, result };
}

export function unpackConversion({ records, text, result }: PackedConversion): ConvertResult {
  if (!records.length || records.length % WIDTH !== 0) throw new Error('文档结构不完整');
  const values: ValueSlot[] = [];
  let pos = 0;
  let stringAt = 0;
  function read(): JVal {
    const at = pos;
    if (at >= records.length) throw new Error('文档结构不完整');
    pos += WIDTH;
    const tag = records[at] & ~HAS_SLOT;
    const span = { start: records[at + 1], end: records[at + 2], line: records[at + 3], col: records[at + 4] };
    const count = records[at + 5];
    let node: JVal;
    switch (tag) {
      case Tag.Object: {
        const entries = [];
        for (let i = 0; i < count; i++) entries.push({ key: read(), val: read() });
        return { k: 'obj', entries, span };
      }
      case Tag.Tuple:
      case Tag.Array: {
        const items = [];
        for (let i = 0; i < count; i++) items.push(read());
        return tag === Tag.Tuple ? { k: 'arr', items, span, tuple: true } : { k: 'arr', items, span };
      }
      case Tag.String: node = { k: 'str', value: text[stringAt++], span }; break;
      case Tag.Number: node = { k: 'num', raw: text[stringAt++], span }; break;
      case Tag.True:
      case Tag.False: node = { k: 'bool', value: tag === Tag.True, span }; break;
      case Tag.Null: node = { k: 'null', span }; break;
      default: throw new Error('未知的节点类型');
    }
    if (records[at] & HAS_SLOT) {
      const inferred = inferredType(node);
      values.push({ node, inferred, path: text[stringAt++], raw: text[stringAt++] });
    }
    return node;
  }
  const ir = read();
  if (pos !== records.length || stringAt !== text.length) throw new Error('文档结构不完整');
  return { ...result, ir, values };
}

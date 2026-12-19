import { computeStats, type JVal } from '../core/index.js';
import { pathIrFor, type PathNode } from '../core/path.js';
import { stringOrigin, unwrapString } from '../core/stringSource.js';
import type { StructureSource } from './explorer.js';
import { previewPath } from './nodeText.js';
import { readJsonDocument, type LoadResult } from './jsonDocument.js';

export const MAX_STRING_LAYERS = 6;

/** 用户显式查看一层。只接受完整的严格 JSON，不推断来源、不修正、不替换原字段。 */
export function readEmbeddedJson(text: string, done: (result: LoadResult) => void): (() => void) | undefined {
  if (text.length > 1_000_000 && computeStats(text).chars > 1_000_000) {
    done({ ok: false, message: '字符串超过 100 万字符，请先复制值，在格式化工作区手动处理。' });
    return;
  }
  return readJsonDocument(text, done);
}

/** 每层位置相对自己的 JSON 正文。精确映射不可用时仅选中包含它的外层字段。 */
export function embeddedSource(
  parent: StructureSource, selected: PathNode, text: string, ir: JVal, level: number,
): StructureSource {
  const location = previewPath(selected);
  const origin = parent.revealRange && stringOrigin(parent.nodeText(selected.node), text);
  const from = selected.node.span.start;
  const revealRange = origin ? (start: number, end: number) =>
    parent.revealRange!(from + origin.at(start), from + origin.at(end)) : undefined;
  return {
    label: '字符串第 ' + level + ' 层 · ' + location, notice: '仅处理当前字符串内的 JSON。路径从本层的 $ 开始。',
    ir, previous: parent.previous, selection: '', current: parent.current, replace: parent.replace,
    nodeText: (node, limit = Infinity) => text.slice(node.span.start, Math.min(node.span.end, node.span.start + limit)),
    revealRange,
    outerOnly: !revealRange,
    reveal: node => revealRange ? revealRange(node.node.span.start, node.node.span.end) : parent.reveal(selected),
    recordLabel: parent.recordLabel && (() => parent.recordLabel!(selected)),
    focusOrigin: () => parent.focusOrigin(selected),
  };
}

/** Java 原始窗格保留独立的路径提示。只对可精确回溯的双引号外壳提供解码视图。 */
export function decodedSource(
  raw: string, original: JVal | undefined,
  base: Pick<StructureSource, 'label' | 'notice' | 'current' | 'replace' | 'focusOrigin' | 'selection' | 'previous'>,
  select: (from: number, to: number) => boolean,
): StructureSource | null {
  if (raw.length > 1_000_000 && computeStats(raw).chars > 1_000_000) return null;
  const decoded = unwrapString(raw);
  if (!decoded) return null;
  const { value, origin } = decoded;
  const ir = original ?? pathIrFor(value, 'json');
  if (!ir) return null;
  const revealRange = (from: number, to: number) => select(origin.at(from), origin.at(to));
  return {
    ...base, ir, label: base.label + '（解码）',
    notice: ['以 Java 外壳解码后的内容为准。', base.notice].filter(Boolean).join(' '),
    nodeText: (node, limit = Infinity) => value.slice(node.span.start, Math.min(node.span.end, node.span.start + limit)),
    revealRange,
    reveal: ({ node }) => revealRange(node.span.start, node.span.end),
  };
}

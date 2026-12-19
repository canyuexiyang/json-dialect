import { formatPath, pathNodeChildCount, pathNodeSegments, valueKindOf, valueTextOf, type PathNode, type ValueKind } from '../core/path.js';

export const TYPE_LABEL: Record<ValueKind, string> = {
  object: '对象', array: '数组', string: '字符串', number: '数字', boolean: '布尔值', null: '空值',
};

/** 超长字段仅裁剪显示。用户复制或查询时始终读取完整节点。 */
export function previewText(text: string, limit = 280): string {
  if (text.length <= limit) return text;
  let head = Math.floor(limit / 2);
  let tail = text.length - head;
  if (text.charCodeAt(head - 1) >= 0xd800 && text.charCodeAt(head - 1) <= 0xdbff) head--;
  if (text.charCodeAt(tail) >= 0xdc00 && text.charCodeAt(tail) <= 0xdfff) tail++;
  return text.slice(0, head) + '…' + text.slice(tail);
}

export function previewPath(node: PathNode): string {
  const segments = pathNodeSegments(node).map(segment =>
    segment.kind === 'key' ? { ...segment, key: previewText(segment.key) } : segment);
  return previewText(formatPath(segments), 600);
}

export function nodeLabel(node: PathNode): string {
  const segment = node.segment;
  if (!segment) return '$';
  if (segment.kind === 'index') return `[${segment.index}]`;
  return segment.key ? previewText(segment.key) : "''";
}

export function nodePreview(node: PathNode): string {
  if (node.node.k === 'obj' || node.node.k === 'arr') {
    return `${TYPE_LABEL[valueKindOf(node.node)]} (${pathNodeChildCount(node)})`;
  }
  if (node.node.k === 'str') {
    const value = node.node.value;
    return JSON.stringify(previewText(value, 80));
  }
  return previewText(valueTextOf(node.node), 100);
}

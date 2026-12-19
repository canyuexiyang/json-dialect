/**
 * JSON 路径定位（v1.4，FR-P1~P10 / AC-89~AC-104）
 *
 * 纯函数模块：IR（或「文本 + 格式」）+ 光标偏移 → JSONPath。
 *
 * 不可违背的三条：
 *  1. **不读 DOM** —— 路径由 IR 的 Span 计算（FR-P5 / AC-103）。
 *     节点复制和定位使用 IR 的身份与坐标。
 *  2. **偏移坐标系是「源文本」** —— Span.start/end 直接来自 lexer 的
 *     Token.start/end。Java 转义串是「先解码再解析」，Span 落在解码空间，
 *     与源码对不上，因此 java 一律不支持（FR-P8）。**不做近似**：
 *     错路径会让用户照着改错代码，比没有路径危险得多。
 *  3. **落在分隔符/空白上返回 null，由调用方保持上一次** —— 不是偷懒。
 *     横拖经过逗号时若每次清空，路径条会连闪三下（FR-P4）。
 */

import type { JVal, Span } from './ir.js';
import { keyToString } from './ir.js';
import { lex } from './lexer.js';
import { parseJson } from './parse/json.js';
import { parsePython } from './parse/python.js';
import { toJson } from './serialize/toJson.js';

/** 路径段：对象成员 / 数组下标 */
export type PathSegment =
  | { kind: 'key'; key: string; occurrence?: number }
  | { kind: 'index'; index: number };

/** 命中的是键、值，还是容器自身（点中 `{` `}` `[` `]` 时） */
export type PathTarget = 'key' | 'value' | 'container';

export type ValueKind = 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object';

export interface PathHit {
  segments: PathSegment[];
  /** 已格式化的 JSONPath，如 `$.data.list[3].userName` */
  path: string;
  target: PathTarget;
  /** 成员值/容器本身的类型，供路径条右侧徽标使用 */
  valueKind: ValueKind;
  span: Span;
}

/** 括号：命中这些返回容器自身路径 */
const BRACKET = new Set(['{', '}', '[', ']', '(', ')']);

/** 合法标识符键才用点号；其余（含中文、点号、空格、数字开头、空串）一律方括号 */
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * 路径段 → JSONPath 串。
 *
 * 为什么中文键也走方括号：`$.用户名` 在多数实现里能跑，但在 Java DSL、
 * 部分 CLI 里会出错。方括号是**所有实现都认**的交集写法 ——
 * 复制的目标是「贴到哪里都能用」，不是「看起来最短」。
 */
export function formatPath(segments: readonly PathSegment[]): string {
  let out = '$';
  for (const seg of segments) {
    if (seg.kind === 'index') {
      out += '[' + String(seg.index) + ']';
    } else if (IDENT.test(seg.key)) {
      out += '.' + seg.key;
    } else {
      out += "['" + escapeKey(seg.key) + "']";
    }
  }
  return out;
}

function escapeKey(key: string): string {
  return JSON.stringify(key).slice(1, -1)
    .replace(/\\"/g, '"')
    .replace(/'/g, "\\'")
    .replace(/[\u007f-\u009f\u2028\u2029]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function valueKindOf(node: JVal): ValueKind {
  switch (node.k) {
    case 'obj':
      return 'object';
    case 'arr':
      return 'array';
    case 'str':
      return 'string';
    case 'num':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'null':
      return 'null';
  }
}

type ObjectNode = Extract<JVal, { k: 'obj' }>;
type KeySegment = Extract<PathSegment, { kind: 'key' }>;

const objectSegments = new WeakMap<ObjectNode, KeySegment[]>();

function keySegments(node: ObjectNode): KeySegment[] {
  const cached = objectSegments.get(node);
  if (cached) return cached;
  const counts = new Map<string, number>();
  const segments = node.entries.map(({ key: entryKey }): KeySegment => {
    const key = keyToString(entryKey);
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return occurrence ? { kind: 'key', key, occurrence } : { kind: 'key', key };
  });
  objectSegments.set(node, segments);
  return segments;
}

export function samePathSegment(a: PathSegment, b: PathSegment): boolean {
  if (a.kind === 'index') return b.kind === 'index' && a.index === b.index;
  return b.kind === 'key' && a.key === b.key && (a.occurrence ?? 0) === (b.occurrence ?? 0);
}

function hit(
  segments: PathSegment[],
  target: PathTarget,
  node: JVal,
  span: Span = node.span,
): PathHit {
  return { segments, path: formatPath(segments), target, valueKind: valueKindOf(node), span };
}

/**
 * 在 IR 中定位光标所在的**最深的键或值**（不返回容器）。
 *
 * 复杂度：每层只扫描兄弟节点直到命中包含者，正常路径是 O(深度 × 兄弟数)，
 * 远小于全量遍历；500k 文档远低于一帧预算（AC-102）。
 */
function descend(node: JVal, segments: PathSegment[], off: number): PathHit | null {
  if (off < node.span.start || off >= node.span.end) return null;

  if (node.k === 'obj') {
    for (const [i, entry] of node.entries.entries()) {
      if (off < entry.key.span.start) return null;
      // 键命中：与该成员的值**同一条路径**，只把 target 标成 key（FR-P 决策 D-4）
      if (off < entry.key.span.end) {
        return hit([...segments, keySegments(node)[i]], 'key', entry.val, entry.key.span);
      }
      if (off >= entry.val.span.start && off < entry.val.span.end) {
        return descend(entry.val, [...segments, keySegments(node)[i]], off);
      }
    }
    return null;
  }

  if (node.k === 'arr') {
    for (let i = 0; i < node.items.length; i++) {
      const item = node.items[i];
      if (off < item.span.start) return null;
      if (off < item.span.end) return descend(item, [...segments, { kind: 'index', index: i }], off);
    }
    return null;
  }

  return hit(segments, 'value', node, node.span);
}

/**
 * 找光标所在的**最内层容器**，仅当其开/闭括号正好在光标下。
 * 字符串里的括号（`{"a":"{"}`）不会走到这里 —— descend 已优先命中字符串。
 */
function bracketAt(node: JVal, segments: PathSegment[], off: number): PathHit | null {
  if (node.k !== 'obj' && node.k !== 'arr') return null;

  if (off === node.span.start || off === node.span.end - 1) {
    return hit(segments, 'container', node, node.span);
  }

  if (node.k === 'obj') {
    for (const [i, entry] of node.entries.entries()) {
      const span = entry.val.span;
      if (off < span.start) return null;
      if (off < span.end) {
        return bracketAt(entry.val, [...segments, keySegments(node)[i]], off);
      }
    }
    return null;
  }

  for (let i = 0; i < node.items.length; i++) {
    const span = node.items[i].span;
    if (off < span.start) return null;
    if (off < span.end) {
      return bracketAt(node.items[i], [...segments, { kind: 'index', index: i }], off);
    }
  }
  return null;
}

/**
 * 定位：返回 null 表示「本次不该更新」，调用方应保持上一次显示。
 *
 * @param ir     源文本解析出的 IR（报错态无 IR 时传 undefined）
 * @param text   与 IR 同一坐标系的源文本（用于判断光标下是什么字符）
 * @param offset 光标偏移（CM6 的 `state.selection.main.head`，UTF-16 下标）
 */
export function locate(ir: JVal | null | undefined, text: string, offset: number): PathHit | null {
  if (!ir) return null;
  if (offset < 0 || offset >= text.length) return null;

  const ch = text[offset];

  // 先进 IR：字符串/键内可能包含 `{` `,` 等字符，它们属于元素而非结构
  const leaf = descend(ir, [], offset);
  if (leaf) return leaf;

  if (BRACKET.has(ch)) return bracketAt(ir, [], offset);
  return null;
}

/**
 * v1.10 / Y-1：路径段的父子与同级导航（纯函数，不读 DOM）。
 *
 * 语义：
 *  - 父节点 = 去掉最后一段；根节点无父（返回 null）。
 *  - 同级 = 同一父容器下、与最后一段同类型的相邻成员。对象的同级是相邻键，
 *    数组的同级是相邻下标；不同类型（对象成员 vs 数组元素）不互跳。
 *  - 用户点 key 与点 value 同路径（FR-P 决策 D-4），因此导航只看 segments。
 */
export function parentPath(segments: PathSegment[]): PathSegment[] | null {
  return segments.length === 0 ? null : segments.slice(0, -1);
}

export function siblingPath(segments: PathSegment[], dir: -1 | 1, ir: JVal): PathSegment[] | null {
  if (segments.length === 0) return null;
  const parent = resolveSegments(ir, segments.slice(0, -1));
  if (!parent) return null;
  const last = segments[segments.length - 1];
  if (parent.k === 'obj' && last.kind === 'key') {
    const siblings = keySegments(parent);
    const i = siblings.findIndex((seg) => samePathSegment(seg, last));
    if (i < 0) return null;
    const next = siblings[i + dir];
    if (!next) return null;
    return [...segments.slice(0, -1), next];
  }
  if (parent.k === 'arr' && last.kind === 'index') {
    const next = segments.slice(0, -1).concat({ kind: 'index', index: last.index + dir });
    return resolveSegments(ir, next) ? next : null;
  }
  return null;
}

/** 从 IR 根节点按路径段解析出节点；任何越界 / 键不存在均返回 null */
export function resolveSegments(ir: JVal, segments: readonly PathSegment[]): JVal | null {
  let node: JVal = ir;
  for (const seg of segments) {
    if (seg.kind === 'key') {
      if (node.k !== 'obj') return null;
      const i = keySegments(node).findIndex((candidate) => samePathSegment(candidate, seg));
      if (i < 0) return null;
      node = node.entries[i].val;
    } else {
      if (node.k !== 'arr' || seg.index < 0 || seg.index >= node.items.length) return null;
      node = node.items[seg.index];
    }
  }
  return node;
}

/** 将导航目标转成与光标命中一致的显示数据。 */
export function pathHitFor(ir: JVal, segments: PathSegment[]): PathHit | null {
  const node = resolveSegments(ir, segments);
  if (!node) return null;
  return hit(segments, node.k === 'obj' || node.k === 'arr' ? 'container' : 'value', node);
}

export function pathNodeHit(node: PathNode): PathHit {
  const target = node.node.k === 'obj' || node.node.k === 'arr' ? 'container' : 'value';
  return hit(pathNodeSegments(node), target, node.node);
}

interface SourceCoordinates {
  toEditor(sourceOffset: number): number;
  toSource(editorOffset: number): number;
}

/** 编辑器将 CRLF 视作单个换行。索引被折叠的字符，保留原文坐标和复制内容。 */
export function sourceCoordinates(text: string): SourceCoordinates {
  const breaks: number[] = [];
  for (let at = text.indexOf('\r\n'); at >= 0; at = text.indexOf('\r\n', at + 2)) breaks.push(at);
  const before = (offset: number, editor: boolean): number => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const position = editor ? breaks[middle] - middle : breaks[middle];
      if (position < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return {
    toEditor: (offset) => offset - before(offset, false),
    toSource: (offset) => offset + before(offset, true),
  };
}

/**
 * 节点的 IR 值文本（供「复制值」取程序产物；不读编辑器 DOM）。
 * 数字一律用 raw，全程不 Number()（FR-A11 精度承诺）。容器用稳定的
 * JSON 片段拼装，字符串走 JSON.stringify 以保留正确转义。
 */
export function valueTextOf(node: JVal): string {
  switch (node.k) {
    case 'str': return node.value;
    case 'num': return node.raw;
    case 'bool': return node.value ? 'true' : 'false';
    case 'null': return 'null';
    case 'arr':
    case 'obj': return toJson(node, { compact: true });
  }
}

/** 通过父级引用保留节点身份，展开/查询时才构造路径字符串。 */
export interface PathNode {
  node: JVal;
  parent: PathNode | null;
  segment: PathSegment | null;
  index: number;
  depth: number;
}

const roots = new WeakMap<JVal, PathNode>();
const pathChildren = new WeakMap<PathNode, PathNode[]>();
const keyIndexes = new WeakMap<JVal, Map<string, PathNode[]>>();
const NO_CHILDREN: readonly PathNode[] = [];

export function rootPathNode(ir: JVal): PathNode {
  let root = roots.get(ir);
  if (!root) {
    root = { node: ir, parent: null, segment: null, index: 0, depth: 0 };
    roots.set(ir, root);
  }
  return root;
}

export function pathNodeChildCount({ node }: PathNode): number {
  if (node.k === 'obj') return node.entries.length;
  if (node.k === 'arr') return node.items.length;
  return 0;
}

export function pathNodeChildren(parent: PathNode): readonly PathNode[] {
  const { node } = parent;
  if (node.k !== 'obj' && node.k !== 'arr') return NO_CHILDREN;
  let children = pathChildren.get(parent);
  if (!children) {
    const depth = parent.depth + 1;
    if (node.k === 'obj') {
      const segments = keySegments(node);
      children = node.entries.map(({ val }, index) => ({ node: val, parent, segment: segments[index], index, depth }));
    } else {
      children = node.items.map((item, index) => ({ node: item, parent, segment: { kind: 'index', index }, index, depth }));
    }
    pathChildren.set(parent, children);
  }
  return children;
}

export function pathNodeSegments(node: PathNode): PathSegment[] {
  const segments: PathSegment[] = [];
  for (let current: PathNode | null = node; current; current = current.parent) {
    if (current.segment) segments.push(current.segment);
  }
  return segments.reverse();
}

export function pathNodeAt(ir: JVal, segments: readonly PathSegment[]): PathNode | null {
  let node = rootPathNode(ir);
  for (const segment of segments) {
    const children = pathNodeChildren(node);
    const next = segment.kind === 'index'
      ? (node.node.k === 'arr' ? children[segment.index] : undefined)
      : children.find((child) => samePathSegment(child.segment!, segment));
    if (!next) return null;
    node = next;
  }
  return node;
}

/** 文档顺序（深度优先）的同名字段。每个文档只索引一次。 */
export function pathsWithKey(ir: JVal, key: string): readonly PathNode[] {
  let index = keyIndexes.get(ir);
  if (!index) {
    index = new Map();
    const stack = [rootPathNode(ir)];
    while (stack.length) {
      const current = stack.pop()!;
      if (current.segment?.kind === 'key') {
        const name = current.segment.key;
        const matches = index.get(name);
        if (matches) matches.push(current);
        else index.set(name, [current]);
      }
      const children = pathNodeChildren(current);
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    keyIndexes.set(ir, index);
  }
  return index.get(key) ?? NO_CHILDREN;
}

/** 从当前字段起按文档顺序查找同名字段，最后一项回到第一项。 */
export function findNextKey(ir: JVal, key: string, from: PathSegment[]): PathSegment[] | null {
  const matches = pathsWithKey(ir, key);
  if (!matches.length) return null;
  const current = pathNodeAt(ir, from);
  const index = current ? matches.indexOf(current) : -1;
  return pathNodeSegments(matches[(index + 1) % matches.length]);
}

/** 输出区二次解析支持的输出语言（java 为转义串，坐标系不可映射，FR-P8） */
export type PathLang = 'json' | 'python';

/** 语言 → 是否支持路径定位 */
export function supportsPath(lang: string): lang is PathLang {
  return lang === 'json' || lang === 'python';
}

/**
 * 输出区用：对「显示出来的文本」重新解析出一份 IR。
 *
 * 格式化 tab 的输出是**同语言规范化结果**，来源可能是 JSON 也可能是
 * Python 字面量，所以不能复用输入侧的 IR（坐标系不同）。
 * 调用方必须缓存本函数的返回值 —— 它是一次完整 lex + parse。
 */
export function pathIrFor(text: string, lang: PathLang): JVal | null {
  if (!text.trim()) return null;
  try {
    const tokens = lex(text, { decodeStrings: false }).tokens;
    const opts = { strict: true, rawText: text, collectValues: false };
    return (lang === 'python' ? parsePython(tokens, opts) : parseJson(tokens, opts)).ir;
  } catch {
    // 显示中的文本理论上一定合法；万一不合法（旧结果/异常），安静地不提供路径
    return null;
  }
}

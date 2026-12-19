import { MAX_DOCUMENT_DEPTH } from './limits.js';

/**
 * 对比报告的路径逐段精确匹配。这里不执行查询表达式，不展开通配符。
 * 在有超长键名的父对象下，对每个子节点哈希整个路径会耗费大量时间和内存。
 */
export interface DiffPathRule {
  exact?: string;
  children?: Map<string, DiffPathRule>;
}

function addPath(root: DiffPathRule, path: string): void {
  if (!path.startsWith('$')) return;
  let node = root;
  let start = 1;
  let depth = 0;
  let inside = false;
  for (let i = 1; i <= path.length; i++) {
    const ch = path[i];
    if (inside && ch === '\\') { i++; continue; }
    if (ch === "'") inside = !inside;
    // 字段名中的点号、左括号及转义引号属于字段本身。#2 等重复键序号留在同一段。
    if (inside || (i < path.length && ch !== '.' && ch !== '[') || i === start) continue;
    if (++depth > MAX_DOCUMENT_DEPTH) return;
    const key = path.slice(start, i);
    node.children ??= new Map();
    let next = node.children.get(key);
    if (!next) { next = {}; node.children.set(key, next); }
    node = next;
    start = i;
  }
  if (start === path.length && !inside) node.exact = path;
}

export class DiffIgnores {
  readonly root: DiffPathRule = {};
  readonly unusedFields: Set<string>;
  readonly unusedPaths: Set<string>;
  private readonly fields: Set<string>;

  constructor(fields?: readonly string[], paths?: readonly string[]) {
    this.fields = new Set(fields);
    this.unusedFields = new Set(this.fields);
    this.unusedPaths = new Set(paths);
    for (const path of this.unusedPaths) addPath(this.root, path);
  }

  field(name: string): boolean {
    if (!this.fields.has(name)) return false;
    this.unusedFields.delete(name);
    return true;
  }

  /** 数组按 ID 配对后，同一项两侧可能有不同的下标，匹配任意一侧均跳过这对值。 */
  pair(left?: DiffPathRule, right?: DiffPathRule): boolean {
    if (left?.exact) this.unusedPaths.delete(left.exact);
    if (right?.exact) this.unusedPaths.delete(right.exact);
    return !!(left?.exact || right?.exact);
  }
}

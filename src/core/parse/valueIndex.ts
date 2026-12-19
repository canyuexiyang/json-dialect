import type { JVal } from '../ir.js';

export interface ValueSlot {
  path: string;
  node: JVal;
  inferred: 'string' | 'number' | 'boolean' | 'null';
  /** 原始文本（Map 模式用于保留前导零等写法）。 */
  raw: string;
}

// 很长的父键会在数组的每个路径里重复。跨线程克隆、搜索时都会将共享前缀展开。
// 仅为可选的「类型调整」索引计费，不影响原始节点、路径定位和转换精度。
const MAX_PATH_UNITS = 16 * 1024 * 1024;

type Leaf = Exclude<JVal, { k: 'obj' | 'arr' }>;

export function inferredType(node: Leaf): ValueSlot['inferred'] {
  switch (node.k) {
    case 'str': return 'string';
    case 'num': return 'number';
    case 'bool': return 'boolean';
    case 'null': return 'null';
  }
}

export class ValueIndex {
  private remaining = MAX_PATH_UNITS;
  private values: ValueSlot[] = [];
  private omitted = false;

  constructor(public enabled = true) {}

  add(node: Leaf, path: string, original?: string): void {
    if (!this.enabled) return;
    this.remaining -= path.length;
    if (this.remaining < 0) {
      // 不返回局部索引，以免看似所有字段都能调整，实际只有前一部分可用。
      this.values = [];
      this.enabled = false;
      this.omitted = true;
      return;
    }
    const raw = original ?? (node.k === 'num' ? node.raw : node.k === 'null' ? 'null' : String(node.value));
    this.values.push({ path, node, inferred: inferredType(node), raw });
  }

  finish(): { values: ValueSlot[]; valueIndexOmitted?: boolean } {
    return this.omitted ? { values: [], valueIndexOmitted: true } : { values: this.values };
  }
}

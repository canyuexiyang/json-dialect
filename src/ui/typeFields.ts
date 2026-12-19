import { formatPath, memberPositions, type PathSegment } from '../core/path.js';
import type { JVal, ValueType } from '../core/ir.js';
import type { FieldType } from '../core/typePlan.js';

/** 从内部路径回溯，分别标记每一级重复键的序号，路径中的字面 # 已转义成 ~2。 */
export function fieldPath(ir: JVal | undefined, path: string): string {
  let node = ir;
  const segments: PathSegment[] = [];
  const ordinals: string[] = [];
  for (const token of path.split('/').slice(1)) {
    const occurrence = Number(token.match(/#(\d+)$/)?.[1] ?? 0);
    const key = token.replace(/#\d+$/, '').replace(/~2/g, '#').replace(/~1/g, '/').replace(/~0/g, '~');
    if (node?.k === 'arr') {
      segments.push({ kind: 'index', index: Number(key) });
      node = node.items[Number(key)];
    } else {
      segments.push({ kind: 'key', key, occurrence });
      if (node?.k === 'obj') {
        const positions = memberPositions(node, key);
        if (positions.length > 1) ordinals.push((occurrence + 1) + '/' + positions.length);
        node = node.entries[positions[occurrence]]?.val;
      }
    }
  }
  return formatPath(segments) + (ordinals.length ? ' · 同名 ' + ordinals.join(' › ') : '');
}

/** 一步撤销。只保留发生变更的路径和原类型，不持有输入数据，也不跨文档恢复。 */
export class TypeEdits {
  readonly overrides = new Map<string, FieldType>();
  private previous?: Map<string, FieldType | undefined>;

  get canUndo(): boolean { return !!this.previous; }

  set(paths: Iterable<string>, type: ValueType): boolean {
    const delta = new Map<string, FieldType | undefined>();
    const value = type === 'infer' ? undefined : type;
    for (const path of paths) {
      const before = this.overrides.get(path);
      if (before === value) continue;
      delta.set(path, before);
      if (value === undefined) this.overrides.delete(path);
      else this.overrides.set(path, value);
    }
    if (!delta.size) return false;
    this.previous = delta;
    return true;
  }

  undo(): boolean {
    if (!this.previous) return false;
    for (const [path, original] of this.previous) {
      if (original === undefined) this.overrides.delete(path);
      else this.overrides.set(path, original);
    }
    this.forget();
    return true;
  }

  forget(): void {
    this.previous = undefined;
  }
}

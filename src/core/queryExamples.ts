import { formatPath, pathNodeChildren, pathNodeSegments, type PathNode } from './path.js';
import { pointerFor } from './pointer.js';

export interface QueryExample {
  label: string;
  expression: string;
}

/** 空键名、点号和引号等一律使用与路径条相同的转义规则。 */
export function recursiveQuery(key: string): string {
  const path = formatPath([{ kind: 'key', key }]);
  return '$..' + path.slice(path[1] === '.' ? 2 : 1);
}

/** 给出可以在当前文档实际命中的例子，避免用户对着示例得到一片空白。 */
export function queryExamples(selection: PathNode): QueryExample[] {
  const examples: QueryExample[] = [];
  const add = (label: string, expression: string) => {
    if (expression.length > 256 || examples.some(item => item.expression === expression)) return;
    examples.push({ label, expression });
  };
  const path = pathNodeSegments(selection);
  if (path.length && path.every(s => s.kind !== 'key' || s.key.length <= 256)) {
    add('当前节点', formatPath(path));
  }

  let sample = selection;
  for (let i = 0; i < 6; i++) {
    const children = pathNodeChildren(sample);
    if (!children.length) break;
    const first = sample.node.k === 'obj'
      ? children.find(child => child.node.k === 'arr' && child.node.items.length > 0) ?? children[0]
      : children[0];
    if (first.segment?.kind === 'key' && first.segment.key.length > 256) break;
    sample = first;
  }
  const parts = pathNodeSegments(sample);
  if (parts.every(s => s.kind !== 'key' || s.key.length <= 256)) {
    if (parts.some(segment => segment.kind === 'index')) {
      add('数组各项', '$' + parts.map(segment =>
        segment.kind === 'index' ? '[*]' : formatPath([segment]).slice(1)).join(''));
    } else if (parts.length) add('指定字段', formatPath(parts));
    const lastKey = [...parts].reverse().find(s => s.kind === 'key');
    if (lastKey) add('所有同名键', recursiveQuery(lastKey.key));
    const pointer = pointerFor(sample);
    if (pointer.ok) add('JSON Pointer', pointer.copyText);
  }
  if (examples.length < 2) add('根节点', '$');
  return examples;
}

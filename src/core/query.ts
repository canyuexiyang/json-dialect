import type { JVal } from './ir.js';
import { memberPositions, pathNodeChildren, pathsWithKey, rootPathNode, type PathNode } from './path.js';
import { queryJsonPointer } from './pointer.js';

type Selector =
  | { kind: 'key' | 'recursive'; key: string }
  | { kind: 'index'; index: number }
  | { kind: 'wildcard' };

const ESCAPES: Readonly<Record<string, string>> = {
  b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', '/': '/', '\\': '\\',
};

function selectorsFor(expression: string): Selector[] {
  const input = expression.trimEnd();
  let at = 0;
  const invalid = (message: string): never => {
    throw new SyntaxError(`第 ${at + 1} 个字符：${message}`);
  };
  const skipSpace = () => {
    while (/\s/.test(input[at] ?? '')) at++;
  };
  const readQuoted = (quote: string): string => {
    at++;
    let value = '';
    while (at < input.length) {
      const ch = input[at++];
      if (ch === quote) return value;
      if (ch !== '\\') {
        if (ch.charCodeAt(0) < 32) invalid('键名中的控制字符需要转义');
        value += ch;
        continue;
      }
      const escaped = input[at++];
      if (escaped === 'u') {
        const hex = input.slice(at, at + 4);
        if (!/^[0-9a-f]{4}$/i.test(hex)) invalid('需要四位 Unicode 转义');
        value += String.fromCharCode(parseInt(hex, 16));
        at += 4;
      } else if (escaped === quote) {
        value += quote;
      } else if (Object.hasOwn(ESCAPES, escaped)) {
        value += ESCAPES[escaped];
      } else {
        invalid('未知的键名转义');
      }
    }
    return invalid('键名缺少结束引号');
  };

  skipSpace();
  if (input[at] !== '$') invalid('JSONPath 必须从 $ 开始');
  at++;
  skipSpace();

  const selectors: Selector[] = [];
  while (at < input.length) {
    let recursive = false;
    let selector: Selector;
    if (input[at] === '.') {
      at++;
      if (input[at] === '.') {
        at++;
        recursive = true;
      }
      if (input[at] === '*') {
        at++;
        selector = { kind: 'wildcard' };
      } else if (input[at] !== '[' || !recursive) {
        const name = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(input.slice(at));
        if (!name) return invalid('需要属性名、通配符或用方括号引用的键名');
        at += name[0].length;
        selector = { kind: 'key', key: name[0] };
      } else {
        selector = readBracket();
      }
    } else if (input[at] === '[') {
      selector = readBracket();
    } else {
      selector = invalid('需要点号或方括号');
    }
    if (recursive) {
      if (selector.kind !== 'key') return invalid('递归查询需要指定键名');
      selector = { kind: 'recursive', key: selector.key };
    }
    selectors.push(selector);
    skipSpace();
  }
  return selectors;

  function readBracket(): Selector {
    at++;
    skipSpace();
    const ch = input[at];
    let selector: Selector;
    if (ch === '"' || ch === "'") selector = { kind: 'key', key: readQuoted(ch) };
    else if (ch === '*') {
      at++;
      selector = { kind: 'wildcard' };
    } else {
      const match = /^-?(?:0|[1-9][0-9]*)/.exec(input.slice(at));
      if (!match) return invalid('方括号只支持引号键名、整数下标或 *');
      const index = Number(match[0]);
      if (!Number.isSafeInteger(index)) invalid('下标超出安全整数范围');
      at += match[0].length;
      selector = { kind: 'index', index };
    }
    skipSpace();
    if (input[at] !== ']') invalid('选择器缺少 ]，仅支持一个键名、下标或 *');
    at++;
    return selector;
  }
}

function matchDescendants(from: PathNode, key: string, visited: Set<PathNode>, matches: Set<PathNode>): void {
  const stack: PathNode[] = [];
  pushChildren(from);
  while (stack.length) {
    const node = stack.pop()!;
    if (node.segment?.kind === 'key' && node.segment.key === key) matches.add(node);
    if (visited.has(node)) continue;
    visited.add(node);
    pushChildren(node);
  }

  function pushChildren(node: PathNode): void {
    const children = pathNodeChildren(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/** 只读查询，按文档顺序返回匹配节点。相同键名的各次出现拥有独立身份。 */
export function queryJsonPath(ir: JVal, expression: string): readonly PathNode[] {
  const root = rootPathNode(ir);
  let matches: readonly PathNode[] = [root];
  for (const selector of selectorsFor(expression)) {
    if (!matches.length) return [];
    if (selector.kind === 'recursive' && matches.length === 1 && matches[0] === root) {
      matches = pathsWithKey(ir, selector.key);
      continue;
    }
    const next = new Set<PathNode>();
    const visited = new Set<PathNode>();
    for (const node of matches) {
      if (selector.kind === 'recursive') {
        matchDescendants(node, selector.key, visited, next);
        continue;
      }
      if (selector.kind === 'index') {
        if (node.node.k !== 'arr') continue;
        const length = node.node.items.length;
        const index = selector.index < 0 ? length + selector.index : selector.index;
        if (index >= 0 && index < length) next.add(pathNodeChildren(node)[index]);
      } else if (selector.kind === 'key') {
        if (node.node.k !== 'obj') continue;
        for (const index of memberPositions(node.node, selector.key)) next.add(pathNodeChildren(node)[index]);
      } else {
        for (const child of pathNodeChildren(node)) next.add(child);
      }
    }
    matches = [...next];
  }
  // 递归结果可能互为祖先与后代。如 $..a.*，按父节点分批枚举会让孙辈落在
  // 后面的兄弟之后。只修正匹配引用的次序，不修改原 IR、子数组或缓存。
  for (let i = 1; i < matches.length; i++) {
    if (matches[i].node.span.start < matches[i - 1].node.span.start) {
      return [...matches].sort((a, b) => a.node.span.start - b.node.span.start);
    }
  }
  return matches;
}

/** 结构浏览共用查询入口。JSON Pointer 可以有空白结尾的键，不对整段做 trim。 */
export function queryDocument(ir: JVal, expression: string): readonly PathNode[] {
  if (expression.startsWith('/') || expression.startsWith('#')) return [queryJsonPointer(ir, expression)];
  return queryJsonPath(ir, expression);
}

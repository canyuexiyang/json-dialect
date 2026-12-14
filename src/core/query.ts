import type { JVal } from './ir.js';
import { pathNodeChildren, pathsWithKey, rootPathNode, type PathNode } from './path.js';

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
      const children = pathNodeChildren(node);
      if (selector.kind === 'index') {
        if (node.node.k !== 'arr') continue;
        const index = selector.index < 0 ? children.length + selector.index : selector.index;
        const child = children[index];
        if (child) next.add(child);
        continue;
      }
      for (const child of children) {
        if (selector.kind === 'wildcard' || (child.segment?.kind === 'key' && child.segment.key === selector.key)) {
          next.add(child);
        }
      }
    }
    matches = [...next];
  }
  return matches;
}

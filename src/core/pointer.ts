/** RFC 6901。JSON Pointer 的每一段都由父节点决定是对象键还是数组下标。 */
import type { JVal } from './ir.js';
import { hasLoneSurrogate } from './escape.js';
import { memberPositions, pathNodeChildren, rootPathNode, type PathNode } from './path.js';

const AMBIGUOUS = '键名重复，JSON Pointer 无法唯一定位。请用 JSONPath 查看各次出现';
const NON_STRING = '非字符串键没有对应的 JSON Pointer，请查询转换后的 JSON';
const INVALID_UNICODE = '字段名含孤立的 Unicode 代理项，请使用 JSONPath 转义写法';

function decodeReference(expression: string): string {
  if (!expression.startsWith('#')) return expression;
  try {
    return decodeURIComponent(expression.slice(1));
  } catch {
    throw new SyntaxError('JSON Pointer 的 URI 片段包含无效的 UTF-8 百分号编码');
  }
}

/** 空字符串或 # 表示根。未解析到具体值时返回明确的失败段号，不猜测候选节点。 */
export function queryJsonPointer(ir: JVal, expression: string): PathNode {
  const pointer = decodeReference(expression);
  let node = rootPathNode(ir);
  if (pointer === '') return node;
  if (!pointer.startsWith('/')) throw new SyntaxError('JSON Pointer 必须以 / 或 #/ 开始，根节点可用 #');
  if (hasLoneSurrogate(pointer)) throw new SyntaxError(INVALID_UNICODE);
  // 不调用 split('/')，也不裁掉末尾空格。空字段、空格字段均是合法键名。
  let start = 1;
  for (let depth = 1; ; depth++) {
    const end = pointer.indexOf('/', start);
    const part = pointer.slice(start, end < 0 ? undefined : end);
    const error = (reason: string): never => { throw new SyntaxError('JSON Pointer 第 ' + depth + ' 段：' + reason); };
    if (/~(?![01])/.test(part)) error('~ 后只允许 0 或 1');
    // ~01 是键名 ~1，必须先处理 ~1 再处理 ~0。
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    const parent = node.node;
    if (parent.k === 'arr') {
      if (!/^(?:0|[1-9][0-9]*)$/.test(key)) error('数组下标须为不带前导零的非负整数');
      const index = Number(key);
      if (!Number.isSafeInteger(index) || index >= parent.items.length) error('数组下标超出范围');
      node = pathNodeChildren(node)[index];
    } else if (parent.k === 'obj') {
      const indices = memberPositions(parent, key);
      if (!indices.length) error('未找到对应的键');
      if (indices.length !== 1) error(AMBIGUOUS);
      if (parent.entries[indices[0]].key.k !== 'str') error(NON_STRING);
      node = pathNodeChildren(node)[indices[0]];
    } else {
      error('无法继续访问标量值');
    }
    if (end < 0) return node;
    start = end + 1;
  }
}

export type PointerInfo =
  | { ok: true; pointer: string; copyText: string }
  | { ok: false; reason: string };

/** 指针须能在同一份文档中无歧义回查。根和带控制字符的路径用可粘贴的 URI 片段。 */
export function pointerFor(target: PathNode): PointerInfo {
  const parts: string[] = [];
  for (let node = target; node.parent; node = node.parent) {
    const segment = node.segment!;
    if (segment.kind === 'index') {
      parts.push(String(segment.index));
    } else {
      const parent = node.parent.node;
      if (parent.k !== 'obj' || memberPositions(parent, segment.key).length !== 1) {
        return { ok: false, reason: AMBIGUOUS };
      }
      if (parent.entries[node.index].key.k !== 'str') return { ok: false, reason: NON_STRING };
      if (hasLoneSurrogate(segment.key)) return { ok: false, reason: INVALID_UNICODE };
      parts.push(segment.key.replace(/~/g, '~0').replace(/\//g, '~1'));
    }
  }
  if (!parts.length) return { ok: true, pointer: '', copyText: '#' };
  parts.reverse();
  const pointer = '/' + parts.join('/');
  const fragment = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(pointer);
  return { ok: true, pointer, copyText: fragment ? '#/' + parts.map(encodeURIComponent).join('/') : pointer };
}

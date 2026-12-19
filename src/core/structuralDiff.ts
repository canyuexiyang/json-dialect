import { COMPARE_OVER_LIMIT, MAX_COMPARE_CHARS } from './diff.js';
import { errAt, ParseError } from './errors.js';
import { keyToString, type JVal } from './ir.js';
import { lex } from './lexer.js';
import { parseJson } from './parse/json.js';
import { formatPath, valueKindOf, type ValueKind } from './path.js';

export interface StructuralOptions {
  ignoreObjectOrder?: boolean;
  arrayKey?: string;
  ignoreFields?: readonly string[];
  ignorePaths?: readonly string[];
}

export type StructuralChangeKind = 'added' | 'removed' | 'modified' | 'typeChanged';

export interface StructuralValue {
  path: string;
  kind: ValueKind;
  start: number;
  end: number;
  line: number;
  text: string;
}

export interface StructuralChange {
  kind: StructuralChangeKind;
  reason?: 'objectOrder';
  before: StructuralValue | null;
  after: StructuralValue | null;
}

export type StructuralResult =
  | { ok: false; message: string; side?: 'left' | 'right' }
  | {
      ok: true;
      changes: StructuralChange[];
      counts: Record<StructuralChangeKind, number>;
      arrayFallbackCount: number;
      firstArrayFallback: string | null;
      truncated: boolean;
    };

const MAX_REPORT_CHANGES = 2000;
const MAX_REPORT_CHARS = 2_000_000;

function readJson(text: string): JVal {
  const { tokens } = lex(text, { decodeStrings: false });
  // Lexer 会跳过 BOM。保留对文件开头 BOM 的支持，拒绝混入 JSON 中间的 BOM。
  if (text.includes('\uFEFF', 1)) {
    let cursor = text.startsWith('\uFEFF') ? 1 : 0;
    for (const token of tokens) {
      if (text.slice(cursor, token.start).includes('\uFEFF')) {
        throw errAt('unexpected_char', token, 'JSON 值之间不能含 BOM');
      }
      cursor = token.end;
    }
    if (text.slice(cursor).includes('\uFEFF')) {
      throw errAt('unexpected_char', tokens.at(-1), 'JSON 值后不能含 BOM');
    }
  }
  return parseJson(tokens, { strict: true, collectValues: false }).ir;
}

// 对十进制数做精确比较，避开 IEEE 754 的舍入和指数溢出。
function numberIdentity(raw: string): string {
  const [mantissa, exponent = '0'] = raw.toLowerCase().split('e');
  const negative = mantissa.startsWith('-');
  const [whole, fraction = ''] = (negative ? mantissa.slice(1) : mantissa).split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/, '');
  const scale = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length);
  return `${negative ? '-' : ''}${significant}e${scale}`;
}

function arrayIdentities(items: JVal[], field: string): Map<string, number> | null {
  const positions = new Map<string, number>();
  for (const [index, item] of items.entries()) {
    if (item.k !== 'obj') return null;
    const entries = item.entries.filter(({ key }) => key.k === 'str' && key.value === field);
    if (entries.length !== 1) return null;
    const value = entries[0].val;
    let identity: string;
    switch (value.k) {
      case 'str': identity = 'str:' + value.value; break;
      case 'num': identity = 'num:' + numberIdentity(value.raw); break;
      case 'bool': identity = 'bool:' + value.value; break;
      default: return null;
    }
    if (positions.has(identity)) return null;
    positions.set(identity, index);
  }
  return positions;
}

interface ObjectMember {
  path: string;
  node: JVal;
}

function objectMembers(
  entries: Extract<JVal, { k: 'obj' }>['entries'], parent: string, ignoreFields: ReadonlySet<string>,
): Map<string, ObjectMember> {
  const occurrences = new Map<string, number>();
  const members = new Map<string, ObjectMember>();
  for (const { key, val } of entries) {
    const name = keyToString(key);
    if (ignoreFields.has(name)) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    const segment = formatPath([{ kind: 'key', key: name }]).slice(1);
    const identity = `${segment}${occurrence === 1 ? '' : `#${occurrence}`}`;
    members.set(identity, { path: parent + identity, node: val });
  }
  return members;
}

export function compareStructure(leftText: string, rightText: string, options: StructuralOptions = {}): StructuralResult {
  if (leftText.length + rightText.length > MAX_COMPARE_CHARS) {
    return { ok: false, message: COMPARE_OVER_LIMIT };
  }
  let side: 'left' | 'right' = 'left';
  let left: JVal;
  let right: JVal;
  try {
    if (!leftText.trim()) return { ok: false, side, message: '请输入 JSON' };
    left = readJson(leftText);
    side = 'right';
    if (!rightText.trim()) return { ok: false, side, message: '请输入 JSON' };
    right = readJson(rightText);
  } catch (error) {
    if (error instanceof ParseError) return { ok: false, side, message: error.message };
    throw error;
  }

  const ignoreFields = new Set(options.ignoreFields);
  const ignorePaths = new Set(options.ignorePaths);
  const changes: StructuralChange[] = [];
  const counts: Record<StructuralChangeKind, number> = { added: 0, removed: 0, modified: 0, typeChanged: 0 };
  let arrayFallbackCount = 0;
  let firstArrayFallback: string | null = null;
  let truncated = false;
  let reportChars = 0;

  function value(node: JVal, path: string, source: string, override?: string): StructuralValue {
    const { start, end, line } = node.span;
    return { path, kind: valueKindOf(node), start, end, line, text: override ?? source.slice(start, end) };
  }

  function addChange(
    kind: StructuralChangeKind, before: JVal | undefined, beforePath: string,
    after: JVal | undefined, afterPath: string, order?: [string, string],
  ): void {
    counts[kind]++;
    if (truncated) return;
    const beforeLength = before ? before.span.end - before.span.start : 0;
    const afterLength = after ? after.span.end - after.span.start : 0;
    reportChars += beforePath.length + afterPath.length + (order ? order[0].length + order[1].length : beforeLength + afterLength);
    if (changes.length >= MAX_REPORT_CHANGES || reportChars > MAX_REPORT_CHARS) {
      truncated = true;
      return;
    }
    changes.push({
      kind,
      ...(order ? { reason: 'objectOrder' as const } : {}),
      before: before ? value(before, beforePath, leftText, order?.[0]) : null,
      after: after ? value(after, afterPath, rightText, order?.[1]) : null,
    });
  }

  function compareObjects(
    before: Extract<JVal, { k: 'obj' }>, beforePath: string,
    after: Extract<JVal, { k: 'obj' }>, afterPath: string,
  ): void {
    const beforeMembers = objectMembers(before.entries, beforePath, ignoreFields);
    const afterMembers = objectMembers(after.entries, afterPath, ignoreFields);
    for (const [key, leftMember] of beforeMembers) {
      if (ignorePaths.has(leftMember.path) || ignorePaths.has(afterMembers.get(key)?.path ?? afterPath + key)) {
        beforeMembers.delete(key);
        afterMembers.delete(key);
      }
    }
    if (!options.ignoreObjectOrder) {
      const beforeOrder = [...beforeMembers.keys()].filter((key) => afterMembers.has(key));
      const afterOrder = [...afterMembers.keys()].filter((key) => beforeMembers.has(key));
      if (beforeOrder.some((key, index) => key !== afterOrder[index])) {
        addChange('modified', before, beforePath, after, afterPath, [JSON.stringify(beforeOrder), JSON.stringify(afterOrder)]);
      }
    }
    for (const [key, member] of beforeMembers) {
      const other = afterMembers.get(key);
      compare(member.node, member.path, other?.node, other?.path ?? afterPath + key);
    }
    for (const [key, member] of afterMembers) {
      if (!beforeMembers.has(key)) compare(undefined, beforePath + key, member.node, member.path);
    }
  }

  function compareArrays(before: JVal[], beforePath: string, after: JVal[], afterPath: string): void {
    if (options.arrayKey !== undefined) {
      const beforeIds = arrayIdentities(before, options.arrayKey);
      const afterIds = arrayIdentities(after, options.arrayKey);
      if (beforeIds && afterIds) {
        for (const [id, from] of beforeIds) {
          const to = afterIds.get(id);
          compare(before[from], `${beforePath}[${from}]`, to === undefined ? undefined : after[to], to === undefined ? afterPath : `${afterPath}[${to}]`);
        }
        for (const [id, to] of afterIds) {
          if (!beforeIds.has(id)) compare(undefined, beforePath, after[to], `${afterPath}[${to}]`);
        }
        return;
      }
      firstArrayFallback ??= beforePath;
      arrayFallbackCount++;
    }
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      compare(before[index], `${beforePath}[${index}]`, after[index], `${afterPath}[${index}]`);
    }
  }

  function compare(before: JVal | undefined, beforePath: string, after: JVal | undefined, afterPath: string): void {
    if ((before && ignorePaths.has(beforePath)) || (after && ignorePaths.has(afterPath))) return;
    if (!before) {
      addChange('added', before, beforePath, after, afterPath);
    } else if (!after) {
      addChange('removed', before, beforePath, after, afterPath);
    } else if (before.k !== after.k) {
      addChange('typeChanged', before, beforePath, after, afterPath);
    } else if (before.k === 'obj' && after.k === 'obj') {
      compareObjects(before, beforePath, after, afterPath);
    } else if (before.k === 'arr' && after.k === 'arr') {
      compareArrays(before.items, beforePath, after.items, afterPath);
    } else if ((before.k === 'str' && after.k === 'str' && before.value !== after.value)
        || (before.k === 'bool' && after.k === 'bool' && before.value !== after.value)
        || (before.k === 'num' && after.k === 'num' && before.raw !== after.raw && numberIdentity(before.raw) !== numberIdentity(after.raw))) {
      addChange('modified', before, beforePath, after, afterPath);
    }
  }

  compare(left, '$', right, '$');
  return { ok: true, changes, counts, arrayFallbackCount, firstArrayFallback, truncated };
}

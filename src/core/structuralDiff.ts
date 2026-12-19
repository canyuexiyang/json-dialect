import { decimalIdentity } from './decimal.js';
import { COMPARE_OVER_LIMIT, MAX_COMPARE_CHARS } from './diff.js';
import { DiffIgnores, type DiffPathRule } from './diffRules.js';
import { errAt, ParseError, selectionWidth } from './errors.js';
import { keyToString, type JVal } from './ir.js';
import { lex } from './lexer.js';
import { parseJson } from './parse/json.js';
import { formatPath, valueKindOf, type ValueKind } from './path.js';

export interface StructuralOptions {
  ignoreObjectOrder?: boolean;
  /** 按数值配对不变，另将 1 与 1.0 等写法差异记录为修改。 */
  compareNumberText?: boolean;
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
  reason?: 'objectOrder' | 'numberFormat';
  before: StructuralValue | null;
  after: StructuralValue | null;
}

interface ArrayMismatch {
  reason: 'notObject' | 'missingKey' | 'multipleKeys' | 'invalidValue' | 'duplicateId';
  index: number;
  conflictIndex?: number;
}

export interface ArrayFallback extends ArrayMismatch {
  side: 'left' | 'right';
  path: string;
  line: number;
  start: number;
  end: number;
}

export type StructuralResult =
  | { ok: false; message: string; side?: 'left' | 'right'; line?: number; col?: number; width?: number }
  | {
      ok: true;
      changes: StructuralChange[];
      counts: Record<StructuralChangeKind, number>;
      arrayFallbackCount: number;
      pairedArrays: number;
      firstArrayFallback: string | null;
      firstArrayProblem: ArrayFallback | null;
      unusedFields: string[];
      unusedPaths: string[];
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

function arrayIdentities(items: JVal[], field: string): Map<string, number> | ArrayMismatch {
  const positions = new Map<string, number>();
  for (const [index, item] of items.entries()) {
    if (item.k !== 'obj') return { reason: 'notObject', index };
    let value: JVal | undefined;
    for (const { key, val } of item.entries) {
      if (key.k !== 'str' || key.value !== field) continue;
      if (value) return { reason: 'multipleKeys', index };
      value = val;
    }
    if (!value) return { reason: 'missingKey', index };
    let identity: string;
    switch (value.k) {
      case 'str': identity = 'str:' + value.value; break;
      case 'num': identity = 'num:' + decimalIdentity(value.raw); break;
      case 'bool': identity = 'bool:' + value.value; break;
      default: return { reason: 'invalidValue', index };
    }
    const conflictIndex = positions.get(identity);
    if (conflictIndex !== undefined) return { reason: 'duplicateId', index, conflictIndex };
    positions.set(identity, index);
  }
  return positions;
}

interface Located {
  path: string;
  node: JVal;
  rule?: DiffPathRule;
}

function child(parent: Located, segment: string, node: JVal): Located {
  return { node, path: parent.path + segment, rule: parent.rule?.children?.get(segment) };
}

function objectMembers(
  parent: Located, entries: Extract<JVal, { k: 'obj' }>['entries'], ignores: DiffIgnores,
): Map<string, Located> {
  const occurrences = new Map<string, number>();
  const members = new Map<string, Located>();
  for (const { key, val } of entries) {
    const name = keyToString(key);
    if (ignores.field(name)) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    const segment = formatPath([{ kind: 'key', key: name }]).slice(1);
    const identity = segment + (occurrence === 1 ? '' : '#' + occurrence);
    members.set(identity, child(parent, identity, val));
  }
  return members;
}

export function compareStructure(leftText: string, rightText: string, options: StructuralOptions = {}): StructuralResult {
  if (leftText.length + rightText.length > MAX_COMPARE_CHARS) {
    return { ok: false, message: COMPARE_OVER_LIMIT };
  }
  let ruleSize = options.arrayKey?.length ?? 0;
  for (const list of [options.ignoreFields, options.ignorePaths]) {
    for (const name of list ?? []) ruleSize += name.length + 1;
  }
  if (ruleSize > MAX_COMPARE_CHARS) return { ok: false, message: '对比选项过长，请减少字段或路径。' };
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
    if (error instanceof ParseError) return {
      ok: false, side, message: error.message, line: error.line, col: error.col,
      ...selectionWidth(error, side === 'left' ? leftText : rightText),
    };
    throw error;
  }

  const ignores = new DiffIgnores(options.ignoreFields, options.ignorePaths);
  const changes: StructuralChange[] = [];
  const counts: Record<StructuralChangeKind, number> = { added: 0, removed: 0, modified: 0, typeChanged: 0 };
  let arrayFallbackCount = 0;
  let pairedArrays = 0;
  let firstArrayFallback: string | null = null;
  let firstArrayProblem: ArrayFallback | null = null;
  let truncated = false;
  let reportChars = 0;

  function value(location: Located | undefined, source: string, override?: string): StructuralValue | null {
    if (!location) return null;
    const { node, path } = location;
    const { start, end, line } = node.span;
    return { path, kind: valueKindOf(node), start, end, line, text: override ?? source.slice(start, end) };
  }

  function addChange(
    kind: StructuralChangeKind, before?: Located, after?: Located,
    reason?: StructuralChange['reason'], order?: [string, string],
  ): void {
    counts[kind]++;
    if (truncated) return;
    const beforeLength = before ? before.node.span.end - before.node.span.start : 0;
    const afterLength = after ? after.node.span.end - after.node.span.start : 0;
    reportChars += (before?.path.length ?? 0) + (after?.path.length ?? 0)
      + (order ? order[0].length + order[1].length : beforeLength + afterLength);
    if (changes.length >= MAX_REPORT_CHANGES || reportChars > MAX_REPORT_CHARS) {
      truncated = true;
      return;
    }
    changes.push({
      kind, ...(reason ? { reason } : {}),
      before: value(before, leftText, order?.[0]),
      after: value(after, rightText, order?.[1]),
    });
  }

  function compareObjects(
    before: Located, leftEntries: Extract<JVal, { k: 'obj' }>['entries'],
    after: Located, rightEntries: Extract<JVal, { k: 'obj' }>['entries'],
  ): void {
    const beforeMembers = objectMembers(before, leftEntries, ignores);
    const afterMembers = objectMembers(after, rightEntries, ignores);
    // 先去掉被忽略的配对，避免单独移动一个忽略字段也产生「字段顺序」变化。
    if (before.rule?.children || after.rule?.children) {
      for (const [key, member] of beforeMembers) {
        if (ignores.pair(member.rule, afterMembers.get(key)?.rule)) {
          beforeMembers.delete(key);
          afterMembers.delete(key);
        }
      }
    }
    if (!options.ignoreObjectOrder) {
      const beforeOrder = [...beforeMembers.keys()].filter(key => afterMembers.has(key));
      const afterOrder = [...afterMembers.keys()].filter(key => beforeMembers.has(key));
      if (beforeOrder.some((key, index) => key !== afterOrder[index])) {
        addChange('modified', before, after, 'objectOrder', [JSON.stringify(beforeOrder), JSON.stringify(afterOrder)]);
      }
    }
    for (const [key, member] of beforeMembers) compare(member, afterMembers.get(key));
    for (const [key, member] of afterMembers) if (!beforeMembers.has(key)) compare(undefined, member);
  }

  function compareArrays(before: Located, a: JVal[], after: Located, b: JVal[]): void {
    if (options.arrayKey !== undefined) {
      const leftIds = arrayIdentities(a, options.arrayKey);
      const rightIds = leftIds instanceof Map ? arrayIdentities(b, options.arrayKey) : undefined;
      if (leftIds instanceof Map && rightIds instanceof Map) {
        pairedArrays++;
        for (const [id, from] of leftIds) {
          const to = rightIds.get(id);
          compare(child(before, '[' + from + ']', a[from]), to === undefined ? undefined : child(after, '[' + to + ']', b[to]));
        }
        for (const [id, to] of rightIds) {
          if (!leftIds.has(id)) compare(undefined, child(after, '[' + to + ']', b[to]));
        }
        return;
      }
      firstArrayFallback ??= before.path;
      arrayFallbackCount++;
      if (!firstArrayProblem) {
        const leftFailed = !(leftIds instanceof Map);
        const issue = leftFailed ? leftIds : rightIds;
        if (issue && !(issue instanceof Map)) {
          const { start, end, line } = (leftFailed ? a : b)[issue.index].span;
          firstArrayProblem = {
            ...issue, side: leftFailed ? 'left' : 'right', path: leftFailed ? before.path : after.path,
            start, end, line,
          };
        }
      }
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const part = '[' + i + ']';
      compare(a[i] && child(before, part, a[i]), b[i] && child(after, part, b[i]));
    }
  }

  function compare(before?: Located, after?: Located): void {
    if (ignores.pair(before?.rule, after?.rule)) return;
    if (!before) { addChange('added', before, after); return; }
    if (!after) { addChange('removed', before, after); return; }
    const a = before.node;
    const b = after.node;
    if (a.k !== b.k) {
      addChange('typeChanged', before, after);
    } else if (a.k === 'obj' && b.k === 'obj') {
      compareObjects(before, a.entries, after, b.entries);
    } else if (a.k === 'arr' && b.k === 'arr') {
      compareArrays(before, a.items, after, b.items);
    } else if ((a.k === 'str' && b.k === 'str' && a.value !== b.value)
        || (a.k === 'bool' && b.k === 'bool' && a.value !== b.value)) {
      addChange('modified', before, after);
    } else if (a.k === 'num' && b.k === 'num' && a.raw !== b.raw) {
      if (decimalIdentity(a.raw) !== decimalIdentity(b.raw)) addChange('modified', before, after);
      else if (options.compareNumberText) addChange('modified', before, after, 'numberFormat');
    }
  }

  compare({ node: left, path: '$', rule: ignores.root }, { node: right, path: '$', rule: ignores.root });
  return {
    ok: true, changes, counts, pairedArrays, arrayFallbackCount, firstArrayFallback, firstArrayProblem,
    unusedFields: [...ignores.unusedFields], unusedPaths: [...ignores.unusedPaths], truncated,
  };
}

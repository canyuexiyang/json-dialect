/**
 * 转换引擎统一入口（评审 §5.2）
 *
 * 输入文本
 *   ├─ lexer(text)  → Token[]          // 一次扫描
 *   ├─ detect(Token[]) → 首选格式       // 手动锁定则跳过
 *   └─ for fmt of [首选, ...回退]:
 *        parse(strict=true)  成功 → 「已解析」
 *        parse(strict=false) 成功 → 「已修复」
 *      全部失败 → errors.from(failure)
 */

import { lex, significant, type Mark, type Token } from './lexer.js';
import { detect, fallbackOrder, type DetectResult } from './detect.js';
import { parseJson } from './parse/json.js';
import { parsePython } from './parse/python.js';
import { parseMap } from './parse/mapText.js';
import { parseJavaEsc } from './parse/javaEsc.js';
import { toJson } from './serialize/toJson.js';
import { toPython, type TypeOverride } from './serialize/toPython.js';
import { toJavaEsc } from './serialize/toJavaEsc.js';
import { marksToFixes, dedupeFixes, type FixEntry, type DuplicateInfo } from './fixLog.js';
import { Deadline, ParseError, TimeoutError } from './errors.js';
import { findLogPrefix } from './logPrefix.js';
import { ProcessingLimitError } from './limits.js';
import { applyOverrides } from './overrides.js';
import { keyToString, type JVal } from './ir.js';
import { encodeJsonString, encodePythonString } from './escape.js';
import {
  outputLangFor,
  sameTarget,
  type OutputLang,
  type SourceFormat,
  type TargetFormat,
} from './types.js';
import type { ParseOptions, ParseOut, ValueSlot } from './parse/engine.js';

/** 日志前缀剥离尝试（FR-D13）：解析失败时附带，供 UI 提供一键入口 */
export interface PrefixHint {
  prefix: string;
  body: string;
}

export type ConvertStatus = 'empty' | 'ok' | 'fixed' | 'fallback' | 'error' | 'timeout';

export interface ConvertResult {
  status: ConvertStatus;
  /** 生效的来源格式 */
  source: SourceFormat;
  /** 是否手动锁定 */
  locked: boolean;
  /** 经由回退解析成功（FR-B11） */
  fallbackFrom?: SourceFormat;
  output: string;
  outputLang: OutputLang;
  ir?: JVal;
  values: ValueSlot[];
  /** 路径重复展开会超出预算。本次不提供类型调整，IR 本身完整。 */
  valueIndexOmitted?: boolean;
  fixes: FixEntry[];
  duplicates?: DuplicateInfo;
  /** 首个由转换引入的键冲突。 */
  keyConflict?: { line: number; col: number; key: string };
  error?: { kind: string; line: number; col: number; message: string };
  /** 自动判定失败后复用这次打分生成格式建议。 */
  formatScores?: DetectResult['scores'];
  /** FR-D13：解析失败且疑似日志前缀时给出一键剥离入口 */
  prefixHint?: PrefixHint;
  /** IR 坐标对应的主体在原输入中的 UTF-16 起点。 */
  sourceOffset?: number;
  /** 实际生效的目标（'same' 解析后）；map 来源取 'same' 会回退为 auto（O-7） */
  resolvedTarget?: TargetFormat | 'auto';
  /**
   * v1.5 / D1：格式化 tab（target='same'）遇到 Map 来源时会静默回退到 Python 输出。
   * 该标记让调用方**必须**把这次语言变化明示给用户，兑现 types.ts 里
   * 「绝不静默改格式」的承诺。
   */
  sameTargetFallback?: boolean;
  stats: { lines: number; chars: number };
}

export interface ConvertOptions {
  /** 用户手动锁定的来源格式 */
  force?: SourceFormat | null;
  compact?: boolean;
  /** v1.11 / FR-Z3：真正的最小字节输出（仅 JSON 目标生效），默认关闭 */
  minify?: boolean;
  timeoutMs?: number;
  overrides?: TypeOverride;
  /** 格式化页只允许 Map 值覆盖。 */
  mapOverridesOnly?: boolean;
  /** 批处理等不展示类型面板的调用可跳过值索引。指定有效类型覆盖时仍构建。 */
  collectValues?: boolean;
  /**
   * FR-A17：目标格式。默认 'auto'（沿用 v1.0 的「由来源推导」规则，行为不变）。
   * 该选择**不得**影响来源格式判定（AC-66）。
   *
   * `'same'` = FR-A19「目标 = 来源」，即同语言规范化（格式化 tab 使用）。
   * 来源为 map 时无对应序列化器，回退为 auto 并由 `sameTargetFallback` 标记告知。
   */
  target?: TargetFormat | 'auto' | 'same';
  /**
   * FR-K1：格式化 tab 的严格档。
   * true = 只跑严格解析，不进宽松层、不做跨格式回退 —— 任何偏差直接报错。
   * 与「目标 = 来源」配合即「同语言规范化且不改数据」。
   */
  strictOnly?: boolean;
  /**
   * FR-D13/D14：已由用户确认剥离的日志前缀。
   * 传入后不再解析该前缀，并把「剥离了什么」写进修正记录 —— 剥离本身必须可见。
   */
  strippedPrefix?: string;
  /** 内部：候选验证时不再递归生成前缀建议 */
  noPrefixHint?: boolean;
}

const PARSERS: Record<SourceFormat, (t: Token[], o: Omit<ParseOptions, 'fmt'>) => ParseOut> = {
  json: parseJson,
  python: parsePython,
  map: parseMap,
  java: parseJavaEsc,
};

/**
 * FR-F4：字符数按 Unicode 码点；行数 = 换行符数 + 1
 * v1.5.1 / N09：原先 `[...text].length` 会为 20MB 文本额外物化一个千万级数组，
 * 且 lines 已经遍历过一遍。合并为单次迭代，计数零分配。
 */
export function computeStats(text: string): { lines: number; chars: number } {
  let lines = 1;
  let chars = 0;
  for (let i = 0; i < text.length; i++) {
    chars++;
    const unit = text.charCodeAt(i);
    if (unit === 10 || (unit === 13 && text.charCodeAt(i + 1) !== 10)) lines++;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
  }
  return { lines, chars };
}

/** Python 数值键的相等规则也适用于布尔值与元组元素。 */
function pythonKeyIdentity(key: JVal, deadline: Deadline): string {
  deadline.check();
  switch (key.k) {
    case 'bool':
      return key.value ? 'n1' : 'n0';
    case 'num': {
      // 整数文本保持精度。浮点比较沿用 Python 的双精度求值语义。
      if (!/[.eE]/.test(key.raw)) return 'n' + (key.raw === '-0' ? '0' : key.raw);
      const value = Number(key.raw);
      return 'n' + (Number.isInteger(value) ? BigInt(value).toString() : String(value));
    }
    case 'arr':
      return '(' + key.items.map((item) => pythonKeyIdentity(item, deadline)).join(',') + ')';
    case 'str':
      return 's' + JSON.stringify(key.value);
    case 'null':
      return 'None';
    case 'obj':
      return keyToString(key, deadline);
  }
}

function collectKeyDiagnostics(
  ir: JVal,
  source: SourceFormat,
  target: OutputLang,
  marks: Mark[],
  deadline: Deadline,
): DuplicateInfo | undefined {
  const keys: string[] = [];
  let count = 0;
  function walk(node: JVal): void {
    deadline.check();
    if (node.k === 'arr') for (const item of node.items) walk(item);
    if (node.k !== 'obj') return;
    const sourceKeys = new Map<string, { name: string; count: number }>();
    const targetKeys = (source !== 'python' || target !== 'python') && node.entries.some(({ key }) => key.k !== 'str')
      ? new Map<string, Set<string>>()
      : undefined;
    for (const { key, val } of node.entries) {
      const name = keyToString(key, deadline);
      const identity = source === 'python' && key.k !== 'str'
        ? pythonKeyIdentity(key, deadline)
        : key.k + ':' + name;
      const existing = sourceKeys.get(identity);
      if (existing) existing.count++;
      else sourceKeys.set(identity, { name, count: 1 });

      if (targetKeys) {
        const { line, col } = key.span;
        const encodeKey = target === 'python' ? encodePythonString : encodeJsonString;
        if (key.k !== 'str') {
          marks.push({ type: 'nonstring_key', line, col, before: name, after: encodeKey(name, deadline) });
        }
        const originals = targetKeys.get(name);
        if (originals && !originals.has(identity)) {
          marks.push({ type: 'key_collision', line, col, before: name, after: encodeKey(name, deadline) });
          originals.add(identity);
        } else if (!originals) {
          targetKeys.set(name, new Set([identity]));
        }
      }
      walk(val);
    }
    for (const value of sourceKeys.values()) {
      if (value.count > 1) {
        keys.push(value.name);
        count += value.count - 1;
      }
    }
  }
  walk(ir);
  return count === 0 ? undefined : { count, keys, ...(source === 'python' && target !== 'python' ? { source } : {}) };
}

export function convert(text: string, opts: ConvertOptions = {}): ConvertResult {
  const deadline = new Deadline(Date.now() + (opts.timeoutMs ?? 3000));
  const stats = computeStats(text);
  try {
    deadline.check(true);
    const result = convertWithDeadline(text, opts, deadline, stats);
    deadline.check(true);
    return result;
  } catch (e) {
    const source = opts.force ?? 'json';
    if (e instanceof ProcessingLimitError) {
      return {
        status: 'error', source, locked: !!opts.force, output: '',
        outputLang: outputLangFor(source, opts.target), values: [], fixes: [], stats,
        error: { kind: e.kind, line: e.line, col: e.col, message: e.message },
      };
    }
    if (!(e instanceof TimeoutError)) throw e;
    return {
      status: 'timeout', source, locked: !!opts.force, output: '',
      outputLang: outputLangFor(source, opts.target), values: [], fixes: [], stats,
      error: { kind: 'timeout', line: 1, col: 0, message: '转换超时，请拆分文本后重试' },
    };
  }
}

function convertWithDeadline(
  text: string,
  opts: ConvertOptions,
  deadline: Deadline,
  stats: ConvertResult['stats'],
  prefixMark?: Mark,
): ConvertResult {
  const emptyBase = (source: SourceFormat, locked: boolean): ConvertResult => ({
    status: 'empty',
    source,
    locked,
    output: '',
    outputLang: outputLangFor(source, opts.target),
    values: [],
    fixes: [],
    stats,
  });

  if (text.trim() === '') {
    return emptyBase(opts.force ?? 'json', !!opts.force);
  }

  const tokens = lex(text, { deadline, decodeStrings: false }).tokens;
  if (opts.strippedPrefix && text.startsWith(opts.strippedPrefix)) {
    // 会话里保存的前缀也需要重新校验，以免剥掉现有输入中的第一条记录。
    const candidate = findLogPrefix(text, tokens, deadline);
    if (candidate?.prefix === opts.strippedPrefix) {
      const result = convertWithDeadline(candidate.body, { ...opts, strippedPrefix: undefined, noPrefixHint: true }, deadline, stats, {
        type: 'prefix_stripped', line: 1, col: 0, before: candidate.prefix, after: '',
      });
      const offsetLine = computeStats(candidate.prefix).lines - 1;
      const offsetCol = candidate.start - Math.max(candidate.prefix.lastIndexOf('\r'), candidate.prefix.lastIndexOf('\n')) - 1;
      const original = <T extends { line: number; col: number }>(item: T): T => ({
        ...item, line: item.line + offsetLine, col: item.col + (item.line === 1 ? offsetCol : 0),
      });
      const error = result.error && original(result.error);
      if (error) {
        error.message = error.message.replace(/^第 \d+ 行第 \d+ 列/, '第 ' + error.line + ' 行第 ' + error.col + ' 列');
      }
      return {
        ...result, sourceOffset: candidate.start, error,
        fixes: result.fixes.map((fix, index) => index === 0 ? fix : original(fix)),
        keyConflict: result.keyConflict && original(result.keyConflict),
      };
    }
  }

  // 四个 parser 共享同一份 Token[]：空白/注释由 parser 内部按需忽略，
  // 这里不做任何预先过滤，避免二次扫描与偏移漂移。
  // v1.5 / D22：只有注释与空白时，解析器会在 need() 里报「内容不完整」——
  // 用户看到的是语法错误，但真实情况是「压根没有可转换的内容」。
  // 在判定/解析之前就按空态给出贴切文案，避免把空输入伪装成语法错误。
  if (significant(tokens).length === 0) {
    return {
      ...emptyBase(opts.force ?? 'json', !!opts.force),
      status: 'error',
      error: {
        kind: 'empty_content',
        line: 1,
        col: 0,
        message: '没有可转换的有效内容（仅含注释或空白）',
      },
    };
  }

  const detection = opts.force ? undefined : detect(tokens, text, deadline);
  const primary = opts.force ?? detection?.format ?? 'json';
  const formatScores = detection?.scores;
  const locked = !!opts.force;

  // FR-K1 严格档：只跑严格层、不跨格式回退 —— 语法偏差一律报错，不自动修复
  const strictOnly = opts.strictOnly ?? false;
  const order: SourceFormat[] = locked || strictOnly
    ? [primary]
    : [primary, ...fallbackOrder(primary)];
  let primaryError: ParseError | undefined;
  const strictModes = strictOnly ? [true] : [true, false];
  const lexMarks = prefixMark ? [prefixMark] : [];
  const commentMarks = tokens.filter((t) => t.type === 'comment').flatMap((t) => t.marks);

  parseFormats: for (const fmt of order) {
    for (const strict of strictModes) {
      try {
        const collectValues = (!opts.mapOverridesOnly || fmt === 'map')
          && (opts.collectValues !== false || !!opts.overrides?.size);
        const r = PARSERS[fmt](tokens, { strict, deadline, rawText: text, collectValues });
        const result = buildResult(
          r, fmt, locked, opts, stats,
          fmt !== primary ? primary : undefined,
          fmt !== 'map' ? [...lexMarks, ...commentMarks] : lexMarks,
          deadline,
        );
        return result.status === 'error' ? { ...result, formatScores } : result;
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        if (e.kind === 'unsupported_value') {
          primaryError = e;
          break parseFormats;
        }
        if (fmt === primary && (!primaryError || e.kind === 'multiple_values')) primaryError = e;
      }
    }
    if (primaryError?.kind === 'multiple_values') break;
  }

  let hint: PrefixHint | undefined;
  if (!opts.noPrefixHint && primaryError?.kind !== 'multiple_values' && primaryError?.kind !== 'unsupported_value') {
    const candidate = findLogPrefix(text, tokens, deadline);
    if (candidate) {
      const probe = convertWithDeadline(candidate.body, { ...opts, strippedPrefix: undefined, noPrefixHint: true }, deadline, stats);
      // 线程标签被其他格式兜住时，不能据此建议剥离。
      if (probe.status === 'ok' || probe.status === 'fixed') {
        hint = { prefix: candidate.prefix, body: candidate.body };
      }
    }
  }

  return {
    status: 'error',
    source: primary,
    locked,
    output: '',
    outputLang: outputLangFor(primary, opts.target),
    values: [],
    fixes: [],
    stats,
    prefixHint: hint,
    formatScores,
    error: primaryError
      ? { kind: primaryError.kind, line: primaryError.line, col: primaryError.col, message: primaryError.message }
      : { kind: 'unexpected_char', line: 1, col: 0, message: '第 1 行第 0 列：解析失败' },
  };
}

function buildResult(
  parsed: ParseOut,
  fmt: SourceFormat,
  locked: boolean,
  opts: ConvertOptions,
  stats: { lines: number; chars: number },
  fallbackFrom: SourceFormat | undefined,
  lexMarks: Mark[],
  deadline: Deadline,
): ConvertResult {
  const { ir, marks, values, valueIndexOmitted } = parsed;
  const sameFallback = opts.target === 'same' && sameTarget(fmt) === 'auto';
  const resolved: TargetFormat | 'auto' = sameFallback ? 'auto' : opts.target === 'same' ? sameTarget(fmt) : (opts.target ?? 'auto');
  const outLang = outputLangFor(fmt, resolved);
  const duplicates = collectKeyDiagnostics(ir, fmt, outLang, marks, deadline);
  const conflict = marks.find((mark) => mark.type === 'key_collision');
  const fixes = dedupeFixes(marksToFixes([...lexMarks, ...marks].filter(
    (mark) => mark.type !== 'optional_comma' || !(opts.strictOnly || outLang === 'python'),
  )));
  const overrides = !opts.mapOverridesOnly || fmt === 'map' ? opts.overrides : undefined;
  if (valueIndexOmitted && overrides?.size) {
    return {
      status: 'error', source: fmt, locked, output: '', outputLang: outLang, fixes, stats,
      ir, values, valueIndexOmitted,
      error: { kind: 'value_index_limit', line: 1, col: 0, message: '字段路径总长超限，无法应用类型调整。请拆分文档或清除覆盖后重试' },
    };
  }
  let output: string;
  try {
    output = serialize(applyOverrides(ir, values, overrides, deadline, outLang), outLang, fmt, opts, deadline);
  } catch (e) {
    if (!(e instanceof ParseError || e instanceof ProcessingLimitError)) throw e;
    return {
      status: 'error', source: fmt, locked, output: '', outputLang: outLang,
      ir, values, fixes, stats,
      error: { kind: e.kind, line: e.line, col: e.col, message: e.message },
    };
  }
  // 修正记录可能来自 lexer 层（如注释剥离），故以 fixes 是否为空为准，而非「走了第几层」
  const status: ConvertStatus = fallbackFrom ? 'fallback' : fixes.length > 0 ? 'fixed' : 'ok';
  return {
    status,
    source: fmt,
    locked,
    fallbackFrom,
    output,
    outputLang: outLang,
    resolvedTarget: resolved,
    sameTargetFallback: sameFallback || undefined,
    ir,
    values,
    ...(valueIndexOmitted ? { valueIndexOmitted } : {}),
    fixes,
    duplicates,
    keyConflict: conflict && { line: conflict.line, col: conflict.col, key: conflict.before },
    stats,
  };
}

/** 按目标语言选择序列化器（FR-A13 修订 / FR-A17 / FR-A18 / FR-A19） */
function serialize(ir: JVal, lang: OutputLang, source: SourceFormat, opts: ConvertOptions, deadline: Deadline): string {
  switch (lang) {
    case 'json':
      return toJson(ir, { compact: opts.compact, minify: opts.minify, deadline });
    case 'java':
      return toJavaEsc(ir, { compact: opts.compact, deadline });
    case 'python':
      return toPython(ir, { compact: opts.compact, deadline, preserveTypes: source === 'python' });
  }
}

export { lex, detect, toJson, toPython, toJavaEsc, ParseError, TimeoutError };
export type { JVal, SourceFormat, OutputLang, TargetFormat, ValueSlot, FixEntry, Token };

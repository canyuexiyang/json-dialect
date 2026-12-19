/**
 * JSON / Python 双模式递归下降解析器（评审 D-1：一次 token 化 + strict 开关）
 *
 * 两种格式共用同一份 Token 流与同一套递归下降骨架，
 * 仅「什么是合法的」的规则表不同 —— 这样 FR-B11 全格式回退零成本。
 *
 * strict = true ：严格按来源格式规范解析，任何偏差即失败
 * strict = false：放行 5 类异常（裸键名、引号互转、末尾逗号、注释、括号未闭合）并打 mark
 */

import type { JVal, ObjEntry, Span } from '../ir.js';
import { keyToString, makePath } from '../ir.js';
import { normalizeNumber, decodeStringBody, UnrepresentablePythonString } from '../escape.js';
import type { Mark, Token } from '../lexer.js';
import type { SourceFormat } from '../types.js';
import { ParseError, TimeoutError, errAt, type Deadline } from '../errors.js';
import { categoryOf, characterName, codeLabel, describeSpecial } from '../unicode.js';
import { lineBreakWidth } from '../lines.js';
import { checkFixBudget, MAX_DOCUMENT_DEPTH, ProcessingLimitError } from '../limits.js';
import { ValueIndex, type ValueSlot } from './valueIndex.js';
import { markControlRuns, markInvalidEscapes, validateTrivia } from './literalRepairs.js';
import { badJsonNumber, readJsonString } from './jsonDiagnostics.js';
import { stringPrefix } from './pythonSyntax.js';
import { decimalInteger, isRadixInteger } from '../pythonInteger.js';
export type { ValueSlot } from './valueIndex.js';

export interface ParseOptions {
  strict: boolean;
  fmt: SourceFormat;
  deadline?: Deadline;
  /** 最大嵌套深度（防栈溢出） */
  maxDepth?: number;
  /** 只有用户手动选择 Python 才允许顶层省略元组括号，避免自动合并多条记录。 */
  allowRootTuple?: boolean;
  /** 仅需要 IR（路径、对比、批量）时跳过值路径索引。 */
  collectValues?: boolean;
  /**
   * 原始输入文本。
   *
   * Map 语法无法由 Token 流无损还原 —— 裸词之间的空白是**有效内容**
   * （`{a=hello world}` 的值是 "hello world"，不是 "helloworld"），
   * 而 significant() 会滤掉空白 token。故 Map parser 需要直接拿原文扫描。
   */
  rawText?: string;
}

export interface ParseOut {
  ir: JVal;
  marks: Mark[];
  /** 结构路径 → 值，供类型覆盖与下拉定位（FR-C8 / D-2） */
  values: ValueSlot[];
  valueIndexOmitted?: boolean;
}

class Cursor {
  i = 0;
  constructor(public toks: Token[]) {}
  peek(o = 0): Token | undefined {
    return this.toks[this.i + o];
  }
  next(): Token | undefined {
    return this.toks[this.i++];
  }
  eof(): boolean {
    return this.i >= this.toks.length;
  }
}

function spanFrom(a: Token | undefined, b: Token | undefined): Span {
  if (!a) return { start: 0, end: 0, line: 1, col: 0 };
  return { start: a.start, end: b ? b.end : a.end, line: a.line, col: a.col };
}

const TRUE_WORDS = new Set(['true', 'True', 'TRUE']);
const FALSE_WORDS = new Set(['false', 'False', 'FALSE']);
const NULL_WORDS = new Set(['null', 'Null', 'NULL', 'none', 'None', 'NONE', 'nil', 'Nil']);
const NAN_WORDS = new Set(['nan', 'NaN', 'NAN', 'inf', 'Inf', 'INF', 'Infinity', 'infinity', 'INFINITY']);
/** 带符号的非 JSON 数值：-inf / +nan 等（FR-A15） */
const SIGNED_NAN = /^[+-](nan|inf|infinity)$/i;
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const PYTHON_NUMBER = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;

function hashableKey(node: JVal): boolean {
  if (node.k === 'obj') return false;
  return node.k !== 'arr' || (node.tuple === true && node.items.every(hashableKey));
}

function hasRootComma(tokens: Token[], deadline?: Deadline): boolean {
  let depth = 0;
  for (const t of tokens) {
    deadline?.check();
    if (t.type !== 'punct') continue;
    if ('[{('.includes(t.raw)) depth++;
    else if (']})'.includes(t.raw)) depth--;
    else if (t.raw === ',' && depth === 0) return true;
  }
  return false;
}

function mk(
  type: Mark['type'],
  t: Token | undefined,
  before: string,
  after: string,
): Mark {
  return { type, line: t?.line ?? 1, col: t?.col ?? 0, before, after };
}

/** 报错文案里的片段截断，避免超长文本撑爆提示条 */
function clipSnippet(s: string): string {
  const one = s.replace(/\n/g, '\\n');
  return describeSpecial(one.length > 16 ? one.slice(0, 16) + '…' : one);
}

export function parseValue(
  toks: Token[],
  opts: ParseOptions,
): ParseOut {
  const marks: Mark[] = [];
  const index = new ValueIndex(opts.collectValues);
  const strict = opts.strict;
  const isPy = opts.fmt === 'python';
  validateTrivia(toks, isPy, strict, marks);
  const c = new Cursor(toks.filter(t => {
    if (t.type === 'ws' || t.type === 'comment') return false;
    // 仅对完整的结构空白容错。引号内的空白、零宽字符和相邻裸值均原样交给解析器。
    if (!strict && t.type === 'invalid' && /^\s+$/.test(t.raw)) {
      checkFixBudget(marks.length + 1);
      marks.push(mk('invalid_space', t, t.raw, ''));
      return false;
    }
    return true;
  }));
  const bareTuple = isPy && opts.allowRootTuple && hasRootComma(c.toks, opts.deadline);
  const maxDepth = (opts.maxDepth ?? MAX_DOCUMENT_DEPTH) - (bareTuple ? 1 : 0);

  function sameLine(left: Token, right: Token): boolean {
    if (left.line === right.line) return true;
    return opts.rawText !== undefined && !/[\r\n]/.test(opts.rawText.slice(left.end, right.start));
  }

  const die = (kind: ParseError['kind'], t?: Token, detail?: string): never => {
    if (t?.type === 'invalid') {
      const cp = t.raw.codePointAt(0)!;
      const char = String.fromCodePoint(cp);
      const punctuation: Record<string, string> = {
        '，': ',', '：': ':', '“': '"', '”': '"', '‘': "'", '’': "'", '［': '[', '］': ']', '｛': '{', '｝': '}',
      };
      const replacement = punctuation[char];
      const reason = replacement ? '找到 ' + char + '，请检查是否应使用 ' + replacement
        : categoryOf(cp) ? characterName(cp) + '，请检查此处的不可见字符' : '无法识别的字符 ' + char;
      throw errAt('unexpected_char', { ...t, end: t.start + char.length }, codeLabel(cp) + ' ' + reason);
    }
    if (t) throw errAt(kind, t, detail);
    const last = toks.at(-1);
    const start = last?.start ?? 0;
    const text = opts.rawText ?? last?.raw ?? '';
    const end = opts.rawText?.length ?? last?.end ?? 0;
    let line = last?.line ?? 1;
    let col = last?.col ?? 0;
    for (let i = opts.rawText === undefined ? 0 : start; i < text.length; i++) {
      opts.deadline?.check();
      const width = lineBreakWidth(text, i);
      if (width) {
        i += width - 1;
        line++;
        col = 0;
      } else col++;
    }
    throw new ParseError(kind, line, col, detail, { start: end, end, line, col });
  };
  /** 断言守卫：`if (!t) die(...)` 之后 TS 仍认为 t 可能为 undefined，需显式收窄 */
  const need = (t: Token | undefined, kind: ParseError['kind'], detail?: string): Token => {
    return t ?? die(kind, undefined, detail);
  };

  function collect(node: JVal, path: string): void {
    opts.deadline?.check();
    if (node.k === 'obj') {
      const counts = new Map<string, number>();
      for (const e of node.entries) {
        if (!index.enabled) break;
        const key = keyToString(e.key, opts.deadline);
        const occurrence = counts.get(key) ?? 0;
        counts.set(key, occurrence + 1);
        collect(e.val, makePath(path, key, occurrence));
      }
    } else if (node.k === 'arr') {
      for (let i = 0; i < node.items.length && index.enabled; i++) {
        collect(node.items[i], makePath(path, i));
      }
    } else {
      const spelling = isPy && node.k === 'num' ? opts.rawText?.slice(node.span.start, node.span.end) : undefined;
      index.add(node, path, spelling);
    }
  }

  function stringValue(t: Token, raw = false): string {
    if (raw && !t.closed) return die('unclosed_quote', t, 'Python 原始字符串引号未闭合');
    if (strict && (t.closed === false || t.marks.some((m) => m.type === 'quote_fixed'))) {
      return die('unclosed_quote', t);
    }
    if (strict && !isPy && (t.quote !== '"' || t.triple)) {
      return die('unclosed_quote', t, 'JSON 字符串应使用双引号');
    }
    if (!strict && !isPy && (t.quote !== '"' || t.triple)) {
      marks.push(mk('quote_normalized', t, t.raw, '双引号字符串'));
    }
    if (t.marks.length) marks.push(...t.marks);
    if (strict && !isPy) return readJsonString(t);
    try {
      const body = t.body ?? t.raw.slice(t.triple ? 3 : 1, t.closed === false ? undefined : t.triple ? -3 : -1);
      // Python 在词法阶段统一源码换行；字面量中的反斜杠 r 仍需解码成 CR。
      const content = isPy ? body.replace(/\r\n?/g, '\n') : body;
      if (raw) return content;
      if (!isPy) markControlRuns(t, content, marks, opts.deadline);
      return decodeStringBody(content, isPy ? 'python' : 'json', strict, opts.deadline, {
        preservePythonCodePoints: isPy,
        onInvalidEscape: markInvalidEscapes(t, content, marks, opts.deadline),
      });
    } catch (e) {
      if (e instanceof TimeoutError || e instanceof ProcessingLimitError) throw e;
      if (e instanceof UnrepresentablePythonString || (e instanceof Error && e.message.includes('Unicode 名称'))) {
        return die('unsupported_value', t, e.message);
      }
      return die('bad_value', t, '字符串转义无效');
    }
  }

  function startsString(): boolean {
    return c.peek()?.type === 'string' || (isPy && !!stringPrefix(c.peek(), c.peek(1)));
  }

  function readString(depth: number, key = false): JVal {
    const start = c.peek()!;
    if (!isPy) {
      c.next();
      return { k: 'str', value: stringValue(start), span: spanFrom(start, start) };
    }
    let last: Token;
    let value = '';
    let joined = false;
    let high = false;
    do {
      opts.deadline?.check();
      const prefix = stringPrefix(c.peek(), c.peek(1));
      if (prefix && prefix !== 'r' && prefix !== 'u') {
        return die('unsupported_value', c.peek(), prefix.includes('f')
          ? '不执行 Python 字符串插值，请提供已求值的纯文本'
          : 'Python 字节串没有对应的 JSON 字符串类型，请先按已知编码解码');
      }
      const head = c.peek()!;
      if (prefix) c.next();
      last = c.next()!;
      const part = stringValue(last, prefix === 'r');
      if (prefix) marks.push(mk('string_prefix', head, head.raw + last.raw, JSON.stringify(part)));
      // Python 可以把两个代理字符分别放在相邻字面量里。拼接后不可误合为一个码点。
      if (high && /^[\udc00-\udfff]/.test(part)) {
        return die('unsupported_value', head, '相邻的 Python Unicode 代理字符无法无损表示');
      }
      if (part) high = /[\ud800-\udbff]$/.test(part);
      value += part;
      if (!startsString()) break;
      const next = c.peek()!;
      // 只有容器内可以跨物理行连接。根级多条 JSON/Python 记录不得丢失分界。
      if (depth === 0 && !sameLine(last, next)) break;
      // 宽松档的缺逗号对象仍可保留后一个键。
      if (!strict && !key && c.peek(stringPrefix(next, c.peek(1)) ? 2 : 1)?.raw === ':') break;
      joined = true;
    } while (true);
    if (joined) marks.push(mk('string_joined', start, opts.rawText?.slice(start.start, last.end) ?? start.raw, JSON.stringify(value)));
    return { k: 'str', value, span: spanFrom(start, last) };
  }

  function numberValue(t: Token): string {
    const raw = t.numRaw ?? t.raw;
    if (isPy && isRadixInteger(raw)) {
      const normalized = decimalInteger(raw, spanFrom(t, t), opts.deadline);
      marks.push(mk('number_normalized', t, t.raw, normalized));
      return normalized;
    }
    if (strict && !isPy && !JSON_NUMBER.test(raw)) {
      throw badJsonNumber(t);
    }
    if (isPy && !PYTHON_NUMBER.test(raw)) return die('bad_value', t, 'Python 数字格式无效');
    const digits = isPy ? raw.replace(/_/g, '') : raw;
    if (strict && isPy && /^[+-]?0+[1-9]\d*$/.test(digits)) {
      return die('bad_value', t, 'Python 整数不能有前导零');
    }
    try {
      const normalized = normalizeNumber(digits);
      // v1.6 / N10：严格档也必须「修正可见」——原先只在 !strict 记 mark，
      // 导致 Python 严格档把 .5 静默改成 0.5 却报告 status=ok / fixes=0。
      if (normalized !== t.raw) marks.push(mk('number_normalized', t, t.raw, normalized));
      return normalized;
    } catch {
      return die('bad_value', t, '数字格式无效');
    }
  }

  function startsNumber(depth: number): boolean {
    const token = c.peek();
    if (token?.type === 'number') return true;
    if (!isPy || !token || (token.raw !== '-' && token.raw !== '+')) return false;
    const next = c.peek(1);
    return next?.type === 'number' && !/^[+-]/.test(next.raw) && (depth > 0 || next.line === token.line);
  }

  function readNumber(): JVal {
    const first = c.next()!;
    if (first.type === 'number') return { k: 'num', raw: numberValue(first), span: spanFrom(first, first) };
    const digits = c.next()!;
    const numRaw = first.raw + digits.raw;
    const raw = opts.rawText?.slice(first.start, digits.end) ?? numRaw;
    const token: Token = { ...first, type: 'number', end: digits.end, raw, numRaw };
    return { k: 'num', raw: numberValue(token), span: spanFrom(first, digits) };
  }

  function parseNode(depth: number): JVal {
    if (depth > maxDepth) {
      return die('unexpected_token', c.peek(), '嵌套过深');
    }
    opts.deadline?.check();
    const t = need(c.peek(), 'unexpected_token', '内容不完整');

    // ---- 对象 ----
    if (t.type === 'punct' && t.raw === '{') {
      const open = c.next()!;
      const entries: ObjEntry[] = [];
      let closed = false;
      while (!c.eof()) {
        const p = c.peek();
        if (p?.type === 'punct' && p.raw === '}') {
          c.next();
          closed = true;
          break;
        }
        // 末尾多余逗号
        if (p?.type === 'punct' && p.raw === ',') {
          c.next();
          const after = c.peek();
          if (after?.type === 'punct' && after.raw === '}') {
            if (strict) die('unexpected_token', p, '多余逗号');
            marks.push(mk('trailing_comma', p, ',', ''));
            c.next();
            closed = true;
            break;
          }
          if (strict) die('unexpected_token', p, '多余逗号');
          marks.push(mk('trailing_comma', p, ',', ''));
          continue;
        }
        // 键
        const keyTok = c.peek()!;
        let key: JVal;
        if (startsString()) {
          key = readString(depth + 1, true);
        } else if (keyTok.type === 'ident' || startsNumber(depth + 1)) {
          // 裸键名（FR-D3：键名补引号）
          if (keyTok.type !== 'ident') {
            if (strict && !isPy) die('bad_value', keyTok, 'JSON 键必须是字符串');
            key = readNumber();
          } else {
            const w = keyTok.raw;
            // True/False/None 是合法 Python 键，字符串化由实际目标决定。
            if (isPy && (w === 'True' || w === 'False' || w === 'None')) {
              c.next();
              key = w === 'None' ? { k: 'null', span: spanFrom(keyTok, keyTok) } : { k: 'bool', value: w === 'True', span: spanFrom(keyTok, keyTok) };
            } else {
              if (strict) die('unexpected_token', keyTok, '键名缺少引号');
              c.next();
              key = { k: 'str', value: w, span: spanFrom(keyTok, keyTok) };
              // v1.5.1 / N21：修正条的 after 示意用双引号（序列化器默认输出标准 JSON 键），
              // 原先写单引号与实际输出对不上。
              marks.push(mk('key_quoted', keyTok, w, `"${w}"`));
            }
          }
        } else if (keyTok.type === 'punct' && keyTok.raw === '(') {
          if (strict && !isPy) die('bad_value', keyTok, 'JSON 键必须是字符串');
          key = parseNode(depth + 1);
          if (!hashableKey(key)) die('bad_value', keyTok, 'Python 字典键包含不可哈希的值');
        } else {
          return die('unexpected_token', keyTok, '键名位置无效');
        }

        // 分隔符 : 或 =
        const sep = c.peek();
        if (sep?.type === 'punct' && (sep.raw === ':' || sep.raw === '=')) {
          c.next();
          if (strict && sep.raw === '=') {
            die('missing_colon', sep, '应使用 : 分隔');
          }
          if (sep.raw === '=') marks.push(mk('separator_fixed', sep, '=', ':'));
        } else {
          die('missing_colon', sep, '缺少键值分隔符');
        }

        const val = parseNode(depth + 1);
        entries.push({ key, val });

        // 逗号或结束
        const nx = c.peek();
        if (nx?.type === 'punct' && nx.raw === ',') {
          c.next();
          // 末尾多余逗号：逗号之后紧跟 } （AC-17/AC-18）
          const afterComma = c.peek();
          if (afterComma?.type === 'punct' && afterComma.raw === '}') {
            if (strict && !isPy) die('unexpected_token', nx, '多余逗号');
            marks.push(mk(isPy ? 'optional_comma' : 'trailing_comma', nx, ',', ''));
            c.next();
            closed = true;
            break;
          }
          continue;
        }
        if (nx?.type === 'punct' && nx.raw === '}') {
          c.next();
          closed = true;
          break;
        }
        if (nx === undefined) {
          if (strict) die('missing_bracket', undefined, '缺少右花括号');
          marks.push(mk('bracket_closed', c.peek(-1), '', '}'));
          closed = true;
          break;
        }
        // 缺少逗号但直接跟了下一个键 → 宽松模式放行
        if (!strict) {
          marks.push(mk('missing_comma', nx, '', ','));
          continue;
        }
        die('unexpected_token', nx, '缺少逗号');
      }
      if (!closed) {
        if (strict) die('missing_bracket', undefined, '缺少右花括号');
        marks.push(mk('bracket_closed', c.peek(-1), '', '}'));
      }
      return { k: 'obj', entries, span: spanFrom(open, c.peek(-1)) };
    }

    // ---- 数组 / 元组 ----
    if (t.type === 'punct' && (t.raw === '[' || t.raw === '(')) {
      const open = c.next()!;
      const openCh = t.raw;
      if (strict && !isPy && openCh === '(') die('unexpected_token', t, 'JSON 不支持元组');
      const closeCh = openCh === '[' ? ']' : ')';
      const items: JVal[] = [];
      let closed = false;
      let comma = false;
      while (!c.eof()) {
        const p = c.peek();
        if (p?.type === 'punct' && p.raw === closeCh) {
          c.next();
          closed = true;
          break;
        }
        if (p?.type === 'punct' && p.raw === ',') {
          c.next();
          const after = c.peek();
          if (after?.type === 'punct' && after.raw === closeCh) {
            if (strict) die('unexpected_token', p, '多余逗号');
            marks.push(mk('trailing_comma', p, ',', ''));
            c.next();
            closed = true;
            break;
          }
          if (strict) die('unexpected_token', p, '多余逗号');
          marks.push(mk('trailing_comma', p, ',', ''));
          continue;
        }
        items.push(parseNode(depth + 1));
        const nx = c.peek();
        if (nx?.type === 'punct' && nx.raw === ',') {
          comma = true;
          c.next();
          // 末尾多余逗号：逗号之后紧跟闭合符（AC-17/AC-18）
          const afterComma = c.peek();
          if (afterComma?.type === 'punct' && afterComma.raw === closeCh) {
            if (strict && !isPy) die('unexpected_token', nx, '多余逗号');
            if (openCh !== '(' || items.length !== 1) {
              marks.push(mk(isPy ? 'optional_comma' : 'trailing_comma', nx, ',', ''));
            }
            c.next();
            closed = true;
            break;
          }
          continue;
        }
        if (nx?.type === 'punct' && nx.raw === closeCh) {
          c.next();
          closed = true;
          break;
        }
        if (nx === undefined) {
          if (strict) die('missing_bracket', undefined, `缺少${closeCh === ']' ? '右方括号' : '右括号'}`);
          marks.push(mk('bracket_closed', c.peek(-1), '', closeCh));
          closed = true;
          break;
        }
        if (!strict) {
          marks.push(mk('missing_comma', nx, '', ','));
          continue;
        }
        die('unexpected_token', nx, '缺少逗号');
      }
      if (!closed) {
        if (strict) die('missing_bracket', undefined, `缺少${closeCh === ']' ? '右方括号' : '右括号'}`);
        marks.push(mk('bracket_closed', c.peek(-1), '', closeCh));
      }
      // FR-A5：Python 元组 → JSON 数组（arr 已统一表示）
      if (isPy && openCh === '(' && items.length === 1 && !comma) return items[0];
      return { k: 'arr', items, span: spanFrom(open, c.peek(-1)), ...(openCh === '(' ? { tuple: true } : {}) };
    }

    // ---- 字符串 ----
    if (startsString()) return readString(depth);

    // ---- 数字 ----
    if (startsNumber(depth)) return readNumber();

    // ---- 标识符 ----
    if (t.type === 'ident') {
      const w = t.raw;
      c.next();
      if (TRUE_WORDS.has(w)) {
        if (strict && opts.fmt === 'json' && w !== 'true') die('bad_value', t, 'JSON 布尔应为 true');
        if (strict && isPy && w !== 'True') die('bad_value', t, 'Python 字面量应为 True');
        if (!strict && w !== (isPy ? 'True' : 'true')) marks.push(mk('literal_normalized', t, w, isPy ? 'True' : 'true'));
        return { k: 'bool', value: true, span: spanFrom(t, t) };
      }
      if (FALSE_WORDS.has(w)) {
        if (strict && opts.fmt === 'json' && w !== 'false') die('bad_value', t, 'JSON 布尔应为 false');
        if (strict && isPy && w !== 'False') die('bad_value', t, 'Python 字面量应为 False');
        if (!strict && w !== (isPy ? 'False' : 'false')) marks.push(mk('literal_normalized', t, w, isPy ? 'False' : 'false'));
        return { k: 'bool', value: false, span: spanFrom(t, t) };
      }
      if (NULL_WORDS.has(w)) {
        if (strict && opts.fmt === 'json' && w !== 'null') die('bad_value', t, 'JSON 空值应为 null');
        if (strict && isPy && w !== 'None') die('bad_value', t, 'Python 字面量应为 None');
        if (!strict && w !== (isPy ? 'None' : 'null')) marks.push(mk('literal_normalized', t, w, isPy ? 'None' : 'null'));
        return { k: 'null', span: spanFrom(t, t) };
      }
      if (NAN_WORDS.has(w) || SIGNED_NAN.test(w)) {
        // FR-A15：NaN / Infinity / -Infinity → null
        if (strict) die('bad_value', t, `${w} 不是合法字面量`);
        marks.push(mk('nan_converted', t, w, 'null'));
        return { k: 'null', span: spanFrom(t, t) };
      }
      return die('unexpected_char', t, `无法识别的字面量 ${clipSnippet(w)}`);
    }

    return die('unexpected_char', t, `无法识别的字符 ${clipSnippet(t.raw)}`);
  }

  let root = parseNode(0);
  if (bareTuple && c.peek()?.raw === ',') {
    const items = [root];
    while (c.peek()?.raw === ',') {
      const comma = c.next()!;
      if (!sameLine(c.peek(-2)!, comma)) die('unexpected_token', comma, '顶层元组跨行需要括号');
      if (c.eof()) break;
      if (!sameLine(comma, c.peek()!)) die('multiple_values', c.peek(), '顶层元组跨行需要括号');
      items.push(parseNode(0));
    }
    root = { k: 'arr', items, tuple: true, span: spanFrom(c.toks[0], c.peek(-1)) };
  }

  // 尾部残留（FR-D11）：主干结构解析完成后仍有未消费 token → 一律报错，绝不静默丢弃。
  //
  // 历史缺陷：这里曾无条件 push 一条 `trailing_comma` 修正后继续返回成功，
  // 导致 `2024-01-01 12:00:00 INFO {"a":1}` 输出成 `2024-01-01`、
  // `{"a":1}\n{"b":2}` 只输出第一个对象，而状态却报「已自动修正」—— 静默丢数据。
  // 「能救就救」只适用于**同一个值内部的语法残缺**，丢弃额外的值不是修复。
  if (!c.eof()) {
    const rest = c.peek()!;
    // 区分两种形态：并列多个值（JSON Lines）vs 单纯尾部垃圾
    const isAnotherValue = rest.type === 'string' && rest.closed || rest.type === 'number' ||
      rest.type === 'punct' && (rest.raw === '{' || rest.raw === '[' || rest.raw === '(') ||
      rest.type === 'ident' && (TRUE_WORDS.has(rest.raw) || FALSE_WORDS.has(rest.raw) || NULL_WORDS.has(rest.raw));
    if (isAnotherValue) {
      die('multiple_values', rest, '本工具一次只处理一个值');
    }
    die('trailing_content', rest, `多余内容「${clipSnippet(rest.raw)}」`);
  }

  if (index.enabled) collect(root, '');
  opts.deadline?.check(true);
  return { ir: root, marks, ...index.finish() };
}

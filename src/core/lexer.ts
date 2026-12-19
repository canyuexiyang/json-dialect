/**
 * 统一 tokenizer（技术评审 §5.1 / D-1）
 *
 * 核心架构约束：
 *  - **一次扫描**，产出带 {line, col, marks} 的 Token 流
 *  - 四种来源格式的 parser 与 detect 打分器共享同一份流（FR-B3 / FR-B11）
 *  - 绝不做「多轮重写文本再解析」——那会导致修复顺序依赖与行列漂移
 */

import { decodeStringBody } from './escape.js';
import type { Deadline } from './errors.js';
import { lineBreakWidth } from './lines.js';
import { MAX_DOCUMENT_TOKENS, ProcessingLimitError } from './limits.js';

export type TokenType =
  | 'punct' // { } [ ] ( ) , : =
  | 'string' // 字符串字面量（单引号或双引号）
  | 'number'
  | 'ident' // 裸标识符：true/True/nan/foo...
  | 'comment' // Python # 行注释
  | 'ws'
  | 'invalid'; // 无法识别的字符

/** 该 token 生成时触发的「容忍修复」（评审 D-1） */
export type MarkType =
  | 'number_normalized'
  | 'python_long_integer'
  | 'quote_normalized'
  | 'string_joined'
  | 'string_prefix'
  | 'literal_normalized'
  | 'separator_fixed'
  | 'quote_fixed' // 单/双引号互转补齐或引号未闭合
  | 'key_quoted' // 裸键名补引号
  | 'trailing_comma' // 删除末尾多余逗号
  | 'optional_comma' // 跨语言转换时移除合法的可选尾逗号
  | 'missing_comma' // 补充缺失的逗号（两个条目之间）
  | 'tail_ignored' // 忽略主干结构之后的残留内容
  | 'prefix_stripped' // 剥离主干结构之前的日志前缀（FR-D14）
  | 'comment_stripped' // 剥离 # 注释
  | 'bracket_closed' // 补齐缺失的右括号
  | 'nan_converted' // NaN / Infinity → null（FR-A15）
  | 'nonstring_key' // 非字符串键转字符串（FR-A16）
  | 'string_edge' // 字符串边界容错（越过未闭合引号继续扫描）
  | 'invalid_space' // 非法结构空白
  | 'control_escaped' // 字符串内的原始控制字符
  | 'escape_normalized' // 转义序列规范化
  | 'key_collision' // 转换后不同键具有相同的目标名称
  | 'escaped_quote'; // 字符串内引号转义

export interface Mark {
  type: MarkType;
  line: number;
  col: number;
  before: string;
  after: string;
}

export interface Token {
  type: TokenType;
  /** 原始文本（字符串为 body，未反转义） */
  raw: string;
  /** 字符串的引号字符；非字符串为 null */
  quote?: '"' | "'" | null;
  /** 反转义后的字符串值（仅 string） */
  value?: string;
  /** 数字原始 token（仅 number，FR-A11 透传） */
  numRaw?: string;
  /** 三引号字符串标记 */
  triple?: boolean;
  body?: string;
  closed?: boolean;
  start: number;
  end: number;
  line: number; // 1-based
  col: number; // 0-based
  marks: Mark[];
}

const PUNCT = new Set(['{', '}', '[', ']', '(', ')', ',', ':', '=']);
const NUM_START = /[0-9]/;
const NUM_BODY = /[0-9eE_+\-.]/;
const IDENT_START = /[A-Za-z_$@]/;
const IDENT_BODY = /[A-Za-z0-9_$@.]/;

export interface LexOptions {
  /** 是否允许 Python `#` 注释（Python / Map 模式开启） */
  allowComment?: boolean;
  /** 解析器按实际方言解码时跳过预解码。单独调用 lex 默认仍提供 token.value。 */
  decodeStrings?: boolean;
  deadline?: Deadline;
}

/**
 * 行列跟踪器。
 *
 * 性能关键：不用「每次从头扫到 i」的实现（O(n²)，500 行文本会退化到数百毫秒），
 * 改为在 lex 主循环中随字符推进增量维护 line/lineStart，查询是 O(1)。
 */
class LineTracker {
  line = 1;
  lineStart = 0;
  /** 遇到换行时调用 */
  newline(at: number): void {
    this.line++;
    this.lineStart = at + 1;
  }
  /** 字符偏移 → {line, col}（1-based line，0-based col） */
  pos(i: number): { line: number; col: number } {
    return { line: this.line, col: i - this.lineStart };
  }
}

export interface LexResult {
  tokens: Token[];
  marks: Mark[];
}

/**
 * 扫描文本产出 Token 流。仅在超过资源预算时抛异常。无法识别的字符产出 invalid token，
 * 由 parser 决定在 strict 模式下报错还是在 lenient 模式下忽略。
 */
export function lex(text: string, opts: LexOptions = {}): LexResult {
  const allowComment = opts.allowComment ?? true;
  const tokens: Token[] = [];
  const marks: Mark[] = [];
  const lt = new LineTracker();
  let i = 0;

  const push = (
    type: TokenType,
    start: number,
    raw: string,
    extra: Partial<Token> = {},
    mk: Mark[] = [],
  ) => {
    const { line: ln, col } = lt.pos(start);
    if (tokens.length >= MAX_DOCUMENT_TOKENS) throw new ProcessingLimitError('token_limit', ln, col);
    tokens.push({
      type,
      raw,
      start,
      end: start + raw.length,
      line: ln,
      col,
      marks: mk,
      ...extra,
    });
    marks.push(...mk);
  };

  while (i < text.length) {
    opts.deadline?.check();
    const ch = text[i];

    // BOM（U+FEFF）：直接跳过，不产出 token（AC-57 / F3）。
    // 不能改写 text 后再扫描 —— 那会让所有 start 偏移整体前移，
    // 与「日志前缀剥离按 start 截取原文」的逻辑对不上。
    if (ch === '\uFEFF' && i === 0) {
      i++;
      continue;
    }

    // 换行：增量维护行列（O(1)，不回扫）
    const lineBreak = lineBreakWidth(text, i);
    if (lineBreak) {
      i += lineBreak;
      lt.newline(i - 1);
      continue;
    }

    // 空白
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
      const s = i;
      while (i < text.length && /[ \t\f\v]/.test(text[i])) { opts.deadline?.check(); i++; }
      push('ws', s, text.slice(s, i));
      continue;
    }

    // 注释（Python # 行注释）
    if (ch === '#' && allowComment) {
      const s = i;
      while (i < text.length && !lineBreakWidth(text, i)) { opts.deadline?.check(); i++; }
      const raw = text.slice(s, i);
      const pos = lt.pos(s);
      const mk: Mark[] = [
        {
          type: 'comment_stripped',
          line: pos.line,
          col: pos.col,
          before: raw,
          after: '',
        },
      ];
      push('comment', s, raw, {}, mk);
      continue;
    }

    // 标点
    if (PUNCT.has(ch)) {
      push('punct', i, ch);
      i++;
      continue;
    }

    // 数字：可能是 -1、1e5、.5、1.
    // 注意：符号后必须紧跟数字才认定为数字，否则 `-inf` 会被切成 `-` + `inf`（FR-A15 需识别为 ident）
    if (
      NUM_START.test(ch) ||
      ((ch === '-' || ch === '+') &&
        (NUM_START.test(text[i + 1] ?? '') || (text[i + 1] === '.' && NUM_START.test(text[i + 2] ?? '')))) ||
      (ch === '.' && /[0-9]/.test(text[i + 1] ?? ''))
    ) {
      const s = i;
      const digits = ch === '-' || ch === '+' ? i + 1 : i;
      if (text[digits] === '0' && /[xXoObB]/.test(text[digits + 1] ?? '')) {
        // 无效的后缀也留给同一个词元报错，绝不把 0x… 拆成多个并列值。
        i = digits + 2;
        while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) { opts.deadline?.check(); i++; }
        const raw = text.slice(s, i);
        push('number', s, raw, { numRaw: raw });
        continue;
      }
      i++;
      while (i < text.length && NUM_BODY.test(text[i])) {
        opts.deadline?.check();
        // 允许 e/E 后跟 +/-，但不允许连续多个符号造成误吞
        i++;
      }
      // 回退尾部孤立符号（如 `1-` 不应把 - 吞进数字）
      while (i > s + 1 && /[+\-]/.test(text[i - 1])) { opts.deadline?.check(); i--; }
      let raw = text.slice(s, i);
      push('number', s, raw, { numRaw: raw });
      continue;
    }

    // 字符串（含三引号）
    if (ch === '"' || ch === "'") {
      const s = i;
      const startPos = lt.pos(s);
      const q = ch as '"' | "'";
      const tripleQ = text.slice(i, i + 3) === q + q + q;
      const qLen = tripleQ ? 3 : 1;
      let j = i + qLen;
      let closed = false;
      const mk: Mark[] = [];
      while (j < text.length) {
        opts.deadline?.check();
        const c = text[j];
        if (c === '\\') {
          j++;
          if (j === text.length) break;
          const width = lineBreakWidth(text, j);
          j += width || 1;
          if (width) lt.newline(j - 1);
          continue;
        }
        if (c === q) {
          if (tripleQ && text.slice(j, j + 3) === q + q + q) {
            j += 3;
            closed = true;
            break;
          }
          if (!tripleQ) {
            j++;
            closed = true;
            break;
          }
          j++;
          continue;
        }
        const width = lineBreakWidth(text, j);
        if (width && !tripleQ) {
          // 单行字符串遇到换行 → 未闭合，容错继续（标记）
          const p = lt.pos(j);
          mk.push({
            type: 'quote_fixed',
            line: p.line,
            col: p.col,
            before: '(未闭合引号)',
            after: '(容错闭合)',
          });
          break;
        }
        // 三引号字符串可跨行：同步推进行列，否则后续 token 的行号会漂移
        j += width || 1;
        if (width) lt.newline(j - 1);
      }
      const raw = text.slice(s, j);
      const body = text.slice(s + qLen, closed ? j - qLen : j);
      if (!closed) {
        mk.push({
          type: 'quote_fixed',
          ...startPos,
          before: '(未闭合引号)',
          after: '(已容错闭合)',
        });
      }
      const value = opts.decodeStrings === false ? undefined : decodeStringBody(body, 'python', false, opts.deadline);
      push('string', s, raw, { ...startPos, quote: q, body, closed, value, triple: tripleQ }, mk);
      i = j;
      continue;
    }

    // 标识符（含前导符号的 -inf / -Infinity / +nan，供 FR-A15 识别）
    if (
      IDENT_START.test(ch) ||
      ((ch === '-' || ch === '+') && IDENT_START.test(text[i + 1] ?? ''))
    ) {
      const s = i;
      if (ch === '-' || ch === '+') i++;
      while (i < text.length && IDENT_BODY.test(text[i])) { opts.deadline?.check(); i++; }
      push('ident', s, text.slice(s, i));
      continue;
    }

    // Map 中的中文裸值由原文解析，词法层不必为每个 UTF-16 单元创建对象。
    // JSON/Python 仍会在第一个无法识别的位置报错。分隔符、引号及换行均为 ASCII。
    const start = i++;
    if (ch.charCodeAt(0) >= 128) {
      while (i < text.length && text.charCodeAt(i) >= 128) { opts.deadline?.check(); i++; }
    }
    push('invalid', start, text.slice(start, i));
  }

  return { tokens, marks };
}

/** 过滤掉空白与注释，得到「有意义」的 token 流 */
export function significant(tokens: Token[]): Token[] {
  return tokens.filter((t) => t.type !== 'ws' && t.type !== 'comment');
}

/** 兼容旧调用：只返回 tokens */
export function tokenize(text: string, opts?: LexOptions): Token[] {
  return lex(text, opts).tokens;
}

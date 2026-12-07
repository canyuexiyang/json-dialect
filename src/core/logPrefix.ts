/**
 * 日志前缀定位（FR-D13）
 *
 * 典型输入：`2024-01-01 12:00:00 INFO {"a":1}`、`ERROR com.foo.Bar - {"a":1}`。
 *
 * 【实现要点：必须复用 lexer Token 流，不要写正则】
 * 实测过纯正则方案：`ERROR com.foo.Bar - {...}` 的 logger 名会漏剥，
 * 各种前缀形态穷举不完。而 Token 流天然带 start/line/col，
 * 定位结构起始 token 即可拿到精确偏移，零额外成本。
 */

import { lex, type Token } from './lexer.js';
import type { Deadline } from './errors.js';

export interface LogPrefix {
  /** 被剥离的前缀原文 */
  prefix: string;
  /** 剥离后的主体文本 */
  body: string;
  /** 结构起始处的偏移（= prefix.length） */
  start: number;
}

/** 形如 `[2024-01-01 12:00:00]` / `[http-nio-8080-exec-3]` 的方括号段 */
const BRACKET_SEGMENT = /^\s*\[[^\]]*\]\s*/;

/**
 * 判断某个 `[` token 是「数组起点」还是「日志里的方括号段」。
 *
 * 这是唯一需要正则的地方，且只做**排除**判断、不做前缀识别：
 * 时间戳 / 线程名这类方括号段后面跟的是日期或字母串，而 JSON 数组起点
 * 后面跟的是值。判据简单可靠，不涉及穷举日志格式。
 */
function isBracketSegment(text: string, at: number): boolean {
  const rest = text.slice(at);
  if (!BRACKET_SEGMENT.test(rest)) return false;
  // v1.10 / Y-8：以 { 或 [ 开头的是数据结构（数组/嵌套数组），不是日志线程名。
  const inner = rest.slice(1, rest.indexOf(']')).trim();
  if (/^[{[]/.test(inner)) return false;
  return true;
}

/**
 * v1.10 / Y-8（D4 拍板）：按**平衡括号**提取候选主体，而不是「第一个 { 或 [」。
 *
 * 原缺陷：`INFO [{"id":1}]` 会把数组内的 `{` 当成主体起点，剥掉 `INFO [` 后
 * 留下 `{"id":1}]` 这条非法尾部；`INFO [1,2]` 则完全没有建议。
 * 新实现从每个候选开括号扫描到**配对闭合**，只把完整结构作为候选，
 * 并按「最外层优先」排序（先 `[`，再它内部的 `{`）。调用方仍需按锁定格式
 * 与档位验证候选能解析成功，才会展示建议。
 */
export interface LogPrefixCandidate extends LogPrefix {
  /** 候选主体（平衡括号内的完整文本） */
  body: string;
}

function matchingClose(text: string, open: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function findLogPrefixCandidates(
  text: string,
  tokens: readonly Token[] = lex(text).tokens,
  deadline?: Deadline,
): LogPrefix[] {
  const out: LogPrefix[] = [];
  const seen = new Set<number>();
  for (const t of tokens) {
    deadline?.check();
    if (t.type !== 'punct') continue;
    const openCh = t.raw;
    const closeCh = openCh === '{' ? '}' : openCh === '[' ? ']' : '';
    if (!closeCh || seen.has(t.start)) continue;
    // v1.10 / Y-8：不再按正则猜「线程名方括号段」—— 交给后续按格式/档位验证。
    // `[main]` 不是合法 JSON，会自然被否决；`[1,2]` 合法，会保留。
    const close = matchingClose(text, t.start, openCh, closeCh);
    if (close < 0) continue;
    // 吞掉该配对范围内的内层开括号，避免给出半截主体的建议
    for (const inner of tokens) {
      if (inner.type === 'punct' && inner.start > t.start && inner.start < close) seen.add(inner.start);
    }
    const prefix = text.slice(0, t.start);
    if (prefix.trim() === '') continue;
    out.push({ prefix, body: text.slice(t.start, close + 1), start: t.start });
  }
  return out;
}

/**
 * 定位主干结构之前的前缀（兼容旧调用）。
 * 现在返回按平衡括号提取的**第一个（最外层）候选**。
 */
export function findLogPrefix(text: string, tokens: readonly Token[] = lex(text).tokens, deadline?: Deadline): LogPrefix | null {
  return findLogPrefixCandidates(text, tokens, deadline)[0] ?? null;
}

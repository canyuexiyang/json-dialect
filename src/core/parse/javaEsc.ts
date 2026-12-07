/**
 * Java 转义字符串 parser（FR-C2 / AC-10）
 *
 * 输入形如：{\"name\": \"张三\", \"age\": 18}
 * 处理：整段被双引号包裹 → 先反转义 → 再按 JSON 解析。
 *
 * 严格模式额外要求「整段包裹」这一结构前提（C-2 修订）；
 * 宽松模式下也接受未包裹但含 \" 的文本。
 */

import type { Token } from '../lexer.js';
import { lex } from '../lexer.js';
import { decodeStringBody } from '../escape.js';
import { parseJson } from './json.js';
import type { ParseOptions, ParseOut } from './engine.js';
import { ParseError, type Deadline } from '../errors.js';

/** 判断是否呈现 Java 转义字符串特征（§7.1 C-2 结构前提） */
export function looksLikeJavaEscaped(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return false;
  if (!(t[0] === '"' && t[t.length - 1] === '"')) return false;
  const body = t.slice(1, -1);
  if (body.includes('\\"')) return true;
  // v1.10 / Y-7（D3 拍板）：Java 目标可产出不含 \" 的合法字符串（如 "[1, 2]"）。
  // 手动锁定 Java 的严格档应接受「整段包裹 + 解码后是完整 JSON 容器」，
  // 否则自产出无法回读。纯标量（如 "hello"）仍不算 Java 转义串。
  const inner = body.replace(/\\"/g, '"');
  return /^\s*[{[]/.test(inner) && /[}\]]\s*$/.test(inner);
}

export function unescapeJavaText(text: string, deadline?: Deadline): string {
  const t = text.trim();
  if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
    return decodeStringBody(t.slice(1, -1), 'java', false, deadline);
  }
  return decodeStringBody(t, 'java', false, deadline);
}

export function parseJavaEsc(toks: Token[], opts: Omit<ParseOptions, 'fmt'>): ParseOut {
  const raw = opts.rawText ?? toks.map((t) => t.raw).join('');
  if (opts.strict && !looksLikeJavaEscaped(raw)) {
    throw new ParseError('unexpected_char', 1, 0, '不是整段包裹的 Java 转义字符串');
  }
  const inner = unescapeJavaText(raw, opts.deadline);
  const innerToks = lex(inner, { deadline: opts.deadline }).tokens;
  return parseJson(innerToks, opts);
}

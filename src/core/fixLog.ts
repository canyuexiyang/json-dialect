/**
 * 修正记录（FR-D4 / FR-D5）
 *
 * 评审 D-1：修正记录天然来自 token.marks，行列定位免费得到。
 * 评审补充：修正记录补列号 —— 单行压缩输入只有行号时用户无法定位。
 */

import type { Mark } from './lexer.js';

export interface FixEntry {
  /** 用稳定分类区分转换冲突、日志前缀和普通修正，不依赖显示文案。 */
  type: Mark['type'];
  line: number;
  col: number;
  /** 涉及片段（截断显示） */
  before: string;
  /** 修正后的形态 */
  after: string;
  /** 执行的修正动作 */
  action: string;
}

const ACTION_TEXT: Record<Mark['type'], string> = {
  number_normalized: '数字字面量规范化',
  python_long_integer: '超出 Python 默认 4300 位限制，改用等值十六进制整数',
  quote_normalized: '字符串引号规范化',
  string_joined: '按 Python 语法合并相邻字符串',
  string_prefix: '展开 Python 字符串前缀',
  literal_normalized: '字面量规范化',
  separator_fixed: '键值分隔符规范化',
  quote_fixed: '引号未闭合，已容错闭合',
  key_quoted: '键名补充引号',
  trailing_comma: '删除末尾多余逗号',
  optional_comma: '移除可选的尾逗号',
  missing_comma: '补充缺失的逗号',
  tail_ignored: '忽略主干结构之后的残留内容',
  prefix_stripped: '剥离日志前缀',
  comment_stripped: '剥离行注释',
  bracket_closed: '补齐缺失的右括号',
  nan_converted: '非 JSON 数值转换为 null',
  nonstring_key: '非字符串键转换为字符串',
  string_edge: '字符串边界容错',
  escaped_quote: '字符串内引号转义',
  invalid_space: '移除非法结构空白',
  control_escaped: '字符串中的控制字符已转义',
  escape_normalized: '无效字符串转义已规范化',
  key_collision: '转换后的键冲突，求值时后者将覆盖前者',
};

const MAX_SNIPPET = 24;

/** 修正记录 / 前缀片段共用的截断口径（24 字符 + 省略号，换行先可见化） */
export function clipSnippet(s: string): string {
  // 先裁后转义，避免为很长的注释或字符串复制整份内容。
  const one = s.slice(0, MAX_SNIPPET + 1).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  if (one.length <= MAX_SNIPPET) return one;
  const last = one.charCodeAt(MAX_SNIPPET - 1);
  return one.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_SNIPPET - 1 : MAX_SNIPPET) + '…';
}

export function marksToFixes(marks: Mark[]): FixEntry[] {
  return marks.map((m) => ({
    type: m.type,
    line: m.line,
    col: m.col,
    before: clipSnippet(m.before),
    after: clipSnippet(m.after),
    action: ACTION_TEXT[m.type] ?? m.type,
  }));
}

/** 去重：同一位置同一动作只保留一条 */
export function dedupeFixes(fixes: FixEntry[]): FixEntry[] {
  const seen = new Set<string>();
  const out: FixEntry[] = [];
  for (const f of fixes) {
    const key = `${f.line}|${f.col}|${f.action}|${f.before}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

/** 重复键提示（FR-A6 修订 / G-5 / AC-44） */
export interface DuplicateInfo {
  count: number;
  keys: string[];
  /** 跨语言转换时，提示仍依据 Python 源键的相等规则。 */
  source?: 'python';
}

export function formatDuplicateHint(dup: DuplicateInfo): string {
  const language = dup.source === 'python' ? 'Python 源字面量' : '目标语言';
  return `存在重复键 ${dup.count} 个，${language}求值时后者将覆盖前者（${dup.keys.join('、')}）`;
}

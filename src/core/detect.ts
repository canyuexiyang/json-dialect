/**
 * 来源格式打分器（§7.1 / FR-B3）
 *
 * 硬约束（评审 C-2）：
 *  1. 打分**复用 lexer 的 Token 流**，不另写引号状态机
 *  2. 每类信号**最多计 2 次**（次数封顶），避免长文本偏置
 *  3. Java 转义信号加**结构前提**：整段被双引号包裹且内部含 \" ；存在即计一次，不累加
 *
 * 裁决：总分最高者胜；平局 → 标准 JSON（FR-B4）；
 *      Map 信号 ≥3 且 JSON 信号为 0 → 直接判 Map；
 *      无任何信号 → 标准 JSON。
 */

import type { SourceFormat } from './types.js';
import type { Token } from './lexer.js';
import { significant } from './lexer.js';
import type { Deadline } from './errors.js';
import { pythonSyntax } from './parse/pythonSyntax.js';

const CAP = 2; // 每类信号最多计 2 次

const PY_TRUE = new Set(['True', 'False', 'None']);
const JSON_TRUE = new Set(['true', 'false', 'null']);

interface Score {
  python: number;
  json: number;
  java: number;
  map: number;
}

export interface DetectResult {
  format: SourceFormat;
  /** 自动识别的 JSON 候选可能实际使用了 Python 字面量。 */
  checkPython?: boolean;
  scores: Score;
  /** 命中的信号说明（调试与测试用） */
  reasons: string[];
}

export function detect(tokens: Token[], rawText: string, deadline?: Deadline): DetectResult {
  const toks = significant(tokens);
  const scores: Score = { python: 0, json: 0, java: 0, map: 0 };
  const counts = { pyTrue: 0, pyQuote: 0, pyComment: 0, pyTuple: 0, mapEq: 0, jsonTrue: 0, jsonKey: 0 };
  const reasons: string[] = [];

  // 深度跟踪（用于「深度 1 处出现 = 」）
  let depth = 0;
  let rootSeparator: ':' | '=' | undefined;
  let objectLevel = 0;
  let checkPython = false;

  for (let idx = 0; idx < toks.length; idx++) {
    deadline?.check();
    const t = toks[idx];
    checkPython ||= pythonSyntax(t, toks[idx + 1], depth);

    if (t.type === 'punct') {
      // 根数组也可能是 List<Map<...>>。仅考察实际对象键后的第一个分隔符。
      if (objectLevel && depth === objectLevel && (t.raw === ':' || t.raw === '=')) {
        rootSeparator ??= t.raw;
      }
      if (t.raw === '{' && !objectLevel && (idx === 0 || toks[0].raw === '[' && depth > 0)) objectLevel = depth + 1;
      if (t.raw === '}' && depth === objectLevel) objectLevel = 0;
      if (t.raw === '{' || t.raw === '[') depth++;
      else if (t.raw === '}' || t.raw === ']') depth--;
      else if (t.raw === '(') {
        depth++;
        if (counts.pyTuple < CAP) {
          counts.pyTuple++;
          scores.python += 2;
          reasons.push('元组起始 (+2)');
        }
      } else if (t.raw === ')') depth--;
      else if (t.raw === '=' && depth === 1) {
        if (counts.mapEq < CAP) {
          counts.mapEq++;
          scores.map += 3;
          reasons.push('深度1处 = 分隔 (+3)');
        }
      }
      continue;
    }

    if (t.type === 'ident') {
      if (PY_TRUE.has(t.raw) && counts.pyTrue < CAP) {
        counts.pyTrue++;
        scores.python += 3;
        reasons.push(`裸字面量 ${t.raw} (+3)`);
      } else if (JSON_TRUE.has(t.raw) && counts.jsonTrue < CAP) {
        counts.jsonTrue++;
        scores.json += 3;
        reasons.push(`裸字面量 ${t.raw} (+3)`);
      }
      continue;
    }

    if (t.type === 'string') {
      // 仅当该字符串处于「键位置」或明显是单引号值时才计引号信号
      const prev = toks[idx - 1];
      const next = toks[idx + 1];
      const isValue = prev?.type === 'punct' && (prev.raw === ':' || prev.raw === '=' || prev.raw === ',' || prev.raw === '[' || prev.raw === '(');
      const isKey = next?.type === 'punct' && (next.raw === ':' || next.raw === '=');
      if (t.quote === "'" && (isKey || isValue) && counts.pyQuote < CAP) {
        // 【v1.5 / D9】单引号在标准 JSON 里绝对非法，是最强的格式证据。
        // 原权重 +2 低于 JSON 裸字面量 +3，导致 `{'a': true}` 这类真实脏数据
        // 被判成 JSON 并在严格档直接报错。提到 +4 后单引号压过裸字面量；
        // 封顶 CAP=2 仍生效，避免长文本偏置。
        counts.pyQuote++;
        scores.python += 4;
        reasons.push('单引号键或值 (+4，JSON 绝对非法)');
      } else if (t.quote === '"' && isKey && counts.jsonKey < CAP) {
        counts.jsonKey++;
        scores.json += 2;
        reasons.push('双引号键 (+2)');
      }
      continue;
    }
  }

  // v1.10 / Y-7（D3 拍板）：根标量单引号串（如 'hello'）是 Python 字面量，
  // 原实现无信号 → 默认 JSON → 严格档报错。给它一个 Python 信号，
  // 与合法 JSON 双引号串及 Java 转义串区分开。
  const rootScalar = toks.length === 1 && toks[0].type === 'string';
  if (rootScalar && toks[0].quote === "'") {
    scores.python += 4;
    reasons.push('根标量单引号串 (+4，Python 字面量)');
  }

  // 注释信号（取自原始 token 流，significant 已过滤，需单独统计）
  for (const t of tokens) {
    deadline?.check();
    if (t.type === 'comment' && counts.pyComment < CAP) {
      counts.pyComment++;
      scores.python += 2;
      reasons.push('行内 # 注释 (+2)');
    }
  }

  // Java 转义信号（C-2 结构前提）
  // 三个条件必须同时满足，否则合法 JSON 会被误判（AC-51 反例）：
  //   ① 去空白后整段被双引号包裹
  //   ② 内部存在 \" 转义序列
  //   ③ 反转义后的内容是一个完整的严格 JSON 容器
  // ③ 是关键：单独的 JSON 字符串 '"\\""' 也满足 ①②，但它是合法 JSON 标量，
  //    按 Java 转义反转义会丢值。
  const trimmed = rawText.trim();
  if (
    trimmed.length >= 2 &&
    trimmed[0] === '"' &&
    trimmed[trimmed.length - 1] === '"' &&
    trimmed.slice(1, -1).includes('\\"')
  ) {
    deadline?.check(true);
    let wrappedContainer = false;
    try {
      const inner = JSON.parse(trimmed) as string;
      // 此处只验证语法。实际转换仍走保留原始数字的解析器。
      if (/^\s*[{[]/.test(inner)) {
        JSON.parse(inner);
        wrappedContainer = true;
      }
    } catch {
      // 外层可能本身就是一个普通 JSON 字符串，留给标准 JSON 分支处理。
    }
    deadline?.check(true);
    if (wrappedContainer) {
      scores.java += 4;
      reasons.push('整段包裹且含 \\" 且反转义后为 JSON 容器 (+4，不累加)');
    } else {
      reasons.push('反转义后未通过完整 JSON 容器校验 → 不计 Java 分');
    }
  }

  // 裁决
  let format: SourceFormat;
  const max = Math.max(scores.python, scores.json, scores.java, scores.map);

  if (rootSeparator === '=') {
    format = 'map';
    reasons.push('对象首个键值分隔符为 = → Map');
  } else if (max === 0) {
    format = 'json'; // 无任何信号 → 默认 JSON（FR-B4）
    reasons.push('无信号 → 默认 JSON');
  } else if (scores.map >= 3 && scores.json === 0 && scores.map === max) {
    format = 'map';
    reasons.push('Map 信号独立且 JSON 为 0 → Map');
  } else {
    // 平局 → JSON（FR-B4）
    const winners: SourceFormat[] = [];
    if (scores.python === max) winners.push('python');
    if (scores.json === max) winners.push('json');
    if (scores.java === max) winners.push('java');
    if (scores.map === max) winners.push('map');
    if (winners.length > 1) {
      // 优先非 JSON 的最高分？不 —— 规范要求平局默认 JSON
      // 多个非 JSON 平局时取 winners[0]（python > java > map 的入栈顺序）
      format = winners.includes('json') ? 'json' : winners[0];
      reasons.push(`平局 → ${format}`);
    } else {
      format = winners[0];
    }
  }

  return format === 'json' && (checkPython || counts.pyTrue)
    ? { format, scores, reasons, checkPython: true }
    : { format, scores, reasons };
}

/** FR-B11 回退顺序：除当前格式外依次尝试其余三种 */
export function fallbackOrder(primary: SourceFormat): SourceFormat[] {
  const all: SourceFormat[] = ['json', 'python', 'java', 'map'];
  const rest = all.filter((f) => f !== primary);
  // FR-B8：判定为 JSON 失败时，优先尝试 java 与 map
  if (primary === 'json') return ['java', 'map', 'python'];
  return rest;
}

/**
 * 转义 tab 内核（FR-I1～I7）
 *
 * 【架构定位：纯字符串通道，不经过 IR】
 * 转换/格式化是 IR → 文本（结构化），转义是文本 → 文本（非结构化）。
 * 它**不得**尝试解析输入结构，也**不得**被塞进 convert()。
 *
 * 【FR-I4 实测硬约束】
 * 原生 btoa('中文') 抛 InvalidCharacterError —— btoa 只接受 Latin-1。
 * 编码先取 UTF-8 字节，解码严格校验字母表和补位后再用 TextDecoder。
 * 实测：'中文' → '5Lit5paH'，可逆。
 *
 * 【FR-I5 方向语义】
 * 方向是**一等操作**，必须由用户显式选择，不得藏进按钮的隐式翻转。
 */

import { decodeStringBody, encodeJsonContent, hasLoneSurrogate } from './escape.js';
import { checkOutputSize, OutputBuilder } from './limits.js';
import { EscapeInputError, jsonStringFailure, surrogateFailure, type EscapeRange } from './escapeError.js';
import { base64Encode, base64Decode, urlEncode, urlDecode } from './byteEscapes.js';
export { base64Encode, base64Decode } from './byteEscapes.js';

export type EscapeStyle = 'json' | 'java' | 'url' | 'form' | 'base64' | 'base64url';
export type EscapeDir = 'encode' | 'decode';

/**
 * v1.5 / D3：JSON 与 Java 的字符串转义表在数据层完全等价（实测双向逐字符相同）。
 * 原先下拉里并列两个选项，让用户以为 8 格矩阵有 8 种行为，实际只有 3 种。
 * 现把两者合并为「JSON / Java 字符串」一个可见风格；`java` 仅作为兼容别名保留
 * （老 prefs / 程序化调用 / 既有测试仍可用），不再单列入口。
 *
 * 与转换 tab 的语义冲突由「包裹外层引号」开关解决：转义 tab 默认只转义内容，
 * 勾上开关才产出带引号的完整字符串常量（等价于 toJavaEsc 的外壳）。
 */
export const ESCAPE_LABEL: Record<EscapeStyle, string> = {
  json: 'JSON / Java 字符串',
  java: 'JSON / Java 字符串（兼容别名）',
  url: 'URL 百分号',
  form: '表单值（+ 为空格）',
  base64: 'Base64',
  base64url: 'Base64url',
};

/** FR-I5：方向文案。encode = 增加转义，decode = 去除转义 */
export const ESCAPE_DIR_LABEL: Record<EscapeDir, string> = {
  encode: '增加转义',
  decode: '去除转义',
};

export const ALL_ESCAPE_STYLES: EscapeStyle[] = ['json', 'java', 'url', 'form', 'base64', 'base64url'];

/** 界面实际展示的风格（D3：java 是兼容别名，不单列） */
export const VISIBLE_ESCAPE_STYLES: EscapeStyle[] = ['json', 'url', 'form', 'base64', 'base64url'];

export const ALL_ESCAPE_DIRS: EscapeDir[] = ['encode', 'decode'];

/** 取反方向（用于底部「反向」按钮） */
export function oppositeDir(dir: EscapeDir): EscapeDir {
  return dir === 'encode' ? 'decode' : 'encode';
}

// ── 各风格编解码 ────────────────────────────────────────────────────────

/** 控制字符可膨胀至六倍。分块校验预算，避免先物化过大的中间字符串。 */
function encodeLiteral(text: string): string {
  const chunk = 65_536;
  if (text.length <= chunk) return encodeJsonContent(text);
  const output = new OutputBuilder();
  for (let from = 0; from < text.length;) {
    let to = Math.min(text.length, from + chunk);
    if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1]) && /[\udc00-\udfff]/.test(text[to])) to--;
    output.push(encodeJsonContent(text.slice(from, to)));
    from = to;
  }
  return output.finish();
}

/**
 * 执行转义 / 反转义。
 * 失败一律抛 Error（FR-I3）—— 由调用方转成报错提示，绝不返回部分结果或空串。
 */
export function applyEscape(text: string, style: EscapeStyle, dir: EscapeDir, onPreserved?: () => void): string {
  if (dir === 'encode') {
    switch (style) {
      case 'json':
      case 'java':
        return encodeLiteral(text);
      case 'url':
        return urlEncode(text);
      case 'form':
        return urlEncode(text, true);
      case 'base64':
        return base64Encode(text);
      case 'base64url':
        return base64Encode(text, true);
    }
  }
  switch (style) {
    case 'json':
    case 'java':
      return decodeStringBody(text, 'java', false, undefined, { onInvalidEscape: onPreserved });
    case 'url':
      return urlDecode(text);
    case 'form':
      return urlDecode(text, true);
    case 'base64':
      return base64Decode(text);
    case 'base64url':
      return base64Decode(text, true);
  }
}

export interface EscapeResult {
  ok: boolean;
  output: string;
  error?: string;
  range?: EscapeRange;
  /** FR-I6：额外说明（如「已去除外层引号」），供状态条显示，让操作可追溯 */
  note?: string;
}

export interface EscapeOptions {
  /**
   * v1.5 / D3：encode 时给结果包裹一对双引号，产出可直接贴进代码的
   * 完整字符串常量 —— 与转换 tab 的「Java 转义字符串」输出（带外壳）语义对齐。
   * decode 方向通过 stripQuotes 配置剥壳。
   */
  wrapQuotes?: boolean;
  /** false 时将首尾引号按原始文本处理。默认自动剥离配对引号。 */
  stripQuotes?: boolean;
  /** JSON / Java 字符串去除转义时，可按 JSON 字符串语法校验。 */
  strictJson?: boolean;
}

// ── 外层引号剥离（FR-I6） ──────────────────────────────────────────────

/**
 * 判断一对引号是否真的包住整段文本。
 *
 * 用「扫描一遍确认中间的引号都被反斜杠转义」来代替简单首尾比较 ——
 * 否则 `a" + "b` 这类输入会被误判成带外层引号。
 */
function isWrappedByQuotes(text: string, quote: string): boolean {
  if (text.length < 2) return false;
  if (!text.startsWith(quote) || !text.endsWith(quote)) return false;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++; // 跳过被转义的字符
      continue;
    }
    if (ch === quote) return i === text.length - 1;
  }
  return false;
}

/**
 * JSON 内容编码会保留单引号。只在未包裹结果恰好会被默认解码误剥壳时，
 * 以合法 JSON 的 Unicode 转义明确标出这对内容引号，连同首尾空白一起保留。
 */
function protectContentQuotes(output: string): string {
  const trimmed = output.trim();
  if (!isWrappedByQuotes(trimmed, "'")) return output;
  const first = output.length - output.trimStart().length;
  return output.slice(0, first) + '\\u0027' + trimmed.slice(1, -1)
    + '\\u0027' + output.slice(first + trimmed.length);
}

/**
 * 剥离一对配对的外层引号（FR-I6）。
 *
 * 【为什么只在「去除转义」时做】
 * 从 Java / JSON 代码里复制出来的字符串常量**自带外层引号**，
 * 如 `"{\"a\":1}"`。直接反转义会得到 `"{"a":1}"` —— 外层引号残留，
 * 用户还得手删。这不是"解析结构"（FR-I1 禁止的），只是把「常量外壳」脱掉。
 *
 * 【为什么所有风格都处理复制的外壳】
 * url 编码后 `"` 变成 `%22`、base64 字母表根本不含 `"` ——
 * 这两种风格的输出里**不可能**出现裸引号。所以只要输入首尾是同种引号、
 * 且中间没有未转义的同种引号，那对引号就一定是复制带来的外壳，不是内容。
 * 实测：`"5Lit5paH"` 剥壳后可正常解码（不剥会直接报错，逼用户手删）。
 *
 * 【安全性】只在确认首尾配对、且中间无未转义的同种引号时才剥，
 * 剥了必须记进 note，让用户看得见。
 */
export function stripOuterQuotes(
  text: string,
  style: EscapeStyle,
): { text: string; stripped: boolean } {
  void style; // 各风格判据一致，参数保留以便调用方写明意图
  const t = text.trim();
  if (isWrappedByQuotes(t, '"') || isWrappedByQuotes(t, "'")) {
    return { text: t.slice(1, -1), stripped: true };
  }
  return { text, stripped: false };
}

/** 不抛异常的版本，供 UI 直接消费 */
export function escapeText(
  text: string,
  style: EscapeStyle,
  dir: EscapeDir,
  opts: EscapeOptions = {},
): EscapeResult {
  let stripped = false;
  let offset = 0;
  let note: string | undefined;
  try {
    // FR-I6：仅「去除转义」时脱掉常量外壳（复制自代码的字符串自带外层引号）
    let working = text;
    const strictJson = dir === 'decode' && opts.strictJson && (style === 'json' || style === 'java');
    if (dir === 'decode' && opts.stripQuotes !== false) {
      const s = stripOuterQuotes(text, style);
      if (s.stripped) {
        if (!strictJson || text.trim().startsWith('"')) {
          working = s.text;
          stripped = true;
          offset = text.length - text.trimStart().length + 1;
          note = '已自动去除外层引号';
        }
      }
    }
    let output: string;
    if (strictJson) {
      try {
        output = JSON.parse('"' + working + '"') as string;
      } catch {
        throw jsonStringFailure(working);
      }
    } else {
      let preserved = 0;
      output = applyEscape(working, style, dir, () => { preserved++; });
      if (preserved) note = [note, '已保留 ' + preserved + ' 处未识别转义'].filter(Boolean).join(' · ');
      if (dir === 'decode' && working.includes('+') && (style === 'url' || style === 'form')) {
        const rule = style === 'form' ? '已将 + 解码为空格' : '已保留 +，表单值可解码为空格';
        note = [note, rule].filter(Boolean).join(' · ');
      }
    }
    if (dir === 'decode' && hasLoneSurrogate(output)) {
      throw surrogateFailure(working, output, style === 'json' || style === 'java');
    }
    // v1.5 / D3：encode + wrapQuotes → 带外壳的完整字符串常量
    if (dir === 'encode' && opts.wrapQuotes) {
      output = '"' + output + '"';
      note = '已包裹外层引号';
    } else if (dir === 'encode' && (style === 'json' || style === 'java')) {
      const safe = protectContentQuotes(output);
      if (safe !== output) note = '首尾单引号已用 \\u0027 保留';
      output = safe;
    }
    checkOutputSize(output.length);
    return { ok: true, output, note };
  } catch (e) {
    const base = e instanceof Error ? e.message : String(e);
    // v1.5 / D21：剥壳后失败必须说明因果，否则用户对照原文看不出
    // 错误来自「剥掉引号之后的那段」而不是原始输入。
    return {
      ok: false,
      output: '',
      ...(e instanceof EscapeInputError ? { range: e.range(text, offset) } : {}),
      error: stripped ? `已尝试剥离外层引号后仍失败：${base}` : base,
    };
  }
}

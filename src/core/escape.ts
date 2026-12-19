import type { Deadline } from './errors.js';
import { brokenEscapeEnd } from './unicode.js';

/**
 * 字符串转义 / 反转义工具（纯函数，零浏览器 API）
 *
 * 对应需求：
 *  - FR-A7  非 ASCII（含中文）原样输出，不转 \uXXXX
 *  - FR-A12 控制字符按目标语言转义，且不破坏字符串边界
 *  - FR-A9  §7.2 Python 侧引号选择算法
 *  - §7.7   转义对照表
 */

const PY_SIMPLE: Record<string, string> = {
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};

/** 控制字符 U+0000-U+001F + U+2028/U+2029 */
const CTRL_RE = /[\u0000-\u001F\u2028\u2029]/;

function hex(n: number, width: number): string {
  return n.toString(16).padStart(width, '0');
}

/** 标准 JSON 字符串内容编码（不含外层引号） */
export function encodeJsonContent(s: string, deadline?: Deadline): string {
  return encodeJsonString(s, deadline).slice(1, -1);
}

/**
 * §7.2 Python 侧引号选择算法
 * 优先级：含控制字符 → 双引号；否则按 单/双引号 出现情况选择。
 */
export function pickPythonQuote(s: string): "\"" | '\'' {
  if (CTRL_RE.test(s)) return "\"";
  const hasSingle = s.includes('\'');
  const hasDouble = s.includes("\"");
  if (!hasSingle && !hasDouble) return '\'';
  if (hasSingle && !hasDouble) return "\""; // AC-13
  if (hasDouble && !hasSingle) return '\''; // AC-14
  return '\'';
}

/** Python 字面量字符串内容编码（不含外层引号） */
export function encodePythonContent(s: string, quote: "\"" | '\'', deadline?: Deadline): string {
  deadline?.check();
  if (!s.includes(quote) && !/[\\\u0000-\u001f\u2028\u2029\ud800-\udfff]/u.test(s)) return s;
  // Unicode 模式下代理对作为整体，只有孤立的代理项进入转义。
  const special = quote === "'" ? /['\\\u0000-\u001f\u2028\u2029\ud800-\udfff]/gu
    : /["\\\u0000-\u001f\u2028\u2029\ud800-\udfff]/gu;
  return s.replace(special, ch => {
    deadline?.check();
    if (ch === quote) return '\\' + quote;
    if (PY_SIMPLE[ch] !== undefined) return PY_SIMPLE[ch];
    const c = ch.charCodeAt(0);
    return c < 0x20 ? '\\x' + hex(c, 2) : '\\u' + hex(c, 4);
  });
}

/** 带引号的完整 Python 字符串字面量 */
export function encodePythonString(s: string, deadline?: Deadline): string {
  const q = pickPythonQuote(s);
  return q + encodePythonContent(s, q, deadline) + q;
}

/** 带引号的完整 JSON 字符串 */
export function encodeJsonString(s: string, deadline?: Deadline): string {
  deadline?.check();
  // 只编码字符串，绝不把 IR 数值交给 JSON 解析器。原生序列化也会转义孤立代理项。
  const encoded = JSON.stringify(s);
  return /[\u2028\u2029]/.test(encoded)
    ? encoded.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    : encoded;
}

/** 查找未被奇数个反斜杠保护的引号，供 Map、Java 外壳和纯文本解码使用。 */
export function unescapedQuote(text: string, quote: string, start = 0, deadline?: Deadline): number {
  for (let i = start; i < text.length; i++) {
    deadline?.check();
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

export function isWrappedByQuotes(text: string, quote: string, deadline?: Deadline): boolean {
  return text.length >= 2 && text[0] === quote && text.at(-1) === quote &&
    unescapedQuote(text, quote, 1, deadline) === text.length - 1;
}

export class UnrepresentablePythonString extends Error {
  constructor() {
    super('相邻的 Python Unicode 代理字符无法无损表示');
  }
}

function highSurrogate(point: number): boolean {
  return point >= 0xd800 && point <= 0xdbff;
}

/** UTF-8、剪贴板或 Blob 会把孤立的 UTF-16 代理项静默改写为 U+FFFD。 */
export function hasLoneSurrogate(text: string): boolean {
  return /[\ud800-\udfff]/u.test(text);
}

const UNESCAPED: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"',
};

/**
 * 反转义字符串 body（不含外层引号）。
 * 宽松策略：无法识别的转义序列保留原字符（容错优先，FR-D 总则）。
 */
export function decodeStringBody(
  body: string,
  style: 'python' | 'json' | 'java' = 'python',
  strict = false,
  deadline?: Deadline,
  options: { onInvalidEscape?: (before: string, value: string, offset: number) => void; preservePythonCodePoints?: boolean } = {},
): string {
  if (!body.includes('\\')) return body;
  let out = '';
  const { onInvalidEscape, preservePythonCodePoints } = options;
  const checkSurrogate = (point: number): void => {
    if (point >= 0xdc00 && point <= 0xdfff && highSurrogate(out.charCodeAt(out.length - 1))) {
      throw new UnrepresentablePythonString();
    }
  };
  for (let i = 0; i < body.length; i++) {
    deadline?.check();
    const ch = body[i];
    if (ch !== '\\') {
      if (preservePythonCodePoints) checkSurrogate(ch.charCodeAt(0));
      // 普通片段直接拼接，避免几 MiB 字符串中只有一个反斜杠也逐字符分配。
      const next = body.indexOf('\\', i);
      if (next < 0) return out + body.slice(i);
      out += body.slice(i, next);
      i = next - 1;
      continue;
    }
    if (i + 1 === body.length) {
      onInvalidEscape?.(ch, ch, i);
      out += ch;
      continue;
    }
    const n = body[++i];
    if (UNESCAPED[n] !== undefined) {
      out += UNESCAPED[n];
      if (style === 'json' && n === "'") onInvalidEscape?.('\\' + n, UNESCAPED[n], i - 1);
    } else if (style === 'python' && (n === '\n' || n === '\r')) {
      if (n === '\r' && body[i + 1] === '\n') i++;
    } else if (style === 'python' && (n === 'a' || n === 'v')) {
      out += n === 'a' ? '\u0007' : '\u000b';
    } else if ((style === 'python' || style === 'java') && /[0-7]/.test(n)) {
      // Java 八进制字符最多为 377。以 4…7 起始时只能再读取一位。
      const width = style === 'java' && n >= '4' ? 2 : 3;
      const octal = body.slice(i, i + width).match(/^[0-7]{1,3}/)![0];
      out += String.fromCharCode(parseInt(octal, 8));
      i += octal.length - 1;
    } else if (n === 'u' || (style === 'python' && (n === 'x' || n === 'U'))) {
      const width = n === 'x' ? 2 : n === 'U' ? 8 : 4;
      const digits = body.slice(i + 1, i + 1 + width);
      const valid = digits.length === width && /^[0-9a-fA-F]+$/.test(digits);
      const point = valid ? parseInt(digits, 16) : -1;
      if (valid && point <= 0x10ffff) {
        if (preservePythonCodePoints) checkSurrogate(point);
        out += String.fromCodePoint(point);
        i += width;
      } else if (strict) {
        throw new Error('非法 Unicode 或十六进制转义');
      } else {
        if (onInvalidEscape) {
          const token = body.slice(i - 1, brokenEscapeEnd(body, i + 1, width));
          onInvalidEscape(token, token, i - 1);
        }
        out += '\\' + n;
      }
    } else if (style !== 'python' && n === '/') {
      out += '/';
    } else {
      if (style === 'python' && n === 'N' && (strict || options.preservePythonCodePoints)) {
        throw new Error('暂不支持 Python Unicode 名称转义');
      }
      const symbol = String.fromCodePoint(body.codePointAt(i)!);
      const raw = '\\' + symbol;
      if (style !== 'python') onInvalidEscape?.(raw, raw, i - 1);
      out += raw;
      i += symbol.length - 1;
    }
  }
  return out;
}

/** 校验数字文本并规范化为 JSON/Python 都能接受的十进制形式；不经过 Number。 */
export function normalizeNumber(raw: string): string {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
    throw new Error('非法数字字面量');
  }
  let normalized = stripLeadingZeros(raw).replace(/^\+/, '');
  normalized = normalized.replace(/^(-?)\./, '$10.');
  normalized = normalized.replace(/\.(?=[eE]|$)/, '.0');
  return normalized;
}

/**
 * FR-A11：数字全程以原始 token 透传，不做 Number() 转换。
 * 唯一例外：整数字面量的前导零在 JSON 与 Python 3 中都是非法的
 * （Python 3 会直接 SyntaxError，JSON 规范禁止 012），
 * 因此仅在「会产出非法字面量」时剥离前导零 —— 纯文本操作，不涉及数值精度。
 */
export function stripLeadingZeros(raw: string): string {
  const m = /^([+-]?)(0+)(\d+)(.*)$/.exec(raw);
  if (!m) return raw;
  return m[1] + m[3] + m[4];
}

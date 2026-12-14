import type { Deadline } from './errors.js';

/**
 * 字符串转义 / 反转义工具（纯函数，零浏览器 API）
 *
 * 对应需求：
 *  - FR-A7  非 ASCII（含中文）原样输出，不转 \uXXXX
 *  - FR-A12 控制字符按目标语言转义，且不破坏字符串边界
 *  - FR-A9  §7.2 Python 侧引号选择算法
 *  - §7.7   转义对照表
 */

const JSON_SIMPLE: Record<string, string> = {
  '\"': '\\"',
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};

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
  let out = '';
  for (const ch of s) {
    deadline?.check();
    const simple = JSON_SIMPLE[ch];
    if (simple !== undefined) {
      out += simple;
      continue;
    }
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x2028 || c === 0x2029 || (c >= 0xd800 && c <= 0xdfff)) {
      out += '\\u' + hex(c, 4);
      continue;
    }
    out += ch; // FR-A7：中文等 CJK 原样输出
  }
  return out;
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
  let out = '';
  for (const ch of s) {
    deadline?.check();
    if (ch === quote) {
      out += '\\' + quote;
      continue;
    }
    const simple = PY_SIMPLE[ch];
    if (simple !== undefined) {
      out += simple;
      continue;
    }
    const c = ch.codePointAt(0)!;
    if (c < 0x20) {
      out += '\\x' + hex(c, 2);
      continue;
    }
    if (c === 0x2028 || c === 0x2029 || (c >= 0xd800 && c <= 0xdfff)) {
      out += '\\u' + hex(c, 4);
      continue;
    }
    out += ch;
  }
  return out;
}

/** 带引号的完整 Python 字符串字面量 */
export function encodePythonString(s: string, deadline?: Deadline): string {
  const q = pickPythonQuote(s);
  return q + encodePythonContent(s, q, deadline) + q;
}

/** 带引号的完整 JSON 字符串 */
export function encodeJsonString(s: string, deadline?: Deadline): string {
  return "\"" + encodeJsonContent(s, deadline) + "\"";
}

export class UnrepresentablePythonString extends Error {
  constructor() {
    super('相邻的 Python Unicode 代理字符无法无损表示');
  }
}

function highSurrogate(point: number): boolean {
  return point >= 0xd800 && point <= 0xdbff;
}

/**
 * 反转义字符串 body（不含外层引号）。
 * 宽松策略：无法识别的转义序列保留原字符（容错优先，FR-D 总则）。
 */
export function decodeStringBody(
  body: string,
  style: 'python' | 'json' | 'java' = 'python',
  strict = false,
  deadline?: Deadline,
  options: { onInvalidEscape?: (before: string, value: string) => void; preservePythonCodePoints?: boolean } = {},
): string {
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
      if (preservePythonCodePoints && !highSurrogate(body.charCodeAt(i - 1))) checkSurrogate(ch.charCodeAt(0));
      out += ch;
      continue;
    }
    if (i + 1 === body.length) {
      onInvalidEscape?.(ch, ch);
      out += ch;
      continue;
    }
    const n = body[++i];
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"' };
    if (simple[n] !== undefined) {
      out += simple[n];
      if (style === 'json' && n === "'") onInvalidEscape?.('\\' + n, simple[n]);
    } else if (style === 'python' && (n === '\n' || n === '\r')) {
      if (n === '\r' && body[i + 1] === '\n') i++;
    } else if (style === 'python' && (n === 'a' || n === 'v')) {
      out += n === 'a' ? '\u0007' : '\u000b';
    } else if ((style === 'python' || style === 'java') && /[0-7]/.test(n)) {
      const octal = body.slice(i, i + 3).match(/^[0-7]{1,3}/)![0];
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
        onInvalidEscape?.('\\' + n + digits, '\\' + n + digits);
        out += '\\' + n;
      }
    } else if (style !== 'python' && n === '/') {
      out += '/';
    } else {
      if (strict && style === 'python' && n === 'N') throw new Error('暂不支持 Python Unicode 名称转义');
      onInvalidEscape?.('\\' + n, '\\' + n);
      out += '\\' + n;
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

/** UTF-8 文本的两种 Base64 字母表及两类 URL 组件。仅处理当前值。 */
import { EscapeInputError, requireUtf8 } from './escapeError.js';
import { checkOutputSize, OutputBuilder } from './limits.js';

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const WEB = STANDARD.slice(0, 62) + '-_';
const SPACING = /[ \t\n\r\f]/;

function indexFor(chars: string): Uint8Array {
  const index = new Uint8Array(128);
  for (let i = 0; i < chars.length; i++) index[chars.charCodeAt(i)] = i;
  return index;
}

const STANDARD_INDEX = indexFor(STANDARD);
const WEB_INDEX = indexFor(WEB);

/** 优先使用原生 btoa，块边界取三个字节的整倍数。Base64url 编码不附加填充。 */
export function base64Encode(text: string, urlSafe = false): string {
  requireUtf8(text, urlSafe ? 'UTF-8 Base64url' : 'UTF-8 Base64');
  const bytes = new TextEncoder().encode(text);
  const padding = (3 - bytes.length % 3) % 3;
  checkOutputSize(4 * Math.ceil(bytes.length / 3) - (urlSafe ? padding : 0));
  const out = new OutputBuilder();
  const size = 3 * 8192;
  for (let start = 0; start < bytes.length; start += size) {
    const block = bytes.subarray(start, start + size);
    let part = typeof globalThis.btoa === 'function'
      ? globalThis.btoa(String.fromCharCode(...block))
      : encodeBlock(block);
    if (urlSafe) part = part.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    out.push(part);
  }
  return out.finish();
}

function encodeBlock(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += STANDARD[b0 >> 2];
    out += STANDARD[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : STANDARD[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : STANDARD[b2 & 63];
  }
  return out;
}

/** 只用于原生解码失败后的错误定位。正数为有效字节数，负数为首个错误片段的长度。 */
function utf8Width(bytes: Uint8Array, index: number): number {
  const first = bytes[index];
  if (first < 0x80) return 1;
  if (first < 0xc2 || first > 0xf4) return -1;
  const width = first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
  for (let i = 1; i < width; i++) {
    if (index + i >= bytes.length) return -i;
    const next = bytes[index + i];
    if (next < 0x80 || next > 0xbf) return -i;
    if (i === 1 && ((first === 0xe0 && next < 0xa0) || (first === 0xed && next >= 0xa0)
      || (first === 0xf0 && next < 0x90) || (first === 0xf4 && next > 0x8f))) return -2;
  }
  return width;
}

/** 标准 Base64 要求补齐；Base64url 允许完整填充或省略，禁止混合字母表和非零填充位。 */
export function base64Decode(text: string, urlSafe = false): string {
  const s = SPACING.test(text) ? text.replace(/[ \t\n\r\f]+/g, '') : text;
  if (!s) return '';
  const label = urlSafe ? 'Base64url' : 'Base64';
  const index = urlSafe ? WEB_INDEX : STANDARD_INDEX;
  const failure = (message: string, from: number, to = from + 1): never => {
    // 仅失败时换算去掉换行和空格前的位置，不为大输入常驻一份字符索引。
    if (text.length !== s.length) {
      let start = -1;
      let pos = 0;
      for (let i = 0; i < text.length; i++) {
        if (SPACING.test(text[i])) continue;
        if (pos === from) start = i;
        if (++pos === to) throw new EscapeInputError(message, start, i + 1);
      }
    }
    throw new EscapeInputError(message, from, to);
  };
  const bad = s.search(urlSafe ? /[^A-Za-z0-9_=-]/ : /[^A-Za-z0-9+/=]/);
  if (bad !== -1) {
    const hint = urlSafe && '+/'.includes(s[bad]) ? '，请检查是否为标准 Base64'
      : !urlSafe && '-_'.includes(s[bad]) ? '，请检查是否为 Base64url' : '';
    failure(label + ' 含非法字符' + hint, bad, bad + (s.codePointAt(bad)! > 0xffff ? 2 : 1));
  }
  const firstPad = s.indexOf('=');
  const count = firstPad < 0 ? s.length : firstPad;
  const padding = s.length - count;
  const mod = count % 4;
  if (padding > 2 || (padding === 2 && s.at(-1) !== '=') || (padding && padding !== 4 - mod)) {
    failure(label + ' 的 = 填充数量或位置不正确', count);
  }
  if (mod === 1) failure(label + ' 尾组只有一个字符，无法解码', count - 1);
  if (mod && !padding && !urlSafe) failure('标准 Base64 长度须为 4 的倍数，请检查末尾的 = 填充', count - mod, count);
  if ((mod === 2 && (index[s.charCodeAt(count - 1)] & 15)) ||
      (mod === 3 && (index[s.charCodeAt(count - 1)] & 3))) {
    failure(label + ' 末尾含非零填充位，请核对最后一组字符', count - 1);
  }
  const len = Math.floor(count * 3 / 4);
  const bytes = new Uint8Array(len);
  let p = 0;
  for (let i = 0; i < count; i += 4) {
    const a = index[s.charCodeAt(i)], b = index[s.charCodeAt(i + 1)];
    const c = index[s.charCodeAt(i + 2)], d = index[s.charCodeAt(i + 3)];
    bytes[p++] = (a << 2) | (b >> 4);
    if (p < len) bytes[p++] = ((b & 15) << 4) | (c >> 2);
    if (p < len) bytes[p++] = ((c & 3) << 6) | d;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    const message = label + ' 解码结果不是合法的 UTF-8 字节序列';
    for (let i = 0; i < bytes.length;) {
      const width = utf8Width(bytes, i);
      if (width < 0) {
        const begin = Math.floor(i / 3) * 4;
        const end = Math.min(s.length, Math.ceil((i - width) / 3) * 4);
        failure(message, begin, end);
      }
      i += width;
    }
    throw new Error(message);
  }
}

/** 单个组件，按 RFC 3986 或 application/x-www-form-urlencoded 规则。 */
export function urlEncode(text: string, form = false): string {
  requireUtf8(text, 'URL');
  const out = new OutputBuilder();
  const escape = (ch: string) => '%' + ch.charCodeAt(0).toString(16).toUpperCase();
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 32_768, text.length);
    if (end < text.length && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
    const encoded = encodeURIComponent(text.slice(start, end));
    out.push(form ? encoded.replace(/[!'()~]/g, escape).replace(/%20/g, '+') : encoded.replace(/[!'()*]/g, escape));
    start = end;
  }
  return out.finish();
}

export function urlDecode(text: string, form = false): string {
  try {
    return decodeURIComponent(form ? text.replace(/\+/g, ' ') : text);
  } catch {
    const syntax = '不是合法的 URL 百分号编码（% 后须跟两位十六进制）';
    const bytes = new Uint8Array(4);
    const utf8 = 'URL 百分号解码结果不是合法的 UTF-8 字节序列';
    // 只在异常路径检查，每次最多取一个 UTF-8 码点；原始加号与空格的长度相同。
    for (let i = text.indexOf('%'); i >= 0;) {
      const first = text.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(first)) throw new EscapeInputError(syntax, i, Math.min(i + 3, text.length));
      bytes[0] = parseInt(first, 16);
      if (bytes[0] < 128) { i = text.indexOf('%', i + 3); continue; }
      let count = 1;
      while (count < 4 && text[i + count * 3] === '%') {
        const start = i + count * 3;
        const hex = text.slice(start + 1, start + 3);
        if (!/^[0-9a-f]{2}$/i.test(hex)) break;
        bytes[count++] = parseInt(hex, 16);
      }
      const width = utf8Width(bytes.subarray(0, count), 0);
      if (width < 0) throw new EscapeInputError(utf8, i, i - width * 3);
      i = text.indexOf('%', i + width * 3);
    }
    throw new Error(utf8);
  }
}

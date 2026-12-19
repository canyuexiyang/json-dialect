import { categoryOf, unicodeEscape, type CharacterCategory } from './unicode.js';

export interface CharacterPlace {
  start: number;
  end: number;
  line: number;
  col: number;
}

export interface CharacterGroup {
  cp: number;
  category: CharacterCategory;
  /** 原文中的实际字符和可见的 \uXXXX 写法分别统计。 */
  escaped: boolean;
  count: number;
  checkpoints: CharacterPlace[];
  last: CharacterPlace;
}

export interface CharacterReport {
  groups: CharacterGroup[];
  raw: number;
  escaped: number;
  tabs: number;
  crlf: number;
  lf: number;
  cr: number;
  points: number;
  bytes: number | null;
}

const INTERVAL = 256;
const CHUNK = 32_768;

/** 不解码整份输入。只认反斜杠未被转义的、完整的四位十六进制写法。 */
function escapeAt(text: string, start: number): number {
  if (text[start] !== '\\' || text[start + 1] !== 'u' || start + 6 > text.length) return -1;
  let unit = 0;
  for (let i = start + 2; i < start + 6; i++) {
    const c = text.charCodeAt(i);
    const digit = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (digit < 0) return -1;
    unit = 16 * unit + digit;
  }
  return unit;
}

type Visit = (cp: number, category: CharacterCategory, escaped: boolean,
  start: number, end: number, line: number, col: number) => boolean;

function* walk(text: string, visit: Visit, from?: CharacterPlace) {
  let points = 0, bytes = 0, tabs = 0, crlf = 0, lf = 0, cr = 0;
  let lone = false;
  let i = from?.start ?? 0;
  let line = from?.line ?? 1;
  let lineStart = i - (from?.col ?? 0);
  let until = i + CHUNK;
  while (i < text.length) {
    if (i >= until) {
      until = i + CHUNK;
      yield i;
    }
    const start = i;
    let cp = text.codePointAt(i)!;
    if (cp === 13 || cp === 10) {
      if (cp === 13 && text[i + 1] === '\n') { crlf++; i += 2; }
      else { if (cp === 13) cr++; else lf++; i++; }
      points += i - start;
      bytes += i - start;
      line++;
      lineStart = i;
      continue;
    }
    if (cp === 9) { tabs++; points++; bytes++; i++; continue; }
    if (cp === 92 && text[i + 1] === '\\') {
      // 两个反斜杠代表原文中的一个反斜杠，紧邻的 uXXXX 不再参与匹配。
      i += 2;
      points += 2;
      bytes += 2;
      continue;
    }
    const unit = cp === 92 ? escapeAt(text, i) : -1;
    const escaped = unit >= 0;
    if (escaped) {
      cp = unit;
      i += 6;
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const low = escapeAt(text, i);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = 0x10000 + (unit - 0xd800) * 1024 + low - 0xdc00;
          i += 6;
        }
      }
      points += i - start;
      bytes += i - start;
    } else {
      i += cp > 0xffff ? 2 : 1;
      points++;
      bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    }
    if (cp >= 32 && cp < 127) continue;
    const category = categoryOf(cp);
    if (!category) continue;
    if (category === 'surrogate' && !escaped) lone = true;
    if (visit(cp, category, escaped, start, i, line, start - lineStart)) break;
  }
  return { points, bytes: lone ? null : bytes, tabs, crlf, lf, cr };
}

/** 按码点和表示方式分组。密集重复时每 256 处才需要保存一个坐标。 */
export function* inspectCharacters(text: string): Generator<number, CharacterReport> {
  const groups = new Map<number, CharacterGroup>();
  let raw = 0, escaped = 0;
  const info = yield* walk(text, (cp, category, spelling, start, end, line, col) => {
    const key = cp * 2 + Number(spelling);
    let group = groups.get(key);
    if (!group) {
      group = { cp, category, escaped: spelling, count: 0, checkpoints: [], last: { start, end, line, col } };
      groups.set(key, group);
    }
    if (spelling) escaped++;
    else raw++;
    const last = group.last;
    last.start = start;
    last.end = end;
    last.line = line;
    last.col = col;
    if (group.count % INTERVAL === 0) group.checkpoints.push({ ...last });
    group.count++;
    return false;
  });
  return { groups: [...groups.values()], raw, escaped, ...info };
}

export function* characterAt(text: string, group: CharacterGroup, index: number): Generator<number, CharacterPlace> {
  if (!Number.isInteger(index) || index < 0 || index >= group.count) throw new RangeError('字符位置不在范围内');
  if (index === group.count - 1) return group.last;
  const check = group.checkpoints[Math.floor(index / INTERVAL)];
  let remaining = index % INTERVAL;
  if (!remaining) return check;
  let place: CharacterPlace | undefined;
  yield* walk(text, (cp, _, escaped, start, end, line, col) => {
    if (cp !== group.cp || escaped !== group.escaped || remaining-- > 0) return false;
    place = { start, end, line, col };
    return true;
  }, check);
  if (!place) throw new RangeError('字符索引与原文不匹配');
  return place;
}

export const MAX_EXPLICIT_JSON_UNITS = 2 * 1024 * 1024;
export type ExplicitJson =
  | { ok: true; text: string; changed: number }
  | { ok: false; message: string };

/**
 * 只对解析器已确认的严格 JSON 或本工具的标准 JSON 输出调用。
 * 除文件开头的 BOM，所列的原始字符在严格 JSON 中只能出现在字符串里。
 * 逐片复制其余内容，键名、重复项、数字、原转义和结构空白全部保留。
 */
export function* explicitJson(text: string): Generator<number, ExplicitJson> {
  const tooLarge = { ok: false as const, message: '显式转义后的 JSON 超过 2 Mi 个 UTF-16 单元，请拆分文档' };
  if (text.length > MAX_EXPLICIT_JSON_UNITS) return tooLarge;
  let units = text.length;
  const parts: string[] = [];
  let cursor = 0, changed = 0;
  const cache = new Map<number, string>();
  yield* walk(text, (cp, _, escaped, start, end) => {
    if (escaped || (start === 0 && cp === 0xfeff)) return false;
    let value = cache.get(cp);
    if (value === undefined) {
      value = unicodeEscape(cp);
      cache.set(cp, value);
    }
    units += value.length - (end - start);
    if (units > MAX_EXPLICIT_JSON_UNITS) return true;
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(value);
    cursor = end;
    changed++;
    return false;
  });
  if (units > MAX_EXPLICIT_JSON_UNITS) return tooLarge;
  if (!changed) return { ok: false, message: '没有需要展开的实际字符。文件开头的 BOM 和原有转义保持不变。' };
  parts.push(text.slice(cursor));
  return { ok: true, text: parts.join(''), changed };
}

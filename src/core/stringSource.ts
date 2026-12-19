/**
 * 对应解码后的 UTF-16 边界与源字符串字面量中的边界。
 * 仅当整段解码值可验证时才提供位置。不同层各自映射，不靠查找首个同名值。
 */
export interface StringOrigin {
  at(offset: number): number;
}

const BLOCK = 128;

/** 已验证的 JSON 字符串中，每个普通码元、短转义、\uXXXX 均产生一个 UTF-16 码元。 */
function step(raw: string, at: number): number {
  return at + (raw[at] !== '\\' ? 1 : raw[at + 1] === 'u' ? 6 : 2);
}

/** 原文传完整节点，返回相对于节点起点的偏移，已包括外层引号。 */
export function stringOrigin(raw: string, decoded: string): StringOrigin | null {
  const quoted = raw[0] === '"' || raw[0] === "'";
  const widths = quoted ? [1, 3] : [0];
  for (const width of widths) {
    if (raw.length !== decoded.length + width * 2) continue;
    if (width) {
      const quote = raw[0].repeat(width);
      if (!raw.startsWith(quote) || !raw.endsWith(quote)) continue;
    }
    if (raw.slice(width, raw.length - width) === decoded) return { at: index => index + width };
  }
  if (raw.length < 2 || raw[0] !== '"' || raw.at(-1) !== '"') return null;
  try {
    // 只解包一层字符串。内部的 JSON 仍由项目解析器读取以保留数字和重复键。
    if (JSON.parse(raw) !== decoded) return null;
  } catch { return null; }
  return indexLiteral(raw, decoded);
}

function indexLiteral(raw: string, decoded: string): StringOrigin | null {
  const starts = new Uint32Array(Math.floor(decoded.length / BLOCK) + 1);
  let cursor = 1;
  starts[0] = cursor;
  for (let i = 1; i <= decoded.length; i++) {
    cursor = step(raw, cursor);
    if (i % BLOCK === 0) starts[i / BLOCK] = cursor;
  }
  if (cursor !== raw.length - 1) return null;
  return {
    at(offset) {
      const block = Math.floor(offset / BLOCK);
      let from = starts[block];
      for (let i = block * BLOCK; i < offset; i++) from = step(raw, from);
      return from;
    },
  };
}

/** 只允许严格、完整、带双引号的 Java 外壳进入精确坐标映射。 */
export function unwrapString(raw: string): { value: string; origin: StringOrigin } | null {
  const literal = raw.trim();
  if (literal.length < 2 || literal[0] !== '"' || literal.at(-1) !== '"') return null;
  let value: string;
  try {
    value = JSON.parse(literal);
  } catch { return null; }
  const origin = indexLiteral(literal, value);
  if (!origin) return null;
  const start = raw.length - raw.trimStart().length;
  return { value, origin: { at: offset => start + origin.at(offset) } };
}

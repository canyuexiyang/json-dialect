/** 需要核对的字符不一定是错误。连接符和变体选择符可能决定文字或表情的外观。 */
export const CHARACTER_CATEGORIES = {
  bidi: '方向控制',
  format: '零宽与格式',
  space: '特殊空白',
  control: '控制字符',
  variant: '连接与变体',
  surrogate: '孤立代理项',
  replacement: '替换字符',
} as const;

export type CharacterCategory = keyof typeof CHARACTER_CATEGORIES;

const NAMES: Record<number, string> = {
  0: '空字符', 8: '退格', 9: '水平制表', 10: '换行', 11: '垂直制表', 12: '换页', 13: '回车',
  27: '转义控制符', 127: '删除控制符', 133: '下一行',
  0xa0: '不换行空格', 0xad: '软连字符', 0x34f: '组合字素连接符', 0x61c: '阿拉伯字母标记',
  0x1680: '欧甘空格', 0x180e: '蒙古文元音分隔符',
  0x2007: '数字空格', 0x2009: '细空格', 0x200a: '极细空格',
  0x200b: '零宽空格', 0x200c: '零宽非连接符', 0x200d: '零宽连接符',
  0x200e: '从左至右标记', 0x200f: '从右至左标记',
  0x2028: '行分隔符', 0x2029: '段落分隔符',
  0x202a: '从左至右嵌入', 0x202b: '从右至左嵌入', 0x202c: '结束方向格式',
  0x202d: '从左至右覆盖', 0x202e: '从右至左覆盖', 0x202f: '窄不换行空格',
  0x205f: '中数学空格', 0x2060: '单词连接符', 0x2066: '从左至右隔离', 0x2067: '从右至左隔离',
  0x2068: '按首个强方向隔离', 0x2069: '结束方向隔离', 0x3000: '全角空格',
  0xfe0e: '文本样式选择符', 0xfe0f: '表情样式选择符', 0xfeff: 'BOM 或零宽不换行空格',
  0xfff9: '行间注释定位符', 0xfffa: '行间注释分隔符', 0xfffb: '行间注释终止符',
  0xfffc: '对象替换字符', 0xfffd: '替换字符',
};

export function categoryOf(cp: number): CharacterCategory | undefined {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 'control';
  if (cp < 0xa0) return;
  if (cp === 0xa0 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) ||
      cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f || cp === 0x3000) return 'space';
  if (cp === 0x61c || cp === 0x200e || cp === 0x200f ||
      (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return 'bidi';
  if (cp === 0x200c || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) ||
      (cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) return 'variant';
  if (cp === 0xad || cp === 0x34f || cp === 0x180e || cp === 0x200b || cp === 0xfeff ||
      (cp >= 0x2060 && cp <= 0x2064) || (cp >= 0x206a && cp <= 0x206f) ||
      cp === 0xe0001 || (cp >= 0xe0020 && cp <= 0xe007f)) return 'format';
  if (cp >= 0xd800 && cp <= 0xdfff) return 'surrogate';
  if (cp >= 0xfff9 && cp <= 0xfffb) return 'format';
  if (cp === 0xfffc || cp === 0xfffd) return 'replacement';
}

export function codeLabel(cp: number): string {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

export function characterName(cp: number): string {
  if (NAMES[cp]) return NAMES[cp];
  const category = categoryOf(cp);
  return category ? CHARACTER_CATEGORIES[category] : '字符';
}

/** 非法十六进制序列最多跨越标称位数。避开下一个转义、控制串及代理对中点。 */
export function brokenEscapeEnd(text: string, start: number, width: number): number {
  let end = start;
  while (end < text.length && end < start + width && text[end] !== '\\' && text.charCodeAt(end) >= 32) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return end;
}

/** 一个增补平面字符对应两个 JSON 的 UTF-16 转义单元。 */
export function unicodeEscape(cp: number): string {
  const text = String.fromCodePoint(cp);
  const escapeUnit = (i: number) => '\\u' + text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return text.length === 2 ? escapeUnit(0) + escapeUnit(1) : escapeUnit(0);
}

/** 仅用于短诊断和上下文。不能用它替换用户的实际复制、下载或路径文本。 */
export function describeSpecial(text: string): string {
  let result = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    result += categoryOf(cp) ? '⟨' + codeLabel(cp) + '⟩' : ch;
  }
  return result;
}

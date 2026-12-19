/** 与编辑器保持一致。坐标仍为原文 UTF-16 偏移，CRLF 只增加一个行号。 */
export function lineBreakWidth(text: string, pos: number): number {
  if (text[pos] === '\n') return 1;
  if (text[pos] !== '\r') return 0;
  return text[pos + 1] === '\n' ? 2 : 1;
}

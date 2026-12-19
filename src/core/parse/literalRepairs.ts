import { encodeJsonContent } from '../escape.js';
import { ParseError, errAt, type Deadline } from '../errors.js';
import type { Mark, Token } from '../lexer.js';
import { checkFixBudget } from '../limits.js';
import { lineBreakWidth } from '../lines.js';

/** 对于 JSON，只有 SP、TAB、CR、LF 是合法空白。Python 还允许换页，不能使用垂直制表。 */
export function validateTrivia(tokens: Token[], python: boolean, strict: boolean, marks: Mark[]): void {
  const invalid = python ? /\v/ : /[\f\v]/;
  for (const token of tokens) {
    if (!python && strict && token.type === 'comment') throw errAt('unexpected_token', token, 'JSON 不支持注释');
    if (token.type !== 'ws' || !invalid.test(token.raw)) continue;
    for (const { 0: before, index } of token.raw.matchAll(python ? /\v+/g : /[\f\v]+/g)) {
      const { line } = token;
      const col = token.col + index;
      if (strict) {
        const start = token.start + index;
        const code = before[0] === '\v' ? 'U+000B 垂直制表' : 'U+000C 换页';
        throw new ParseError('unexpected_char', line, col, (python ? 'Python' : 'JSON') + ' 空白字符无效，' + code, {
          line, col, start, end: start + before.length,
        });
      }
      checkFixBudget(marks.length + 1);
      marks.push({ type: 'invalid_space', line, col, before, after: '' });
    }
  }
}

/** 逐次推进到错误处。前面的 CRLF 只增加一行，增补平面字符占两个 UTF-16 列。 */
function positionOf(token: Token, body: string, deadline?: Deadline) {
  let line = token.line;
  let lineStart = -token.col - (token.triple ? 3 : 1);
  let cursor = 0;
  return (offset: number) => {
    while (cursor < offset) {
      deadline?.check();
      const width = lineBreakWidth(body, cursor);
      cursor += width || 1;
      if (width) {
        line++;
        lineStart = cursor;
      }
    }
    return { line, col: offset - lineStart };
  };
}

export function markInvalidEscapes(token: Token, body: string, marks: Mark[], deadline?: Deadline) {
  let locate: ReturnType<typeof positionOf> | undefined;
  return (before: string, value: string, offset: number) => {
    checkFixBudget(marks.length + 1);
    locate ??= positionOf(token, body, deadline);
    marks.push({ type: 'escape_normalized', ...locate(offset), before, after: encodeJsonContent(value, deadline) });
  };
}

/** 直接写进 JSON 源码的控制字符与已合法转义的 \t、\u0000 要区分。连续一段只报一次。 */
export function markControlRuns(token: Token, body: string, marks: Mark[], deadline?: Deadline): void {
  if (!/[\x00-\x1f]/.test(body)) return;
  const locate = positionOf(token, body, deadline);
  for (const { 0: before, index } of body.matchAll(/[\x00-\x1f]+/g)) {
    checkFixBudget(marks.length + 1);
    // 修正面板只需预览。不能为长控制串再分配一份可能膨胀六倍的转义文本。
    const after = encodeJsonContent(before.slice(0, 25), deadline);
    marks.push({ type: 'control_escaped', ...locate(index), before, after });
  }
}

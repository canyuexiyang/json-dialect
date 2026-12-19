/** 纯文本逐步编解码。仅最终成功时返回完整结果，其余步骤只保留有界预览。 */
import { escapeText, type EscapeDir, type EscapeStyle, type EscapeOptions, type EscapeResult } from './escapeText.js';
import { computeStats } from './index.js';

export const MAX_ESCAPE_STEPS = 8;
const PREVIEW_UNITS = 12_000;

export interface EscapeStep {
  style: EscapeStyle;
  dir: EscapeDir;
  options: EscapeOptions;
}

export interface EscapeFrame {
  excerpt: string;
  offset: number;
  units: number;
  chars: number;
  note?: string;
}

export type EscapeRun =
  | { ok: true; frames: EscapeFrame[]; output: string }
  | { ok: false; frames: EscapeFrame[]; output: ''; error: string; failedAt: number; range?: EscapeResult['range'] };

/** 错误晚于预览上限时移动窗口，切口避开代理对和 CRLF。 */
export function escapeFrame(text: string, note?: string, focus = 0): EscapeFrame {
  let offset = Math.max(0, Math.min(text.length - PREVIEW_UNITS, focus - PREVIEW_UNITS / 2));
  const splits = (i: number) => (text[i - 1] === '\r' && text[i] === '\n') ||
    (text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff &&
      text.charCodeAt(i - 1) >= 0xd800 && text.charCodeAt(i - 1) <= 0xdbff);
  if (offset && splits(offset)) offset--;
  let end = Math.min(text.length, offset + PREVIEW_UNITS);
  if (end < text.length && splits(end)) end--;
  // 避免长文档的短切片在引擎内部继续引用整个字符串。
  const excerpt = text.length <= PREVIEW_UNITS ? text : Array.from(text.slice(offset, end)).join('');
  return { excerpt, offset, units: text.length, chars: computeStats(text).chars, note };
}

export function runEscapeSteps(input: string, steps: readonly EscapeStep[]): EscapeRun {
  const frames = [escapeFrame(input)];
  if (!steps.length || steps.length > MAX_ESCAPE_STEPS) {
    return { ok: false, output: '', frames, failedAt: 0, error: '请配置 1 到 ' + MAX_ESCAPE_STEPS + ' 步操作' };
  }
  let text = input;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const response = escapeText(text, step.style, step.dir, step.options);
    if (!response.ok) {
      const { range } = response;
      if (range && range.end > frames[i].excerpt.length) {
        frames[i] = escapeFrame(text, frames[i].note, range.start);
      }
      return {
        ok: false, frames, output: '', range, failedAt: i + 1,
        error: response.error ?? '转义失败',
      };
    }
    text = response.output;
    frames.push(escapeFrame(text, response.note));
  }
  return { ok: true, frames, output: text };
}

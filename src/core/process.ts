import { convert, type ConvertOptions, type ConvertResult } from './index.js';
import { renderDocument, withRendering, type RenderOptions } from './render.js';
import { escapeText, type EscapeStyle, type EscapeDir, type EscapeOptions, type EscapeResult } from './escapeText.js';

/** 主线程和本地 Worker 共用同一处理入口。每个请求只包含本次任务需要的文本和选项。 */
export type TextRequest =
  | { kind: 'convert'; text: string; options: ConvertOptions }
  | { kind: 'render'; document: ConvertResult; options: RenderOptions; prefix: string }
  | { kind: 'escape'; text: string; style: EscapeStyle; dir: EscapeDir; options: EscapeOptions };

export type TextResult =
  | { kind: 'convert'; result: ConvertResult }
  | { kind: 'escape'; result: EscapeResult };

export function processText(request: TextRequest): TextResult {
  if (request.kind === 'render') {
    const output = renderDocument(request.document, request.options);
    return { kind: 'convert', result: withRendering(request.document, output, request.prefix) };
  }
  if (request.kind === 'escape') {
    const { text, style, dir, options } = request;
    return { kind: 'escape', result: escapeText(text, style, dir, options) };
  }
  return { kind: 'convert', result: convert(request.text, request.options) };
}

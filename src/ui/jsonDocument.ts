import type { ConvertResult, JVal } from '../core/index.js';
import { processText, type TextRequest } from '../core/process.js';
import { startProcessJob } from './processJob.js';

export type LoadResult = { ok: true; ir: JVal } | { ok: false; message: string };

/** 只读工具共用严格解析。短文本同步返回，大文本沿用可停止的后台处理与词元上限。 */
export function readJsonDocument(text: string, done: (result: LoadResult) => void): (() => void) | undefined {
  const fail = (message: string) => done({ ok: false, message });
  const request: TextRequest = {
    kind: 'convert', text,
    options: { force: 'json', strictOnly: true, target: 'json', minify: true, collectValues: false, noPrefixHint: true },
  };
  const finish = (result: ConvertResult) => {
    if (!result.ir || result.status === 'error' || result.status === 'timeout') {
      fail('无法按严格 JSON 解析。' + (result.error?.message ?? '内容为空。'));
      return;
    }
    done({ ok: true, ir: result.ir });
  };
  if (text.length > 100_000) {
    const cancel = startProcessJob(request, response => {
      if (response.kind === 'convert') finish(response.result);
      else fail('读取失败，请重试。');
    }, fail);
    if (cancel) return cancel;
  }
  const response = processText(request);
  if (response.kind === 'convert') finish(response.result);
}

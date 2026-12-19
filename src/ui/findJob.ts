import { findDocument, type FindRequest, type FindResult } from '../core/find.js';

/** 用户输入的正则有不可预知的回溯开销。只在本地独立线程中运行，失败时也不回退到界面线程。 */
export function runFindJob(request: FindRequest, finish: (result: FindResult) => void): () => void {
  if (!request.pattern.regexp && request.text.length <= 100_000) {
    finish(findDocument(request));
    return () => {};
  }
  let worker: Worker | undefined;
  let timer: number | undefined;
  let active = true;
  const stop = () => {
    active = false;
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  };
  const done = (result: FindResult) => {
    if (!active) return;
    stop();
    finish(result);
  };
  const fail = () => {
    if (!active) return;
    if (request.pattern.regexp) done({ ok: false, message: '正则查找需要本地工作线程，请改用普通文本' });
    else done(findDocument(request));
  };
  try {
    worker = new Worker(new URL('./find.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('error', event => { event.preventDefault(); fail(); });
    worker.addEventListener('messageerror', fail);
    worker.addEventListener('message', ({ data }: MessageEvent<FindResult>) => done(data));
    timer = window.setTimeout(() => done({ ok: false, message: '查找超时，已停止。请简化条件' }), 2500);
    worker.postMessage(request);
  } catch { fail(); }
  return stop;
}

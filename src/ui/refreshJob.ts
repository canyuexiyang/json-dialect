import { transformSnapshot, type RefreshRequest, type RefreshResponse } from './refreshCodec.js';

/** 输入有变化就停止旧任务。压缩属于后台优化，不可用时不把昂贵操作转移到编辑线程。 */
export function refreshJob(request: RefreshRequest, done: (result: RefreshResponse) => void): () => void {
  let worker: Worker | undefined;
  let active = true;
  let fallback = false;
  const cancel = () => {
    active = false;
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  };
  const finish = (result: RefreshResponse) => {
    if (!active) return;
    cancel();
    done(result);
  };
  const timer = window.setTimeout(() => finish({ type: 'failed' }), 12000);
  function unavailable(): void {
    if (!active || fallback) return;
    fallback = true;
    worker?.terminate();
    worker = undefined;
    // 若用户已保存的压缩快照只能在当前页解码，仍尝试按流恢复。先返回可用的编辑器。
    if (request.type === 'restore') void transformSnapshot(request).then(finish);
    else queueMicrotask(() => finish({ type: 'failed' }));
  }
  try {
    worker = new Worker(new URL('./refresh.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (event: MessageEvent<RefreshResponse>) => {
      if (!fallback) finish(event.data ?? { type: 'failed' });
    });
    worker.addEventListener('error', event => { event.preventDefault(); unavailable(); });
    worker.addEventListener('messageerror', unavailable);
    worker.postMessage(request);
  } catch { unavailable(); }
  return cancel;
}

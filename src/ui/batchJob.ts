import { createBatchJob, type BatchRequest, type BatchResult } from '../core/batch.js';
import { unpackBatch, type BatchResponse } from './batchTransfer.js';

const BATCH_SILENCE_MS = 12_000;

/**
 * 只监听当前批次。允许长批次持续报告进度；载入失败时分片降级，
 * 后台长时间不回应或结果不可读时明确终止，绝不拿已处理的前半批替代结果。
 */
export function runBatchJob(
  request: BatchRequest,
  onProgress: (processed: number) => void,
  onResult: (result: BatchResult) => void,
  onError: (message: string) => void,
): () => void {
  let worker: Worker | undefined;
  let timer: number | undefined;
  let stopped = false;

  function stopWorker(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }

  function stop(): void {
    stopped = true;
    stopWorker();
  }

  function fail(message: string): void {
    if (stopped) return;
    stop();
    onError(message);
  }

  function done(result: BatchResult): void {
    if (stopped) return;
    if (!result?.complete && !result?.error) { fail('批量结果不完整，请重试。'); return; }
    stop();
    onResult(result);
  }

  function watchdog(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fail('后台长时间无响应，已停止本批。请拆分后重试。'), BATCH_SILENCE_MS);
  }

  function runLocally(): void {
    stopWorker();
    let job: ReturnType<typeof createBatchJob> | undefined;
    let progressAt = performance.now() + 100;
    function advance(): void {
      if (stopped) return;
      let finished: boolean;
      try {
        job ??= createBatchJob(request);
        finished = job.step(500, performance.now() + 12);
      } catch {
        fail('批量处理失败，请检查输入或缩小批次。');
        return;
      }
      if (finished) { done(job.result); return; }
      if (performance.now() >= progressAt) {
        onProgress(job.result.rows.length);
        progressAt = performance.now() + 100;
      }
      if (!stopped) timer = window.setTimeout(advance, 0);
    }
    timer = window.setTimeout(advance, 0);
  }

  try {
    worker = new Worker(new URL('./batch.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }: MessageEvent<BatchResponse>) => {
      if (!worker || stopped) return;
      if (data?.type === 'progress') {
        watchdog();
        onProgress(data.processed);
      } else if (data?.type === 'packed') {
        let result;
        try { result = unpackBatch(data, request.input.length); }
        catch { fail('批量结果不完整，请重试。'); return; }
        done(result);
      } else if (data?.type === 'complete') done(data.result);
      else fail('无法读取批量结果，请重试。');
    });
    worker.addEventListener('messageerror', () => {
      if (worker) fail('无法读取批量结果，请重试。');
    });
    worker.addEventListener('error', event => {
      event.preventDefault();
      if (worker && !stopped) runLocally();
    });
    watchdog();
    worker.postMessage(request);
  } catch {
    runLocally();
  }
  return stop;
}

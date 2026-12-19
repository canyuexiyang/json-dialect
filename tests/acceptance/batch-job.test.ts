// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBatchJob, type BatchRequest } from '../../src/core/batch.js';
import { prepareBatch } from '../../src/ui/batchTransfer.js';
import { runBatchJob } from '../../src/ui/batchJob.js';

const request: BatchRequest = { input: '{"id":9007199254740993}\n\n2', mode: 'ndjson' };
const workers: DeferredWorker[] = [];
class DeferredWorker extends EventTarget {
  terminate = vi.fn();
  request!: BatchRequest;
  constructor() { super(); workers.push(this); }
  postMessage(input: BatchRequest) { this.request = input; }
  progress() { this.dispatchEvent(new MessageEvent('message', { data: { type: 'progress', processed: 2 } })); }
  complete(partial = false) {
    const job = createBatchJob(this.request);
    job.step(partial ? 1 : Infinity);
    this.dispatchEvent(new MessageEvent('message', { data: { type: 'complete', result: job.result } }));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', DeferredWorker);
  workers.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(input: BatchRequest = request) {
  const progress = vi.fn();
  const finish = vi.fn();
  const fail = vi.fn();
  const cancel = runBatchJob(input, progress, finish, fail);
  return { progress, finish, fail, cancel, worker: workers.at(-1)! };
}

describe('本地批量任务的生命周期', () => {
  it('每次进度会延长等待，完成后忽略迟到消息与旧定时器', () => {
    const job = start();
    vi.advanceTimersByTime(10000);
    job.worker.progress();
    vi.advanceTimersByTime(10000);
    expect(job.fail).not.toHaveBeenCalled();
    job.worker.complete();
    job.worker.progress();
    job.worker.complete();
    vi.runAllTimers();
    expect(job.progress).toHaveBeenCalledOnce();
    expect(job.progress).toHaveBeenCalledWith(2);
    expect(job.finish).toHaveBeenCalledOnce();
    expect(job.finish.mock.calls[0][0].rows[0].json).toBe('{"id":9007199254740993}');
    expect(job.worker.terminate).toHaveBeenCalledOnce();
    expect(job.fail).not.toHaveBeenCalled();
  });

  it('大批次仅在完整还原后发布一次，损坏或已取消的任务不会发布', () => {
    const input = { input: '1.2300\n'.repeat(4200), mode: 'ndjson' } as const;
    const source = createBatchJob(input);
    source.step();
    const message = prepareBatch(source.result);
    if (message.type !== 'packed') throw new Error('应使用大批次消息');
    for (const state of ['ok', 'broken', 'cancelled']) {
      const job = start(input);
      if (state === 'cancelled') job.cancel();
      const data = state === 'broken' ? { ...message, text: [] } : message;
      job.worker.dispatchEvent(new MessageEvent('message', { data }));
      job.worker.dispatchEvent(new MessageEvent('message', { data: message }));
      vi.runAllTimers();
      expect(job.finish).toHaveBeenCalledTimes(state === 'ok' ? 1 : 0);
      expect(job.fail).toHaveBeenCalledTimes(state === 'broken' ? 1 : 0);
      if (state === 'ok') expect(job.finish.mock.calls[0][0].rows.at(-1)).toMatchObject({ json: '1.2300', line: 4200 });
    }
  });

  it('长时间无响应、消息不可读或仅收到半批时失败，不返回残留结果', () => {
    for (const mode of ['timeout', 'unreadable', 'partial']) {
      const job = start();
      if (mode === 'timeout') vi.advanceTimersByTime(13000);
      else if (mode === 'unreadable') job.worker.dispatchEvent(new MessageEvent('messageerror'));
      else job.worker.complete(true);
      job.worker.complete();
      vi.runAllTimers();
      expect(job.fail).toHaveBeenCalledOnce();
      expect(job.worker.terminate).toHaveBeenCalledOnce();
      expect(job.finish).not.toHaveBeenCalled();
    }
  });

  it('停止以后不会因迟到错误触发主线程重算，不影响下一批次', () => {
    const abandoned = start();
    abandoned.cancel();
    const fresh = start();
    abandoned.worker.dispatchEvent(new Event('error'));
    abandoned.worker.progress();
    abandoned.worker.complete();
    fresh.worker.complete();
    vi.runAllTimers();
    expect(abandoned.finish).not.toHaveBeenCalled();
    expect(abandoned.progress).not.toHaveBeenCalled();
    expect(abandoned.fail).not.toHaveBeenCalled();
    expect(fresh.finish).toHaveBeenCalledOnce();
  });

  it('本地 Worker 加载失败或不可用时，分段降级仍可取消或完整返回', () => {
    const loadError = start();
    loadError.worker.dispatchEvent(new Event('error'));
    loadError.worker.complete();
    vi.stubGlobal('Worker', undefined);
    const cancelled = start();
    const completed = start();
    cancelled.cancel();
    vi.runAllTimers();
    expect(loadError.finish).toHaveBeenCalledOnce();
    expect(loadError.worker.terminate).toHaveBeenCalledOnce();
    expect(loadError.finish.mock.calls[0][0].stats).toEqual({ success: 2, error: 0, candidate: 0, skipped: 1 });
    expect(cancelled.finish).not.toHaveBeenCalled();
    expect(completed.finish).toHaveBeenCalledOnce();
    expect(completed.fail).not.toHaveBeenCalled();
  });
});

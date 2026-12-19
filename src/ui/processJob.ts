import { prepareWorker, unpackConversion, type WorkerResponse } from './processTransfer.js';
import { processText, type TextRequest, type TextResult } from '../core/process.js';
import { withRendering } from '../core/render.js';

// 内核另有 3 秒转换预算。额外时间用于加载脚本、消息传输及异常挂起保护。
const WORKER_TIMEOUT_MS = 8_000;

/** 单任务单 Worker。取消直接终止计算，同时忽略可能已经排队的结果。 */
export function startProcessJob(
  request: TextRequest,
  onResult: (message: TextResult) => void,
  onFailure: (message: string) => void,
): (() => void) | undefined {
  if (typeof Worker === 'undefined') return;
  let worker: Worker;
  try {
    worker = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return;
  }

  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    window.clearTimeout(timer);
    worker.terminate();
  };
  const timer = window.setTimeout(() => {
    cancel();
    onFailure('后台处理超时，已停止。请拆分文本后重试');
  }, WORKER_TIMEOUT_MS);
  worker.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
    if (!active) return;
    cancel();
    if (data?.kind === 'rendered' && request.kind === 'render') {
      if (typeof data.result?.output !== 'string' || !Array.isArray(data.result.fixes)) {
        onFailure('后台处理结果不完整，请重试');
        return;
      }
      onResult({ kind: 'convert', result: withRendering(request.document, data.result, request.prefix) });
    } else if (data?.kind === 'packed' && request.kind === 'convert') {
      let result;
      try {
        result = unpackConversion(data);
      } catch {
        onFailure('后台处理结果不完整，请重试');
        return;
      }
      onResult({ kind: 'convert', result });
    } else if (!data || data.kind === 'failed' || data.kind !== request.kind) {
      onFailure('后台处理失败，请检查输入或拆分文本后重试');
    } else {
      onResult(data);
    }
  });
  worker.addEventListener('messageerror', () => {
    if (!active) return;
    cancel();
    onFailure('无法接收后台处理结果，请拆分文本后重试');
  });
  worker.addEventListener('error', event => {
    event.preventDefault();
    if (!active) return;
    cancel();
    // 运行环境不允许加载本地 Worker 时，仍可按原流程完成处理。
    onResult(processText(request));
  });
  try {
    const wire = prepareWorker(request);
    if (wire.kind === 'render') worker.postMessage(wire, [wire.document.records.buffer]);
    else worker.postMessage(wire);
  } catch {
    cancel();
    return;
  }
  return cancel;
}

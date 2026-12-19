import { processWorker, type WorkerRequest } from './processTransfer.js';

self.addEventListener('message', ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const response = processWorker(data);
    if (response.kind === 'packed') {
      self.postMessage(response, { transfer: [response.records.buffer] });
    } else {
      self.postMessage(response);
    }
  } catch {
    // 区分 worker 加载失败和任务处理失败。后者不能把同一个昂贵任务转到主线程重算。
    self.postMessage({ kind: 'failed' });
  }
});

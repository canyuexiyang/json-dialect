import { createBatchJob, type BatchRequest } from '../core/batch.js';
import { prepareBatch, type BatchResponse } from './batchTransfer.js';

const scope = self as unknown as {
  addEventListener(type: 'message', listener: (event: MessageEvent<BatchRequest>) => void): void;
  postMessage(message: BatchResponse, transfer?: Transferable[]): void;
};

scope.addEventListener('message', ({ data }) => {
  const job = createBatchJob(data);
  let progressAt = performance.now() + 100;
  while (!job.step(500, performance.now() + 100)) {
    if (performance.now() < progressAt) continue;
    scope.postMessage({ type: 'progress', processed: job.result.rows.length });
    progressAt = performance.now() + 100;
  }
  const response = prepareBatch(job.result);
  scope.postMessage(response, response.type === 'packed' ? [response.records.buffer] : []);
});

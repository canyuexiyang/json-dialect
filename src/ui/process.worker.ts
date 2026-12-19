import { processText, type TextRequest } from '../core/process.js';
import { packConversion } from './processTransfer.js';

self.addEventListener('message', ({ data }: MessageEvent<TextRequest>) => {
  try {
    const response = processText(data);
    if (response.kind === 'convert' && response.result.ir) {
      // 格式化非 Map 时不显示类型面板，无须跨线程传递每个值的路径与原文。
      if (response.result.source !== 'map' && data.kind === 'convert' && data.options.mapOverridesOnly) {
        response.result.values = [];
      }
      const packed = packConversion(response.result);
      self.postMessage(packed, { transfer: [packed.records.buffer] });
    } else {
      self.postMessage(response);
    }
  } catch {
    // 区分 worker 加载失败和任务处理失败。后者不能把同一个昂贵任务转到主线程重算。
    self.postMessage({ kind: 'failed' });
  }
});

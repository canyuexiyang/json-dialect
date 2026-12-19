import { transformSnapshot, type RefreshRequest } from './refreshCodec.js';

// 本地线程不访问任何存储。压缩后的结果交给原标签页，由页面在离开时核对后写入。
self.addEventListener('message', async (event: MessageEvent<RefreshRequest>) => {
  self.postMessage(await transformSnapshot(event.data));
});

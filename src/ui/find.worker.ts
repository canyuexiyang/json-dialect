import { findDocument, type FindRequest } from '../core/find.js';

self.addEventListener('message', (event: MessageEvent<FindRequest>) => {
  const result = findDocument(event.data);
  if (result.ok) self.postMessage(result, { transfer: [result.ranges.buffer] });
  else self.postMessage(result);
});

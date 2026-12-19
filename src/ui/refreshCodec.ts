import { safeSnapshot, TABS, type RefreshSnapshot } from './stateValidation.js';

export const REFRESH_KEY = 'json-dialect-refresh-snapshot';
export const PACKED_PREFIX = 'json-dialect-gzip-1:';
export const UNAVAILABLE = 'json-dialect-refresh-missed';
// Chromium 按键和值的 UTF-16 码元总数计费。实际写入仍可能因其他条目或策略失败。
export const MAX_REFRESH_UNITS = 5 * 1024 * 1024 - REFRESH_KEY.length;
export const MAX_RESTORE_BYTES = 32 * 1024 * 1024;
const MAX_HEADER = 1024;
const MAX_GZIP_BYTES = Math.floor((MAX_REFRESH_UNITS - MAX_HEADER) / 4) * 3;

export type RefreshRequest =
  | { type: 'prepare'; snapshot: RefreshSnapshot }
  | { type: 'restore'; payload: string };

export type RefreshResponse =
  | { type: 'plain' }
  | { type: 'packed'; payload: string }
  | { type: 'restored'; snapshot: RefreshSnapshot }
  | { type: 'failed' };

export function sourceUnits(snapshot: RefreshSnapshot): number {
  let units = 0;
  for (const w of Object.values(snapshot.workspaces)) units += w.input.length + (w.strippedPrefix?.length ?? 0);
  return units;
}

/** 只核对正文，切换工作区或调整选项时，压缩的正文可直接复用。 */
export function sameInputs(a: RefreshSnapshot, b: RefreshSnapshot): boolean {
  return TABS.every(id => {
    const left = a.workspaces[id];
    const right = b.workspaces[id];
    return (left?.input ?? '') === (right?.input ?? '') &&
      (left?.strippedPrefix ?? '') === (right?.strippedPrefix ?? '');
  });
}

/** 设置只包含有限的布尔值和枚举。正文与日志前缀单独压缩，不进头部。 */
function envelope(snapshot: RefreshSnapshot, body: string): string {
  const { workspaces, ...settings } = snapshot;
  const modes = TABS.map(id => {
    const workspace = workspaces[id];
    return workspace ? { source: workspace.source, locked: workspace.locked } : null;
  });
  const header = PACKED_PREFIX + JSON.stringify({ ...settings, modes }) + '\n';
  if (header.length > MAX_HEADER) throw new Error('snapshot header');
  return header + body;
}

/** 调用方先核对 sameInputs，离页时同步更新设置即可。 */
export function updateSettings(snapshot: RefreshSnapshot, payload: string): string | undefined {
  const end = payload.indexOf('\n');
  const value = safeSnapshot(snapshot);
  if (!value || end < 0 || end >= MAX_HEADER || !payload.startsWith(PACKED_PREFIX)) return;
  return envelope(value, payload.slice(end + 1));
}

// 对巨大或含大量控制字符的输入，在 stringify 分配大字符串前核算 JSON 字符串的 UTF-8 字节数。
function withinByteBudget(snapshot: RefreshSnapshot): boolean {
  if (sourceUnits(snapshot) * 6 + 1024 <= MAX_RESTORE_BYTES) return true;
  let bytes = 0;
  for (const entry of Object.values(snapshot.workspaces)) {
    for (const s of [entry.input, entry.strippedPrefix ?? '']) {
      for (let i = 0; i < s.length; i++) {
        const unit = s.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdfff) {
          if ((s.codePointAt(i) ?? 0) > 0xffff) { bytes += 4; i++; }
          else bytes += 6;
        } else if (unit < 32) bytes += '\b\f\n\r\t'.includes(s[i]) ? 2 : 6;
        else if (unit === 34 || unit === 92) bytes += 2;
        else bytes += unit < 128 ? 1 : unit < 2048 ? 2 : 3;
        if (bytes > MAX_RESTORE_BYTES) return false;
      }
    }
  }
  return true;
}

/** 按流累计上限，超限立即取消，避免解压不可信或损坏的快照时发生内存膨胀。 */
async function bounded(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error('snapshot size');
      }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function pack(input: RefreshSnapshot): Promise<RefreshResponse> {
  const snapshot = safeSnapshot(input);
  if (!snapshot || !withinByteBudget(snapshot)) return { type: 'failed' };
  const json = JSON.stringify(TABS.map(id => {
    const value = snapshot.workspaces[id];
    return [value?.input ?? '', value?.strippedPrefix ?? ''];
  }));
  if (json.length + MAX_HEADER <= MAX_REFRESH_UNITS) return { type: 'plain' };
  const blob = new Blob([json]);
  if (blob.size > MAX_RESTORE_BYTES) return { type: 'failed' };
  const bytes = await bounded(blob.stream().pipeThrough(new CompressionStream('gzip')), MAX_GZIP_BYTES);
  const parts: string[] = [];
  const block = 3 * 8192;
  for (let i = 0; i < bytes.length; i += block) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + block))));
  }
  return { type: 'packed', payload: envelope(snapshot, parts.join('')) };
}

async function unpack(payload: string): Promise<RefreshResponse> {
  if (!payload.startsWith(PACKED_PREFIX) || payload.length > MAX_REFRESH_UNITS) return { type: 'failed' };
  const end = payload.indexOf('\n');
  if (end < 0 || end >= MAX_HEADER) return { type: 'failed' };
  const { modes, ...settings } = JSON.parse(payload.slice(PACKED_PREFIX.length, end));
  if (!Array.isArray(modes) || modes.length !== TABS.length) return { type: 'failed' };
  const binary = atob(payload.slice(end + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const json = new TextDecoder('utf-8', { fatal: true }).decode(await bounded(stream, MAX_RESTORE_BYTES));
  const contents = JSON.parse(json);
  if (!Array.isArray(contents) || contents.length !== TABS.length) return { type: 'failed' };
  const workspaces: Record<string, unknown> = {};
  for (const [index, id] of TABS.entries()) {
    const entry = contents[index];
    const mode = modes[index];
    if (!Array.isArray(entry) || entry.length !== 2 ||
        typeof entry[0] !== 'string' || typeof entry[1] !== 'string') return { type: 'failed' };
    if (mode === null && !entry[0] && !entry[1]) continue;
    if (!mode || typeof mode !== 'object' || Array.isArray(mode)) return { type: 'failed' };
    workspaces[id] = { source: mode.source, locked: mode.locked, input: entry[0], strippedPrefix: entry[1] };
  }
  const snapshot = safeSnapshot({ ...settings, workspaces });
  return snapshot ? { type: 'restored', snapshot } : { type: 'failed' };
}

export async function transformSnapshot(request: RefreshRequest): Promise<RefreshResponse> {
  try {
    if (request.type === 'prepare') return await pack(request.snapshot);
    return await unpack(request.payload);
  } catch {
    return { type: 'failed' };
  }
}

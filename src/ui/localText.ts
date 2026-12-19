export const MAX_LOCAL_BYTES = 20 * 1024 * 1024;

export type LocalRead =
  | { ok: true; text: string }
  | { ok: false; reason: 'size' | 'invalid' };

/** 仅响应显式打开或拖入的本地文件，保留 BOM 与原始换行。失效的读取不解码也不回填。 */
export async function readLocalText(
  file: File,
  current: () => boolean,
  maxBytes = MAX_LOCAL_BYTES,
): Promise<LocalRead | undefined> {
  if (file.size > maxBytes) return { ok: false, reason: 'size' };
  try {
    const bytes = await file.arrayBuffer();
    if (!current()) return;
    if (bytes.byteLength > maxBytes) return { ok: false, reason: 'size' };
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return { ok: true, text };
  } catch { /* 读取失败、不是 UTF-8 等共用不改写原文的失败路径。 */ }
  return { ok: false, reason: 'invalid' };
}

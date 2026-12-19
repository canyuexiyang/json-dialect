import {
  MAX_REFRESH_UNITS, PACKED_PREFIX, REFRESH_KEY, UNAVAILABLE, sourceUnits,
} from './refreshCodec.js';
import { safeSnapshot, type RefreshSnapshot } from './stateValidation.js';

export type RefreshRead =
  | { type: 'none' | 'unavailable' | 'missed' | 'invalid' }
  | { type: 'plain'; snapshot: RefreshSnapshot }
  | { type: 'packed'; payload: string };

type ReadStorage = () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 只消费本标签页的一个旧快照。解析失败时也不得在下次刷新重放。 */
export function takeRefresh(storage: ReadStorage = () => window.sessionStorage): RefreshRead {
  let raw: string | null;
  try {
    const area = storage();
    raw = area.getItem(REFRESH_KEY);
    if (raw === null) return { type: 'none' };
    area.removeItem(REFRESH_KEY);
  } catch {
    return { type: 'unavailable' };
  }
  if (raw === UNAVAILABLE) return { type: 'missed' };
  if (raw.length > MAX_REFRESH_UNITS) return { type: 'invalid' };
  if (raw.startsWith(PACKED_PREFIX)) return { type: 'packed', payload: raw };
  try {
    const snapshot = safeSnapshot(JSON.parse(raw));
    if (snapshot) return { type: 'plain', snapshot };
  } catch { /* 本次启动仍可进入空白工作区。 */ }
  return { type: 'invalid' };
}

/** pagehide 是唯一的刷新写入点。写入失败时只尝试留下不含正文的提示，绝不回退到持久存储。 */
export function storeRefresh(
  state: RefreshSnapshot, packed?: string, storage: ReadStorage = () => window.sessionStorage,
): boolean {
  try {
    const area = storage();
    area.removeItem(REFRESH_KEY);
    const snapshot = safeSnapshot(state);
    if (!snapshot) throw new Error('invalid snapshot');
    const payload = packed?.startsWith(PACKED_PREFIX) ? packed
      : sourceUnits(snapshot) <= MAX_REFRESH_UNITS ? JSON.stringify(snapshot) : undefined;
    if (!payload || payload.length > MAX_REFRESH_UNITS) throw new Error('oversize snapshot');
    area.setItem(REFRESH_KEY, payload);
    return true;
  } catch {
    try {
      const area = storage();
      area.removeItem(REFRESH_KEY);
      area.setItem(REFRESH_KEY, UNAVAILABLE);
    } catch { /* 存储被禁用，原页面与其他功能不受影响。 */ }
    return false;
  }
}

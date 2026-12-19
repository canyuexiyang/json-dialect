import { ALL_FORMATS } from '../core/types.js';
import { ALL_ESCAPE_STYLES } from '../core/escapeText.js';
import type { TabId } from './controller.js';
import type { Prefs, SessionState, WorkspaceState } from './sessionState.js';

export type OverrideType = 'string' | 'number' | 'boolean' | 'null';
export function isOverrideType(v: string): v is OverrideType {
  return v === 'string' || v === 'number' || v === 'boolean' || v === 'null';
}

export const TABS: readonly TabId[] = ['format', 'escape', 'convert'];

function isRecord(data: unknown): data is Record<string, unknown> {
  return !!data && typeof data === 'object' && !Array.isArray(data);
}

/** 读和写均使用同一套界面偏好白名单，旧版本的未知字段不得随下一次保存重新落盘。 */
export function safePrefs(raw: unknown): Prefs {
  const prefs: Prefs = {};
  if (!isRecord(raw)) return prefs;
  for (const key of ['compact', 'minify', 'strict', 'stripQuotes', 'strictJson', 'wrapQuotes', 'wideLayout', 'hintWidth'] as const) {
    if (typeof raw[key] === 'boolean') prefs[key] = raw[key];
  }
  if (typeof raw.splitRatio === 'number' && Number.isFinite(raw.splitRatio)) prefs.splitRatio = raw.splitRatio;
  if (typeof raw.tab === 'string' && TABS.some(id => id === raw.tab)) prefs.tab = raw.tab;
  if (typeof raw.target === 'string' && ['auto', 'json', 'java', 'python'].includes(raw.target)) prefs.target = raw.target;
  if (typeof raw.escapeStyle === 'string' && ALL_ESCAPE_STYLES.some(style => style === raw.escapeStyle)) prefs.escapeStyle = raw.escapeStyle;
  if (raw.escapeDir === 'encode' || raw.escapeDir === 'decode') prefs.escapeDir = raw.escapeDir;
  return prefs;
}

function sessionOptions(raw: Record<string, unknown>): Prefs {
  const settings = safePrefs(raw);
  delete settings.splitRatio;
  delete settings.hintWidth;
  return settings;
}

function workspace(value: unknown, handoff: boolean): WorkspaceState | null {
  if (!isRecord(value) || typeof value.input !== 'string') return null;
  const out: WorkspaceState = { input: value.input };
  if (typeof value.source === 'string' && ALL_FORMATS.some(format => format === value.source)) out.source = value.source;
  if (value.locked && !out.source && handoff) return null;
  if (typeof value.locked === 'boolean') out.locked = !!out.source && value.locked;
  if (value.strippedPrefix !== undefined) {
    if (typeof value.strippedPrefix !== 'string' || !out.input.startsWith(value.strippedPrefix)) return null;
    out.strippedPrefix = value.strippedPrefix;
  }
  if (handoff && value.overrides !== undefined) {
    if (!Array.isArray(value.overrides)) return null;
    out.overrides = [];
    for (const entry of value.overrides) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !isOverrideType(entry[1])) return null;
      out.overrides.push([entry[0], entry[1]]);
    }
  }
  return out;
}

function allWorkspaces(raw: unknown, handoff: boolean): Record<string, WorkspaceState> | null {
  if (!isRecord(raw)) return null;
  const parsed: Record<string, WorkspaceState> = {};
  for (const id of TABS) {
    if (!Object.hasOwn(raw, id)) continue;
    const data = workspace(raw[id], handoff);
    if (!data) return null;
    parsed[id] = data;
  }
  return parsed;
}

/** 跨页交接允许类型覆盖。任何工作区不完整时，接收页都不能回执成功。 */
export function safeHandoff(raw: unknown): SessionState | null {
  const current = workspace(raw, true);
  if (!current || !isRecord(raw)) return null;
  const settings = sessionOptions(raw);
  if (raw.tab !== undefined && !settings.tab) return null;
  const result: SessionState = { ...settings, ...current };
  if (raw.workspaces !== undefined) {
    const workspaces = allWorkspaces(raw.workspaces, true);
    if (!workspaces) return null;
    result.workspaces = workspaces;
  }
  return result;
}

export interface RefreshSnapshot extends Prefs {
  tab: TabId;
  workspaces: Record<string, WorkspaceState>;
}

/** 刷新仅恢复约定字段。绝不将反序列化对象直接展开到控制器或恢复类型覆盖、结果和历史。 */
export function safeSnapshot(raw: unknown): RefreshSnapshot | null {
  if (!isRecord(raw)) return null;
  const tab = TABS.find(id => id === raw.tab);
  const workspaces = allWorkspaces(raw.workspaces, false);
  if (!tab || !workspaces?.[tab]) return null;
  return { ...sessionOptions(raw), tab, workspaces };
}

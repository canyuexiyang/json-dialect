import type { StructuralChange, StructuralOptions, StructuralResult } from './structuralDiff.js';

export type StructureData = Extract<StructuralResult, { ok: true }>;
export type DiffKind = 'all' | StructuralChange['kind'] | NonNullable<StructuralChange['reason']>;

/** 搜索完整的实际路径，可选同时搜索两侧原文。保留原差异顺序。 */
export function filterChanges(changes: StructuralChange[], kind: DiffKind, query: string, values: boolean): StructuralChange[] {
  if (kind === 'all' && !query) return changes;
  return changes.filter(({ kind: event, reason, before, after }) =>
    (kind === 'all' || event === kind || reason === kind) &&
    (!query || before?.path.includes(query) || after?.path.includes(query)
      || (values && (before?.text.includes(query) || after?.text.includes(query)))));
}

/**
 * 默认交付完整的当前报告。仅在明确选中筛选范围时重算本次导出的计数。
 * 不把搜索词、文件名、本地文件路径或任何额外编辑区内容写进报告。
 */
export function structuralReport(
  data: StructureData, options: StructuralOptions, matches?: StructuralChange[],
): string {
  if (!matches) return JSON.stringify({ mode: 'structure', options, ...data }, null, 2);
  const counts = { added: 0, removed: 0, modified: 0, typeChanged: 0 };
  for (const change of matches) counts[change.kind]++;
  return JSON.stringify({
    mode: 'structure', options, ...data,
    selection: 'filtered', totalCounts: data.counts, counts, changes: matches,
  }, null, 2);
}

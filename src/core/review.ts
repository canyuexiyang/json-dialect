import type { ConvertResult } from './index.js';
import type { FixEntry } from './fixLog.js';
import type { JVal } from './ir.js';
import { collectKeyDiagnostics } from './keyDiagnostics.js';
import { describeSpecial } from './unicode.js';
import { lineBreakWidth } from './lines.js';

/** line、col 是原文位置。Range 是确定无歧义的 UTF-16 区间，缺少时只定位起点。 */
export interface ReviewPosition {
  line: number;
  col: number;
  range?: { start: number; end: number };
  decoded?: boolean;
}

export type ReviewEntry =
  | { kind: 'fix'; fix: FixEntry; current: ReviewPosition }
  | {
      kind: 'duplicate' | 'collision';
      name: string;
      firstValue: JVal;
      currentValue: JVal;
      first: ReviewPosition;
      current: ReviewPosition;
    };

/** 将重复键与首次出现的键配对，仅在用户打开检查面板时构建。 */
export function reviewEntries(result: ConvertResult, source: string): ReviewEntry[] {
  const entries: ReviewEntry[] = [];
  const decoded = result.source === 'java';
  const offset = result.sourceOffset ?? 0;
  let lineOffset = 0;
  let colOffset = 0;
  for (let i = 0; i < offset; i++) {
    const width = lineBreakWidth(source, i);
    if (width) {
      i += width - 1;
      lineOffset++;
      colOffset = 0;
    } else colOffset++;
  }
  function position({ span }: JVal): ReviewPosition {
    if (decoded) return { line: span.line, col: span.col, decoded: true };
    return {
      line: span.line + lineOffset,
      col: span.col + (span.line === 1 ? colOffset : 0),
      range: { start: span.start + offset, end: span.end + offset },
    };
  }

  if (result.ir && (result.duplicates || result.keyConflict)) {
    collectKeyDiagnostics(result.ir, result.source, result.outputLang, {
      onIssue({ kind, first, current, name }) {
        entries.push({
          kind, name, first: position(first.key), current: position(current.key),
          firstValue: first.val, currentValue: current.val,
        });
      },
    });
  }
  for (const fix of result.fixes) {
    // 转换冲突在专用分组里可以看到两处原文，不再当作普通修正重复列出。
    if (fix.type === 'key_collision' && result.keyConflict) continue;
    const current: ReviewPosition = { line: fix.line, col: fix.col };
    if (fix.type === 'prefix_stripped') {
      current.range = { start: 0, end: offset };
    } else if (decoded) {
      // Java 外壳内的坐标是解码后的，不能近似定位到源码。
      current.decoded = true;
      current.line -= lineOffset;
      if (current.line === 1) current.col -= colOffset;
    }
    entries.push({ kind: 'fix', fix, current });
  }
  return entries;
}

export function fixDescription(fix: FixEntry): string {
  const change = fix.before || fix.after ? '「' + describeSpecial(fix.before) + '」 → 「' + describeSpecial(fix.after) + '」' : '';
  return '第 ' + fix.line + ' 行第 ' + fix.col + ' 列：' + fix.action + change;
}

export function reviewMatches(entry: ReviewEntry, query: string): boolean {
  if (!query) return true;
  if (entry.kind === 'fix') return fixDescription(entry.fix).toLowerCase().includes(query);
  return entry.name.toLowerCase().includes(query)
    || String(entry.first.line) === query || String(entry.current.line) === query;
}

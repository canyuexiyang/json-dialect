import type { ChangeSet, Text } from '@codemirror/state';
import { computeStats } from '../core/index.js';
import { sourceCoordinates, type SourceCoordinates } from '../core/path.js';

export interface EditorSource {
  text: string;
  stats?: ReturnType<typeof computeStats>;
}

export function snapshot(text: string, readOnly: boolean): EditorSource {
  // 只读区的输出统计在得到转换结果时计算一次即可。
  return readOnly ? { text } : { text, stats: computeStats(text) };
}

export function restoreNewlines(text: string, codes: string, index: number): string {
  if (!codes || !text.includes('\n')) return text;
  return text.replace(/\n/g, () => {
    const code = codes[index++];
    return code === 'b' ? '\r\n' : code === 'r' ? '\r' : '\n';
  });
}

/**
 * 大文本的局部编辑。CM 偏移以换行占一格的文档为准。只遍历一次更改前的换行种类，
 * 将 CRLF 额外占用的码元加回原文偏移。替换、粘贴和撤销均使用事务最终确定的换行种类。
 * 小文档、全量替换或大量离散更改直接从新文档构造快照，避免保留大量短切片。
 */
export function patchSource(
  previous: EditorSource, before: Text, after: Text, changes: ChangeSet, oldCodes: string, newCodes: string,
): EditorSource | undefined {
  const { text, stats } = previous;
  if (!stats || before.length <= 100_000 || Math.abs(before.length - after.length) > 32_768) return;
  const pieces: string[] = [];
  let { chars, lines } = stats;
  let cost = 0, start = 0, line = 0, extra = 0;
  function toSource(at: number): number {
    if (text.length === before.length) return at;
    const target = before.lineAt(at).number - 1;
    if (text.length - before.length === oldCodes.length) return at + target;
    while (line < target) if (oldCodes[line++] === 'b') extra++;
    return at + extra;
  }
  changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    cost += toA - fromA + inserted.length + 128;
    if (cost > 32_768) return;
    const from = toSource(fromA);
    const to = toSource(toA);
    const added = inserted.lines === 1 ? inserted.toString()
      : restoreNewlines(inserted.toString(), newCodes, after.lineAt(fromB).number - 1);
    pieces.push(text.slice(start, from), added);
    start = to;
    // 两侧各保留一个码元。边界可能刚好拆开或合并一对代理项，也可能组成 CRLF。
    const left = Math.max(0, from - 1);
    const removed = computeStats(text.slice(left, to + 1));
    const replacement = computeStats(text.slice(left, from) + added + text.slice(to, to + 1));
    chars += replacement.chars - removed.chars;
    lines += replacement.lines - removed.lines;
  });
  if (cost > 32_768) return;
  pieces.push(text.slice(start));
  // CM 的单行叶节点已经保存了整行。复用该字符串，避免每次键入再构造一份几十 MiB 的副本。
  const next = after.lines === 1 ? after.line(1).text : pieces.join('');
  return { text: next, stats: { chars, lines } };
}

export interface EditorCoordinates extends SourceCoordinates {
  toEditorLine(physical: number): number;
}

/**
 * 原文中的 CRLF 一般只占一个编辑器位置。若用户把 CR 与 LF 之间的文字删掉，
 * 这两个既有换行在 CM 中仍占两格，解析器则按一个 CRLF 计。只为此类编辑记录多出的位置。
 * 单纯按行跳转不需要为整份文件建立偏移索引。
 */
export function editorCoordinates(source: EditorSource, doc: Text, codes: string): EditorCoordinates {
  let separate: Set<number> | undefined;
  const extraLines: number[] = [];
  if (source.stats && source.stats.lines < doc.lines) {
    separate = new Set();
    let extra = 0;
    for (let i = 0; i < codes.length; i++) {
      if (codes[i] === 'b') extra++;
      if (codes[i] !== 'r' || codes[i + 1] !== 'n') continue;
      const middle = doc.line(i + 2);
      if (middle.length) continue;
      extraLines.push(middle.number);
      separate.add(middle.from - 1 + extra);
    }
  }
  let cached: SourceCoordinates | undefined;
  const offsets = () => cached ??= sourceCoordinates(source.text, separate);
  return {
    toEditor: offset => offsets().toEditor(offset),
    toSource: offset => offsets().toSource(offset),
    toEditorLine(physical) {
      let line = physical;
      for (const extra of extraLines) {
        if (extra > line) break;
        line++;
      }
      return line;
    },
  };
}

import type { SuccessfulRow } from '../core/batchReview.js';
import type { JVal } from '../core/ir.js';
import type { PathNode } from '../core/path.js';
import { fileLabel } from './batchFiles.js';
import { lineRange } from './batchRepair.js';
import { showStructureExplorer } from './explorer.js';

export interface BatchExploration {
  trigger: HTMLElement;
  text: string;
  ir: JVal;
  rows: readonly SuccessfulRow[];
  names?: readonly string[];
  omitted: number;
  current(): boolean;
  focusRow(row: SuccessfulRow): void;
}

/** 路径以成功行数组为根。来源依据顶层数组下标回溯，不从筛选后的序号或 JSON 值猜测。 */
export function showBatchExplorer(batch: BatchExploration): void {
  function origin(node: PathNode): SuccessfulRow | undefined {
    while (node.parent?.parent) node = node.parent;
    const part = node.segment;
    return part?.kind === 'index' ? batch.rows[part.index] : undefined;
  }
  const notice = ['仅包含本批全部 ' + batch.rows.length + ' 条成功记录，含已确认和修订的结果。'];
  if (batch.omitted) notice.push('已排除 ' + batch.omitted + ' 条未处理记录。');
  showStructureExplorer([{
    label: batch.rows.length + ' 条成功记录',
    ir: batch.ir, previous: false, selection: '', notice: notice.join(' '),
    current: batch.current,
    nodeText: (node, limit = Infinity) => batch.text.slice(node.span.start, Math.min(node.span.end, node.span.start + limit)),
    recordLabel: node => {
      const row = origin(node);
      if (!row) return;
      const file = row.fileNo && batch.names ? fileLabel(row.fileNo, batch.names[row.fileNo - 1]) + ' · ' : '';
      return file + '第 ' + lineRange(row) + ' 行' + (row.repairedFrom ? '（已修订）' : '');
    },
    // 浏览节点不改变批次的筛选或选中项。只有显式点“返回记录”才滚动到对应记录。
    reveal: batch.current,
    focusOrigin: node => {
      const row = origin(node);
      if (row && batch.current()) batch.focusRow(row);
    },
  }], 0, batch.trigger);
}

/**
 * 行级对齐 diff（v1.11.0 / FR-Z1）
 *
 * 目标：按内容对齐左右两侧行，插入一行不得导致后续整屏误报差异。
 * 采用 LCS（最长公共子序列）动态规划；相同文本的行才配对，其余标记为
 * added / removed，相邻的一删一增合并为 changed（便于「同一位置替换」阅读）。
 *
 * 纯函数内核：不引用 DOM / chrome.*，可由 Node 直接测试。
 * 复杂度 O(n*m)，调用方需在进入前做上限检查（对比浮层已有 200k 字符闸门 +
 * MAX_ROWS 截断），此处仅保留行数上限以防误用。
 */

export type DiffOp = 'equal' | 'changed' | 'added' | 'removed';

export interface DiffRow {
  op: DiffOp;
  left: string | null;
  right: string | null;
  /** 左侧原始行号（1-based）；无对应行时为 null */
  leftNo: number | null;
  /** 右侧原始行号（1-based）；无对应行时为 null */
  rightNo: number | null;
}

export interface DiffResult {
  rows: DiffRow[];
  /** op !== 'equal' 的行数 */
  diffCount: number;
  /** 差异行在 rows 中的下标，供「下一/上一差异」导航 */
  diffIndices: number[];
  /** 是否因行数超限而截断 */
  truncated: boolean;
}

export const MAX_COMPARE_LINES = 2000;
export const MAX_COMPARE_CHARS = 200_000;
export const COMPARE_OVER_LIMIT = '内容过大。两侧合计最多 200,000 个字符，请拆分后对比';

/**
 * LCS 对齐两行序列。
 *
 * 返回的行序以「左侧为主轴」：equal/changed 成对，removed 只有左侧，
 * added 只有右侧。相邻 removed+added 合并为 changed。
 */
export function alignLines(left: string[], right: string[], maxLines = MAX_COMPARE_LINES): DiffResult {
  const truncated = left.length > maxLines || right.length > maxLines;
  const a = truncated ? left.slice(0, maxLines) : left;
  const b = truncated ? right.slice(0, maxLines) : right;
  const n = a.length;
  const m = b.length;

  // 回溯成操作序列（leftNo/rightNo 用 1-based 原始行号）
  const ops: DiffRow[] = [];
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) {
    ops.push({ op: 'equal', left: a[prefix], right: b[prefix], leftNo: prefix + 1, rightNo: prefix + 1 });
    prefix++;
  }

  // 已经对齐的开头无需进入 LCS 表。
  const CellArray = Math.min(n, m) - prefix <= 0xffff ? Uint16Array : Uint32Array;
  const dp = Array.from({ length: n - prefix + 1 }, () => new CellArray(m - prefix + 1));
  for (let i = n - 1; i >= prefix; i--) {
    const row = dp[i - prefix];
    const next = dp[i - prefix + 1];
    for (let j = m - 1; j >= prefix; j--) {
      const column = j - prefix;
      row[column] = a[i] === b[j]
        ? next[column + 1] + 1
        : Math.max(next[column], row[column + 1]);
    }
  }

  let i = prefix;
  let j = prefix;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: 'equal', left: a[i], right: b[j], leftNo: i + 1, rightNo: j + 1 });
      i++;
      j++;
    } else if (dp[i - prefix + 1][j - prefix] >= dp[i - prefix][j - prefix + 1]) {
      ops.push({ op: 'removed', left: a[i], right: null, leftNo: i + 1, rightNo: null });
      i++;
    } else {
      ops.push({ op: 'added', left: null, right: b[j], leftNo: null, rightNo: j + 1 });
      j++;
    }
  }
  while (i < n) {
    ops.push({ op: 'removed', left: a[i], right: null, leftNo: i + 1, rightNo: null });
    i++;
  }
  while (j < m) {
    ops.push({ op: 'added', left: null, right: b[j], leftNo: null, rightNo: j + 1 });
    j++;
  }

  // 把连续的「删除块 + 新增块」按位置逐对合并为 changed（同位置替换）。
  // 例：b/c 被删、B/C 被增 → b→B、c→C 两个 changed，而非一个 changed 加残留。
  const merged: DiffRow[] = [];
  let k = 0;
  while (k < ops.length) {
    const cur = ops[k];
    if (cur.op === 'removed' || cur.op === 'added') {
      let blockEnd = k;
      while (blockEnd + 1 < ops.length && ops[blockEnd + 1].op === cur.op) blockEnd++;
      const block = ops.slice(k, blockEnd + 1);
      const nextIdx = blockEnd + 1;
      const next = ops[nextIdx];
      if (next && (next.op === 'removed' || next.op === 'added') && next.op !== cur.op) {
        let oppEnd = nextIdx;
        while (oppEnd + 1 < ops.length && ops[oppEnd + 1].op === next.op) oppEnd++;
        const opposite = ops.slice(nextIdx, oppEnd + 1);
        const rems = cur.op === 'removed' ? block : opposite;
        const adds = cur.op === 'added' ? block : opposite;
        const pairCount = Math.min(rems.length, adds.length);
        for (let p = 0; p < pairCount; p++) {
          merged.push({
            op: 'changed',
            left: rems[p].left,
            right: adds[p].right,
            leftNo: rems[p].leftNo,
            rightNo: adds[p].rightNo,
          });
        }
        for (let p = pairCount; p < rems.length; p++) merged.push(rems[p]);
        for (let p = pairCount; p < adds.length; p++) merged.push(adds[p]);
        k = oppEnd + 1;
        continue;
      }
      for (const row of block) merged.push(row);
      k = blockEnd + 1;
      continue;
    }
    merged.push(cur);
    k++;
  }

  const diffIndices: number[] = [];
  merged.forEach((row, idx) => {
    if (row.op !== 'equal') diffIndices.push(idx);
  });
  return { rows: merged, diffCount: diffIndices.length, diffIndices, truncated };
}

export interface InlineDifference {
  start: number;
  leftEnd: number;
  rightEnd: number;
}

/** 一段连续差异的边界，去除两侧共同前后缀。边界绝不落在 Unicode 代理对中间。 */
export function inlineDifference(left: string, right: string): InlineDifference | undefined {
  if (left === right) return;
  let start = 0;
  const limit = Math.min(left.length, right.length);
  while (start < limit && left[start] === right[start]) start++;
  if (start && (insidePair(left, start) || insidePair(right, start))) start--;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--;
    rightEnd--;
  }
  if (insidePair(left, leftEnd) || insidePair(right, rightEnd)) { leftEnd++; rightEnd++; }
  return { start, leftEnd, rightEnd };
}

function insidePair(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

import { createDialog } from './dialogs.js';
import './batch.css';

/** 主批次、示例及提取结果共用的界面。数据通过 textContent 填充。 */
export function createBatchLayout(trigger?: HTMLElement) {
  const dialog = createDialog('tool-dialog batch-dialog', '批量处理', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>批量处理</h2><span class="batch-source"></span>' +
    '<button type="button" class="btn" data-files title="载入一份或多份本地文件">选择文件…</button>' +
    '<button type="button" class="btn btn--ghost" data-close>关闭</button></header>' +
    '<div class="batch-controls batch-mode">' +
      '<label><span>读取方式</span> <select class="tool-field" aria-label="读取方式" data-mode><option value="ndjson">NDJSON</option><option value="logs">逐行日志</option></select></label>' +
      '<button type="button" class="btn" data-explore hidden title="在全部成功记录中查询、查看表格、提取或脱敏">查询成功行</button>' +
      '<button type="button" class="btn btn--primary" data-start>开始处理</button>' +
      '<button type="button" class="btn" data-stop hidden>停止处理</button></div>' +
    '<div class="batch-controls batch-source-filter" hidden>' +
      '<select class="tool-field" aria-label="按文件筛选" data-source-filter></select>' +
      '<button type="button" class="btn btn--ghost" data-return>返回原输入</button></div>' +
    '<p class="batch-status" role="status"></p>' +
    '<section data-results hidden>' +
      '<p class="batch-summary" data-summary aria-live="polite"></p>' +
      '<div class="batch-controls batch-filter">' +
        '<select class="tool-field" aria-label="按状态筛选" data-filter>' +
          '<option value="all">全部记录</option><option value="error">失败</option>' +
          '<option value="candidate">待确认</option><option value="success">成功</option>' +
          '<option value="repaired">已修订</option><option value="duplicate">含重复键</option>' +
          '<option value="fixed">有修正</option><option value="skipped">已跳过</option></select>' +
        '<input type="search" class="tool-field" placeholder="查找原文、结果或错误" aria-label="查找批量记录" autocomplete="off" spellcheck="false" data-search>' +
        '<button type="button" class="btn btn--ghost" data-reset>重置</button></div>' +
      '<div class="batch-controls batch-candidates" hidden>' +
        '<button type="button" class="btn btn--ghost" data-select-all>全选待确认</button>' +
        '<button type="button" class="btn" data-confirm>确认并剥离所选前缀</button></div>' +
      '<div class="batch-records" role="region" tabindex="0" aria-label="批量处理明细">' +
        '<table><thead><tr><th scope="col">行号</th><th scope="col">状态</th><th scope="col">数据与原文</th></tr></thead><tbody></tbody></table>' +
        '<p data-empty hidden>没有匹配的记录</p></div>' +
      '<nav class="batch-controls batch-pager" aria-label="记录分页">' +
        '<span data-count></span><button type="button" class="btn btn--ghost" data-prev>上一页</button>' +
        '<span data-page aria-live="polite"></span><button type="button" class="btn btn--ghost" data-next>下一页</button></nav>' +
      '<div class="batch-actions">' +
      '<div class="batch-controls batch-partial" hidden>' +
        '<label data-partial-label hidden><input type="checkbox" data-partial>仅导出成功行</label>' +
        '<button type="button" class="btn btn--ghost" data-issues>下载问题清单（含原文）</button></div>' +
      '<p class="batch-scope" data-scope></p>' +
      '<footer class="tool-dialog__foot batch-export">' +
        '<button type="button" class="btn btn--ghost" data-replace>替换输入</button>' +
        '<button type="button" class="btn" data-download>下载 NDJSON</button>' +
        '<button type="button" class="btn btn--primary" data-copy>复制 JSON 数组</button></footer>' +
      '<footer class="tool-dialog__foot batch-transfer" hidden>' +
        '<p>替换为 JSON 数组并重置来源锁定和类型调整。可撤销恢复原文。</p>' +
        '<button type="button" class="btn btn--ghost" data-cancel>取消</button>' +
        '<button type="button" class="btn btn--primary" data-apply>确认替换</button></footer>' +
      '</div></section>';
  const button = (key: string) => el.querySelector<HTMLButtonElement>('[data-' + key + ']')!;
  return {
    dialog, el,
    source: el.querySelector<HTMLElement>('.batch-source')!,
    files: button('files'), back: button('return'), explore: button('explore'),
    fileScope: el.querySelector<HTMLElement>('.batch-source-filter')!,
    file: el.querySelector<HTMLSelectElement>('[data-source-filter]')!,
    mode: el.querySelector<HTMLSelectElement>('[data-mode]')!,
    close: button('close'), start: button('start'), stop: button('stop'),
    status: el.querySelector<HTMLElement>('.batch-status')!,
    results: el.querySelector<HTMLElement>('[data-results]')!,
    stats: el.querySelector<HTMLElement>('[data-summary]')!,
    filter: el.querySelector<HTMLSelectElement>('[data-filter]')!,
    search: el.querySelector<HTMLInputElement>('[data-search]')!,
    reset: button('reset'), selectAll: button('select-all'), confirm: button('confirm'),
    candidates: el.querySelector<HTMLElement>('.batch-candidates')!,
    records: el.querySelector<HTMLElement>('.batch-records')!,
    table: el.querySelector<HTMLTableSectionElement>('tbody')!,
    originHeading: el.querySelector<HTMLTableCellElement>('thead th')!,
    empty: el.querySelector<HTMLElement>('[data-empty]')!,
    pager: el.querySelector<HTMLElement>('.batch-pager')!,
    count: el.querySelector<HTMLElement>('[data-count]')!,
    prev: button('prev'), next: button('next'),
    pageLabel: el.querySelector<HTMLElement>('[data-page]')!,
    partialBox: el.querySelector<HTMLElement>('.batch-partial')!,
    partialLabel: el.querySelector<HTMLElement>('[data-partial-label]')!,
    partial: el.querySelector<HTMLInputElement>('[data-partial]')!,
    scope: el.querySelector<HTMLElement>('[data-scope]')!,
    issues: button('issues'), copy: button('copy'), download: button('download'), replace: button('replace'),
    exportBar: el.querySelector<HTMLElement>('.batch-export')!,
    transfer: el.querySelector<HTMLElement>('.batch-transfer')!,
    cancel: button('cancel'), apply: button('apply'),
  };
}

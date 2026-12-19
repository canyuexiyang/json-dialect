import { batchOutputParts, type BatchCandidate, type BatchMode, type BatchRequest, type BatchResult, type BatchRow } from '../core/batch.js';
import {
  acceptPrefixes, batchArrayProblem, batchIssues, repairBatchRow, searchBatch, undoBatchRepair, type BatchChange, type BatchFilter, type SuccessfulRow,
} from '../core/batchReview.js';
import type { BatchExploration } from './batchExplorer.js';
import { readJsonDocument } from './jsonDocument.js';
import { copyText } from './clipboard.js';
import { downloadFile, timestamp } from './download.js';
import { openStructureCopy } from './copyDialog.js';
import { askDiscard } from './dialogs.js';
import { fileLabel, showBatchFiles, type BatchFiles } from './batchFiles.js';
import { runBatchJob } from './batchJob.js';
import { createBatchLayout } from './batchLayout.js';
import { showBatchRepair, lineRange } from './batchRepair.js';
import { renderBatchRow } from './batchRows.js';
import { SliceTask } from './sliceTask.js';

const ROWS_PER_PAGE = 40;
export interface BatchOptions {
  trigger?: HTMLElement;
  label?: string;
  mode?: BatchMode;
  initialFiles?: readonly File[];
  explore?(batch: BatchExploration): void;
  current?(): boolean;
  reveal?(from: number, to: number): void;
  replace?(text: string): void;
}

export function openBatch(original: string, options: BatchOptions = {}): void {
  let input = original;
  let files: BatchFiles | undefined;
  const ui = createBatchLayout(options.trigger);
  const { dialog, el, status, mode, search, filter, partial } = ui;
  ui.source.textContent = options.label ?? '当前输入';
  mode.value = options.mode ?? 'ndjson';
  ui.replace.hidden = !options.replace;
  const selected = new Set<number>();
  const filtering = new SliceTask();
  const reporting = new SliceTask();
  let active: (() => void) | undefined;
  let result: BatchResult | undefined;
  let pendingSearch: number | undefined;
  let displayed: readonly BatchRow[] = [];
  let candidates: BatchCandidate[] = [];
  let page = 0;
  let edits = 0;
  let exported = false;
  let lastMode = mode.value;
  let pending = false;
  let reportingIssues = false;
  let stale = false;
  let transfer: string | undefined;
  let version = 0;

  function helpText(): string {
    if (!input.length) return '可以选择本地文件，或先在输入区粘贴多行数据。';
    if (mode.value === 'documents') return '将每份文件作为一个完整的标准 JSON 值读取。';
    return mode.value === 'logs' ? '识别单行日志和跨行容器。剥离前缀前需要确认。' : '每行读取一个完整的标准 JSON 值，跳过空白行。';
  }

  function stopSearch(): void {
    filtering.cancel();
    window.clearTimeout(pendingSearch);
    pending = false;
  }

  function stopJobs(): void {
    version++;
    active?.();
    active = undefined;
    reporting.cancel();
    reportingIssues = false;
    stopSearch();
    transfer = undefined;
  }

  function current(): boolean {
    if (!el.open) return false;
    if (!stale && (options.current?.() ?? true)) return true;
    stale = true;
    stopJobs();
    status.textContent = '输入已更新，请重新打开批量处理。';
    ui.results.inert = true;
    controls();
    return false;
  }

  function controls(): void {
    const processing = Boolean(active) || reportingIssues;
    const busy = stale || processing || pending;
    const counts = result?.stats;
    const incomplete = !!(counts?.error || counts?.candidate);
    const blocked = busy || !counts?.success || (incomplete && !partial.checked);
    el.setAttribute('aria-busy', String(busy && !stale));
    ui.start.disabled = busy || !input.length;
    ui.start.hidden = processing;
    ui.stop.hidden = !processing;
    mode.disabled = ui.files.disabled = ui.back.disabled = busy;
    ui.file.disabled = stale || processing || !result;
    search.disabled = filter.disabled = ui.reset.disabled = stale || processing;
    ui.records.inert = busy;
    ui.candidates.hidden = !candidates.length;
    ui.selectAll.disabled = busy;
    ui.selectAll.textContent = selected.size ? '清空所选' : '全选待确认 ' + candidates.length;
    ui.confirm.disabled = busy || !selected.size;
    ui.confirm.textContent = selected.size ? '确认剥离 ' + selected.size + ' 条前缀' : '确认剥离所选前缀';
    ui.partialBox.hidden = ui.partialLabel.hidden = !incomplete;
    ui.issues.disabled = partial.disabled = busy;
    ui.explore.hidden = !options.explore || !counts?.success || processing;
    ui.copy.disabled = ui.download.disabled = ui.replace.disabled = ui.explore.disabled = blocked;
    ui.transfer.hidden = transfer === undefined;
    ui.exportBar.hidden = !ui.transfer.hidden;
    ui.apply.disabled = blocked;
    ui.prev.disabled = busy || !page;
    ui.next.disabled = busy || (page + 1) * ROWS_PER_PAGE >= displayed.length;
    const notes: string[] = [];
    if (counts) {
      if (edits) notes.push('修订仅本次有效，切换方式、重跑或关闭将清除。');
      if (counts.success) {
        if (incomplete && !partial.checked) notes.push('还有 ' + (counts.error + counts.candidate) + ' 条待处理，可修订、确认或仅导出成功行。');
        else notes.push('导出全部 ' + counts.success + ' 条成功记录' +
          (incomplete ? '，跳过 ' + (counts.error + counts.candidate) + ' 条未处理记录' : '') +
          (filter.value === 'all' && !search.value && !ui.file.value ? '。' : '。列表筛选不改变导出范围。'));
      }
    }
    ui.scope.textContent = notes.join(' ');
  }

  function leaveBatch(action: string, leave: () => void): void {
    if (!edits || exported) { leave(); return; }
    askDiscard('本次有 ' + edits + ' 条修订尚未导出。继续将清除修订，原文保持不变。', action, leave);
  }

  async function copy(text: string, label: string, trigger: HTMLElement): Promise<void> {
    if (!current() || active || pending) return;
    const token = version;
    const copied = await copyText(text);
    if (!current() || token !== version) return;
    if (copied.ok && trigger === ui.copy) exported = true;
    status.textContent = copied.ok ? '已复制' + label : copied.message;
    if (!copied.ok && copied.method === 'manual') openStructureCopy(text, '手动复制' + label, trigger);
  }

  function change(update: BatchChange, message: string): string | undefined {
    if (!update.ok) return update.message;
    result = update.result;
    exported = false;
    version++;
    partial.checked = false;
    transfer = undefined;
    status.textContent = message;
    refresh(true);
  }

  function edit(row: BatchRow, button: HTMLElement): void {
    if (!result || !current() || ui.records.inert) return;
    const before = result;
    showBatchRepair(input, row, button, candidate => {
      if (!current() || before !== result) return '批次已变更，请重新检查。';
      const error = change(repairBatchRow(before, row, candidate), '已修订第 ' + lineRange(row) + ' 行，原文未修改。');
      if (!error) queueMicrotask(() => { if (el.open) filter.focus(); });
      return error;
    });
  }

  function undo(row: BatchRow): void {
    if (!result || !current() || ui.records.inert) return;
    const error = change(undoBatchRepair(result, row), '已撤销第 ' + lineRange(row) + ' 行的修订。');
    if (error) status.textContent = error;
    filter.focus();
  }

  function renderPage(): void {
    const pages = Math.ceil(displayed.length / ROWS_PER_PAGE);
    page = Math.min(page, Math.max(0, pages - 1));
    ui.pager.toggleAttribute('data-single', pages <= 1);
    ui.pager.hidden = pages <= 1 && !ui.file.value && filter.value === 'all' && !search.value;
    ui.count.textContent = '显示 ' + displayed.length + ' 条';
    ui.pageLabel.textContent = (displayed.length ? page + 1 : 0) + ' / ' + pages;
    const fragment = document.createDocumentFragment();
    for (const row of displayed.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE)) {
      fragment.append(renderBatchRow(input, row, {
        selected, filenames: files?.names, changeSelection: controls, edit, undo, copy,
        reveal: options.reveal && !files ? (start, end) => {
          if (!current() || ui.records.inert) return;
          leaveBatch('放弃并定位', () => {
            if (!current()) return;
            dialog.close();
            options.reveal!(start, end);
          });
        } : undefined,
      }));
    }
    ui.empty.hidden = !!displayed.length;
    ui.table.closest('table')!.hidden = !displayed.length;
    ui.table.replaceChildren(fragment);
    ui.records.scrollTop = 0;
    controls();
  }

  function applyFilter(keepPage = false, defer = false, composing = false): void {
    if (!result || active || reportingIssues || !current()) return;
    stopSearch();
    transfer = undefined;
    selected.clear();
    if (!keepPage) page = 0;
    pending = true;
    controls();
    const source = result;
    const job = () => filtering.run(searchBatch(input, source, filter.value as BatchFilter, search.value, Number(ui.file.value) || undefined), rows => {
      if (source !== result || !current()) return;
      pending = false;
      displayed = rows;
      candidates = rows.filter((row): row is BatchCandidate => row.status === 'candidate');
      renderPage();
    }, done => { ui.count.textContent = '已筛选 ' + done + ' 条'; });
    if (!composing) {
      if (defer) pendingSearch = window.setTimeout(job, 160);
      else job();
    }
  }

  function refresh(keepPage = false): void {
    ui.results.hidden = !result;
    if (result) {
      const { success, error, candidate, skipped } = result.stats;
      edits = 0;
      let duplicates = 0;
      for (const row of result.rows) {
        if (row.status !== 'success') continue;
        if (row.repairedFrom) edits++;
        duplicates += row.duplicates;
      }
      ui.stats.textContent = '共 ' + result.rows.length + ' 条 · 成功 ' + success + ' · 失败 ' + error +
        ' · 待确认 ' + candidate + ' · 跳过 ' + skipped +
        (edits ? ' · 已修订 ' + edits : '') + (duplicates ? ' · 重复键 ' + duplicates + ' 处' : '');
      applyFilter(keepPage);
    } else {
      edits = 0;
      candidates = [];
      displayed = [];
      ui.table.replaceChildren();
      controls();
    }
  }

  function resetBatch(): void {
    stopJobs();
    exported = false;
    result = undefined;
    filter.value = 'all';
    ui.file.value = search.value = '';
    selected.clear();
    partial.checked = false;
    status.textContent = helpText();
    refresh();
  }

  function run(request: BatchRequest): void {
    if (!current() || active || reportingIssues) return;
    if (!request.candidates) resetBatch();
    transfer = undefined;
    partial.checked = false;
    const token = ++version;
    status.textContent = '正在处理…';
    active = runBatchJob(request, processed => {
      if (token === version && current()) status.textContent = '已处理 ' + processed + ' 条…';
    }, processed => {
      if (token !== version || !current()) return;
      active = undefined;
      status.textContent = processed.error ?? '';
      if (processed.error) {
        controls();
        ui.start.focus();
        return;
      }
      if (request.candidates && result) {
        const message = change(acceptPrefixes(result, request.candidates, processed),
          '已复核 ' + processed.rows.length + ' 条前缀，原文未修改。');
        if (message) { status.textContent = message; controls(); }
        filter.focus();
      } else {
        result = processed;
        refresh();
        ui.start.focus();
      }
    }, message => {
      if (token !== version || !current()) return;
      active = undefined;
      status.textContent = message;
      controls();
      ui.start.focus();
    });
    controls();
    ui.stop.focus();
  }

  function parts(format: 'json' | 'ndjson'): string[] | null {
    if (!current() || !result || active || pending || reportingIssues) return null;
    return batchOutputParts(result, format, partial.checked);
  }

  function focusRow(row: SuccessfulRow): void {
    if (!result || !current()) return;
    let index = displayed.indexOf(row);
    const hidden = index < 0;
    if (hidden) {
      index = result.rows.indexOf(row);
      if (index < 0) return;
      filter.value = 'all';
      ui.file.value = search.value = '';
      selected.clear();
      displayed = result.rows;
      candidates = displayed.filter((item): item is BatchCandidate => item.status === 'candidate');
    }
    page = Math.floor(index / ROWS_PER_PAGE);
    renderPage();
    const details = ui.table.rows[index % ROWS_PER_PAGE].querySelector('details')!;
    details.open = true;
    const summary = details.querySelector('summary')!;
    summary.focus();
    summary.scrollIntoView?.({ block: 'nearest' });
    status.textContent = hidden ? '已清除列表筛选，定位到对应记录。' : '已定位到对应记录。';
  }

  ui.explore.addEventListener('click', () => {
    const array = parts('json');
    const source = result;
    const explore = options.explore;
    if (!source || !array || !explore || ui.explore.disabled) return;
    const text = array.join('');
    const problem = batchArrayProblem(text);
    if (problem) { status.textContent = problem; return; }
    const token = ++version;
    const valid = () => token === version && source === result && current();
    status.textContent = '正在读取全部成功记录…';
    transfer = undefined;
    const job = readJsonDocument(text, data => {
      if (!valid()) return;
      active = undefined;
      controls();
      status.textContent = '';
      if (!data.ok || data.ir.k !== 'arr' || data.ir.items.length !== source.stats.success) {
        status.textContent = data.ok ? '成功记录与查询文档不一致，请重新处理。' : data.message;
        ui.explore.focus();
        return;
      }
      explore({
        trigger: ui.explore, text, ir: data.ir, names: files?.names, current: valid, focusRow,
        rows: source.rows.filter((row): row is SuccessfulRow => row.status === 'success'),
        omitted: source.stats.error + source.stats.candidate,
      });
    });
    if (job) {
      active = job;
      controls();
      ui.stop.focus();
    }
  });

  function selectSource(next?: BatchFiles): void {
    if (!current()) return;
    files = next;
    input = files?.input ?? original;
    ui.fileScope.hidden = !files;
    ui.back.textContent = '返回' + (options.label ?? '原输入');
    ui.originHeading.textContent = files ? '来源' : '行号';
    ui.file.replaceChildren(new Option('全部文件', ''));
    ui.source.textContent = files ? files.names.length + ' 份文件' : options.label ?? '当前输入';
    ui.issues.textContent = files ? '下载清单（含文件名和原文）' : '下载问题清单（含原文）';
    mode.querySelector('option[value="documents"]')?.remove();
    if (files) {
      files.names.forEach((name, index) => ui.file.add(new Option(fileLabel(index + 1, name), String(index + 1))));
      mode.add(new Option('每份 JSON', 'documents'));
    }
    mode.value = lastMode = files?.mode ?? options.mode ?? 'ndjson';
    if (files) run({ input, fileEnds: files.fileEnds, mode: files.mode });
    else { resetBatch(); mode.focus(); }
  }

  function chooseFiles(initial?: readonly File[]): void {
    if (ui.files.disabled || !current()) return;
    const token = version;
    const valid = () => token === version && current();
    showBatchFiles(ui.files, {
      initial, mode: mode.value as BatchMode, current: valid,
      cancel: initial ? dialog.close : undefined,
      load: payload => {
        if (!valid()) return;
        leaveBatch('放弃并载入', () => { if (valid()) selectSource(payload); });
      },
    });
  }

  dialog.dismiss = () => leaveBatch('放弃并关闭', dialog.close);
  ui.close.addEventListener('click', dialog.dismiss);
  ui.files.addEventListener('click', () => chooseFiles());
  ui.back.addEventListener('click', () => leaveBatch('放弃并返回', () => selectSource()));
  ui.file.addEventListener('change', () => applyFilter());
  el.addEventListener('close', stopJobs, { once: true });
  mode.addEventListener('change', () => {
    const next = mode.value;
    if (next === lastMode) return;
    mode.value = lastMode;
    leaveBatch('放弃并切换', () => {
      mode.value = lastMode = next;
      resetBatch();
    });
  });
  ui.start.addEventListener('click', () =>
    leaveBatch('放弃并重跑', () => run({ input, fileEnds: files?.fileEnds, mode: mode.value as BatchMode })));
  ui.stop.addEventListener('click', () => {
    stopJobs();
    controls();
    status.textContent = '已停止处理。';
    ui.start.focus();
  });
  filter.addEventListener('change', () => applyFilter());
  search.addEventListener('input', event => applyFilter(false, true, (event as InputEvent).isComposing));
  search.addEventListener('compositionend', () => applyFilter(false, true));
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); applyFilter(); }
  });
  ui.reset.addEventListener('click', () => {
    filter.value = 'all';
    ui.file.value = search.value = '';
    applyFilter();
    search.focus();
  });
  ui.prev.addEventListener('click', () => { if (page > 0) page--; renderPage(); if (ui.prev.disabled) ui.next.focus(); });
  ui.next.addEventListener('click', () => { page++; renderPage(); if (ui.next.disabled) ui.prev.focus(); });
  ui.selectAll.addEventListener('click', () => {
    if (selected.size) selected.clear();
    else for (const row of candidates) selected.add(row.start);
    renderPage();
    if (selected.size) ui.confirm.focus();
  });
  ui.confirm.addEventListener('click', () => {
    if (!result || !selected.size) return;
    const approved = candidates.filter(row => selected.has(row.start));
    if (approved.length) run({ input, mode: 'logs', candidates: approved });
  });
  partial.addEventListener('change', () => {
    version++;
    transfer = undefined;
    controls();
  });
  ui.copy.addEventListener('click', () => {
    const array = parts('json');
    if (array && result) void copy(array.join(''), ' ' + result.stats.success + ' 条成功记录', ui.copy);
  });

  function save(text: string, suffix: string, message: string): void {
    try {
      downloadFile([text], 'json-dialect-' + suffix + '-' + timestamp() + '.ndjson', 'application/x-ndjson', el);
      if (suffix === 'batch') exported = true;
      status.textContent = message;
    } catch {
      status.textContent = '无法下载，请检查浏览器设置或复制结果。';
    }
  }
  ui.download.addEventListener('click', () => {
    const lines = parts('ndjson');
    if (lines && result) save(lines.join(''), 'batch', '已请求下载 ' + result.stats.success + ' 条成功记录。');
  });
  ui.issues.addEventListener('click', () => {
    if (!result || !current() || active || pending || reportingIssues) return;
    transfer = undefined;
    reportingIssues = true;
    status.textContent = '正在生成问题清单…';
    controls();
    reporting.run(batchIssues(input, result, files?.names), report => {
      if (!current()) return;
      reportingIssues = false;
      controls();
      if (report.ok) save(report.text, 'issues', '已请求下载 ' + report.count + ' 条问题记录，文件包含原文。');
      else status.textContent = report.message;
      ui.issues.focus();
    }, count => { status.textContent = '正在检查第 ' + (count + 1) + ' 条记录…'; });
  });
  ui.replace.addEventListener('click', () => {
    const array = parts('json');
    if (!options.replace || !array) return;
    const text = array.join('');
    const problem = batchArrayProblem(text);
    if (problem) { status.textContent = problem; return; }
    transfer = text;
    controls();
    ui.cancel.focus();
  });
  ui.cancel.addEventListener('click', () => {
    transfer = undefined;
    controls();
    ui.replace.focus();
  });
  ui.apply.addEventListener('click', () => {
    if (!current() || active || !options.replace || !transfer || ui.apply.disabled) return;
    const text = transfer;
    dialog.close();
    options.replace(text);
  });

  status.textContent = helpText();
  controls();
  dialog.show(mode);
  if (options.initialFiles?.length) chooseFiles(options.initialFiles);
}

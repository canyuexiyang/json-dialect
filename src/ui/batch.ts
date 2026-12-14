import {
  batchOutputParts,
  createBatchJob,
  type BatchCandidate,
  type BatchMessage,
  type BatchMode,
  type BatchRequest,
  type BatchResult,
  type BatchRow,
} from '../core/batch.js';
import { copyText } from './clipboard.js';
import { timestamp } from './download.js';
import { openStructureCopy } from './explorer.js';
import './batch.css';

const ROWS_PER_PAGE = 40;
const STATUS_LABEL = { success: '成功', error: '失败', candidate: '待确认', skipped: '已跳过' };

export function openBatch(input: string, reveal?: (from: number, to: number) => void): void {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement('dialog');
  dialog.className = 'batch-dialog';
  dialog.setAttribute('aria-labelledby', 'batchTitle');
  dialog.innerHTML = '<header class="batch-header"><h2 id="batchTitle">批量处理</h2>' +
    '<button type="button" class="btn btn--ghost" data-close>关闭</button></header>' +
    '<div class="batch-controls">' +
    '<label>读取方式 <select data-mode><option value="ndjson">NDJSON</option><option value="logs">逐行日志</option></select></label>' +
    '<button type="button" class="btn btn--primary" data-start>开始处理</button>' +
    '<button type="button" class="btn btn--ghost" data-stop hidden>停止处理</button></div>' +
    '<p class="batch-status" role="status"></p>' +
    '<section data-results hidden><p class="batch-summary" data-summary aria-live="polite"></p>' +
    '<div class="batch-controls"><label>显示 <select data-filter><option value="all">全部</option><option value="error">失败</option><option value="candidate">待确认</option></select></label>' +
    '<button type="button" class="btn btn--ghost" data-select-all>选中全部候选</button>' +
    '<button type="button" class="btn btn--ghost" data-confirm>确认并剥离所选前缀</button></div>' +
    '<div class="batch-records" tabindex="0" aria-label="批量处理明细"><table><thead><tr>' +
    '<th scope="col">行号</th><th scope="col">状态</th><th scope="col">数据与原文</th>' +
    '</tr></thead><tbody></tbody></table></div>' +
    '<nav class="batch-controls batch-pager" aria-label="记录分页">' +
    '<button type="button" class="btn btn--ghost" data-prev>上一页</button>' +
    '<span data-page aria-live="polite"></span><button type="button" class="btn btn--ghost" data-next>下一页</button></nav>' +
    '<div class="batch-controls batch-export">' +
    '<label data-partial-label hidden><input type="checkbox" data-partial>仅导出成功行</label>' +
    '<button type="button" class="btn btn--ghost" data-copy>复制 JSON 数组</button>' +
    '<button type="button" class="btn btn--ghost" data-download>下载 NDJSON</button></div></section>';

  const closeButton = dialog.querySelector<HTMLButtonElement>('[data-close]')!;
  const mode = dialog.querySelector<HTMLSelectElement>('[data-mode]')!;
  const start = dialog.querySelector<HTMLButtonElement>('[data-start]')!;
  const stop = dialog.querySelector<HTMLButtonElement>('[data-stop]')!;
  const status = dialog.querySelector<HTMLParagraphElement>('.batch-status')!;
  const results = dialog.querySelector<HTMLElement>('[data-results]')!;
  const stats = dialog.querySelector<HTMLElement>('[data-summary]')!;
  const filter = dialog.querySelector<HTMLSelectElement>('[data-filter]')!;
  const selectAll = dialog.querySelector<HTMLButtonElement>('[data-select-all]')!;
  const confirm = dialog.querySelector<HTMLButtonElement>('[data-confirm]')!;
  const records = dialog.querySelector<HTMLElement>('.batch-records')!;
  const table = dialog.querySelector<HTMLTableSectionElement>('tbody')!;
  const prev = dialog.querySelector<HTMLButtonElement>('[data-prev]')!;
  const next = dialog.querySelector<HTMLButtonElement>('[data-next]')!;
  const pageLabel = dialog.querySelector<HTMLElement>('[data-page]')!;
  const partialLabel = dialog.querySelector<HTMLElement>('[data-partial-label]')!;
  const partial = dialog.querySelector<HTMLInputElement>('[data-partial]')!;
  const copy = dialog.querySelector<HTMLButtonElement>('[data-copy]')!;
  const download = dialog.querySelector<HTMLButtonElement>('[data-download]')!;

  let active: (() => void) | undefined;
  let result: BatchResult | undefined;
  let page = 0;
  let displayed: BatchRow[] = [];
  const selected = new Set<number>();

  function finish(): void {
    active?.();
    if (!dialog.isConnected) return;
    dialog.remove();
    const focus = [opener, document.getElementById('moreActions'), document.getElementById('modeChip'),
      document.querySelector<HTMLElement>('.pane--in .cm-content')].find((element) => element?.getClientRects().length);
    focus?.focus();
  }

  function close(): void {
    if (dialog.open) dialog.close();
    finish();
  }

  function updateControls(): void {
    const busy = Boolean(active);
    const counts = result?.stats;
    start.disabled = busy || !input.length;
    mode.disabled = busy;
    records.inert = busy;
    stop.hidden = !busy;
    selectAll.hidden = confirm.hidden = !counts?.candidate;
    selectAll.disabled = busy || selected.size === counts?.candidate;
    confirm.disabled = busy || !selected.size;
    confirm.textContent = selected.size ? '确认并剥离 ' + selected.size + ' 条前缀' : '确认并剥离所选前缀';
    const hasUnexported = Boolean(counts?.error || counts?.candidate);
    partialLabel.hidden = !hasUnexported;
    copy.disabled = download.disabled = busy || !counts?.success || (hasUnexported && !partial.checked);
  }

  function renderPage(): void {
    const maxPage = Math.max(0, Math.ceil(displayed.length / ROWS_PER_PAGE) - 1);
    page = Math.min(page, maxPage);
    prev.disabled = page === 0;
    next.disabled = page >= maxPage;
    pageLabel.textContent = displayed.length ? '第 ' + (page + 1) + ' / ' + (maxPage + 1) + ' 页' : '没有匹配的行';
    const fragment = document.createDocumentFragment();
    for (const row of displayed.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE)) {
      const locate = reveal ? () => {
        close();
        reveal(row.start, row.end);
      } : undefined;
      fragment.append(renderRow(input, row, selected, updateControls, locate));
    }
    table.replaceChildren(fragment);
    records.scrollTop = 0;
  }

  function updateResults(keepPage = false): void {
    results.hidden = !result;
    if (result) {
      const { success, error, candidate, skipped } = result.stats;
      stats.textContent = '共 ' + result.rows.length + ' 条 · 成功 ' + success + ' · 失败 ' + error +
        ' · 待确认 ' + candidate + ' · 跳过 ' + skipped;
      displayed = filter.value === 'all' ? result.rows : result.rows.filter((row) => row.status === filter.value);
      if (!keepPage) page = 0;
      renderPage();
    }
    updateControls();
  }

  function run(request: BatchRequest): void {
    status.textContent = '正在处理…';
    active = runBatchJob(request, (processed) => {
      status.textContent = '已处理 ' + processed + ' 条…';
    }, (processed) => {
      active = undefined;
      status.textContent = processed.error ?? '';
      if (processed.error) {
        updateResults();
        start.focus();
        return;
      }
      if (request.candidates && result) {
        const byLine = new Map(processed.rows.map((row) => [row.line, row]));
        for (let i = 0; i < result.rows.length; i++) {
          const row = byLine.get(result.rows[i].line);
          if (!row) continue;
          result.rows[i] = row;
          result.stats.candidate--;
          result.stats[row.status]++;
        }
        selected.clear();
      } else result = processed;
      updateResults(Boolean(request.candidates));
      if (!request.candidates) start.focus();
      else if (confirm.hidden || confirm.disabled) filter.focus();
    }, () => {
      active = undefined;
      status.textContent = '处理失败，请重试。';
      updateControls();
      start.focus();
    });
    updateControls();
    stop.focus();
  }

  closeButton.addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('close', finish);
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  mode.addEventListener('change', () => {
    result = undefined;
    selected.clear();
    partial.checked = false;
    status.textContent = helpText();
    updateResults();
  });
  start.addEventListener('click', () => {
    result = undefined;
    results.hidden = true;
    filter.value = 'all';
    partial.checked = false;
    selected.clear();
    run({ input, mode: mode.value as BatchMode });
  });
  stop.addEventListener('click', () => {
    active?.();
    active = undefined;
    updateResults(true);
    status.textContent = '已停止处理。';
    start.focus();
  });
  filter.addEventListener('change', () => updateResults());
  prev.addEventListener('click', () => { page--; renderPage(); if (prev.disabled) next.focus(); });
  next.addEventListener('click', () => { page++; renderPage(); if (next.disabled) prev.focus(); });
  selectAll.addEventListener('click', () => {
    for (const row of result?.rows ?? []) if (row.status === 'candidate') selected.add(row.line);
    renderPage();
    updateControls();
    confirm.focus();
  });
  confirm.addEventListener('click', () => {
    if (!result || !selected.size) return;
    const candidates = result.rows.filter((row): row is BatchCandidate => row.status === 'candidate' && selected.has(row.line));
    run({ input, mode: 'logs', candidates });
  });
  partial.addEventListener('change', updateControls);
  copy.addEventListener('click', async () => {
    if (!result) return;
    const source = result;
    const count = result.stats.success;
    const parts = batchOutputParts(result, 'json', partial.checked);
    if (!parts) return;
    const text = parts.join('');
    const copied = await copyText(text);
    if (!dialog.open || result !== source) return;
    if (copied.ok) status.textContent = '已复制 ' + count + ' 条成功记录';
    else openStructureCopy(text, '复制 JSON 数组', copy);
  });
  download.addEventListener('click', () => {
    if (!result) return;
    const parts = batchOutputParts(result, 'ndjson', partial.checked);
    if (!parts) return;
    const blob = new Blob(parts, { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'json-dialect-batch-' + timestamp() + '.ndjson';
    dialog.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '已导出 ' + result.stats.success + ' 条成功记录';
  });

  function helpText(): string {
    if (!input.length) return '请先在输入区粘贴多行数据。';
    return mode.value === 'logs' ? '识别单行日志和跨行容器。剥离前缀前需要确认。' : '每行读取一个完整的 JSON 值。';
  }

  status.textContent = helpText();
  updateControls();
  document.body.append(dialog);
  dialog.showModal();
  mode.focus();
}

function renderRow(
  input: string, row: BatchRow, selected: Set<number>, onSelection: () => void, locate?: () => void,
): HTMLTableRowElement {
  const tr = document.createElement('tr');
  const line = document.createElement('th');
  line.scope = 'row';
  line.textContent = row.endLine ? row.line + '–' + row.endLine : String(row.line);
  const status = document.createElement('td');
  status.dataset.status = row.status;
  status.textContent = STATUS_LABEL[row.status];
  const body = document.createElement('td');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  if (row.status === 'success') {
    const notes = (row.fixes ? '修正 ' + row.fixes + ' 处 · ' : '') +
      (row.duplicates ? '重复键 ' + row.duplicates + ' 处 · ' : '');
    summary.textContent = notes + preview(row.json, 0, row.json.length, 150);
  } else if (row.status === 'candidate') {
    const select = document.createElement('input');
    select.type = 'checkbox';
    select.checked = selected.has(row.line);
    select.setAttribute('aria-label', '选择第 ' + row.line + ' 行的日志前缀');
    select.addEventListener('change', () => {
      if (select.checked) selected.add(row.line);
      else selected.delete(row.line);
      onSelection();
    });
    status.prepend(select);
    const boundary = row.start + row.prefixLength;
    summary.textContent = '前缀 ' + preview(input, row.start, boundary, 48) + ' · ' + preview(input, boundary, row.end, 100);
  } else if (row.status === 'error') {
    summary.textContent = row.error.message;
  } else {
    summary.textContent = '空白行';
  }
  details.append(summary);
  details.addEventListener('toggle', () => {
    if (!details.open || details.children.length > 1) return;
    const raw = document.createElement('pre');
    raw.textContent = preview(input, row.start, row.end, 10_000);
    details.append(raw);
    if (locate) {
      const button = document.createElement('button');
      button.className = 'btn btn--ghost btn--xs';
      button.type = 'button';
      button.textContent = '定位原文';
      button.addEventListener('click', locate);
      details.append(button);
    }
  });
  body.append(details);
  tr.append(line, status, body);
  return tr;
}

function preview(text: string, start: number, end: number, limit: number): string {
  return text.slice(start, Math.min(end, start + limit)) + (end - start > limit ? '…' : '');
}

function runBatchJob(
  request: BatchRequest,
  onProgress: (processed: number) => void,
  onResult: (result: BatchResult) => void,
  onError: () => void,
): () => void {
  let worker: Worker | undefined;
  let timer: number | undefined;

  function runLocally(): void {
    worker?.terminate();
    worker = undefined;
    const job = createBatchJob(request);
    let progressAt = performance.now() + 100;
    function advance(): void {
      try {
        const done = job.step(500, performance.now() + 12);
        if (done) {
          onResult(job.result);
          return;
        }
        if (performance.now() >= progressAt) {
          onProgress(job.result.rows.length);
          progressAt = performance.now() + 100;
        }
        timer = window.setTimeout(advance, 0);
      } catch {
        onError();
      }
    }
    timer = window.setTimeout(advance, 0);
  }

  try {
    worker = new Worker(new URL('./batch.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }: MessageEvent<BatchMessage>) => {
      if (!worker) return;
      if (data.type === 'progress') onProgress(data.processed);
      else {
        worker.terminate();
        worker = undefined;
        onResult(data.result);
      }
    });
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      if (worker) runLocally();
    });
    worker.postMessage(request);
  } catch {
    runLocally();
  }
  return () => {
    worker?.terminate();
    worker = undefined;
    window.clearTimeout(timer);
  };
}

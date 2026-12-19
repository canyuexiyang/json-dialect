import { batchInputProblem, MAX_BATCH_FILES, type BatchMode } from '../core/batch.js';
import { describeSpecial } from '../core/unicode.js';
import { createDialog, makeButton } from './dialogs.js';
import { MAX_LOCAL_BYTES, readLocalText } from './localText.js';
import { previewText } from './nodeText.js';
import './batchFiles.css';

export interface BatchFiles {
  input: string;
  fileEnds: readonly number[];
  names: readonly string[];
  mode: BatchMode;
}

interface ImportOptions {
  initial?: readonly File[];
  mode: BatchMode;
  current(): boolean;
  load(files: BatchFiles): void;
  cancel?(): void;
}

export function fileLabel(no: number, name: string): string {
  return '#' + no + ' ' + describeSpecial(previewText(name, 180));
}

const METHOD: Record<BatchMode, string> = {
  documents: '每份文件读取一个完整的标准 JSON 值，支持跨行。',
  ndjson: '每行读取一个完整的标准 JSON 值，跳过空白行。',
  logs: '按日志分段，跨行容器仅在同一文件内合并。前缀需确认。',
};

function size(bytes: number): string {
  return bytes < 1024 ? bytes + ' B' : bytes < 1024 * 1024
    ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 / 1024).toFixed(2) + ' MiB';
}

function suggest(files: readonly File[], previous: BatchMode): BatchMode {
  if (files.length && files.every(f => /\.json$/i.test(f.name))) return 'documents';
  if (files.length && files.every(f => /\.(?:jsonl|ndjson)$/i.test(f.name))) return 'ndjson';
  if (files.length && files.every(f => /\.log$/i.test(f.name))) return 'logs';
  return previous;
}

/** 先按界面顺序在内存中读完并检查所有文件。关闭、失败或迟到时保留原批次。 */
export function showBatchFiles(trigger: HTMLElement, options: ImportOptions): void {
  const dialog = createDialog('tool-dialog batch-files', '批量载入文件', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>批量载入文件</h2></header>' +
    '<div class="batch-files__toolbar"><input type="file" multiple hidden><span></span></div>' +
    '<p class="batch-files__note">也可把文件拖到此窗口。按列表顺序处理，合计最多 ' +
      MAX_BATCH_FILES + ' 份、20 MiB、10 万行。只读取本地 UTF-8 文本。</p>' +
    '<ol aria-label="文件与处理顺序"></ol><p class="batch-files__empty">选择一份或多份文件，原输入将保留。</p>' +
    '<div class="batch-files__options"><label>读取方式 <select class="tool-field" aria-label="文件读取方式">' +
      '<option value="documents">每份 JSON</option><option value="ndjson">NDJSON</option>' +
      '<option value="logs">逐行日志</option></select></label><span></span></div>' +
    '<p class="batch-files__status" role="status"></p><footer class="tool-dialog__foot"></footer>';
  const cancel = makeButton('取消');
  el.querySelector('header')!.append(cancel);
  const toolbar = el.querySelector<HTMLElement>('.batch-files__toolbar')!;
  const picker = toolbar.querySelector('input')!;
  const add = makeButton('添加文件', 'btn batch-files__add');
  const clear = makeButton('清空列表', 'btn btn--ghost batch-files__clear');
  toolbar.prepend(add, clear);
  const total = toolbar.querySelector('span')!;
  const list = el.querySelector('ol')!;
  const empty = el.querySelector<HTMLElement>('.batch-files__empty')!;
  const mode = el.querySelector('select')!;
  const description = el.querySelector('.batch-files__options span')!;
  const message = el.querySelector('.batch-files__status')!;
  const start = makeButton('载入并处理', 'btn btn--primary batch-files__start');
  const stop = makeButton('停止读取', 'btn batch-files__stop');
  stop.hidden = true;
  el.querySelector('footer')!.append(stop, start);

  const files: File[] = [];
  let reading = false;
  let version = 0;
  let manual = false;
  mode.value = options.mode;

  function status(text: string, error = false): void {
    message.textContent = text;
    message.classList.toggle('is-error', error);
  }

  function busy(value: boolean): void {
    reading = value;
    if (value) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
    list.inert = mode.disabled = toolbar.inert = start.hidden = value;
    stop.hidden = !value;
  }

  type Operation = 'up' | 'down' | 'remove';
  const offset: Record<Operation, number> = { up: -1, down: 1, remove: 0 };

  function update(index: number, operation: Operation): void {
    const to = index + offset[operation];
    if (reading || to < 0 || to >= files.length) return;
    const [item] = files.splice(index, 1);
    if (operation !== 'remove') files.splice(to, 0, item);
    render();
    const row = list.children[Math.min(to, files.length - 1)];
    const target = row?.querySelector<HTMLButtonElement>('.batch-files__' + operation + ':enabled')
      ?? row?.querySelector<HTMLButtonElement>('button:enabled') ?? add;
    target.focus();
  }

  function render(): void {
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    total.textContent = files.length + ' 份 · ' + size(bytes);
    message.textContent = '';
    empty.hidden = !!files.length;
    list.hidden = !files.length;
    clear.disabled = !files.length;
    add.disabled = files.length >= MAX_BATCH_FILES;
    start.disabled = !files.length || !bytes || bytes > MAX_LOCAL_BYTES;
    if (bytes > MAX_LOCAL_BYTES) status('文件合计超过 20 MiB，请移除部分文件后重试。', true);
    else if (files.length && !bytes) status('所选文件都是空文件。', true);
    if (!manual) mode.value = suggest(files, options.mode);
    description.textContent = METHOD[mode.value as BatchMode];
    const fragment = document.createDocumentFragment();
    files.forEach((file, index) => {
      const item = document.createElement('li');
      const label = document.createElement('div');
      const name = document.createElement('bdi');
      name.textContent = fileLabel(index + 1, file.name);
      name.title = name.textContent;
      const info = document.createElement('span');
      info.textContent = size(file.size);
      label.append(name, info);
      item.append(label);
      function action(text: string, key: Operation): void {
        const button = makeButton(text, 'btn btn--xs batch-files__' + key);
        button.setAttribute('aria-label', text + ' ' + name.textContent);
        const to = index + offset[key];
        button.disabled = to < 0 || to >= files.length;
        button.addEventListener('click', () => update(index, key));
        item.append(button);
      }
      action('上移', 'up');
      action('下移', 'down');
      action('移除', 'remove');
      fragment.append(item);
    });
    list.replaceChildren(fragment);
  }

  function append(items: ArrayLike<File>): void {
    if (reading || !items.length) return;
    if (files.length + items.length > MAX_BATCH_FILES) {
      status('每批最多 ' + MAX_BATCH_FILES + ' 份文件，此次选择未添加。', true);
      return;
    }
    for (let i = 0; i < items.length; i++) files.push(items[i]);
    render();
    list.scrollTop = list.scrollHeight;
  }

  function valid(token: number): boolean {
    if (!el.open || !reading || token !== version) return false;
    if (options.current()) return true;
    busy(false);
    start.disabled = true;
    status('输入或批次已更新，请关闭后重试。', true);
    return false;
  }

  async function load(): Promise<void> {
    if (reading || start.disabled) return;
    const token = ++version;
    const fileEnds: number[] = [];
    const parts: string[] = [];
    let units = 0;
    busy(true);
    if (!valid(token)) return;
    stop.focus();
    for (const [index, file] of files.entries()) {
      status('正在读取 ' + (index + 1) + ' / ' + files.length + ' 份…');
      const result = await readLocalText(file, () => valid(token), file.size);
      if (!valid(token)) return;
      if (!result?.ok) {
        busy(false);
        status(fileLabel(index + 1, file.name) + ' 无法读取。请使用不含 NUL 的 UTF-8 文本。原批次未修改。', true);
        list.children[index]?.querySelector<HTMLButtonElement>('.batch-files__remove')?.focus();
        return;
      }
      parts.push(result.text);
      units += result.text.length;
      fileEnds.push(units);
    }
    const input = parts.join('');
    const problem = batchInputProblem(input, fileEnds);
    if (problem) {
      busy(false);
      status(problem + ' 原批次未修改。', true);
      start.focus();
      return;
    }
    const data = { input, fileEnds, names: files.map(f => f.name), mode: mode.value as BatchMode };
    dialog.close();
    options.load(data);
  }

  dialog.dismiss = () => { dialog.close(); options.cancel?.(); };
  cancel.addEventListener('click', dialog.dismiss);
  add.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    if (picker.files) append(picker.files);
    picker.value = '';
  });
  clear.addEventListener('click', () => {
    if (reading) return;
    files.length = 0;
    render();
    add.focus();
  });
  el.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = reading ? 'none' : 'copy';
  });
  el.addEventListener('drop', event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) append(event.dataTransfer.files);
  });
  mode.addEventListener('change', () => {
    manual = true;
    description.textContent = METHOD[mode.value as BatchMode];
  });
  start.addEventListener('click', () => void load());
  stop.addEventListener('click', () => {
    version++;
    busy(false);
    status('读取已停止，原批次未修改。');
    start.focus();
  });
  render();
  if (options.initial) append(options.initial);
  dialog.show(files.length ? mode : add);
}

import { MAX_COMPARE_CHARS } from '../core/diff.js';
import { sourceCoordinates } from '../core/path.js';
import { readLocalText } from './localText.js';
import { button, element } from './compareView.js';

interface CompareSource {
  text: string;
  filename?: string;
}

interface InputHooks {
  changed(): void;
  announce(message: string, error?: boolean): void;
}

export interface CompareInput {
  box: HTMLElement;
  field: HTMLTextAreaElement;
  busy(): boolean;
  get(): CompareSource;
  set(source: CompareSource): void;
  jump(location: { start: number; end: number; line: number }): void;
  error(line?: number, col?: number, width?: number): void;
}

/** textarea 会把 CR / CRLF 显示为 LF。保留未编辑的两端及原始粘贴内容，以便报告偏移指向原文件。 */
interface EditRange { from: number; to: number }

function editedText(raw: string, old: string, next: string, selection?: EditRange, pasted?: string): string {
  if (next.length > MAX_COMPARE_CHARS || (!raw.includes('\r') && !pasted?.includes('\r'))) return next;
  const limit = Math.min(old.length, next.length, selection?.from ?? Infinity);
  let from = 0;
  while (from < limit && old[from] === next[from]) from++;
  let oldEnd = old.length;
  let end = next.length;
  const right = Math.max(from, selection?.to ?? 0);
  while (oldEnd > right && end > from && old[oldEnd - 1] === next[end - 1]) { oldEnd--; end--; }
  const insert = next.slice(from, end);
  const original = pasted?.replace(/\r\n?/g, '\n') === insert ? pasted : insert;
  const coords = sourceCoordinates(raw);
  // 相邻的两个独立换行不能在拼接后被浏览器重新解释成一个 CRLF。
  const join = (left: string, right: string) => left + (left.endsWith('\r') && right.startsWith('\n') ? '\n' : '') + right;
  return join(join(raw.slice(0, coords.toSource(from)), original), raw.slice(coords.toSource(oldEnd)));
}

export function createCompareInput(side: '左侧' | '右侧', initial: string, hooks: InputHooks): CompareInput {
  const box = element('div', 'cmp__editor');
  const heading = element('div', 'cmp__editor-head');
  const label = element('label', 'cmp__field-label', side + '输入');
  const field = element('textarea', 'cmp__input');
  field.id = side === '左侧' ? 'compareLeft' : 'compareRight';
  field.spellcheck = false;
  field.autocomplete = 'off';
  field.wrap = 'off';
  field.placeholder = '粘贴文本或拖入文件';
  field.setAttribute('aria-describedby', 'compareStatus');
  label.htmlFor = field.id;
  const info = element('span', 'cmp__source');
  const open = button('打开文件', 'btn btn--ghost btn--xs cmp__open', side + '打开文件');
  open.title = '打开本地 UTF-8 文本文件';
  const picker = element('input');
  picker.type = 'file';
  picker.hidden = true;
  picker.tabIndex = -1;
  heading.append(label, info, open, picker);
  const failure = element('span', 'cmp__read-failure');
  failure.hidden = true;
  box.append(heading, field, failure);

  let source: CompareSource;
  let normalized = '';
  let version = 0;
  let pending = false;
  let selection: EditRange | undefined;
  let pasted: string | undefined;

  function infoText(): void {
    info.textContent = pending ? '正在读取…' : source.filename ?? '';
    info.title = source.filename ?? '';
    box.setAttribute('aria-busy', String(pending));
    failure.hidden = true;
  }

  function set(data: CompareSource): void {
    version++;
    pending = false;
    source = data;
    field.value = source.text;
    normalized = field.value;
    field.setSelectionRange(0, 0);
    field.scrollTop = field.scrollLeft = 0;
    pasted = undefined;
    selection = undefined;
    infoText();
  }

  function get(): CompareSource {
    return normalized === field.value ? source : { text: field.value };
  }

  async function load(file: File): Promise<void> {
    const token = ++version;
    const current = () => version === token && field.isConnected;
    pending = true;
    infoText();
    hooks.changed();
    // UTF-8 编码每个 UTF-16 码元至多 3 字节。码元数在严格解码后复核。
    const result = await readLocalText(file, current, MAX_COMPARE_CHARS * 3);
    if (!current() || !result) return;
    pending = false;
    if (result.ok && result.text.length <= MAX_COMPARE_CHARS) {
      set({ text: result.text, filename: file.name });
      hooks.changed();
      hooks.announce(side + '文件已载入');
      return;
    }
    infoText();
    hooks.changed();
    const message = !result.ok && result.reason === 'invalid'
      ? '文件无法读取，请使用 UTF-8 文本' : '文件过大，两侧合计最多 200,000 个 UTF-16 码元';
    failure.textContent = message + '。原输入已保留。';
    failure.hidden = false;
    hooks.announce(side + '文件载入失败', true);
  }

  function captureRange(): void {
    selection = { from: field.selectionStart, to: field.selectionEnd };
  }
  field.addEventListener('beforeinput', captureRange);
  field.addEventListener('paste', event => {
    const raw = event.clipboardData?.getData('text/plain');
    if (!raw || raw.length > MAX_COMPARE_CHARS) return;
    pasted = raw;
    captureRange();
    window.setTimeout(() => { if (pasted === raw) pasted = undefined; }, 0);
  });
  field.addEventListener('input', () => {
    version++;
    pending = false;
    const next = field.value;
    source = { text: editedText(source.text, normalized, next, selection, pasted) };
    normalized = next;
    selection = undefined;
    pasted = undefined;
    infoText();
    hooks.changed();
  });
  field.addEventListener('copy', event => {
    if (!event.clipboardData || field.selectionEnd <= field.selectionStart) return;
    const { text } = get();
    if (!text.includes('\r')) return;
    const coords = sourceCoordinates(text);
    event.clipboardData.setData('text/plain', text.slice(coords.toSource(field.selectionStart), coords.toSource(field.selectionEnd)));
    event.preventDefault();
  });
  open.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) void load(file);
  });
  box.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  box.addEventListener('drop', event => {
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    event.preventDefault();
    event.stopPropagation();
    void load(file);
  });

  function jump({ start, end, line }: { start: number; end: number; line: number }): void {
    const coords = sourceCoordinates(get().text);
    const from = coords.toEditor(start);
    // Chromium 仅在获得焦点时滚到折叠光标。先定位起点，再扩选，否则长行会停在上一次编辑处。
    if (document.activeElement === field && field.scrollWidth > field.clientWidth) field.blur();
    field.setSelectionRange(from, from);
    field.focus();
    field.setSelectionRange(from, coords.toEditor(end));
    const height = Number.parseFloat(getComputedStyle(field).lineHeight);
    if (Number.isFinite(height)) field.scrollTop = height * (line - 1);
  }

  function error(line = 1, col = 0, width?: number): void {
    field.setAttribute('aria-invalid', 'true');
    const text = field.value;
    let start = 0;
    for (let n = 1; n < line; n++) {
      const next = text.indexOf('\n', start);
      if (next === -1) break;
      start = next + 1;
    }
    const at = Math.min(start + col, text.length);
    const coords = sourceCoordinates(get().text);
    const size = width ?? ((text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1);
    jump({ start: coords.toSource(at), end: coords.toSource(at + size), line });
  }

  set({ text: initial.length <= MAX_COMPARE_CHARS ? initial : '' });
  return { box, field, busy: () => pending, get, set, jump, error };
}

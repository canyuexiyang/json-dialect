import type { BatchRow } from '../core/batch.js';
import type { SuccessfulRow } from '../core/batchReview.js';
import { runBatchJob } from './batchJob.js';
import { askDiscard, createDialog, focusTextRange, makeButton, setPreviewText } from './dialogs.js';

export function lineRange(row: BatchRow): string {
  return row.endLine && row.endLine !== row.line ? row.line + '–' + row.endLine : String(row.line);
}

/** 修订只生成一条标准 JSON。先校验、预览，再应用到本批；不向原编辑器写入任何内容。 */
export function showBatchRepair(
  input: string,
  row: BatchRow,
  trigger: HTMLElement,
  apply: (candidate: SuccessfulRow) => string | undefined,
): void {
  const original = row.status === 'error' ? row.error : row.status === 'success' ? row.repairedFrom : undefined;
  if (!original) return;
  const title = '修订' + (row.fileNo ? '文件 #' + row.fileNo + ' ' : '') + '第 ' + lineRange(row) + ' 行';
  const dialog = createDialog('tool-dialog batch-repair', title, trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2></h2></header>' +
    '<p class="batch-repair__reason"></p>' +
    '<div class="batch-repair__content">' +
      '<label>修订为一条标准 JSON<textarea class="tool-field" data-repair-input spellcheck="false" autocomplete="off"></textarea></label>' +
      '<label>导出预览<textarea class="tool-field" data-repair-preview spellcheck="false" readonly placeholder="校验成功后显示"></textarea></label>' +
    '</div>' +
    '<p role="status"></p><p class="batch-repair__hint">可分行排版。仅更改本次批量结果，原文不变。重新处理或关闭批次会清除修订。</p>' +
    '<footer class="tool-dialog__foot"></footer>';
  el.querySelector('h2')!.textContent = title;
  el.querySelector('.batch-repair__reason')!.textContent = '原始问题 · ' + original.message;
  const close = makeButton('取消');
  const reset = makeButton('原文', 'btn btn--ghost batch-repair__reset');
  reset.title = '恢复原始内容，重新修订';
  const validate = makeButton('校验预览', 'btn batch-repair__check');
  validate.title = '校验预览（Ctrl/Cmd + Enter）';
  const confirm = makeButton('应用到本批', 'btn btn--primary batch-repair__apply');
  confirm.disabled = true;
  el.querySelector('header')!.append(close);
  el.querySelector('footer')!.append(reset, validate, confirm);
  const edit = el.querySelector<HTMLTextAreaElement>('[data-repair-input]')!;
  const preview = el.querySelector<HTMLTextAreaElement>('[data-repair-preview]')!;
  const status = el.querySelector<HTMLElement>('[role=status]')!;
  const source = input.slice(row.start, row.end);
  edit.value = row.status === 'success' ? row.json : source;
  const initial = edit.value;
  let active: (() => void) | undefined;
  let candidate: SuccessfulRow | undefined;
  let revision = 0;

  function invalidate(): void {
    revision++;
    active?.();
    active = undefined;
    candidate = undefined;
    confirm.disabled = true;
    edit.removeAttribute('aria-invalid');
    el.removeAttribute('aria-busy');
    preview.value = '';
    status.textContent = '';
    status.classList.remove('is-error');
    validate.textContent = '校验预览';
    validate.disabled = !edit.value.trim();
  }
  function problem(message: string): void {
    invalidate();
    status.textContent = message;
    status.classList.add('is-error');
  }
  function check(): void {
    if (active) { invalidate(); status.textContent = '已停止校验'; return; }
    invalidate();
    const value = edit.value;
    if (!value.trim()) { problem('请输入一条标准 JSON'); return; }
    validate.textContent = '停止校验';
    status.textContent = '正在校验…';
    el.setAttribute('aria-busy', 'true');
    const token = revision;
    active = runBatchJob({ input: value, mode: 'ndjson', single: true }, () => {}, result => {
      if (!el.open || token !== revision) return;
      invalidate();
      if (value !== edit.value) return;
      const checked = result.rows[0];
      if (checked?.status === 'error') {
        problem(checked.error.message);
        edit.setAttribute('aria-invalid', 'true');
        let start = 0;
        for (let line = 1; line < checked.error.line; line++) {
          const index = value.indexOf('\n', start);
          if (index < 0) break;
          start = index + 1;
        }
        const at = Math.min(value.length, start + checked.error.col);
        focusTextRange(edit, at, at + (checked.error.width ?? (value.codePointAt(at)! > 0xffff ? 2 : 1)));
        return;
      }
      if (result.error || result.rows.length !== 1 || checked?.status !== 'success') {
        problem(result.error ?? '请输入一条完整的标准 JSON');
        return;
      }
      candidate = checked;
      const max = 12000;
      const clipped = checked.json.length > max;
      let end = max;
      if (clipped && checked.json.charCodeAt(end - 1) >= 0xd800 && checked.json.charCodeAt(end - 1) <= 0xdbff) end--;
      setPreviewText(preview, clipped ? checked.json.slice(0, end) : checked.json);
      const notes = ['校验通过'];
      if (checked.duplicates) notes.push('保留 ' + checked.duplicates + ' 个重复键');
      if (clipped) notes.push('只预览开头，应用时保留完整记录');
      status.textContent = notes.join(' · ');
      confirm.disabled = false;
      confirm.focus();
    }, message => { if (el.open && revision === token) problem(message); });
  }
  dialog.dismiss = () => {
    if (edit.value === initial) { dialog.close(); return; }
    askDiscard('这条修订还未应用。退出后将丢失刚才的修改。', '放弃修订', dialog.close);
  };
  close.addEventListener('click', dialog.dismiss);
  edit.addEventListener('input', invalidate);
  edit.addEventListener('keydown', event => {
    if (!event.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (!active) check();
    }
  });
  reset.addEventListener('click', () => { edit.value = source; invalidate(); edit.focus(); });
  validate.addEventListener('click', check);
  confirm.addEventListener('click', () => {
    if (!candidate || active) return;
    const error = apply(candidate);
    if (error) { problem(error); return; }
    dialog.close();
  });
  el.addEventListener('close', invalidate, { once: true });
  dialog.show(edit);
}

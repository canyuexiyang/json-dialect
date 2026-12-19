import './toolDialog.css';

/** 组合框的 option 通过方向键浏览，Tab 只在实际可聚焦的控件间移动。 */
export function containDialogFocus(el: HTMLElement): void {
  el.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || e.defaultPrevented || e.isComposing) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>(
      'button, input, textarea, select, [tabindex]',
    )).filter(item => item.tabIndex >= 0 && !item.matches(':disabled') && !item.closest('[hidden]'));
    const first = items[0];
    const last = items.at(-1);
    if (document.activeElement === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  });
}

export interface ToolDialog {
  el: HTMLDialogElement;
  close(): void;
  /** 用户请求离开，允许有未导出编辑的工具先询问。成功提交时直接调用 close。 */
  dismiss(): void;
  show(focus: HTMLElement): void;
}

export function createDialog(className: string, label: string, trigger?: HTMLElement): ToolDialog {
  const el = document.createElement('dialog');
  el.className = className;
  el.setAttribute('aria-label', label);
  const opener = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const finish = () => {
    if (!el.isConnected) return;
    el.remove();
    if (opener?.isConnected) opener.focus();
  };
  const close = () => {
    if (el.open) el.close();
    finish();
  };
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.dismiss();
  });
  el.addEventListener('cancel', (event) => {
    event.preventDefault();
    dialog.dismiss();
  });
  el.addEventListener('close', finish);
  const dialog: ToolDialog = {
    el,
    close,
    dismiss: close,
    show(focus) {
      document.body.append(el);
      el.showModal();
      focus.focus();
    },
  };
  return dialog;
}

export function makeButton(label: string, className = 'btn btn--ghost'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

/** 只读预览赋值后默认光标在末尾。隐藏时仅设置 scrollTop 无法阻止聚焦后跳到最后一行。 */
export function setPreviewText(field: HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.setSelectionRange(0, 0);
  field.scrollTop = field.scrollLeft = 0;
}

/** Chromium 聚焦时才会滚到折叠光标。先定位起点再扩选，同时兼容换行与横向滚动。 */
export function focusTextRange(field: HTMLTextAreaElement, from: number, to: number): void {
  if (document.activeElement === field &&
      (field.scrollWidth > field.clientWidth || field.scrollHeight > field.clientHeight)) field.blur();
  field.setSelectionRange(from, from);
  field.focus();
  field.setSelectionRange(from, to);
}

/** 取消或 Esc 留在原处。说明文本不包含用户数据。 */
export function askDiscard(message: string, action: string, leave: () => void): void {
  const dialog = createDialog('tool-dialog discard-dialog', '放弃修改？');
  const title = document.createElement('h2');
  title.textContent = '放弃修改？';
  const reason = document.createElement('p');
  reason.textContent = message;
  const footer = document.createElement('footer');
  footer.className = 'tool-dialog__foot';
  const keep = makeButton('继续编辑', 'btn discard-dialog__keep');
  const discard = makeButton(action, 'btn btn--ghost discard-dialog__discard');
  keep.addEventListener('click', dialog.close);
  discard.addEventListener('click', () => { dialog.close(); leave(); });
  footer.append(keep, discard);
  dialog.el.append(title, reason, footer);
  dialog.show(keep);
}

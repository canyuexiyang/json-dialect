/** 浮层只消费自身的关闭和焦点切换，Esc 不再传给侧栏。 */
export function bindDialogKeys(el: HTMLElement, dismiss: () => void): void {
  el.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(el.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]',
    )).filter(item => !item.closest('[hidden]'));
    const first = items[0];
    const last = items.at(-1);
    if (document.activeElement === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  });
}

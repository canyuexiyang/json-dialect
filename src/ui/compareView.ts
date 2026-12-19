export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = '', text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, className = 'btn btn--ghost btn--xs', accessibleLabel?: string): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  if (accessibleLabel) node.setAttribute('aria-label', accessibleLabel);
  return node;
}

export function createNavigation() {
  const previous = button('↑ 上一差异', undefined, '上一处差异');
  const next = button('↓ 下一差异', undefined, '下一处差异');
  const count = element('span', 'cmp__diffcount');
  count.setAttribute('role', 'status');
  return { previous, next, count };
}

export function navigate(current: number, direction: -1 | 1, length: number): number {
  return current < 0 ? (direction === 1 ? 0 : length - 1) : (current + direction + length) % length;
}

export function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/\r\n|\n|\r/);
}

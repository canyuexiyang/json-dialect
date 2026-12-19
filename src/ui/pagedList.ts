/** 键盘焦点固定在列表上，方向键遍历全部分组，单页只创建有限的选项。 */
export function createPagedList<T>(
  list: HTMLElement,
  prefix: string,
  size: number,
  draw: (row: HTMLElement, item: T) => void,
  activate: (item?: T) => void,
  jump: () => void,
) {
  let items: readonly T[] = [];
  let index = -1;
  let page = -1;

  function render(next: number): void {
    page = next;
    list.replaceChildren();
    const from = page * size;
    items.slice(from, from + size).forEach((item, offset) => {
      const option = document.createElement('div');
      const i = from + offset;
      option.id = prefix + i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-posinset', String(i + 1));
      option.setAttribute('aria-setsize', String(items.length));
      draw(option, item);
      option.addEventListener('click', () => { list.focus({ preventScroll: true }); select(i); });
      list.append(option);
    });
  }

  function select(i: number): void {
    if (!items.length) {
      list.removeAttribute('aria-activedescendant');
      list.replaceChildren();
      index = page = -1;
      activate();
      return;
    }
    list.children[index - page * size]?.setAttribute('aria-selected', 'false');
    index = Math.min(items.length - 1, Math.max(0, i));
    const next = Math.floor(index / size);
    if (page !== next) render(next);
    const row = list.children[index % size];
    list.setAttribute('aria-activedescendant', row.id);
    row.setAttribute('aria-selected', 'true');
    activate(items[index]);
    row.scrollIntoView?.({ block: 'nearest' });
  }

  list.addEventListener('keydown', event => {
    if (event.isComposing || !items.length) return;
    const targets: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1,
      PageUp: index - size, PageDown: index + size,
    };
    if (event.key === 'Enter') { event.preventDefault(); jump(); }
    else if (Object.hasOwn(targets, event.key)) { event.preventDefault(); select(targets[event.key]); }
  });

  return {
    update(matches: readonly T[]) {
      index = page = -1;
      items = matches;
      list.hidden = !items.length;
      select(0);
    },
    page(delta: number) { select((page + delta) * size); },
    get position() { return { number: page + 1, pages: Math.ceil(items.length / size) }; },
  };
}

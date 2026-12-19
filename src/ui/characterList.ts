import type { CharacterGroup } from '../core/characters.js';
import { characterName, codeLabel, unicodeEscape } from '../core/unicode.js';

const PAGE = 32;

export function matchesCharacters(group: CharacterGroup, query: string, scope: string): boolean {
  if (scope === 'raw' && group.escaped || scope === 'escaped' && !group.escaped) return false;
  if (scope && scope !== 'raw' && scope !== 'escaped' && group.category !== scope) return false;
  if (!query) return true;
  const text = codeLabel(group.cp) + ' ' + characterName(group.cp) + ' ' + unicodeEscape(group.cp);
  return text.toLowerCase().includes(query.toLowerCase());
}

/** 键盘焦点固定在列表上，方向键遍历全部分组，单页只创建有限的选项。 */
export function createCharacterList(
  list: HTMLElement,
  activate: (group?: CharacterGroup) => void,
  jump: () => void,
) {
  let groups: CharacterGroup[] = [];
  let index = -1;
  let page = -1;

  function render(next: number): void {
    page = next;
    list.replaceChildren();
    const from = page * PAGE;
    groups.slice(from, from + PAGE).forEach((group, offset) => {
      const option = document.createElement('div');
      const i = from + offset;
      option.id = 'char-option-' + i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-posinset', String(i + 1));
      option.setAttribute('aria-setsize', String(groups.length));
      const code = document.createElement('code');
      code.textContent = codeLabel(group.cp);
      const name = document.createElement('span');
      name.textContent = characterName(group.cp);
      const qty = document.createElement('span');
      qty.textContent = (group.escaped ? '转义 ' : '实际 ') + group.count;
      option.append(code, name, qty);
      option.addEventListener('click', () => { list.focus({ preventScroll: true }); select(i); });
      list.append(option);
    });
  }

  function select(i: number): void {
    if (!groups.length) {
      list.removeAttribute('aria-activedescendant');
      list.replaceChildren();
      index = page = -1;
      activate();
      return;
    }
    list.children[index - page * PAGE]?.setAttribute('aria-selected', 'false');
    index = Math.min(groups.length - 1, Math.max(0, i));
    const next = Math.floor(index / PAGE);
    if (page !== next) render(next);
    const row = list.children[index % PAGE];
    list.setAttribute('aria-activedescendant', row.id);
    row.setAttribute('aria-selected', 'true');
    activate(groups[index]);
    row.scrollIntoView?.({ block: 'nearest' });
  }

  list.addEventListener('keydown', event => {
    if (event.isComposing || !groups.length) return;
    const targets: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: groups.length - 1,
      PageUp: index - PAGE, PageDown: index + PAGE,
    };
    if (event.key === 'Enter') { event.preventDefault(); jump(); }
    else if (Object.hasOwn(targets, event.key)) { event.preventDefault(); select(targets[event.key]); }
  });

  return {
    update(matches: CharacterGroup[]) {
      index = page = -1;
      groups = matches;
      list.hidden = !groups.length;
      select(0);
    },
    page(delta: number) { select((page + delta) * PAGE); },
    get position() { return { number: page + 1, pages: Math.ceil(groups.length / PAGE) }; },
  };
}

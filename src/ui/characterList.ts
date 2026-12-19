import type { CharacterGroup } from '../core/characters.js';
import { characterName, codeLabel, unicodeEscape } from '../core/unicode.js';
import { createPagedList } from './pagedList.js';

export function matchesCharacters(group: CharacterGroup, query: string, scope: string): boolean {
  if (scope === 'raw' && group.escaped || scope === 'escaped' && !group.escaped) return false;
  if (scope && scope !== 'raw' && scope !== 'escaped' && group.category !== scope) return false;
  if (!query) return true;
  const text = codeLabel(group.cp) + ' ' + characterName(group.cp) + ' ' + unicodeEscape(group.cp);
  return text.toLowerCase().includes(query.toLowerCase());
}

export function createCharacterList(
  list: HTMLElement,
  activate: (group?: CharacterGroup) => void,
  jump: () => void,
) {
  return createPagedList<CharacterGroup>(list, 'char-option-', 32, (option, group) => {
    const code = document.createElement('code');
    code.textContent = codeLabel(group.cp);
    const name = document.createElement('span');
    name.textContent = characterName(group.cp);
    const qty = document.createElement('span');
    qty.textContent = (group.escaped ? '转义 ' : '实际 ') + group.count;
    option.append(code, name, qty);
  }, activate, jump);
}

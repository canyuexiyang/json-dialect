import { RESERVED_KEYS, regionOf, type ActionRegistry, type ActionRegion } from './actions.js';
import { bindDialogKeys } from './dialogs.js';

const REGION_LABEL: Record<ActionRegion, string> = {
  global: '全局', input: '输入区', output: '输出区',
};

export interface CommandHelpHandle {
  el: HTMLElement;
  close(): boolean;
}

export function openCommandHelp(actions: ActionRegistry, current: Element | null): CommandHelpHandle {
  const opener = document.activeElement as HTMLElement | null;
  const region = regionOf(current);
  const el = document.createElement('div');
  el.id = 'commandHelp';
  el.className = 'cmdhelp';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '命令与快捷键');
  el.innerHTML = `
    <div class="cmdhelp__card">
      <div class="cmdhelp__head"><strong>命令与快捷键</strong>
        <span class="cmdhelp__region">当前：${REGION_LABEL[region]}</span>
        <button class="btn btn--ghost btn--xs cmdhelp__close" type="button" aria-label="关闭">✕</button>
      </div>
      <input class="cmdhelp__search" type="search" aria-label="搜索命令" placeholder="输入命令名或快捷键">
      <div class="cmdhelp__body"></div>
      <div class="cmdhelp__foot">↑ ↓ 选择 · Enter 执行 · Esc 关闭<br>浏览器可能占用 ${RESERVED_KEYS.join(' · ')}</div>
    </div>`;
  const body = el.querySelector<HTMLElement>('.cmdhelp__body')!;
  const search = el.querySelector<HTMLInputElement>('.cmdhelp__search')!;
  const close = (): boolean => {
    if (!el.isConnected) return false;
    el.remove();
    opener?.focus();
    el.dispatchEvent(new Event('close'));
    return true;
  };

  let active = 0;
  let choices: HTMLButtonElement[] = [];
  function select(index: number): void {
    if (!choices.length) return;
    choices[active]?.classList.remove('is-current');
    active = (index + choices.length) % choices.length;
    choices[active].classList.add('is-current');
    choices[active].scrollIntoView?.({ block: 'nearest' });
    search.setAttribute('aria-activedescendant', choices[active].id);
  }

  function render(): void {
    const query = search.value.trim().toLowerCase();
    body.replaceChildren();
    choices = [];
    search.removeAttribute('aria-activedescendant');
    for (const r of ['global', 'input', 'output'] as const) {
      const defs = actions.all().filter(def => def.id !== 'commands' && def.region === r &&
        (def.label + ' ' + def.keys).toLowerCase().includes(query));
      if (!defs.length) continue;
      const group = document.createElement('div');
      group.className = 'cmdhelp__group';
      const title = document.createElement('div');
      title.className = 'cmdhelp__group-title';
      title.textContent = REGION_LABEL[r];
      group.appendChild(title);
      for (const def of defs) {
        const row = document.createElement('button');
        row.id = 'command-' + def.id;
        row.type = 'button';
        row.className = 'cmdhelp__row';
        row.disabled = def.enabled ? !def.enabled() : false;
        if (!row.disabled) choices.push(row);
        const label = document.createElement('span');
        label.className = 'cmdhelp__label';
        label.textContent = def.label;
        const keys = document.createElement('kbd');
        keys.className = 'kbd cmdhelp__keys';
        keys.textContent = def.keys || '--';
        row.append(label, keys);
        row.addEventListener('click', () => { close(); actions.run(def.id); });
        group.appendChild(row);
      }
      body.appendChild(group);
    }
    if (!body.childElementCount) body.textContent = '无匹配命令';
    select(0);
  }

  search.addEventListener('input', render);
  el.querySelector('.cmdhelp__close')!.addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
  el.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      search.focus();
      select(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter' && e.target === search) {
      e.preventDefault();
      choices[active]?.click();
    }
  });
  bindDialogKeys(el, close);
  document.body.appendChild(el);
  render();
  search.focus();
  return { el, close };
}

import { RESERVED_KEYS, regionOf, type ActionRegistry, type ActionRegion } from './actions.js';
import { containDialogFocus, createDialog, type ToolDialog } from './dialogs.js';

const REGION_LABEL: Record<ActionRegion, string> = {
  global: '全局', input: '输入区', output: '输出区',
};

export function openCommandHelp(actions: ActionRegistry, current: Element | null): ToolDialog {
  const region = regionOf(current);
  const dialog = createDialog('cmdhelp', '命令与快捷键');
  const { el, close } = dialog;
  el.id = 'commandHelp';
  el.setAttribute('role', 'dialog');
  el.innerHTML = `
    <div class="cmdhelp__card">
      <div class="cmdhelp__head"><strong>命令与快捷键</strong>
        <span class="cmdhelp__region">当前：${REGION_LABEL[region]}</span>
        <button class="btn btn--ghost btn--xs cmdhelp__close" type="button" aria-label="关闭">✕</button>
      </div>
      <input class="cmdhelp__search" type="text" role="combobox" aria-label="搜索命令"
        aria-controls="commandList" aria-autocomplete="list" aria-expanded="true"
        autocomplete="off" placeholder="输入命令名或快捷键">
      <div class="cmdhelp__body" role="listbox" id="commandList" aria-label="命令"></div>
      <div class="cmdhelp__empty" role="status" hidden>无匹配命令</div>
      <div class="cmdhelp__foot">↑ ↓ 选择 · Enter 执行 · Esc 关闭<br>浏览器可能占用 ${RESERVED_KEYS.join(' · ')}</div>
    </div>`;
  const body = el.querySelector<HTMLElement>('.cmdhelp__body')!;
  const search = el.querySelector<HTMLInputElement>('.cmdhelp__search')!;
  const empty = el.querySelector<HTMLElement>('.cmdhelp__empty')!;

  let active = 0;
  let choices: HTMLButtonElement[] = [];
  function select(index: number): void {
    if (!choices.length) return;
    choices[active]?.classList.remove('is-current');
    choices[active]?.setAttribute('aria-selected', 'false');
    active = (index + choices.length) % choices.length;
    choices[active].classList.add('is-current');
    choices[active].setAttribute('aria-selected', 'true');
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
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', REGION_LABEL[r]);
      const title = document.createElement('div');
      title.className = 'cmdhelp__group-title';
      title.setAttribute('aria-hidden', 'true');
      title.textContent = REGION_LABEL[r];
      group.appendChild(title);
      for (const def of defs) {
        const row = document.createElement('button');
        row.id = 'command-' + def.id;
        row.type = 'button';
        row.className = 'cmdhelp__row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.tabIndex = -1;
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
    body.hidden = !body.childElementCount;
    empty.hidden = !body.hidden;
    search.setAttribute('aria-expanded', String(!body.hidden));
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
  containDialogFocus(el);
  dialog.show(search);
  render();
  return dialog;
}

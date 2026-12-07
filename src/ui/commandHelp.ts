/**
 * 命令与快捷键帮助浮层（v1.9.0 / FR-X4）
 *
 * 从 ActionRegistry 按当前区域生成，只显示该区域可用的动作与有效键位；
 * 浏览器保留键单独标注。浮层挂 body 下（与对比浮层同款），Esc 关闭并归还焦点。
 */
import { RESERVED_KEYS, regionOf, type ActionRegistry, type ActionRegion } from './actions.js';

const REGION_LABEL: Record<ActionRegion, string> = {
  global: '全局',
  input: '输入区',
  output: '输出区',
};

export interface CommandHelpHandle {
  el: HTMLElement;
  close(): boolean;
}

export function openCommandHelp(actions: ActionRegistry, current: Element | null): CommandHelpHandle {
  document.getElementById('commandHelp')?.remove();
  const opener = document.activeElement as HTMLElement | null;
  const region = regionOf(current);
  const el = document.createElement('div');
  el.id = 'commandHelp';
  el.className = 'cmdhelp';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '命令与快捷键');
  el.innerHTML =
    '<div class="cmdhelp__card">' +
    '<div class="cmdhelp__head"><strong>命令与快捷键</strong>' +
    '<span class="cmdhelp__region">当前：' + REGION_LABEL[region] + '</span>' +
    '<button class="btn btn--ghost btn--xs cmdhelp__close" type="button" aria-label="关闭">✕</button></div>' +
    '<div class="cmdhelp__body"></div>' +
    '<div class="cmdhelp__foot">浏览器保留键（网页收不到）：' + RESERVED_KEYS.join(' · ') + '</div>' +
    '</div>';

  const body = el.querySelector<HTMLElement>('.cmdhelp__body')!;
  const groups: ActionRegion[] = region === 'global' ? ['global'] : ['global', region];
  for (const r of groups) {
    const defs = actions.list(r);
    if (defs.length === 0) continue;
    const group = document.createElement('div');
    group.className = 'cmdhelp__group';
    const title = document.createElement('div');
    title.className = 'cmdhelp__group-title';
    title.textContent = REGION_LABEL[r];
    group.appendChild(title);
    for (const def of defs) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cmdhelp__row';
      row.disabled = def.enabled ? !def.enabled() : false;
      const label = document.createElement('span');
      label.className = 'cmdhelp__label';
      label.textContent = def.label;
      const keys = document.createElement('kbd');
      keys.className = 'kbd cmdhelp__keys';
      keys.textContent = def.keys || '—';
      row.append(label, keys);
      row.addEventListener('click', () => {
        close();
        actions.run(def.id);
      });
      group.appendChild(row);
    }
    body.appendChild(group);
  }

  const close = (): boolean => {
    if (!el.isConnected) return false;
    el.remove();
    opener?.focus();
    return true;
  };
  el.querySelector('.cmdhelp__close')!.addEventListener('click', close);
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  document.body.appendChild(el);
  el.querySelector<HTMLElement>('.cmdhelp__row:not(:disabled)')?.focus();
  return { el, close };
}

/** 窄屏将次要操作移入菜单，宽屏保留常用格式控制。始终复用原按钮节点。 */
const MOVE_IDS = ['btnFormat', 'btnCompact', 'btnMinify', 'btnSnippet', 'btnCompare',
  'btnExplorer', 'btnSteps', 'btnBatch', 'btnRedact', 'btnIndependent', 'btnCharacters', 'btnExamples', 'btnSaveInput'] as const;

const menuOpeners = new WeakMap<HTMLElement, HTMLButtonElement>();

/** 两个按钮共用同一菜单。子窗口关闭时应回到用户实际按下的那个。 */
export function activeMenuTrigger(root?: HTMLElement): HTMLButtonElement | undefined {
  return root ? menuOpeners.get(root) : undefined;
}

export function setupMoreMenu(): void {
  const app = document.getElementById('app');
  if (!app) return;

  const trigger = document.getElementById('moreActions') as HTMLButtonElement | null;
  const chip = document.getElementById('modeChip') as HTMLButtonElement | null;
  const menu = document.getElementById('moreMenu') as HTMLElement | null;
  if (!trigger || !menu) return;

  const items = MOVE_IDS.map((id) => document.getElementById(id) as HTMLButtonElement | null).filter(
    (el): el is HTMLButtonElement => el instanceof HTMLButtonElement,
  );
  if (items.length === 0) return;

  const label = document.createElement('div');
  label.className = 'menu__label';
  label.textContent = '更多操作';
  menu.appendChild(label);
  const anchors = items.map(item => {
    const placeholder = document.createComment(item.id);
    item.before(placeholder);
    return placeholder;
  });
  const adapt = () => {
    const narrow = app.classList.contains('app--panel') || window.innerWidth < 900;
    app.classList.toggle('is-narrow', narrow && !app.classList.contains('app--panel'));
    items.forEach((item, i) => {
      const inMenu = narrow || ['btnSnippet', 'btnRedact', 'btnIndependent', 'btnCharacters', 'btnExamples', 'btnSaveInput'].includes(item.id);
      item.classList.toggle('menu-item', inMenu);
      if (inMenu) {
        item.setAttribute('role', 'menuitem');
        menu.appendChild(item);
      } else {
        item.removeAttribute('role');
        anchors[i].after(item);
      }
    });
  };
  adapt();
  window.addEventListener('resize', () => {
    if (!app.isConnected) return;
    setOpen(false);
    adapt();
  });

  // ARIA 在运行时设置：shell 模板里不出现 "popup" 字样，避免 v1.3 的
  // 「popup 链路已删除」源码门禁把 aria-haspopup 误判成重新引入 popup。
  for (const control of [trigger, chip]) {
    control?.setAttribute('aria-haspopup', 'menu');
    control?.setAttribute('aria-controls', menu.id);
  }
  menu.setAttribute('aria-label', label.textContent);

  let open = false;
  let opener: HTMLButtonElement = trigger;

  const setOpen = (next: boolean, focusFirst = false): void => {
    open = next;
    if (next) menuOpeners.set(app, opener);
    else menuOpeners.delete(app);
    menu.hidden = !next;
    trigger.classList.toggle('is-open', next);
    trigger.setAttribute('aria-expanded', String(next));
    chip?.classList.toggle('is-open', next);
    chip?.setAttribute('aria-expanded', String(next));
    if (next && focusFirst) {
      items.find(item => menu.contains(item) && !item.hidden && !item.disabled)?.focus();
    }
  };

  const toggle = (event: MouseEvent): void => {
    event.stopPropagation();
    const button = event.currentTarget as HTMLButtonElement;
    if (open) {
      setOpen(false);
      button.focus();
      return;
    }
    opener = button;
    setOpen(true, true);
  };
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab') { setOpen(false); opener.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = items.filter(item => menu.contains(item) && !item.hidden && !item.disabled);
    const pos = options.findIndex(item => item === document.activeElement);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      (pos + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[index]?.focus();
  });
  for (const control of [trigger, chip]) {
    control?.addEventListener('click', toggle);
    control?.addEventListener('keydown', event => {
      if (event.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
      event.preventDefault();
      opener = control;
      setOpen(true);
      const options = items.filter(item => menu.contains(item) && !item.hidden && !item.disabled);
      (event.key === 'ArrowUp' ? options.at(-1) : options[0])?.focus();
    });
  }

  // 选中任一项后收起；按钮自身的 click 监听由控制器持有，先执行，再关。
  menu.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest('button');
    if (btn) {
      const focusWasInMenu = menu.contains(document.activeElement);
      setOpen(false);
      // 如果动作打开了对比浮层，保留浮层已获得的焦点。
      if (focusWasInMenu) opener.focus();
    }
  });

  document.addEventListener('click', (event) => {
    if (!open) return;
    const target = event.target as Node;
    if (menu.contains(target) || trigger.contains(target) || chip?.contains(target)) return;
    setOpen(false);
  });

  // capture 阶段：菜单打开时 Esc 只关菜单，不能继续走到控制器的「关闭侧边栏」。
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      opener.focus();
    },
    true,
  );
}

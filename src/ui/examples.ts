import type { TabId } from './controller.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { containDialogFocus, createDialog, makeButton } from './dialogs.js';
import { DOCUMENT_EXAMPLES, ESCAPE_EXAMPLES, TOOL_EXAMPLES, type Example, type ExampleAction } from './sampleData.js';
import './examples.css';

function actionLabel(action?: ExampleAction): string {
  switch (action?.kind) {
    case 'structure':
      switch (action.tool) {
        case 'table': return '打开表格';
        case 'inspect': return '查看内层';
        case 'extract': return '预览提取';
        default: return '执行查询';
      }
    case 'compare': return '打开对比';
    case 'batch': return '批量处理';
    case 'redact': return '预览脱敏';
    case 'typeBatch': return '调整类型';
    case 'review': return '检查重复键';
    case 'steps': return '多步转义';
    default: return '载入示例';
  }
}

function standalone(action?: ExampleAction): boolean {
  return action?.kind === 'batch' || action?.kind === 'compare' || action?.kind === 'steps';
}

export function openExamples(
  tab: TabId,
  canLoad: () => boolean,
  apply: (example: Example, guided: boolean) => void,
  trigger?: HTMLElement,
): void {
  const choices = [...(tab === 'escape' ? ESCAPE_EXAMPLES : DOCUMENT_EXAMPLES), ...TOOL_EXAMPLES];
  const dialog = createDialog('tool-dialog examples', '示例库', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>示例库</h2><span aria-live="polite"></span></header>' +
    '<div class="examples__body">' +
      '<section class="examples__choices"><input class="tool-field" role="combobox" aria-label="搜索示例" ' +
        'autocomplete="off" spellcheck="false" aria-expanded="true" aria-autocomplete="list" ' +
        'aria-controls="exampleList" placeholder="搜索示例、工具或字段名">' +
        '<div id="exampleList" role="listbox" aria-label="场景"></div></section>' +
      '<section class="examples__preview" tabindex="0" aria-label="示例预览">' +
        '<h3></h3><p class="examples__hint"></p><div class="examples__samples"></div>' +
      '</section></div>' +
    '<p class="examples__notice" role="status"></p>' +
    '<footer class="tool-dialog__foot"></footer>';
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  el.querySelector('header')!.append(close);
  const count = el.querySelector('header span')!;
  const search = el.querySelector('input')!;
  const list = el.querySelector<HTMLElement>('#exampleList')!;
  const preview = el.querySelector<HTMLElement>('.examples__preview')!;
  const hint = el.querySelector('.examples__hint')!;
  const samples = el.querySelector('.examples__samples')!;
  const notice = el.querySelector('.examples__notice')!;
  const footer = el.querySelector('footer')!;
  const copy = makeButton('复制原文', 'btn btn--ghost examples__copy');
  const copyRight = makeButton('复制右侧', 'btn btn--ghost examples__right');
  const load = makeButton('仅载入', 'btn examples__load');
  const start = makeButton('', 'btn btn--primary examples__start');
  footer.append(copy, copyRight, load, start);

  let matches: Example[] = [];
  let selected = 0;
  let revision = 0;

  function showSample(text: string, label?: string): void {
    if (label) {
      const name = document.createElement('span');
      name.textContent = label;
      samples.append(name);
    }
    const pre = document.createElement('pre');
    pre.textContent = text;
    samples.append(pre);
  }

  function select(index: number): void {
    revision++;
    notice.textContent = '';
    samples.replaceChildren();
    preview.scrollTop = 0;
    const empty = !matches.length;
    list.hidden = footer.hidden = empty;
    search.setAttribute('aria-expanded', String(!empty));
    const title = preview.querySelector('h3')!;
    if (empty) {
      title.textContent = '没有匹配的示例';
      hint.textContent = '试着减少关键词，或清空搜索框查看全部示例。';
      search.removeAttribute('aria-activedescendant');
      return;
    }
    list.children[selected]?.setAttribute('aria-selected', 'false');
    selected = (index + matches.length) % matches.length;
    const row = list.children[selected];
    row.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', row.id);
    const { title: name, hint: help, input, action } = matches[selected];
    title.textContent = name;
    hint.textContent = help;
    const pair = action?.kind === 'compare';
    showSample(input, pair ? '左侧' : undefined);
    if (pair) showSample(action.right, '右侧');
    copy.textContent = pair ? '复制左侧' : '复制原文';
    copyRight.hidden = !pair;
    const separate = standalone(action);
    load.hidden = !action || separate;
    load.disabled = start.disabled = !separate && !canLoad();
    start.textContent = actionLabel(action);
    notice.textContent = separate ? '在独立窗口试用，当前输入保持不变。'
      : start.disabled ? '已保留当前输入。清空后可载入示例。'
      : action ? '先载入当前空白输入区，再打开工具。' : '示例将载入当前空白输入区。';
    // 提示和底部按钮会改变列表高度，等布局确定后再保证当前项可见。
    row.scrollIntoView?.({ block: 'nearest' });
  }

  function render(): void {
    const tokens = search.value.trim().toLowerCase().split(/\s+/);
    matches = choices.filter(item => {
      const text = [item.title, item.group, item.input, item.hint, actionLabel(item.action)].join(' ').toLowerCase();
      return tokens.every(token => text.includes(token));
    });
    count.textContent = matches.length + ' / ' + choices.length;
    list.replaceChildren();
    matches.forEach((item, index) => {
      const row = makeButton(item.title, 'examples__option');
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.id = 'example-' + item.id;
      const group = document.createElement('span');
      group.textContent = item.group;
      row.append(group);
      row.addEventListener('click', () => { search.focus({ preventScroll: true }); select(index); });
      list.append(row);
    });
    select(0);
  }

  async function copyExample(right: boolean): Promise<void> {
    const item = matches[selected];
    if (!item) return;
    const value = right && item.action?.kind === 'compare' ? item.action.right : item.input;
    const current = ++revision;
    const result = await copyText(value);
    if (!el.open || revision !== current) return;
    if (result.method === 'manual') openStructureCopy(value, '复制示例', right ? copyRight : copy);
    else notice.textContent = result.message;
  }
  function submit(guided: boolean): void {
    const item = matches[selected];
    if (!item) return;
    if (!standalone(item.action) && !canLoad()) { select(selected); return; }
    dialog.close();
    apply(item, guided);
  }

  search.addEventListener('input', render);
  search.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      select(selected + (event.key === 'ArrowUp' ? -1 : 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (matches.length) start.click();
    }
  });
  copy.addEventListener('click', () => void copyExample(false));
  copyRight.addEventListener('click', () => void copyExample(true));
  load.addEventListener('click', () => submit(false));
  start.addEventListener('click', () => submit(true));
  containDialogFocus(el);
  dialog.show(search);
  render();
}

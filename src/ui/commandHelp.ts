import { RESERVED_KEYS, regionOf, type ActionDef, type ActionRegistry, type ActionRegion } from './actions.js';
import { containDialogFocus, createDialog, type ToolDialog } from './dialogs.js';

const REGION_LABEL: Record<ActionRegion, string> = {
  global: '全局', input: '输入区', output: '输出区',
};

/** 用工具的用途、标准名或键盘拼法也能找到对应入口。只检索内置命令，绝不查询用户数据。 */
const ALIASES: Record<string, string> = {
  copy: 'copy result output', download: 'download output 保存 导出', selectAll: 'select all output',
  clear: 'clear 清除', openFile: 'open file 导入 读取', saveInput: 'save input 保存 导出',
  snippet: 'snippet 暂存', examples: 'example demo sample 演示 教程 入门',
  characters: 'unicode utf8 utf-8 utf16 utf-16 bom crlf tab bidi 不可见 控制符 方向 零宽 特殊 空白 字节 码点 转义副本',
  review: 'review repair duplicate 重名 修复 键名',
  explore: 'query tree path pointer jsonpath jsonpointer table extract 树 表格 筛选 提取 导出列 内层 字符串 指针',
  redact: 'redact mask privacy secret token 敏感字段 遮盖 隐私 掩码',
  batch: 'batch logs jsonl jsonlines files 多文件 本地文件 多行 逐行 前缀 修订',
  steps: 'steps pipeline base64 url 连续 解码 编码',
  independent: 'diff compare 两份 差异 比较 配对', compare: 'diff compare input output 差异 比较',
  minify: 'minify 紧凑', compact: 'compact pretty 缩进', typeBatch: 'type 字符串 数字 批量覆盖 前导零',
  run: 'run 运行 重新转换', format: 'strict 修复',
  findIn: 'find search replace regex 正则 搜索 input', findOut: 'find search regex 正则 搜索 output',
  focusIn: 'focus input', focusOut: 'focus output', copyPath: 'copy path', copyValue: 'copy value',
  error: 'error 跳转 定位', reuse: 'reuse', selection: 'copy selection',
  'tab-format': 'format', 'tab-escape': 'escape url base64', 'tab-convert': 'convert',
  layout: 'layout split 分栏 并排', enlarge: 'expand 放大 展开 独立页',
};

function normalize(text: string): string {
  return text.slice(0, 160).normalize('NFKC').toLowerCase().replace(/⌘/g, 'cmd+').replace(/⌥/g, 'alt+')
    .replace(/\b(option|control|command)\b/g, key => key === 'option' ? 'alt' : key === 'control' ? 'ctrl' : 'cmd')
    .replace(/\s*\+\s*/g, '+').replace(/\++/g, '+').replace(/\b(alt|ctrl|cmd)\s+([a-z0-9]|enter)\b/g, '$1+$2').trim();
}

function matches(def: ActionDef, words: string[]): boolean {
  const keys = def.keys.toLowerCase();
  const text = [def.label.toLowerCase(), REGION_LABEL[def.region], ALIASES[def.id] ?? '', keys,
    keys.replace('ctrl/cmd', 'ctrl'), keys.replace('ctrl/cmd', 'cmd')].join(' ');
  return words.every(word => text.includes(word));
}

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
        autocomplete="off" placeholder="输入命令、用途或快捷键" spellcheck="false" maxlength="160">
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
    const words = normalize(search.value).split(/\s+/);
    body.replaceChildren();
    choices = [];
    search.removeAttribute('aria-activedescendant');
    const regions = new Set<ActionRegion>([region, 'global', 'input', 'output']);
    for (const r of regions) {
      const defs = actions.all().filter(def => def.id !== 'commands' && def.region === r && matches(def, words));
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
        row.append(label);
        if (def.keys) {
          const keys = document.createElement('kbd');
          keys.className = 'kbd cmdhelp__keys';
          keys.textContent = def.keys;
          row.append(keys);
        }
        row.addEventListener('click', () => { close(); actions.run(def.id); });
        group.appendChild(row);
      }
      body.appendChild(group);
    }
    body.hidden = !body.childElementCount;
    empty.textContent = body.hidden ? '无匹配命令' : '当前工作区没有可用的匹配命令';
    empty.hidden = !!choices.length;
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

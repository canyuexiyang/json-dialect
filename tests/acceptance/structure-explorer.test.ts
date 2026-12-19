// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

let app: AppController;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

async function mount(surface: 'tab' | 'panel' = 'tab') {
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell(surface), { surface });
  await app.init('');
}

function editor(pane: 'In' | 'Out' = 'In'): EditorView {
  return EditorView.findFromDOM(document.getElementById('editor' + pane)!)!;
}

function dialogue(): HTMLDialogElement {
  return document.querySelector<HTMLDialogElement>('dialog.structure-explorer[open]')!;
}

function button(label: string): HTMLButtonElement {
  const node = Array.from(dialogue().querySelectorAll('button')).find((item) => item.textContent === label);
  if (!node) throw new Error('缺少结构浏览按钮 ' + label);
  return node;
}

function open(): void {
  const trigger = document.getElementById('btnExplorer')!;
  trigger.focus();
  trigger.click();
}

function search(expression: string): void {
  const input = dialogue().querySelector<HTMLInputElement>('input[type=search]')!;
  input.value = expression;
  input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function viewport(): HTMLElement {
  return dialogue().querySelector<HTMLElement>('.structure-explorer__viewport')!;
}

function selectedText(pane: 'In' | 'Out' = 'In'): string {
  const view = editor(pane);
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
}

beforeEach(() => {
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
  dialogue()?.close();
  app?.setInput('');
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('结构浏览与查询界面', () => {
  it('空文档入口给出反馈；侧栏关闭浮层只消费一次 Escape 并恢复菜单焦点', async () => {
    await mount('panel');
    const more = document.getElementById('moreActions')!;
    more.click();
    open();
    expect(dialogue()).toBeNull();
    expect(document.getElementById('statusMsg')?.textContent).toContain('请先处理包含结构的文档');
    app.setInput('{"nested":{"id":1}}');
    more.click();
    open();
    expect(document.activeElement).toBe(viewport());
    expect(more.getAttribute('aria-expanded')).toBe('false');
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    viewport().dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(dialogue()).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(app.input).toBe('{"nested":{"id":1}}');
  });

  it('JSONPath 和同名集合保留重复字段，展示预览并定位准确原文', async () => {
    await mount();
    app.setInput('{"items":[{"id":1,"id":99}],"id":3}');
    open();
    search('$.items[*].id');
    expect(viewport().getAttribute('role')).toBe('listbox');
    expect(viewport().querySelectorAll('[role=option]')).toHaveLength(2);
    expect(selectedText()).toBe('1');
    button('下一项').click();
    expect(selectedText()).toBe('99');
    expect(dialogue().querySelector('.structure-explorer__value')?.textContent).toBe('99');
    expect(viewport().querySelector('[aria-selected=true]')?.textContent).toContain('#2');
    button('复制节点').click();
    expect(writeText).toHaveBeenLastCalledWith('99');
    button('复制路径').click();
    expect(writeText).toHaveBeenLastCalledWith('$.items[0].id');
    button('查看同名字段').click();
    expect(viewport().querySelectorAll('[role=option]')).toHaveLength(3);
    expect(selectedText()).toBe('99');
    button('下一项').click();
    expect(selectedText()).toBe('3');
    button('定位原文').click();
    expect(dialogue()).toBeNull();
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(document.getElementById('pathText')?.textContent).toBe('$.id');
  });

  it('面包屑回到祖先，节点和原编辑器选区保留 CRLF 与引号', async () => {
    await mount();
    const text = '{\r\n  "outer": {\r\n    "inner": "a\\nb"\r\n  }\r\n}';
    app.setInput(text);
    const view = editor();
    const doc = view.state.doc.toString();
    const originalEnd = doc.indexOf('"inner"') + '"inner"'.length;
    view.dispatch({ selection: { anchor: doc.indexOf('"outer"'), head: originalEnd } });
    open();
    search('$.outer.inner');
    button('复制值').click();
    expect(writeText).toHaveBeenLastCalledWith('a\nb');
    button('复制选区').click();
    expect(writeText).toHaveBeenLastCalledWith('"outer": {\r\n    "inner"');
    const crumb = dialogue().querySelector<HTMLButtonElement>('.structure-explorer__crumb[title="$.outer"]')!;
    crumb.click();
    expect(viewport().getAttribute('role')).toBe('tree');
    expect(dialogue().querySelector('[aria-current=location]')?.textContent).toBe('outer');
    button('复制节点').click();
    expect(writeText).toHaveBeenLastCalledWith('{\r\n    "inner": "a\\nb"\r\n  }');
  });

  it('只渲染上万节点中的可见窗口，树与查询均可跳到最后一项', async () => {
    await mount();
    app.setInput(JSON.stringify(Array.from({ length: 14000 }, (_, index) => index)));
    open();
    const tree = viewport();
    const depth = dialogue().querySelector<HTMLInputElement>('input[type=number]')!;
    depth.value = '0';
    button('应用').click();
    expect(tree.querySelectorAll('[role=treeitem]')).toHaveLength(1);
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tree.querySelectorAll('[role=treeitem]').length).toBeLessThan(40);
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(tree.querySelector('[aria-selected=true]')?.textContent).toContain('[13999]');
    expect(selectedText()).toBe('13999');
    search('$[*]');
    expect(tree.querySelectorAll('[role=option]').length).toBeLessThan(40);
    expect(tree.querySelector('[aria-selected=true]')?.getAttribute('aria-setsize')).toBe('14000');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(selectedText()).toBe('0');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(selectedText()).toBe('13999');
  });

  it('防抖查询提供语法反馈，可切到已明确标注的上次输出', async () => {
    await mount();
    app.setInput('{"last":123}');
    app.setInput('{"invalid":}');
    open();
    const source = dialogue().querySelector('select')!;
    expect(source.selectedOptions[0].textContent).toBe('输出（上次结果）');
    const input = dialogue().querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = '$[';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    expect(dialogue().querySelector('[role=status]')?.textContent).toContain('方括号');
    input.value = '$.last';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(selectedText('Out')).toBe('123'));
    expect(document.getElementById('pathKind')?.textContent).toContain('上次输出');
  });

  it('Alt+J 从输入区打开，并处理尚在等待防抖的新文档', async () => {
    await mount();
    app.setInput('{"old":1}');
    const view = editor();
    const pending = '{"fresh":2}';
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: pending } });
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'j', code: 'KeyJ', altKey: true, bubbles: true, cancelable: true,
    }));
    expect(dialogue()).not.toBeNull();
    search('$.fresh');
    expect(selectedText()).toBe('2');
  });
});

describe('指针与当前文档示例', () => {
  it('从 JSON Pointer 定位、复制和回查，空格尾键不会被裁剪', async () => {
    await mount();
    app.setInput('{"a/b":{"x~y ":[9007199254740993]},"a/b ":0}');
    open();
    search('/a~1b/x~0y /0');
    expect(selectedText()).toBe('9007199254740993');
    expect(viewport().getAttribute('aria-label')).toBe('JSON Pointer 匹配项');
    button('复制指针').click();
    expect(writeText).toHaveBeenLastCalledWith('/a~1b/x~0y /0');
    search('#/a~1b%20');
    expect(selectedText()).toBe('0');
    button('复制指针').click();
    expect(writeText).toHaveBeenLastCalledWith('/a~1b ');
    search('#');
    button('复制指针').click();
    expect(writeText).toHaveBeenLastCalledWith('#');
  });

  it('重复祖先的两个节点均不可复制成歧义指针，能用 JSONPath 正常浏览', async () => {
    await mount();
    app.setInput('{"user":{"id":1},"user":{"id":2}}');
    open();
    search('/user/id');
    expect(dialogue().querySelector('[role="status"]')?.textContent).toContain('重复');
    expect(dialogue().querySelector('.structure-explorer__detail')?.hasAttribute('hidden')).toBe(true);
    search('$.user.id');
    for (const id of ['1', '2']) {
      expect(selectedText()).toBe(id);
      expect(button('复制指针').disabled).toBe(true);
      expect(button('复制指针').title).toContain('重复');
      button('下一项').click();
    }
  });

  it('示例按当前结构生成，嵌套特殊字段可直接查询，Escape 首次只关闭示例区', async () => {
    await mount('panel');
    app.setInput('{"items":[{"a.b":1},{"a.b":2}]}');
    open();
    button('示例').click();
    expect(button('示例').getAttribute('aria-expanded')).toBe('true');
    const example = dialogue().querySelector<HTMLButtonElement>('.structure-explorer__examples button')!;
    expect(example.textContent).toContain("$.items[*]['a.b']");
    example.click();
    expect(viewport().querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(selectedText()).toBe('1');
    button('示例').click();
    button('示例').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', cancelable: true }));
    expect(dialogue().open).toBe(true);
    expect(button('示例').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button('示例'));
  });

  it('等待新表达式时旧节点失效，换文档后无法复制旧值', async () => {
    await mount();
    app.setInput('{"before":1,"after":2}');
    open();
    search('$.before');
    const input = dialogue().querySelector<HTMLInputElement>('#structure-query')!;
    input.value = '$.after';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(dialogue().querySelector('[aria-busy="true"]')).toBeTruthy();
    button('复制节点').click();
    expect(writeText).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(selectedText()).toBe('2'));
    expect(dialogue().querySelector('[aria-busy="true"]')).toBeNull();
    app.setInput('{"new":3}');
    button('复制值').click();
    expect(writeText).not.toHaveBeenCalled();
    expect(dialogue().querySelector('[role="status"]')?.textContent).toContain('文档已变更');
  });
});

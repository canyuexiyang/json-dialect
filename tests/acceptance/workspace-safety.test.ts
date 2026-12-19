// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';

async function setup(text = '', prefs = true) {
  document.body.innerHTML = '<main id="app"></main>';
  const dom = mountShell('panel');
  const app = new AppController(dom, { surface: 'panel' });
  await app.init(text, prefs ? { compact: false } : undefined);
  const internal = app as unknown as { in: EditorHandle; out: EditorHandle; readLocalFile(file: File): Promise<void> };
  return { app, dom, internal };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('Alt+E 精确选中错误转义而不破坏混合换行；已有旧输出仍然不可导出', async () => {
  const { app, internal, dom } = await setup('{"a":1}');
  const source = '{\r\n  "a": 1,\r  "🍏":"偏移\\u00z9"}';
  app.setInput(source);
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', altKey: true, bubbles: true }));
  expect(internal.in.getSelectedText()).toBe('\\u00z9');
  expect(app.input).toBe(source);
  expect(dom.btnCopy.disabled && dom.btnDownload.disabled).toBe(true);
});

it('格式化页的 Map 覆盖不会污染同路径 JSON，也不会在返回 Map 后复活', async () => {
  const { app, dom } = await setup('{id=00042}');
  const select = dom.typePanel.querySelector<HTMLSelectElement>('select.typedrop')!;
  select.value = 'string';
  select.dispatchEvent(new Event('change'));
  expect(app.output).toContain("'00042'");
  app.setInput('{"id":55}');
  expect(JSON.parse(app.output).id).toBe(55);
  expect(dom.typePanel.hidden).toBe(true);
  app.setInput('{id=55}');
  expect(app.output).toContain("'id': 55");
});

it('超限后切目标、切工作区都不能导出老结果', async () => {
  const { app, dom, internal } = await setup('{"first":1}');
  app.switchTab('convert');
  app.setInput('{"a":true}' + ' '.repeat(1_000_001));
  dom.btnConvert.click();
  expect(app.output).toContain('True');
  app.setTarget('json');
  expect(app.output).toBe('');
  expect(dom.btnCopy.disabled && dom.btnDownload.disabled).toBe(true);
  expect(dom.statusLed?.dataset.phase).toBe('pending');
  app.switchTab('format');
  app.switchTab('convert');
  expect(internal.out.getDoc()).not.toContain('first');
  expect(dom.statsIn.textContent).toContain('1000011');
  expect(dom.btnCopy.disabled).toBe(true);
  dom.btnConvert.click();
  expect(JSON.parse(app.output)).toEqual({ a: true });
});

it('异步文件加载只可替换发起读取时的工作区和输入版本', async () => {
  const { app, internal } = await setup('1');
  const late = new File(['2'], 'file.json');
  const pending = internal.readLocalFile(late);
  app.setInput('3');
  await pending;
  expect(app.input).toBe('3');
  const switching = internal.readLocalFile(late);
  app.switchTab('escape');
  await switching;
  expect(app.input).toBe('');
});

it('拒绝非 UTF-8 和含 NUL 的二进制文件，合法文本可导入', async () => {
  const { app, internal } = await setup('123');
  const file = new File(['valid'], 'file.json');
  const read = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('read failed'));
  Object.defineProperty(file, 'size', { value: 20 * 1024 * 1024 + 1, configurable: true });
  await internal.readLocalFile(file);
  expect(read).not.toHaveBeenCalled();
  expect(app.input).toBe('123');
  Object.defineProperty(file, 'size', { value: 20 * 1024 * 1024 });
  await internal.readLocalFile(file);
  expect(read).toHaveBeenCalledOnce();
  expect(app.input).toBe('123');
  for (const bytes of [[0xff, 0xfe], [0, 65], [52, 53]]) {
    await internal.readLocalFile(new File([new Uint8Array(bytes)], 'data.txt'));
    expect(app.input).toBe(bytes[0] === 52 ? '45' : '123');
  }
});

it('切页独立撤销并恢复选择', async () => {
  const { app, internal } = await setup('123');
  const view = internal.in.view;
  view.dispatch({ changes: { from: 3, insert: '4' }, selection: { anchor: 2 } });
  app.switchTab('escape');
  expect(undo(view)).toBe(false);
  app.setInput('other');
  app.switchTab('format');
  expect(view.state.selection.main.head).toBe(2);
  expect(undo(view)).toBe(true);
  expect(app.input).toBe('123');
  app.switchTab('escape');
  expect(app.input).toBe('other');
});

it('转义保留空白和 CRLF，空字符串解码不提供空操作', async () => {
  const { app, dom } = await setup();
  app.switchTab('escape');
  app.setInput(' \t\n');
  expect(app.output).toBe(' \\t\\n');
  app.setEscape('base64', 'encode');
  app.setInput('a\r\nb');
  expect(app.output).toBe('YQ0KYg==');
  app.setEscape('base64', 'encode');
  expect(app.output).toBe('YQ0KYg==');
  app.setEscape('json', 'decode');
  app.setInput('""');
  expect(app.output).toBe('');
  expect(dom.btnCopy.disabled && dom.btnDownload.disabled).toBe(true);
  expect(dom.statusMsg.textContent).toContain('空');
});

it('继承已剥离日志时不因写入编辑器而清除前缀', async () => {
  const { app, dom } = await setup();
  app.inheritFromSession('INFO {"ok":1}', { tab: 'format', strippedPrefix: 'INFO ' });
  expect(JSON.parse(app.output)).toEqual({ ok: 1 });
  expect(dom.fixbar.textContent).toContain('INFO');
});

it('先输入后读到旧偏好时保留正在编辑的工作区', async () => {
  let resolve!: (value: unknown) => void;
  vi.stubGlobal('chrome', { storage: { local: { get: () => new Promise(r => { resolve = r; }) } } });
  const { app } = await setup('', false);
  app.setInput('{"ok":1}');
  resolve({ 'json-dialect-prefs': { tab: 'escape', minify: true } });
  await new Promise(done => setTimeout(done, 10));
  expect(app.currentTab).toBe('format');
  expect(app.output).toContain('\n');
});

it('模态窗口拦截后台快捷键，Esc 只关闭一层', async () => {
  const { app, dom } = await setup('{');
  dom.btnErrorDetail!.click();
  const el = document.getElementById('errorDetail')!;
  el.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', altKey: true, bubbles: true }));
  expect(app.currentTab).toBe('format');
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(dom.statusMsg.textContent).not.toContain('再按一次');
});

it('类型筛选不丢焦点，不会在小数据集上隐藏全部字段', async () => {
  const { app, dom } = await setup();
  app.switchTab('convert');
  app.setInput(JSON.stringify(Array.from({length: 55}, (_, i) => i)));
  const q = dom.typePanel.querySelector<HTMLInputElement>('.typepanel__search')!;
  q.value = 'missing';
  q.dispatchEvent(new Event('input'));
  expect(q.isConnected).toBe(true);
  expect(dom.typePanel.textContent).toContain('无匹配');
  app.setInput('{"id":1}');
  expect(dom.typePanel.querySelectorAll('.typepanel__row')).toHaveLength(1);
});

it('独立对比浮层内粘贴不会写入后台空工作区', async () => {
  const { app, dom } = await setup();
  dom.root!.querySelector<HTMLButtonElement>('#btnIndependent')!.click();
  const button = document.querySelector<HTMLButtonElement>('#compareOverlay button')!;
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => '{"unexpected":true}' } });
  button.dispatchEvent(event);
  expect(app.input).toBe('');
  button.click();
});

it('迟到的复制失败不会选中新结果或覆盖新状态', async () => {
  const { app, dom, internal } = await setup('{"a":1}');
  let fail!: () => void;
  const pending = new Promise<void>((_, reject) => { fail = () => reject(new Error('denied')); });
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => pending } });
  try {
    dom.btnCopy.click();
    app.setInput('{"new":2}');
    const status = dom.statusMsg.textContent;
    fail();
    await new Promise(done => setTimeout(done, 0));
    expect(internal.out.view.state.selection.main.empty).toBe(true);
    expect(dom.statusMsg.textContent).toBe(status);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('搜索命令无重复项，当前结果失效时禁用复制，确认后执行且恢复焦点', async () => {
  const { app, dom, internal } = await setup();
  internal.in.view.focus();
  dom.btnCommands!.click();
  expect(document.querySelectorAll('#command-copy')).toHaveLength(1);
  expect(document.querySelector<HTMLButtonElement>('#command-copy')!.disabled).toBe(true);
  const search = document.querySelector<HTMLInputElement>('.cmdhelp__search')!;
  search.value = '切换到转义';
  search.dispatchEvent(new Event('input'));
  expect(document.querySelectorAll('.cmdhelp__row')).toHaveLength(1);
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(app.currentTab).toBe('escape');
  expect(document.activeElement).toBe(dom.tabEscape);
});

it('片段满 8 条后编号不重用，支持改名、预览、插入和删除', async () => {
  const { app, dom, internal } = await setup();
  for (let i = 1; i <= 10; i++) { app.setInput(String(i)); dom.btnSnippet!.click(); }
  const chips = document.querySelectorAll<HTMLButtonElement>('.snippetbar__chip');
  expect(chips).toHaveLength(8);
  expect(new Set(Array.from(chips, el => el.textContent)).size).toBe(8);
  expect(chips[0].textContent).toContain('10');
  const row = chips[0].parentElement!;
  chips[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
  const rename = row.querySelector('input')!;
  rename.value = '测试数字';
  rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  expect(chips[0].textContent).toContain('测试数字');
  const action = (label: string) => Array.from(row.querySelectorAll('button')).find(el => el.textContent === label)!.click();
  action('预览');
  expect(row.querySelector('pre')?.textContent).toBe('10');
  app.setInput('42');
  internal.in.view.dispatch({ selection: { anchor: 2 } });
  action('插入');
  expect(app.input).toBe('4210');
  action('删除');
  expect(document.querySelectorAll('.snippetbar__chip')).toHaveLength(7);
});

it('转义面板支持纯文本保留引号和严格 JSON 解码，结果转输入可撤销', async () => {
  const { app, dom, internal } = await setup();
  app.switchTab('escape');
  app.setEscape('json', 'decode');
  app.setInput("'abc'");
  expect(app.output).toBe('abc');
  dom.root!.querySelector<HTMLInputElement>('#stripQuotes')!.click();
  expect(app.output).toBe("'abc'");
  app.setInput('\\123');
  dom.root!.querySelector<HTMLInputElement>('#strictJson')!.click();
  expect(dom.btnCopy.disabled).toBe(true);
  app.setInput('a\\nb');
  dom.root!.querySelector<HTMLButtonElement>('#btnReuse')!.click();
  expect(app.input).toBe('a\nb');
  expect(undo(internal.in.view)).toBe(true);
  expect(app.input).toBe('a\\nb');
});

it('无接收回执时保留侧栏，清理未接收的交接数据', async () => {
  const { app, dom } = await setup('{"id":13}');
  vi.useFakeTimers();
  try {
    const close = vi.fn();
    const remove = vi.fn(async () => {});
    vi.stubGlobal('chrome', {
      runtime: { getURL: (path: string) => path },
      windows: { getCurrent: async () => ({ id: 1 }) }, sidePanel: { close },
      storage: { session: { set: async () => {}, remove } },
    });
    vi.spyOn(window, 'open').mockReturnValue(window);
    dom.enlarge!.click();
    await vi.advanceTimersByTimeAsync(5000);
    expect(close).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledOnce();
    expect(dom.statusMsg.textContent).toContain('未收到');
    expect(app.input).toBe('{"id":13}');
  } finally { vi.useRealTimers(); }
});

it('CodeMirror 实际粘贴和局部编辑保留 CRLF，替换后可撤销回原文', async () => {
  const { app, internal } = await setup();
  app.switchTab('escape');
  app.setEscape('base64', 'encode');
  const view = internal.in.view;
  view.focus();
  const paste = (data: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => data } });
    view.contentDOM.dispatchEvent(event);
  };
  paste('a\r\nb');
  expect(app.input).toBe('a\r\nb');
  app.run(app.input);
  expect(app.output).toBe('YQ0KYg==');
  view.dispatch({ selection: { anchor: 2, head: 3 } });
  paste('2\n3\r4');
  expect(app.input).toBe('a\r\n2\n3\r4');
  app.setInput('plain');
  expect(undo(view)).toBe(true);
  expect(app.input).toBe('a\r\n2\n3\r4');
  expect(undo(view)).toBe(true);
  expect(app.input).toBe('a\r\nb');
});

it('从批量处理的失败行返回输入，按 CRLF 原文选中整行', async () => {
  const { app, internal } = await setup('{"a":1}\r\n{"a":}\r\n{"a":3}');
  document.querySelector<HTMLButtonElement>('#btnBatch')!.click();
  document.querySelector<HTMLButtonElement>('[data-start]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-summary]')?.textContent).toContain('失败 1'));
  const row = document.querySelector('[data-status="error"]')!.closest('tr')!;
  row.querySelector('summary')!.click();
  await vi.waitFor(() => expect(row.querySelector('pre')?.textContent).toBe('{"a":}'));
  const locate = row.querySelector('button');
  expect(locate?.textContent).toBe('定位原文');
  locate!.click();
  expect(document.querySelector('.batch-dialog')).toBeNull();
  const { state } = internal.in.view;
  const { from, to } = state.selection.main;
  expect(state.doc.lineAt(from).number).toBe(2);
  expect(state.sliceDoc(from, to)).toBe('{"a":}');
  expect(app.input).toBe('{"a":1}\r\n{"a":}\r\n{"a":3}');
});

it('清空第 2 行有错误的多行文档时同步移除装饰，下一次编辑仍可处理', async () => {
  const { app, dom, internal } = await setup('{"x":1}\n{"x":2}\n');
  const errorRanges = () => {
    const found: number[] = [];
    for (const set of internal.in.view.state.facet(EditorView.decorations)) {
      if (typeof set === 'function') continue;
      for (const cursor = set.iter(); cursor.value; cursor.next()) {
        if (cursor.value.spec.class === 'cm-errorLine') found.push(cursor.from);
      }
    }
    return found;
  };
  expect(errorRanges()).toEqual([8]);
  expect(() => internal.in.setDoc('')).not.toThrow();
  expect(errorRanges()).toEqual([]);
  app.setInput('{"x":3}');
  expect(JSON.parse(app.output)).toEqual({ x: 3 });
  expect(dom.btnCopy.disabled).toBe(false);
});

it('按工具用途和快捷键过滤，组合键不会匹配普通词中的字母，错误键位不可执行', async () => {
  const { dom } = await setup('{"a":1}');
  dom.btnCommands!.click();
  const search = document.querySelector<HTMLInputElement>('.cmdhelp__search')!;
  const filter = (query: string) => {
    search.value = query;
    search.dispatchEvent(new Event('input'));
    return Array.from(document.querySelectorAll('.cmdhelp__row')).map(row => row.id.slice('command-'.length));
  };
  expect(filter('JSON 表格')).toEqual(['explore']);
  expect(filter('JsonPointer')).toEqual(['explore']);
  expect(filter('日志 jsonl')).toEqual(['batch']);
  expect(filter('mask')).toEqual(['redact']);
  expect(filter('DIFF 配对')).toEqual(['independent']);
  expect(filter('alt 3')).toEqual(['tab-convert']);
  expect(filter('Ｏｐｔｉｏｎ + ３')).toEqual(['tab-convert']);
  expect(filter('⌥ 1')).toEqual(['tab-format']);
  expect(filter('control + enter')).toEqual(['run']);
  expect(filter('cmd f')).toEqual(['findIn', 'findOut']);
  expect(filter('⌘F 输出')).toEqual(['findOut']);
  expect(filter('Ctrl S')).toEqual([]);
  expect(filter('批量调整')).toEqual(['typeBatch']);
  expect(document.querySelector('.cmdhelp__empty')?.textContent).toContain('没有可用');
  expect(search.hasAttribute('aria-activedescendant')).toBe(false);
});

it.each(['in', 'out'] as const)('在 %s 中打开命令默认选择本区查找，不会清空或修改文档', async pane => {
  const { app, internal, dom } = await setup('{"a":1}');
  internal[pane].view.focus();
  dom.btnCommands!.click();
  const search = document.querySelector<HTMLInputElement>('.cmdhelp__search')!;
  const name = pane === 'in' ? 'In' : 'Out';
  expect(search.getAttribute('aria-activedescendant')).toBe('command-find' + name);
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(document.activeElement?.matches('#editor' + name + ' input.cm-textfield')).toBe(true);
  expect(app.input).toBe('{"a":1}');
});

it('编辑后两个独立换行在原文中组成 CRLF，错误跳转、路径和统计仍对应源文本', async () => {
  const { app, internal, dom } = await setup('{\r\n"a":1,\r!\n"b":"\\q"}');
  const { view } = internal.in;
  const at = view.state.doc.line(3).from;
  view.dispatch({ changes: { from: at, to: at + 1 } });
  app.run(app.input);
  expect(app.input).toBe('{\r\n"a":1,\r\n"b":"\\q"}');
  expect(view.state.doc.lines).toBe(4);
  expect(dom.statsIn.textContent).toContain('行 3');
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', altKey: true, bubbles: true }));
  expect(internal.in.getSelectedText()).toBe('\\q');
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: { from, to, insert: 'OK' } });
  app.run(app.input);
  expect(app.input).toBe('{\r\n"a":1,\r\n"b":"OK"}');
  const positions = internal.in.coordinates();
  expect(positions.toSource(from)).toBe(app.input.indexOf('OK'));
  expect(positions.toEditor(app.input.indexOf('OK'))).toBe(from);
  view.dispatch({ selection: { anchor: from + 1 } });
  expect(dom.pathText!.textContent).toBe('$.b');
});

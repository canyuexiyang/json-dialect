// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

let app: AppController;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
const query = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (name: string) => query<HTMLButtonElement>('.batch-dialog [data-' + name + ']');
const status = () => query('.batch-status').textContent;
const stats = () => query('[data-summary]').textContent;
const edit = () => query<HTMLTextAreaElement>('[data-repair-input]');
const preview = () => query<HTMLTextAreaElement>('[data-repair-preview]');
const apply = () => query<HTMLButtonElement>('.batch-repair__apply');
const partial = () => query<HTMLInputElement>('[data-partial]');
const records = () => Array.from(document.querySelectorAll('.batch-records tbody tr'), el => el.getAttribute('data-line'));
const editor = () => EditorView.findFromDOM(document.getElementById('editorIn')!)!;
const original = '{"id":9007199254740993}\r\n{"单🍏":}\r{"id":3}';
const fixed = '{\n "id": 1.2300e-9, "id": -0\n}';
const expected = '[\n{"id":9007199254740993},\n{"id":1.2300e-9,"id":-0},\n{"id":3}\n]\n';

function choose(name: string, value: string) {
  const select = query<HTMLSelectElement>('[data-' + name + ']');
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

async function open(input = original, mode = 'ndjson') {
  app.setInput(input);
  query('#btnBatch').click();
  choose('mode', mode);
  button('start').click();
  await vi.waitFor(() => expect(stats()).toContain('成功'));
}

async function expand(line = 2) {
  const row = query('.batch-records [data-line="' + line + '"]');
  row.querySelector('summary')!.click();
  await vi.waitFor(() => expect(row.querySelector('pre')).toBeTruthy());
  return row;
}

function type(value: string) {
  edit().value = value;
  edit().dispatchEvent(new Event('input'));
}

function escape(selector: string) {
  query(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
}

async function validate(text = fixed) {
  type(text);
  edit().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true, bubbles: true }));
  await vi.waitFor(() => expect(apply().disabled).toBe(false));
}

async function repair() {
  const row = await expand();
  row.querySelector<HTMLButtonElement>('.batch-row__edit')!.click();
  await validate();
  apply().click();
}

beforeEach(async () => {
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('');
});

afterEach(() => {
  for (const dialog of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).reverse()) dialog.close();
  app.setInput('');
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('批次审阅与修订', () => {
  it('批次高亮、出错位置和修订单条时的选区可覆盖整个无效转义', async () => {
    await open('1\r\n{"🍏":"啊\\u0zzz"}\r3');
    const row = await expand();
    expect(row.querySelector('mark')!.textContent).toBe('\\u0zzz');
    query('.batch-row__edit').click();
    type('{\n  "🍀": "OK\\q"}');
    query('.batch-repair__check').click();
    await vi.waitFor(() => expect(edit().getAttribute('aria-invalid')).toBe('true'));
    expect(edit().value.slice(edit().selectionStart, edit().selectionEnd)).toBe('\\q');
  });

  it('多值错误提供批量入口，混合换行与非 BMP 字符后的错误可精确定位', async () => {
    app.setInput(original);
    const action = query('#suggestBox button');
    expect(action.textContent).toBe('打开批量处理');
    action.click();
    button('start').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 2 · 失败 1'));
    const row = await expand();
    expect(row.querySelector('pre')!.textContent).toBe('{"单🍏":}');
    expect(row.querySelector('mark')!.textContent).toBe('}');
    query('.batch-row__locate-error').click();
    expect(query('.batch-dialog')).toBeNull();
    const { state } = editor();
    const { from, to } = state.selection.main;
    expect(state.doc.lineAt(from).number).toBe(2);
    expect(state.sliceDoc(from, to)).toBe('}');
    expect(app.input).toBe(original);
  });

  it('先校验再应用，编辑即撤销通过状态，预览不能改变导出。可撤销并定位最初错误', async () => {
    await open();
    expect(button('copy').disabled).toBe(true);
    partial().click();
    expect(button('copy').disabled).toBe(false);
    await expand();
    query('.batch-row__edit').click();
    expect(edit().value).toBe('{"单🍏":}');
    expect(apply().disabled).toBe(true);
    type('{\n  "x": }\n');
    query('.batch-repair__check').click();
    await vi.waitFor(() => expect(edit().getAttribute('aria-invalid')).toBe('true'));
    expect(edit().value.slice(edit().selectionStart, edit().selectionEnd)).toBe('}');
    await validate();
    expect(preview().value).toBe('{"id":1.2300e-9,"id":-0}');
    type('true');
    expect(preview().value).toBe('');
    expect(apply().disabled).toBe(true);
    await validate();
    preview().value = '0';
    apply().click();
    expect(query('.batch-repair')).toBeNull();
    expect(stats()).toContain('已修订 1 · 重复键 1 处');
    expect(partial().checked).toBe(false);
    expect(button('copy').disabled).toBe(false);
    choose('filter', 'repaired');
    expect(records()).toEqual(['2']);
    expect(query('[data-scope]').textContent).toContain('列表筛选不改变导出范围');
    button('copy').click();
    expect(writeText).toHaveBeenLastCalledWith(expected);
    await expand();
    query('.batch-row__undo').click();
    expect(records()).toEqual([]);
    expect(stats()).toContain('成功 2 · 失败 1');
    expect(button('copy').disabled).toBe(true);
    expect(app.input).toBe(original);
    choose('filter', 'error');
    await expand();
    expect(query('.batch-records mark').textContent).toBe('}');
  });

  it('关闭、切换或重跑时保护尚未导出的修订，取消保留模式和数据', async () => {
    await open();
    await expand();
    query('.batch-row__edit').click();
    type('12345');
    escape('[data-repair-input]');
    expect(document.activeElement).toBe(query('.discard-dialog__keep'));
    escape('.discard-dialog');
    expect(edit().value).toBe('12345');
    escape('[data-repair-input]');
    query('.discard-dialog__discard').click();
    expect(query('.batch-repair')).toBeNull();
    query('.batch-row__edit').click();
    await validate();
    apply().click();
    for (const leave of [
      () => button('start').click(),
      () => choose('mode', 'logs'),
      () => button('close').click(),
      () => escape('.batch-dialog'),
    ]) {
      leave();
      expect(query('.discard-dialog').textContent).toContain('1 条修订');
      query('.discard-dialog__keep').click();
      expect(query<HTMLSelectElement>('[data-mode]').value).toBe('ndjson');
      expect(stats()).toContain('已修订 1');
    }
    choose('mode', 'logs');
    query('.discard-dialog__discard').click();
    expect(query<HTMLSelectElement>('[data-mode]').value).toBe('logs');
    expect(query('[data-results]').hidden).toBe(true);
    expect(app.input).toBe(original);
  });

  it('局部确认仅作用于当前筛选中的候选，重新确认后须再授权部分导出', async () => {
    await open('INFO {"x":1}\r\n{"id":2}\rWARN [\r\n3\r\n]\nERR', 'logs');
    expect(stats()).toContain('成功 1 · 失败 1 · 待确认 2');
    partial().click();
    const search = query<HTMLInputElement>('.batch-filter input');
    search.value = 'warn';
    search.dispatchEvent(new Event('input'));
    expect(button('copy').disabled).toBe(true);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(records()).toEqual(['3']);
    button('select-all').click();
    expect(button('confirm').textContent).toContain('1 条');
    button('confirm').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 2 · 失败 1 · 待确认 1'));
    expect(partial().checked).toBe(false);
    expect(button('download').disabled).toBe(true);
    partial().click();
    button('copy').click();
    expect(writeText).toHaveBeenLastCalledWith('[\n{"id":2},\n[3]\n]\n');
    button('reset').click();
    expect(records()).toEqual(['1', '2', '3', '6']);
    expect(query('[data-line="3"] th').textContent).toBe('3–5');
  });

  it('替换需要确认，变更筛选会关闭确认栏，完成后一次撤销精确恢复', async () => {
    await open();
    await repair();
    button('replace').click();
    expect(query('.batch-transfer').hidden).toBe(false);
    expect(document.activeElement).toBe(button('cancel'));
    button('cancel').click();
    expect(app.input).toBe(original);
    button('replace').click();
    choose('filter', 'success');
    expect(query('.batch-transfer').hidden).toBe(true);
    button('apply').click();
    expect(app.input).toBe(original);
    button('replace').click();
    button('apply').click();
    expect(query('.batch-dialog')).toBeNull();
    expect(app.input).toBe(expected);
    expect(undo(editor())).toBe(true);
    expect(app.input).toBe(original);
  });

  it('后台输入更新后拦住旧批次的复制、替换和定位', async () => {
    await open('true\nfalse');
    await expand(1);
    button('replace').click();
    app.setInput('{"new":true}');
    button('apply').click();
    button('copy').click();
    query('.batch-records details button').click();
    expect(app.input).toBe('{"new":true}');
    expect(writeText).not.toHaveBeenCalled();
    expect(status()).toContain('输入已更新');
    expect(button('start').disabled).toBe(true);
    expect(query('.batch-dialog[open]')).toBeTruthy();
  });

  it('极深记录允许成功导出，无法再次单文档解析的数组不覆盖原文', async () => {
    const text = '['.repeat(200) + '0' + ']'.repeat(200);
    await open(text);
    button('replace').click();
    expect(status()).toContain('嵌套上限');
    expect(query('.batch-transfer').hidden).toBe(true);
    expect(button('copy').disabled).toBe(false);
    expect(app.input).toBe(text);
  });
});

describe('多文件批次', () => {
  const picker = '.batch-files input[type="file"]';
  const files = () => Array.from(document.querySelectorAll('.batch-files li bdi'), node => node.textContent);
  const message = () => query('.batch-files__status').textContent;
  const mode = () => query<HTMLSelectElement>('.batch-files select');
  const begin = () => query<HTMLButtonElement>('.batch-files__start');
  const first = () => new File(['{\r\n  "id": 9007199254740993\r\n}'], '第一份.json');
  const second = () => new File(['{"k":1,"k":-0}'], '第二份.JSON');

  function pick(...items: File[]) {
    const input = query<HTMLInputElement>(query('.batch-files') ? picker : '#fileInput');
    expect(input.multiple).toBe(true);
    Object.defineProperty(input, 'files', { value: items, configurable: true });
    input.dispatchEvent(new Event('change'));
  }
  function drop(selector: string, ...items: File[]) {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: items } });
    query(selector).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  async function load() {
    begin().click();
    await vi.waitFor(() => {
      expect(query('.batch-files')).toBeNull();
      expect(query('.batch-records [data-file]')).toBeTruthy();
    });
  }

  it('单文件直接打开，拖入多份先显示列表，取消回到输入而不改变编辑器', async () => {
    drop('#editorIn .cm-content', second());
    await vi.waitFor(() => expect(app.input).toBe('{"k":1,"k":-0}'));
    drop('#editorIn .cm-content', first(), second());
    expect(files()).toEqual(['#1 第一份.json', '#2 第二份.JSON']);
    expect(query('.batch-files select:focus')).toBeTruthy();
    escape('.batch-files');
    expect(query('.batch-files')).toBeNull();
    expect(query('.batch-dialog')).toBeNull();
    expect(app.input).toBe('{"k":1,"k":-0}');
  });

  it('列表可调整、移除，按界面顺序加载跨行 JSON，切回原输入时清除文件选项', async () => {
    app.setInput(original);
    pick(first(), second());
    expect(mode().value).toBe('documents');
    query('.batch-files__down').click();
    expect(files()).toEqual(['#1 第二份.JSON', '#2 第一份.json']);
    drop('.batch-files', new File(['0'], '<b>说明\u202E</b>.json'));
    expect(query('.batch-files li b')).toBeNull();
    expect(files().at(-1)).toBe('#3 <b>说明⟨U+202E⟩</b>.json');
    query('.batch-files li:last-child .batch-files__remove').click();
    await load();
    expect(stats()).toContain('成功 2 · 失败 0');
    expect(stats()).toContain('重复键 1');
    expect(query('[data-file="2"] th').title).toBe('#2 第一份.json · 第 1–3 行');
    choose('source-filter', '2');
    await expand(1);
    expect(query('.batch-row__label').textContent).toBe('#2 第一份.json · 原文');
    expect(query('.batch-row__actions').textContent).not.toContain('定位');
    expect(query('[data-scope]').textContent).toContain('列表筛选不改变导出范围');
    button('copy').click();
    expect(writeText).toHaveBeenLastCalledWith('[\n{"k":1,"k":-0},\n{"id":9007199254740993}\n]\n');
    button('return').click();
    expect(query('.batch-source-filter').hidden).toBe(true);
    expect(query('[data-mode] option[value="documents"]')).toBeNull();
    expect(query('[data-results]').hidden).toBe(true);
    button('start').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 2 · 失败 1'));
    expect(records()).toEqual(['1', '2', '3']);
    expect(app.input).toBe(original);
  });

  it('同名、同行号的待确认日志独立选择，确认一条时另一份保持原状', async () => {
    pick(new File(['INFO {"x":1}\r{"x":2}'], '同名.log'), new File(['INFO {"x":3}'], '同名.log'));
    expect(mode().value).toBe('logs');
    await load();
    expect(stats()).toContain('待确认 2');
    query('[data-file="2"] input').click();
    expect(button('confirm').textContent).toContain('1 条');
    button('confirm').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 2 · 失败 0 · 待确认 1'));
    expect(query('[data-file="1"] input')).toBeTruthy();
    expect(query('[data-file="2"] input')).toBeNull();
    choose('source-filter', '1');
    choose('filter', 'candidate');
    button('select-all').click();
    button('confirm').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 3 · 失败 0 · 待确认 0'));
    expect(records()).toEqual([]);
    button('copy').click();
    expect(writeText).toHaveBeenLastCalledWith('[\n{"x":1},\n{"x":2},\n{"x":3}\n]\n');
    button('reset').click();
    expect(records()).toEqual(['1', '2', '1']);
  });

  it('添加或移除文件可更新默认方式，人工指定后不再改写', () => {
    query('#btnBatch').click();
    button('files').click();
    expect(begin().disabled).toBe(true);
    pick(new File(['{}'], '数据.jsonl'));
    expect(mode().value).toBe('ndjson');
    query('.batch-files__clear').click();
    pick(first());
    expect(mode().value).toBe('documents');
    mode().value = 'logs';
    mode().dispatchEvent(new Event('change'));
    pick(second());
    expect(mode().value).toBe('logs');
    escape('.batch-files');
    expect(document.activeElement).toBe(button('files'));
    expect(button('start').disabled).toBe(true);
  });

  it('超出份数、合计字节或总行数时整次拒绝，保留已有批次及手动修订', async () => {
    await open();
    await repair();
    button('files').click();
    pick(first());
    pick(...Array<File>(100).fill(second()));
    expect(message()).toContain('最多 100 份');
    expect(files()).toEqual(['#1 第一份.json']);
    const big = second();
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 });
    pick(big);
    expect(begin().disabled).toBe(true);
    expect(message()).toContain('20 MiB');
    query('.batch-files li:last-child .batch-files__remove').click();
    pick(new File(['\n'.repeat(99998)], '过长.json'));
    begin().click();
    await vi.waitFor(() => expect(message()).toContain('100,000 行'));
    expect(query('.discard-dialog')).toBeNull();
    query('.batch-files li:last-child .batch-files__remove').click();
    begin().click();
    await vi.waitFor(() => expect(query('.discard-dialog__keep')).toBeTruthy());
    query('.discard-dialog__keep').click();
    expect(stats()).toContain('已修订 1');
    expect(app.input).toBe(original);
  });

  it.each([[255], [0]])('不含半批结果，无法解码或含 NUL 时标明具体文件（字节 %i）', async byte => {
    await open();
    button('files').click();
    pick(first(), new File([new Uint8Array([byte])], '出错.json'));
    begin().click();
    await vi.waitFor(() => expect(message()).toContain('#2 出错.json 无法读取'));
    expect(document.activeElement).toBe(query('.batch-files li:last-child .batch-files__remove'));
    expect(stats()).toContain('成功 2 · 失败 1');
    query('.batch-files li:last-child .batch-files__remove').click();
    await load();
    expect(stats()).toContain('成功 1 · 失败 0');
    expect(app.input).toBe(original);
  });

  it('用户停止后可清空重来；原请求即使随后读完也不执行', async () => {
    const pending = first();
    let finish!: (bytes: ArrayBuffer) => void;
    vi.spyOn(pending, 'arrayBuffer').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    pick(pending, second());
    begin().click();
    expect(document.activeElement).toBe(query('.batch-files__stop'));
    query('.batch-files__stop').click();
    expect(message()).toContain('已停止');
    query('.batch-files__clear').click();
    pick(second());
    await load();
    finish(new ArrayBuffer(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(stats()).toContain('成功 1 · 失败 0');
    expect(query('.batch-files')).toBeNull();
    expect(query('.batch-source').textContent).toBe('1 份文件');
  });

  it.each([true, false])('开始读取前或等待中输入失效均提示并阻断（已开始 %s）', async reading => {
    app.setInput(original);
    pick(first(), second());
    if (reading) begin().click();
    app.setInput('42');
    if (!reading) begin().click();
    await vi.waitFor(() => expect(message()).toContain('输入或批次已更新'));
    expect(begin().disabled).toBe(true);
    expect(query('[data-results]').hidden).toBe(true);
    escape('.batch-files');
    expect(app.input).toBe('42');
  });
});

describe('查询成功行与回到来源', () => {
  const metadata = () => query('.structure-explorer__fields').textContent;
  const locate = () => query<HTMLButtonElement>('.structure-explorer__primary .btn--primary');
  const active = () => document.activeElement?.closest('tr');
  function search(expression: string) {
    const box = query<HTMLInputElement>('#structure-query');
    box.value = expression;
    box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  it('未确认部分导出前无法进入查询，查询和提取使用全部成功行而非当前视图', async () => {
    await open(original);
    expect(button('explore').disabled).toBe(true);
    partial().click();
    choose('filter', 'error');
    button('explore').click();
    expect(locate().disabled).toBe(true);
    search('$..id');
    expect(metadata()).toContain('第 1 行');
    query('.structure-explorer__extract').click();
    expect(query<HTMLTextAreaElement>('.records textarea').value).toBe('[\n  9007199254740993,\n  3\n]\n');
    expect(query('.records__notice').textContent).toContain('已排除 1 条');
    expect(query('.records__reuse').hidden).toBe(true);
    query('.records [role="group"] button:last-child').click();
    expect(query('.records__reuse').hidden).toBe(true);
    query('.records__copy').click();
    expect(writeText).toHaveBeenLastCalledWith('9007199254740993\n3\n');
    escape('.records');
    search('/1/id');
    expect(metadata()).toContain('第 3 行');
    locate().click();
    expect(active()?.getAttribute('data-line')).toBe('3');
    expect(active()?.querySelector('details')?.open).toBe(true);
    expect(status()).toContain('已清除列表筛选');
    expect(app.input).toBe(original);
    expect(partial().checked).toBe(true);
  });

  it('跨页定位按原记录身份而非内容查找，相同记录仍能选中同名日志中的指定一条', async () => {
    app.setInput('true');
    const same = '{"id":9007199254740993}';
    const files = [
      new File([('bad\r' + same + '\r\n').repeat(21)], '分片.jsonl'),
      new File(['\r\n' + same + '\n' + same], '分片.jsonl'),
    ];
    const input = query('#fileInput');
    Object.defineProperty(input, 'files', { value: files });
    input.dispatchEvent(new Event('change'));
    query('.batch-files__start').click();
    await vi.waitFor(() => expect(stats()).toContain('成功 23'));
    partial().click();
    button('explore').click();
    search('/22/id');
    expect(metadata()).toContain('#2 分片.jsonl · 第 3 行');
    locate().click();
    expect(query('[data-page]').textContent).toBe('2 / 2');
    expect(active()?.getAttribute('data-file')).toBe('2');
    expect(active()?.getAttribute('data-line')).toBe('3');
    expect(app.input).toBe('true');
  });

  it('修订行可在表格中提取与回查，未导出修订仍受离开保护', async () => {
    await open();
    await repair();
    choose('filter', 'repaired');
    button('explore').click();
    query('.structure-explorer__table').click();
    query('.table-grid tbody tr:nth-child(2) td:nth-of-type(2) button').click();
    expect(query('.record-table__detail pre').textContent).toBe('-0');
    expect(query('.record-table__detail code').textContent).toContain('第 2 行（已修订）');
    query('.record-table__extract').click();
    expect(query('.records__reuse').hidden).toBe(true);
    query('.records__copy').click();
    escape('.records');
    query('.record-table__locate').click();
    expect(active()?.getAttribute('data-line')).toBe('2');
    expect(records()).toEqual(['2']);
    expect(query('.structure-explorer')).toBeNull();
    button('close').click();
    expect(query('.discard-dialog').textContent).toContain('1 条修订');
    expect(app.input).toBe(original);
  });

  it('内层字符串与子数组也能定位回原文件的同一条记录，不提供替换输入', async () => {
    const text = 'null\n' + JSON.stringify({ s: '[{"id":2},{"id":3}]' });
    await open(text);
    button('explore').click();
    search('/1/s');
    query('.structure-explorer__inspect').click();
    search('/0/id');
    expect(metadata()).toContain('第 2 行');
    expect(query('.structure-explorer__reuse').hidden).toBe(true);
    expect(locate().textContent).toBe('返回记录');
    locate().click();
    expect(active()?.getAttribute('data-line')).toBe('2');
    expect(app.input).toBe(text);
  });

  it('批次查询不接受已经失效的输入，不允许复制、导出或误定位', async () => {
    await open('{"id":1}\n{"id":2}');
    button('explore').click();
    search('/1/id');
    app.setInput('{"changed":true}');
    query('.structure-explorer__extract').click();
    query('.structure-explorer__pointer').click();
    locate().click();
    expect(query('.records')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(query('.structure-explorer__status').textContent).toContain('文档已变更');
    expect(status()).toContain('输入已更新');
    expect(app.input).toBe('{"changed":true}');
  });
});

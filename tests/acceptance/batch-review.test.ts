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

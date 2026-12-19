// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openIndependentCompare, type CompareDialog } from '../../src/ui/compare.js';

let modal: CompareDialog;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
const query = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const left = () => query<HTMLTextAreaElement>('#compareLeft');
const right = () => query<HTMLTextAreaElement>('#compareRight');
const run = () => query<HTMLButtonElement>('.cmp__actions button[type=submit]');
const tools = () => query('.cmp__tools--export');
const copy = () => tools().querySelector<HTMLButtonElement>('button')!;
const pathList = () => query<HTMLSelectElement>('.cmp__paths');
const checked = () => query<HTMLInputElement>('.cmp__scope input');
const remark = () => query('#compareStatus').textContent;

function launch(a = '{"id":1}', b = '{"id":2}') {
  modal = openIndependentCompare(a, b, { onClose: () => modal.close() });
}
function select(selector: string, value: string): void {
  const field = query<HTMLSelectElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
function drop(field: HTMLElement, file: File): void {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
  field.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}
function selection(field: HTMLTextAreaElement) {
  return field.value.slice(field.selectionStart, field.selectionEnd);
}
function report() {
  copy().click();
  return JSON.parse(writeText.mock.calls.at(-1)![0]);
}

beforeEach(() => {
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
  modal?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('独立对比 · 读取与定位', () => {
  it('两侧同时读 UTF-8 文件，原始范围与混合换行逐字一致，交换后重新比较才可导出', async () => {
    const source = '{\r\n "name": "测试",\r "id":9007199254740993\n}';
    const changed = source.replace('9007199254740993', '9007199254740994');
    launch();
    run().click();
    drop(left(), new File([source], 'private-left.json'));
    drop(right(), new File([changed], 'private-right.json'));
    expect(run().disabled).toBe(true);
    expect(tools().hidden).toBe(true);
    await vi.waitFor(() => expect(run().disabled).toBe(false));
    expect(left().value).toBe(source.replace(/\r\n?/g, '\n'));
    run().click();
    const data = report();
    const { before } = data.changes[0];
    expect(source.slice(before.start, before.end)).toBe('9007199254740993');
    expect(before.line).toBe(3);
    expect(JSON.stringify(data)).not.toContain('private-');
    query('[aria-label="在左侧定位第 3 行"]').click();
    expect(selection(left())).toBe('9007199254740993');
    query('.cmp__swap').click();
    expect(tools().hidden).toBe(true);
    expect(left().value).toContain('9007199254740994');
    left().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    expect(report().changes[0].after).toEqual(before);
  });

  it('超大、二进制、非 UTF-8 文件不改原文，后到的读取不能覆盖新输入或后选文件', async () => {
    launch();
    const oversized = new File(['x'], 'too-large');
    Object.defineProperty(oversized, 'size', { value: 600001 });
    const read = vi.spyOn(oversized, 'arrayBuffer');
    for (const bad of [oversized, new File([new Uint8Array([0xff, 0xfe])], 'invalid'), new File(['\0B'], 'binary')]) {
      drop(left(), bad);
      await vi.waitFor(() => expect(run().disabled).toBe(false));
      expect(left().value).toBe('{"id":1}');
      expect(remark()).toContain('失败');
      expect(query('.cmp__read-failure').textContent).toContain('原输入已保留');
    }
    expect(read).not.toHaveBeenCalled();
    const slow = new File(['9'], 'slow');
    let resolve!: (bytes: ArrayBuffer) => void;
    vi.spyOn(slow, 'arrayBuffer').mockImplementation(() => new Promise<ArrayBuffer>(done => { resolve = done; }));
    drop(left(), slow);
    type(left(), '3');
    resolve(new Uint8Array([57]).buffer);
    await Promise.resolve();
    expect(left().value).toBe('3');
    expect(run().disabled).toBe(false);
    drop(left(), slow);
    drop(left(), new File(['4'], 'recent'));
    await vi.waitFor(() => expect(left().value).toBe('4'));
    resolve(new Uint8Array([57]).buffer);
    await Promise.resolve();
    expect(left().value).toBe('4');
  });

  it('粘贴 CRLF 时保留重复后缀中的原始换行，编辑同一字段后选区位置仍准确', () => {
    launch('{"a":1,\n"x":4}', '{"a":1,"x":7}');
    const raw = '{"a":1,\r\n"x":4}';
    const field = left();
    field.select();
    const event = new Event('paste', { bubbles: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => raw } });
    field.dispatchEvent(event);
    type(field, raw);
    const from = field.value.indexOf('4');
    field.setSelectionRange(from, from + 1);
    field.dispatchEvent(new Event('beforeinput'));
    type(field, field.value.replace('4', '46'));
    run().click();
    const value = report().changes[0].before;
    expect(raw.replace('4', '46').slice(value.start, value.end)).toBe('46');
    query('[aria-label="在左侧定位第 2 行"]').click();
    expect(selection(left())).toBe('46');
    field.select();
    const copyEvent = new Event('copy', { cancelable: true });
    const setData = vi.fn();
    Object.defineProperty(copyEvent, 'clipboardData', { value: { setData } });
    field.dispatchEvent(copyEvent);
    expect(setData).toHaveBeenCalledWith('text/plain', raw.replace('4', '46'));
  });

  it('对比两侧的无效 JSON，精确选中错误字面量，混合换行保持列号', () => {
    launch('{\r\n  "🍏":"sp\\q"}', '{"ok":\r012}');
    run().click();
    expect(selection(left())).toBe('\\q');
    type(left(), '{}');
    run().click();
    expect(selection(right())).toBe('012');
    expect(remark()).toContain('前导零');
  });

  it('只定位出错一侧，超出比较上限的初始输入明确提示，文件无须加载进编辑器', () => {
    launch('x'.repeat(200001), '{\r\n"🍏":}');
    expect(left().value).toBe('');
    expect(remark()).toContain('左侧原文过大');
    type(left(), '{}');
    run().click();
    expect(document.activeElement).toBe(right());
    expect(selection(right())).toBe('}');
    expect(right().getAttribute('aria-invalid')).toBe('true');
    expect(remark()).toContain('右侧输入');
    expect(tools().hidden).toBe(true);
  });

  it('精确定位数组首个配对问题，提示未使用的忽略规则', () => {
    launch('[{"id":1}]', '[{"id":1},\r\n{"id":1.00}]');
    type(query<HTMLInputElement>('.cmp__array-key'), 'id');
    type(query<HTMLTextAreaElement>('[placeholder="updatedAt"]'), 'notAKey');
    type(query<HTMLTextAreaElement>('[placeholder="$.meta.generatedAt"]'), '$.unused');
    run().click();
    const text = query('.cmp__structure').textContent;
    expect(text).toContain('notAKey');
    expect(text).toContain('$.unused');
    expect(text).toContain('配对值与下标 0 重复');
    query('.cmp__locate-problem').click();
    expect(document.activeElement).toBe(right());
    expect(selection(right())).toBe('{"id":1.00}');
  });
});

describe('差异筛选、复制、高亮', () => {
  it('默认导出全部，确认仅导出匹配项后按新范围统计，清空搜索恢复原报告', () => {
    launch('{"price":1.200,"id":1,"memo":"secret"}', '{"price":1.2,"id":2,"memo":true}');
    query('.cmp__number').click();
    run().click();
    expect(pathList().options).toHaveLength(3);
    select('.cmp__kind', 'numberFormat');
    expect(pathList().options).toHaveLength(1);
    expect(report().changes).toHaveLength(3);
    checked().click();
    expect(report()).toMatchObject({
      selection: 'filtered', counts: { modified: 1 }, changes: [{ reason: 'numberFormat', before: { text: '1.200' } }],
    });
    expect(writeText.mock.calls.at(-1)![0]).not.toContain('secret');
    type(query<HTMLInputElement>('.cmp__path-search'), '1.200');
    expect(copy().disabled).toBe(true);
    expect(pathList().hidden).toBe(true);
    query('.cmp__search-mode input').click();
    expect(report().changes).toHaveLength(1);
    select('.cmp__kind', 'all');
    type(query<HTMLInputElement>('.cmp__path-search'), '');
    expect(checked().checked).toBe(false);
    expect(report().changes).toHaveLength(3);
    query('.cmp__number').click();
    expect(tools().hidden).toBe(true);
    expect(query('.cmp__structure')).toBeNull();
  });

  it('长值优先显示差异，复制完整原文和路径，不读取高亮 DOM', () => {
    const value = 'a'.repeat(5000) + '🎒' + 'q'.repeat(5000);
    launch(JSON.stringify({ 'x.y': value }), JSON.stringify({ 'x.y': value.replace('🎒', '🎨') }));
    run().click();
    expect(query('.cmp__values mark').textContent).toBe('🎒');
    expect(query('.cmp__value-text').textContent!.length).toBeLessThan(2000);
    query('.cmp__value-text').textContent = '不要复制';
    query('[aria-label="复制左侧值"]').click();
    expect(writeText).toHaveBeenLastCalledWith(JSON.stringify(value));
    query('[aria-label="复制左侧差异路径"]').click();
    expect(writeText).toHaveBeenLastCalledWith("$['x.y']");
  });

  it('文本视图仅看差异时保留原行号和导航，切换布局不失去选中行', () => {
    launch('one\r\ntwo3\nthree\nfour\nfive', 'one\rtwo9\nthree\nFOUR\nfive');
    select('.cmp__mode select', 'text');
    run().click();
    expect(query('.cmp__rowtext mark').textContent).toBe('3');
    query('[aria-label="下一处差异"]').click();
    query('.cmp__changes-only input').click();
    expect(document.querySelectorAll('.cmp__line--equal')).toHaveLength(0);
    expect(query('.cmp__row--cursor .cmp__rowno').textContent).toBe('2');
    query('.cmp__tools button[aria-pressed]').click();
    expect(query('.cmp__row--cursor .cmp__rowtext').textContent).toBe('two3');
    query('[aria-label="下一处差异"]').click();
    expect(query('.cmp__row--cursor .cmp__rowtext').textContent).toBe('four');
    expect(report()).toMatchObject({ mode: 'text', count: 2, changes: [{ leftNo: 2 }, { rightNo: 4 }] });
  });
});

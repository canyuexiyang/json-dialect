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
const explorer = () => document.querySelector<HTMLDialogElement>('dialog.structure-explorer[open]')!;
const records = () => document.querySelector<HTMLDialogElement>('dialog.records[open]')!;
const extract = () => explorer().querySelector<HTMLButtonElement>('.structure-explorer__extract')!;
const preview = () => records().querySelector('textarea')!;
const action = (name: string) => records().querySelector<HTMLButtonElement>('.records__' + name)!;
const input = () => explorer().querySelector<HTMLInputElement>('input[type=search]')!;

function search(query: string): void {
  input().value = query;
  input().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function open(text: string, query: string): void {
  app.setInput(text);
  document.getElementById('btnExplorer')!.click();
  search(query);
  extract().click();
}

function ndjson(): void {
  records().querySelector<HTMLButtonElement>('[role=group] button:last-child')!.click();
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

describe('结构浏览 · 提取匹配项', () => {
  it('复制全体匹配，保留大整数与重复键，预览被改动也不改变实际内容', () => {
    const original = '[{"x":9007199254740993,"x":-0},{"x":1.2300e+09}]';
    open(original, '$[*]');
    expect(records().querySelector('.records__count')?.textContent).toBe('2 项');
    expect(records().querySelector('.records__notice')?.textContent).toContain('1 个重复键');
    const expected = '[\n  {"x":9007199254740993,"x":-0},\n  {"x":1.2300e+09}\n]\n';
    expect(preview().value).toBe(expected);
    preview().value = '不可采信的预览文本';
    action('copy').click();
    expect(writeText).toHaveBeenLastCalledWith(expected);
    ndjson();
    expect(action('download').textContent).toBe('下载 .ndjson');
    action('copy').click();
    expect(writeText).toHaveBeenLastCalledWith('{"x":9007199254740993,"x":-0}\n{"x":1.2300e+09}\n');
    expect(app.input).toBe(original);
  });

  it('仅预览前段时仍复制完整内容，预览不能截断代理对', () => {
    const original = '["' + 'A'.repeat(11994) + '😀尾","末项"]';
    open(original, '$[*]');
    expect(preview().value.length).toBe(11999);
    expect(preview().value.endsWith('A')).toBe(true);
    expect(records().querySelector('[role=status]')?.textContent).toContain('全部 2 项');
    action('copy').click();
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(JSON.parse(original));
  });

  it('替换后焦点回到输入区，可一次撤销并逐字恢复混合换行', () => {
    const original = '{\r\n "a": [{"id":1},\r{"id":2}]\n}';
    open(original, '$.a[*].id');
    action('reuse').click();
    expect(records()).toBeNull();
    expect(explorer()).toBeNull();
    expect(app.input).toBe('[\n  1,\n  2\n]\n');
    const editor = EditorView.findFromDOM(document.getElementById('editorIn')!)!;
    expect(document.activeElement).toBe(editor.contentDOM);
    expect(undo(editor)).toBe(true);
    expect(app.input).toBe(original);
  });

  it('NDJSON 送入批量时不改变原文，含转义换行和标量', async () => {
    const original = '{"lines":["c\\nd",0,null,true]}';
    open(original, '$.lines[*]');
    ndjson();
    action('reuse').click();
    expect(records()).toBeNull();
    const batch = document.querySelector<HTMLDialogElement>('.batch-dialog[open]')!;
    batch.querySelector<HTMLButtonElement>('[data-start]')!.click();
    await vi.waitFor(() => expect(batch.querySelector('[data-summary]')?.textContent).toContain('成功 4'));
    batch.querySelector<HTMLButtonElement>('[data-copy]')!.click();
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(['c\nd', 0, null, true]);
    expect(app.input).toBe(original);
  });

  it('在纯 JSON 表示有歧义时阻止提取，单独提取元组会提示类型变化', () => {
    open("[{'t': (True, None)}, {1: 'x'}]", '$[*]');
    for (const name of ['copy', 'download', 'reuse', 'redact']) expect(action(name).disabled).toBe(true);
    expect(preview().value).toBe('');
    expect(records().textContent).toContain('第 2 个匹配项含非字符串键');
    action('close').click();
    search('/0/t');
    extract().click();
    expect(records().querySelector('.records__notice')?.textContent).toContain('1 个 Python 元组');
    expect(JSON.parse(preview().value)).toEqual([[true, null]]);
  });

  it('查询等待中、无匹配、语法错误和上次输出都不允许提取', () => {
    open('{"x":1}', '$.none');
    expect(records()).toBeNull();
    search('$.x');
    expect(extract().disabled).toBe(false);
    input().value = '$[';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    expect(extract().disabled).toBe(true);
    search('$[');
    expect(extract().disabled).toBe(true);
    explorer().close();
    open('{"bad":}', '$.x');
    expect(extract().disabled).toBe(true);
    expect(explorer().textContent).toContain('上次结果仅供查看');
    expect(records()).toBeNull();
  });

  it('后台输入变化、选取范围变化时禁止沿用旧预览', () => {
    open('[1,2]', '$[*]');
    search('/0');
    action('copy').click();
    expect(writeText).not.toHaveBeenCalled();
    expect(preview().value).toBe('');
    expect(records().textContent).toContain('已变更');
    action('close').click();
    extract().click();
    app.setInput('{"new":true}');
    action('reuse').click();
    expect(action('copy').disabled).toBe(true);
    expect(app.input).toBe('{"new":true}');
  });
});

describe('提取结果脱敏', () => {
  const redaction = () => document.querySelector<HTMLDialogElement>('.redact[open]')!;
  const masked = () => redaction().querySelector<HTMLTextAreaElement>('.redact__preview')!;
  const copy = () => redaction().querySelector<HTMLButtonElement>('.redact__copy')!;

  it('从未截短的完整命中集合生成 JSON 副本，无需复制原始敏感值', () => {
    const original = '{"session":"outside","rows":[{"token":"' + 'x'.repeat(15000) + '"},{"token":"end","id":2}]}';
    open(original, '$.rows[*]');
    expect(preview().value).not.toContain('"end"');
    action('redact').click();
    expect(JSON.parse(masked().value)).toEqual([{ token: '[已脱敏]' }, { token: '[已脱敏]', id: 2 }]);
    expect(writeText).not.toHaveBeenCalled();
    expect(redaction().querySelector('.redact__download')?.textContent).toBe('下载 .json');
    copy().click();
    expect(writeText).toHaveBeenCalledWith(masked().value);
    expect(app.input).toBe(original);
    expect(preview().value).toContain('xxxx');
  });

  it('逐行格式直接脱敏，不读取预览文本。切换提取格式后旧预览动作失效', () => {
    const original = '[{"token":"A","n":1.20},{"phone":"B","n":9007199254740993}]';
    open(original, '$[*]');
    ndjson();
    preview().value = '不能作为原文';
    action('redact').click();
    expect(masked().value).toBe('{"token":"[已脱敏]","n":1.20}\n{"phone":"[已脱敏]","n":9007199254740993}\n');
    expect(redaction().querySelector('.redact__download')?.textContent).toBe('下载 .ndjson');
    expect(redaction().querySelector('.redact__notice')?.textContent).toContain('2 项');
    records().querySelector<HTMLButtonElement>('[role=group] button')!.click();
    copy().click();
    expect(copy().disabled).toBe(true);
    expect(masked().value).toBe('');
    expect(writeText).not.toHaveBeenCalled();
    expect(app.input).toBe(original);
  });
});

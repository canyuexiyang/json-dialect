// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import { readEmbeddedJson } from '../../src/ui/stringExplorer.js';

let app: AppController;
const writeText = vi.fn(async (_text: string) => {});
const el = () => document.querySelector<HTMLDialogElement>('dialog.structure-explorer[open]')!;
const input = () => el().querySelector<HTMLInputElement>('input[type=search]')!;
const field = (id: string) => el().querySelector<HTMLElement>('.structure-explorer__' + id)!;
const button = (name: string) => Array.from(el().querySelectorAll('button')).find(b => b.textContent === name)!;
const editor = (pane = 'In') => EditorView.findFromDOM(document.getElementById('editor' + pane)!)!;
function selected(pane = 'In') {
  const view = editor(pane);
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
}
function open(text: string) {
  app.setInput(text);
  document.getElementById('btnExplorer')!.click();
}
function search(text: string) {
  input().value = text;
  input().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function escape() {
  el().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  writeText.mockClear();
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

describe('分层查看字符串', () => {
  it('逐层返回保留选中项与查询，按层复制和回溯原文，重复键不串位', () => {
    const value = '{"a":-0,"a":9007199254740993,"s":"\\u0041"}';
    const doc = JSON.stringify({ rows: [{ payload: 'other' }, { payload: JSON.stringify({ body: value }) }] });
    open(doc);
    search('$..payload');
    button('下一项').click();
    field('inspect').click();
    expect(field('layer').textContent).toContain('$.rows[1].payload');
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    search('/body');
    field('inspect').click();
    search('$.a');
    button('下一项').click();
    expect(selected()).toBe('9007199254740993');
    button('复制值').click();
    expect(writeText).toHaveBeenLastCalledWith('9007199254740993');
    search('/s');
    button('复制节点').click();
    expect(writeText).toHaveBeenLastCalledWith('"\\u0041"');
    const escaped = (s: string) => JSON.stringify(s).slice(1, -1);
    expect(selected()).toBe(escaped(escaped('"\\u0041"')));
    escape();
    expect(input().value).toBe('/body');
    expect(field('layer').textContent).toContain('第 1 层');
    field('outer').click();
    expect(input().value).toBe('$..payload');
    expect(field('position').textContent).toBe('2 / 2');
    expect(field('layer').hidden).toBe(true);
    expect(app.input).toBe(doc);
  });

  it('内层严格读取，拒绝容错、注释与并列值，原文和查询均保留', () => {
    const doc = JSON.stringify({ rows: ['{id:1}', "{'a':1}", '[1,]', '{"a":1}{"b":2}', '{"x":1//x\n}', ''] });
    open(doc);
    for (let index = 0; index < 6; index++) {
      search('/rows/' + index);
      field('inspect').click();
      expect(field('status').textContent).toContain('严格 JSON');
      expect(input().value).toBe('/rows/' + index);
      expect(field('layer').hidden).toBe(true);
    }
    expect(app.input).toBe(doc);
  });

  it('仅明确点击才用完整本层替换输入，一次撤销回到原始混合换行和前缀', () => {
    const inner = ' \r\n{"n":1.2300e+10,"n":2}\r ';
    const original = 'INFO {\r\n "data":' + JSON.stringify(inner) + ',\r "id":2\n}';
    app.setInput(original);
    document.querySelector<HTMLButtonElement>('#prefixHintBox button')!.click();
    document.getElementById('btnExplorer')!.click();
    search('$.data');
    field('inspect').click();
    search('$..n');
    expect(selected()).toBe('1.2300e+10');
    field('reuse').click();
    expect(el()).toBeNull();
    expect(app.input).toBe(inner);
    expect(undo(editor())).toBe(true);
    expect(app.input).toBe(original);
  });

  it('内层表格、提取、脱敏仅查看内层，不附带外层其他字段', () => {
    const doc = JSON.stringify({ password: 'sensitive', content: '[{"x":1},{"x":2}]' });
    open(doc);
    search('/content');
    field('inspect').click();
    expect(field('table').hidden).toBe(false);
    search('$[*].x');
    field('extract').click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog.records[open]')!;
    expect(JSON.parse(dialog.querySelector('textarea')!.value)).toEqual([1, 2]);
    dialog.close();
    field('redact').click();
    const redaction = document.querySelector<HTMLDialogElement>('dialog.redact[open]')!;
    expect(redaction.textContent).toContain('当前字符串');
    expect(redaction.textContent).not.toContain('sensitive');
    expect(app.input).toBe(doc);
  });

  it('Python 字符串存在无法验证的转义，明确只定位外层，不会猜相似值的位置', () => {
    const literal = "'{\"id\": \\x31}'";
    open("{'payload': " + literal + ", 'id': 1}");
    search('/payload');
    field('inspect').click();
    search('/id');
    expect(field('value').textContent).toBe('1');
    button('定位外层').click();
    expect(selected()).toBe(literal);
  });

  it('过期会话阻止替换与复制', () => {
    open('{"payload":"[1,2]"}');
    search('/payload');
    field('inspect').click();
    app.setInput('{"changed":true}');
    field('reuse').click();
    button('复制节点').click();
    expect(writeText).not.toHaveBeenCalled();
    expect(app.input).toBe('{"changed":true}');
    expect(field('status').textContent).toContain('文档已变更');
  });

  it('标量不提供全文替换，字符串最多进入六层', () => {
    let value = '1';
    for (let i = 0; i < 7; i++) value = JSON.stringify(value);
    open(JSON.stringify({ nested: value }));
    search('/nested');
    for (let i = 1; i <= 6; i++) {
      field('inspect').click();
      expect(field('layer').textContent).toContain('第 ' + i + ' 层');
      expect(field('reuse').hidden).toBe(true);
    }
    field('inspect').click();
    expect(field('status').textContent).toContain('6 层');
    expect(field('layer').textContent).toContain('第 6 层');
  });

  it('超出阅读预算前先拒绝', () => {
    const done = vi.fn();
    readEmbeddedJson('1'.repeat(1_000_001), done);
    expect(done).toHaveBeenCalledWith({ ok: false, message: expect.stringContaining('100 万') });
  });
});

describe('Java 外壳查看', () => {
  it('可在输入和输出之间切换，解码后按原位置选中，光标路径仍不猜测内层', () => {
    const inner = '{"id":42,"id":9007199254740993,"s":"\\u0041"}';
    const raw = ' \r\n' + JSON.stringify(inner).replace('42', '\\u00342') + ' ';
    open(raw);
    const selector = el().querySelector('select')!;
    expect(Array.from(selector.options).map(o => o.textContent)).toEqual(['输入（解码）', '输出（解码）']);
    search('$.id');
    expect(selected()).toBe('\\u00342');
    expect(document.getElementById('pathText')?.textContent).toContain('不支持路径定位');
    selector.value = '1';
    selector.dispatchEvent(new Event('change'));
    button('下一项').click();
    expect(selected('Out')).toBe('9007199254740993');
    button('定位原文').click();
    expect(document.activeElement).toBe(editor('Out').contentDOM);
  });
});

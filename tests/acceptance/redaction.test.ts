// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import { MASK } from '../../src/core/redaction.js';

let app: AppController;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
const dialog = () => document.querySelector<HTMLDialogElement>('.redact[open]')!;
const preview = () => dialog().querySelector<HTMLTextAreaElement>('.redact__preview')!;
const status = () => dialog().querySelector('[role=status]')!.textContent!;
const area = (what: string) => dialog().querySelector<HTMLTextAreaElement>('[data-' + what + ']')!;
const group = (value: string) => dialog().querySelector<HTMLInputElement>('input[value="' + value + '"]')!;
const action = (key: string) => dialog().querySelector<HTMLButtonElement>('.redact__' + key)!;
const control = (id: string) => document.getElementById(id) as HTMLButtonElement;

function open(text: string) {
  app.setInput(text);
  control('moreActions').click();
  control('btnRedact').click();
}

function update(which: 'fields' | 'paths', value: string, composing = false) {
  const field = area(which);
  field.value = value;
  field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: composing }));
}

function escape(element: HTMLElement) {
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

function query(path: string) {
  const field = document.querySelector<HTMLInputElement>('#structure-query')!;
  field.value = path;
  field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('panel'), { surface: 'panel' });
  await app.init('');
});

afterEach(() => {
  for (const popup of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).reverse()) popup.close();
  app.setInput('');
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('脱敏预览 · 只导出本次处理的副本', () => {
  it('展示完整 JSON 和匹配统计，绝不回显已遮盖值或读取被篡改的预览', () => {
    const text = '{"session":{"key":"SENSITIVE"},"EMAIL":"secret@example.invalid","id":9007199254740993,"id":2,"ok":true}';
    open(text);
    const expected = preview().value;
    expect(dialog().textContent).not.toContain('SENSITIVE');
    expect(expected).not.toContain('SENSITIVE');
    expect(expected).not.toContain('secret@example.invalid');
    expect(expected).toContain('9007199254740993');
    expect(status()).toContain('替换 2 处');
    expect(dialog().querySelector('.redact__notice')?.textContent).toContain('重复键');
    expect(writeText).not.toHaveBeenCalled();
    preview().value = text;
    action('copy').click();
    expect(writeText).toHaveBeenLastCalledWith(expected);
    expect(app.input).toBe(text);
    expect(app.output).toContain('SENSITIVE');
    expect(JSON.stringify(app.snapshotState())).not.toContain(MASK);
    escape(preview());
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(control('moreActions'));
  });

  it('不命中时不显示原文，精确字段生效；切换或撤销规则清空结果', async () => {
    open('{"user":"SENSITIVE","id":32}');
    expect(preview().value).toBe('');
    expect(action('copy').disabled).toBe(true);
    expect(action('download').disabled).toBe(true);
    update('fields', 'user');
    await vi.waitFor(() => expect(preview().value).toContain(MASK));
    expect(preview().value).not.toContain('SENSITIVE');
    update('fields', 'User');
    expect(preview().value).toBe('');
    action('copy').click();
    expect(writeText).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(area('fields').getAttribute('aria-invalid')).toBe('true'));
    expect(status()).toContain('第 1 行');
    action('reset').click();
    expect(area('fields').value).toBe('');
    expect(action('download').disabled).toBe(true);
    expect(status()).toContain('尚未匹配');
  });

  it('自定义路径编辑中、语法错误、任一规则未匹配均不导出旧结果', async () => {
    open('{"pwd":true,"n":"SENSITIVE","profile":{"a":1}}');
    update('paths', '/n', true);
    expect(preview().value).toBe('');
    expect(action('show').disabled).toBe(true);
    area('paths').dispatchEvent(new Event('compositionend'));
    await vi.waitFor(() => expect(status()).toContain('替换 2 处'));
    expect(preview().value).not.toContain('SENSITIVE');
    update('paths', '/n\n$.bad');
    await vi.waitFor(() => expect(area('paths').getAttribute('aria-invalid')).toBe('true'));
    expect(status()).toContain('路径第 2 行');
    expect(preview().value).toBe('');
    expect(action('copy').disabled).toBe(true);
    update('paths', '$[');
    await vi.waitFor(() => expect(status()).toContain('第 1 行'));
    expect(action('download').disabled).toBe(true);
    area('paths').value = '';
    group('secret').click();
    expect(status()).toContain('尚未匹配');
    group('secret').click();
    expect(JSON.parse(preview().value)).toEqual({ pwd: MASK, n: 'SENSITIVE', profile: { a: 1 } });
  });

  it('规则与结果只在本次弹窗内有效，词表关闭后焦点回到查看按钮', async () => {
    const text = '{"phone":"demo","privateLabel":"value"}';
    open(text);
    update('fields', 'privateLabel');
    group('device').click();
    await vi.waitFor(() => expect(status()).toContain('替换 2 处'));
    action('keys').click();
    const list = document.querySelector<HTMLElement>('.redact-keys')!;
    expect(list.textContent).toContain('accessToken');
    expect(list.textContent).not.toContain('privateLabel');
    escape(list);
    expect(document.activeElement).toBe(action('keys'));
    escape(dialog());
    open(text);
    expect(group('device').checked).toBe(true);
    expect(area('fields').value).toBe('');
    expect(status()).toContain('替换 1 处');
    expect(document.querySelectorAll('.redact')).toHaveLength(1);
  });

  it('从结构查询带入全体匹配项，支持重复键，退出后仍可继续查询', () => {
    app.setInput('{"data":[{"v":"a","v":"b"},{"v":"c"}],"other":true}');
    control('btnExplorer').click();
    query('$.data[*].v');
    const trigger = document.querySelector<HTMLButtonElement>('.structure-explorer__redact')!;
    expect(trigger.textContent).toBe('脱敏匹配项');
    trigger.click();
    expect(area('paths').value).toBe('$.data[*].v');
    expect(status()).toContain('替换 3 处');
    expect(preview().value.match(/\[已脱敏\]/g)).toHaveLength(3);
    expect(preview().value).toContain('"other": true');
    action('reset').click();
    expect(area('paths').value).toBe('$.data[*].v');
    escape(area('paths'));
    expect(document.activeElement).toBe(trigger);
    query('/other');
    expect(document.querySelector('.structure-explorer__value')?.textContent).toBe('true');
  });

  it('不同来源遵守键转换边界，有歧义的输入不允许直接分享', () => {
    control('tabConvert').click();
    open("{1: 'one', 'password': 'SENSITIVE'}");
    expect(status()).toContain('非字符串键');
    expect(action('copy').disabled).toBe(true);
    const select = dialog().querySelector('select')!;
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change'));
    expect(JSON.parse(preview().value)).toEqual({ 1: 'one', password: MASK });
    expect(action('copy').disabled).toBe(false);
    expect(app.input).toContain('SENSITIVE');
  });

  it('错误态不沿用上次结果。原文变化后即使弹窗仍在，也清空旧值并阻止手动复制', () => {
    open('{"token":"SENSITIVE","ok":true}');
    expect(action('copy').disabled).toBe(false);
    app.setInput('{"bad":}');
    const event = new Event('copy', { bubbles: true, cancelable: true });
    preview().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(preview().value).toBe('');
    expect(action('copy').disabled).toBe(true);
    expect(action('download').disabled).toBe(true);
    expect(status()).toContain('已变更');
    escape(dialog());
    control('btnRedact').click();
    expect(dialog()).toBeNull();
    expect(document.querySelector('.action-feedback')?.textContent).toContain('成功处理');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('命令入口会先处理尚在防抖的内容，转义工作区隐藏入口', () => {
    const editor = EditorView.findFromDOM(control('editorIn'))!;
    editor.dispatch({ changes: { from: 0, insert: '{"pwd":1}' } });
    control('btnCommands').click();
    const search = document.querySelector<HTMLInputElement>('.cmdhelp__search')!;
    search.value = '脱敏';
    search.dispatchEvent(new Event('input'));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(status()).toContain('替换 1 处');
    escape(dialog());
    control('tabEscape').click();
    expect(control('btnRedact').hidden).toBe(true);
  });
});

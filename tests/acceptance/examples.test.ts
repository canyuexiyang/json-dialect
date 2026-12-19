// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import type { EditorHandle } from '../../src/ui/editor.js';
import { mountShell } from '../../src/ui/shell.js';
import { DOCUMENT_EXAMPLES, ESCAPE_EXAMPLES, TOOL_EXAMPLES, quickExamples } from '../../src/ui/sampleData.js';

let app: AppController;
const write = vi.fn(async (_text: string) => {});
const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = (selector: string) => get(selector).click();
const key = (key: string, isComposing = false) =>
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing }));
const search = () => get<HTMLInputElement>('.examples input');
const filter = (text: string) => {
  search().value = text;
  search().dispatchEvent(new Event('input'));
};

beforeEach(async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: write } });
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('panel'), { surface: 'panel' });
  await app.init('', { compact: true });
});
afterEach(() => {
  for (const dialog of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).reverse()) dialog.close();
  get('.cmp__foot button')?.click();
  const editors = app as unknown as { in: EditorHandle; out: EditorHandle };
  editors.in.destroy();
  editors.out.destroy();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  write.mockClear();
});

it.each(Object.entries(quickExamples))('空白输入可试用 %s，清空后恢复自动识别', (id, input) => {
  click('[data-example=' + id + ']');
  expect(app.input).toBe(input);
  expect(get<HTMLSelectElement>('#fmtSelect').value).toBe(id);
  expect(app.output).not.toBe('');
  expect(document.activeElement).toBe(get('#editorIn .cm-content'));
  click('#btnClear');
  expect(get('.sel__value').textContent).toBe('自动识别');
});

it.each(DOCUMENT_EXAMPLES)('格式化页按示例实际执行 $title', item => {
  click('[data-example=library]');
  click('#example-' + item.id);
  expect(get('.examples__samples pre').textContent).toBe(item.input);
  expect(write).not.toHaveBeenCalled();
  click('.examples__start');
  expect(get('.examples')).toBeNull();
  expect(app.input).toBe(item.input);
  if (item.id === 'comma') expect(get('#btnCopy')).toHaveProperty('disabled', true);
  else if (item.id !== 'log') expect(app.output).not.toBe('');
  switch (item.id) {
    case 'orders': case 'pointer': {
      const viewport = get('.structure-explorer__viewport');
      expect(viewport.getAttribute('role')).toBe('listbox');
      expect(viewport.textContent).toContain(item.id === 'orders' ? '102' : '46.00');
      break;
    }
    case 'table': expect(get('.record-table[open]')).not.toBeNull(); break;
    case 'extract': expect(get('.records[open]')).not.toBeNull(); break;
    case 'payload':
      expect(get('.structure-explorer__layer').hidden).toBe(false);
      expect(get('.structure-explorer__viewport').textContent).toContain('uid');
      break;
    case 'redact':
      expect(get<HTMLTextAreaElement>('.redact__preview').value).not.toContain('示例凭据');
      expect(get('.redact [role=status]').textContent).toContain('替换 2 处');
      break;
    case 'duplicates': expect(get('.review[open]')).not.toBeNull(); break;
    case 'map': expect(get('.type-batch[open]')).not.toBeNull(); break;
    case 'log': expect(get('#prefixHintBox')).not.toBeNull(); break;
  }
});

it.each(ESCAPE_EXAMPLES)('转义示例实际执行 $title', item => {
  app.switchTab('escape');
  click('[data-example=library]');
  click('#example-' + item.id);
  key('Enter');
  if (item.id === 'steps') {
    expect(app.input).toBe('');
    click('.escape-flow__start');
    expect(get<HTMLTextAreaElement>('.escape-flow textarea').value).toBe('{"name":"张三","id":9007199254740993}');
  } else {
    expect(app.input).toBe(item.input);
    const results: Record<string, string> = {
      quotes: String.raw`他说：\"Hello!\"\n下一行`, layer: '{"data":"{\\"ok\\":true}"}',
      url: '中文 JSON', form: 'C++ & JSON', base64: '你好', base64url: '😀',
    };
    expect(app.output).toBe(results[item.id]);
  }
});

it.each(TOOL_EXAMPLES)('独立窗口 $title 不触碰现有输入，关闭后焦点回到原入口', item => {
  app.setInput('{"private":42}');
  click('#moreActions');
  click('#btnExamples');
  click('#example-' + item.id);
  if (item.action?.kind === 'compare') {
    click('.examples__right');
    expect(write).toHaveBeenCalledWith(item.action.right);
    click('.examples__start');
    const values = Array.from(document.querySelectorAll<HTMLTextAreaElement>('.cmp__inputs textarea'), el => el.value);
    expect(values).toEqual([item.input, item.action.right]);
  } else if (item.action?.kind === 'batch') {
    click('.examples__start');
    expect(get<HTMLSelectElement>('.batch-dialog [data-mode]').value).toBe(item.action.mode);
    expect(get('.batch-dialog [data-replace]').hidden).toBe(true);
  }
  key('Escape');
  expect(document.activeElement).toBe(get('#moreActions'));
  expect(app.input).toBe('{"private":42}');
});

it('仅载入跳过查询；支持多关键词、方向键、中文输入法和无结果恢复', () => {
  app.switchTab('convert');
  click('[data-example=library]');
  expect(document.activeElement).toBe(search());
  key('ArrowUp');
  expect(search().getAttribute('aria-activedescendant')).toBe('example-compare');
  filter('没有这个例子');
  expect(search().getAttribute('aria-expanded')).toBe('false');
  key('Enter');
  expect(app.input).toBe('');
  filter('id 订单 JSONpath');
  expect(search().getAttribute('aria-activedescendant')).toBe('example-orders');
  key('Enter', true);
  expect(app.input).toBe('');
  click('.examples__load');
  expect(app.input).toContain('"orders"');
  expect(get('dialog[open]')).toBeNull();
});

it.each(['    \r\n', '{"work":1}'])('即使只有空白也不允许覆盖已有原文 %j', text => {
  app.setInput(text);
  expect(get('#emptyHints').hidden).toBe(true);
  click('[data-example=json]');
  click('#btnExamples');
  expect(get('.examples__start')).toHaveProperty('disabled', true);
  key('Enter');
  click('.examples__load');
  click('.examples__copy');
  expect(write).toHaveBeenCalledWith(DOCUMENT_EXAMPLES[0].input);
  expect(app.input).toBe(text);
});

it('浏览示例期间输入版本已变化，旧的载入操作失效', () => {
  click('[data-example=library]');
  app.setInput('{"updated":true}');
  click('.examples__start');
  expect(app.input).toBe('{"updated":true}');
  expect(get('.examples__start')).toHaveProperty('disabled', true);
});

it('转义区有原文时仍可试用多步示例，工具与原文互不干扰', () => {
  app.switchTab('escape');
  app.setInput('keep+this');
  click('#btnExamples');
  key('Enter');
  click('.escape-flow__start');
  expect(get<HTMLTextAreaElement>('.escape-flow textarea').value).toContain('张三');
  expect(app.input).toBe('keep+this');
});

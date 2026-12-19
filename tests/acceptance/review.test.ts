// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';

let app: AppController;
let editors: { in: EditorHandle; out: EditorHandle };
let dom: ReturnType<typeof mountShell>;

beforeEach(async () => {
  document.body.innerHTML = '<main id="app"></main>';
  dom = mountShell('tab');
  app = new AppController(dom, { surface: 'tab' });
  await app.init('', { compact: true });
  editors = app as unknown as typeof editors;
});

afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  document.body.replaceChildren();
});

function click(selector: string): void {
  document.querySelector<HTMLButtonElement>(selector)!.click();
}

const review = () => click('.fixbar__review');
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.review__item'));
function selection() {
  const { state } = editors.in.view;
  const { from, to } = state.selection.main;
  return { from, text: state.sliceDoc(from, to) };
}

it('首次与本次按原文位置精确选中，日志前缀、CRLF 和转义拼写不影响定位', () => {
  const text = 'INFO [worker] {"键":7,\r\n\t"\\u952e":8}';
  app.setInput(text);
  click('#prefixHintBox button');
  const output = app.output;
  expect(output).toContain('"键": 7');
  review();
  const duplicate = rows().find(item => item.dataset.kind === 'duplicate')!;
  expect(duplicate.querySelector('code')!.textContent).toBe('"键": 7 → "\\u952e": 8');
  click('.review__item[data-kind="duplicate"] .review__locate');
  expect(selection()).toEqual({ from: text.indexOf('"键"'), text: '"键"' });
  review();
  click('.review__item[data-kind="duplicate"] .review__locate:last-child');
  expect(selection()).toEqual({ from: text.indexOf('"\\u952e"') - 1, text: '"\\u952e"' });
  expect(app.output).toBe(output);
  expect(app.input).toBe(text);
  review();
  click('.review__item[data-kind="fix"] .review__locate');
  expect(selection().text).toBe('INFO [worker] ');
});

it('转换冲突优先提示，分组筛选且内容仅作为文本渲染', () => {
  app.switchTab('convert');
  app.setInput("{1:'<img src=x>', '1':'后一个', 'x':'a','x':'b'}");
  expect(dom.fixbar.querySelector('.fixbar__summary')?.textContent).toMatch(/^转换后键名冲突 1 处/);
  review();
  expect(document.querySelector('.review img')).toBeNull();
  click('.review [data-category="collision"]');
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain('<img src=x>');
  expect(rows()[0].textContent).toContain('后一个');
  click('.review [data-category="duplicate"]');
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("'x'");
  click('.review [data-category="fix"]');
  expect(rows()[0].textContent).toContain('非字符串键');
});

it('展开摘要仅建有限预览，检查列表分页可到达最后一条并恢复空检索', () => {
  const input = '{' + Array.from({ length: 73 }, (_, i) => '"field":' + i).join(',') + '}';
  app.setInput(input);
  click('.fixbar__summary');
  expect(document.querySelector('.fixbar__summary')?.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('.fixbar__detail')?.textContent).toContain('field');
  review();
  expect(rows()).toHaveLength(30);
  click('.review footer button:last-child');
  click('.review footer button:last-child');
  expect(rows()).toHaveLength(12);
  expect(rows().at(-1)?.textContent).toContain('72');
  const search = document.querySelector<HTMLInputElement>('.review__search')!;
  search.value = 'absent';
  search.dispatchEvent(new Event('input'));
  expect(rows()).toHaveLength(0);
  click('.review__empty button');
  expect(search.value).toBe('');
  expect(document.activeElement).toBe(search);
  expect(rows()).toHaveLength(30);
});

it('普通修正可定位到被移除的尾逗号，且不改原文', () => {
  app.switchTab('convert');
  app.setInput("{'a':1,}");
  review();
  click('.review__locate');
  expect(selection()).toEqual({ text: ',', from: 6 });
  expect(app.input).toBe("{'a':1,}");
});

it('输入或选项已经变化时不跳到错误文档', () => {
  app.setInput('{"a":1,"a":2}');
  review();
  app.setInput('{"changed":true}');
  click('.review__locate');
  expect(document.querySelector('.review__status')?.textContent).toContain('已更新');
  expect(selection().text).toBe('');
  expect(app.input).toBe('{"changed":true}');
});

it('解码的 Java 键仅展示内层位置，不出现近似的定位按钮', () => {
  app.switchTab('convert');
  app.setInput(JSON.stringify('{"a":1,"a":2}'));
  dom.fmtSelect.value = 'java';
  dom.fmtSelect.dispatchEvent(new Event('change', { bubbles: true }));
  review();
  expect(rows()[0].textContent).toContain('解码后');
  expect(document.querySelector('.review__locate')).toBeNull();
});

it('重复的错误转义分别定位到各自反斜杠，双向标记在诊断内显示为可读码点', () => {
  app.switchTab('convert');
  const text = '{"x":"🍀\\q\\q\t", "a\u202eb":1, "a\u202eb":2}';
  app.setInput(text);
  review();
  const all = document.querySelector('.review')!.textContent;
  expect(all).not.toContain('\u202e');
  expect(all).toContain('U+202E');
  expect(all).toContain('U+0009');
  const repairs = rows().filter(el => el.textContent.includes('无效字符串转义'));
  expect(repairs).toHaveLength(2);
  repairs[1].querySelector<HTMLButtonElement>('.review__locate')!.click();
  expect(selection()).toEqual({ from: text.lastIndexOf('\\q'), text: '\\q' });
  expect(app.input).toBe(text);
});

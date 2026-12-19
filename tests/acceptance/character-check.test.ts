// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';

let app: AppController;
let editors: { in: EditorHandle; out: EditorHandle };
const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = (selector: string) => find(selector).click();
const open = () => click('#btnCharacters');
const write = vi.fn(async (_value: string) => {});

beforeEach(async () => {
  document.body.innerHTML = '<main id="app"></main>';
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: write } }));
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('', { compact: true });
  editors = app as unknown as typeof editors;
});

afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  write.mockClear();
});

function set(selector: string, value: string, event = 'change'): void {
  const el = find<HTMLInputElement>(selector);
  el.value = value;
  el.dispatchEvent(new Event(event, { bubbles: true }));
}

function key(selector: string, key: string): void {
  find(selector).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

it('按码点、写法、类别查找并跳到 CRLF 和 emoji 后的确切位置，始终保留原始输入', () => {
  const text = '{\r\n"x":"\u200b",\r\t"y":"🍪\u200B\\u200b\\\\u200B\u202e"\n}';
  app.setInput(text);
  open();
  expect(find('.chars__summary').textContent).toContain('混合换行 · CRLF 1 · LF 1 · CR 1 · Tab 1');
  expect(find('.chars__counts').textContent).toBe('实际 3 处 · 转义 1 处 · 显示 3 组');
  set('.chars__filter input', 'u+200B', 'input');
  expect(find('.chars__list').childElementCount).toBe(2);
  set('.chars__filter select', 'escaped');
  expect(find('.chars__context mark').textContent).toBe('\\u200b');
  expect(find('.chars__context').textContent).not.toContain('\u202e');
  key('.chars__filter input', 'ArrowDown');
  expect(document.activeElement).toBe(find('.chars__list'));
  key('.chars__list', 'Enter');
  expect(editors.in.getSelectedText()).toBe('\\u200b');
  expect(find('.chars')).toBeNull();
  open();
  set('.chars__filter select', 'bidi');
  expect(find('.chars__detail h3').textContent).toContain('U+202E');
  click('.chars__locate');
  expect(editors.in.getSelectedText()).toBe('\u202e');
  expect(app.input).toBe(text);
});

it('密集出现时能直接输入序号，越界回到原位，切换位置会清除上一项复制结果', async () => {
  app.setInput('"' + '\u200b'.repeat(750) + '"');
  open();
  set('.chars__nav input', '510');
  expect(find('.chars__coordinates').textContent).toContain('偏移 510');
  expect(find('.chars__context').textContent!.length).toBeLessThanOrEqual(60);
  set('.chars__nav input', '751');
  expect(find<HTMLInputElement>('.chars__nav input').value).toBe('510');
  click('.chars__copy');
  await vi.waitFor(() => expect(find('.chars__status').textContent).toContain('已复制'));
  expect(write).toHaveBeenCalledWith('\\u200B');
  click('.chars__prev');
  expect(find('.chars__status').textContent).not.toContain('已复制');
  click('.chars__next');
  click('.chars__locate');
  expect(editors.in.view.state.selection.main.from).toBe(510);
  expect(editors.in.getSelectedText()).toBe('\u200b');
});

it('分组按页渲染并能跨页按键导航，可从空筛选状态恢复', () => {
  app.setInput(JSON.stringify(Array.from({ length: 76 }, (_, i) => String.fromCodePoint(0xe0100 + i))));
  open();
  expect(find('.chars__list').childElementCount).toBe(32);
  key('.chars__list', 'PageDown');
  expect(find('.chars__pages span').textContent).toBe('2 / 3');
  key('.chars__list', 'End');
  expect(find('.chars__list').childElementCount).toBe(12);
  expect(find('.chars__list [aria-selected=true]').id).toBe('char-option-75');
  key('.chars__list', 'ArrowUp');
  expect(find('.chars__list').getAttribute('aria-activedescendant')).toBe('char-option-74');
  click('.chars__pages button');
  expect(find('.chars__list').getAttribute('aria-activedescendant')).toBe('char-option-32');
  set('.chars__filter input', 'no results', 'input');
  expect(find('.chars__list').hidden).toBe(true);
  expect(find<HTMLButtonElement>('.chars__locate').disabled).toBe(true);
  expect(find('.chars__empty').textContent).toContain('没有匹配');
  set('.chars__filter input', '\\udb40\\udd4b', 'input');
  expect(find('.chars__list').childElementCount).toBe(1);
  click('.chars__locate');
  expect(editors.in.getSelectedText()).toBe('\u{e014b}');
});

it('显式副本覆盖整篇而非当前筛选。预览截断和 textarea 换行归一化都不影响复制', async () => {
  const text = '{\r\n "k\u202E":-0.00e7,\r"k\u202E":"\u200b' + 'x'.repeat(25_000) + '\u00a0"\n}';
  app.setInput(text);
  open();
  set('.chars__filter select', 'bidi');
  click('.chars__export');
  expect(find('.char-export [role=status]').textContent).toContain('仅预览开头');
  find<HTMLTextAreaElement>('.char-export textarea').value = 'partial';
  click('.char-export__copy');
  expect(write).toHaveBeenCalledWith(text.replaceAll('\u202E', '\\u202E').replace('\u200b', '\\u200B').replace('\u00a0', '\\u00A0'));
  expect(app.input).toBe(text);
  key('.char-export', 'Escape');
  expect(document.activeElement).toBe(find('.chars__export'));
  key('.chars', 'Escape');
  expect(find('.chars')).toBeNull();
});

it('原文不满足严格 JSON 时仅标准输出可生成副本，并能定位该输出', () => {
  app.switchTab('convert');
  app.setInput("{'name': 'a\u00a0b'}");
  open();
  expect(find('.chars__export').hidden).toBe(true);
  set('.chars header select', '1');
  expect(find('.chars__export').hidden).toBe(false);
  click('.chars__locate');
  expect(editors.out.getSelectedText()).toBe('\u00a0');
  expect(editors.in.getSelectedText()).toBe('');
  open();
  expect(find<HTMLSelectElement>('.chars header select').selectedIndex).toBe(1);
});

it('内容改变后旧副本不允许复制，旧位置不能跳到新文档', () => {
  app.setInput('{"x":"a\u00a0b"}');
  open();
  click('.chars__export');
  app.setInput('{"x":"new"}');
  click('.char-export__copy');
  expect(find('.char-export [role=status]').textContent).toContain('已更新');
  expect(find<HTMLTextAreaElement>('.char-export textarea').value).toBe('');
  expect(write).not.toHaveBeenCalled();
  key('.char-export', 'Escape');
  click('.chars__locate');
  expect(find('.chars__status').textContent).toContain('已更新');
  expect(editors.in.getSelectedText()).toBe('');
});

it('空输入、普通文本和转义工作区都可检查，不能误触发 JSON 导出', () => {
  open();
  expect(find('.chars__empty').textContent).toContain('未发现');
  expect(find('.chars__export').hidden).toBe(true);
  key('.chars', 'Escape');
  app.switchTab('escape');
  app.setInput('注释 <img src=no>\u202e');
  open();
  expect(find('.chars img')).toBeNull();
  expect(find('.chars__context').textContent).toContain('<img src=no>');
  expect(find('.chars__export').hidden).toBe(true);
});

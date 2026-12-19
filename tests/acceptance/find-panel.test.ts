// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { undo, redo } from '@codemirror/commands';
import '../setup/cm6-jsdom.js';
import { findDocument, type FindRequest } from '../../src/core/find.js';
import { createEditor, type EditorHandle } from '../../src/ui/editor.js';
import { closeFind, moveFind } from '../../src/ui/findPanel.js';

let editor: EditorHandle;
const search = () => document.querySelector<HTMLInputElement>('input[name=search]')!;
const replace = () => document.querySelector<HTMLInputElement>('input[name=replace]')!;
const text = (cls: string) => document.querySelector('.jd-find__' + cls)?.textContent;
const button = (name: string) => document.querySelector<HTMLButtonElement>('button[name="' + name + '"]')!;
const click = (name: string) => button(name).click();
const type = (value: string, input = search()) => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (name: string, shift = false) =>
  search().dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey: shift, bubbles: true, cancelable: true }));
const open = (doc: string, readOnly = false) => {
  editor = createEditor(document.body, { doc, readOnly });
  editor.openSearch();
};
const settle = () => vi.advanceTimersByTime(150);

class TestWorker extends EventTarget {
  static created: TestWorker[] = [];
  terminate = vi.fn();
  request!: FindRequest;
  constructor() {
    super();
    TestWorker.created.push(this);
  }
  postMessage(request: FindRequest) { this.request = structuredClone(request); }
  finish() { this.dispatchEvent(new MessageEvent('message', { data: findDocument(this.request) })); }
}

beforeEach(() => {
  vi.useFakeTimers();
  TestWorker.created = [];
});
afterEach(() => {
  editor?.destroy();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('普通查找区分字面换行与真实换行，显示计数和上下一处序号，Escape 归还焦点', () => {
  open('A\\nB\nC\\n');
  expect(document.activeElement).toBe(search());
  type('\\n');
  settle();
  expect(text('count')).toBe('2 处');
  key('Enter');
  expect(editor.getSelectedText()).toBe('\\n');
  expect(text('count')).toBe('1/2');
  key('Enter', true);
  expect(text('count')).toBe('2/2');
  click('options');
  click('escapes');
  click('next');
  expect(editor.getSelectedText()).toBe('\n');
  expect(text('count')).toBe('1/1');
  key('Escape');
  expect(search()).toBeNull();
  expect(editor.view.hasFocus).toBe(true);
});

it('只读输出不渲染替换入口，允许全选和多选复制', () => {
  open('id ID iD', true);
  expect(replace()).toBeNull();
  expect(button('edit')).toBeNull();
  type('id');
  click('options');
  click('caseSensitive');
  settle();
  expect(text('count')).toBe('1 处');
  click('caseSensitive');
  click('select');
  expect(editor.getSelectedText()).toBe('id\nID\niD');
  expect(editor.view.hasFocus).toBe(true);
  expect(editor.getDoc()).toBe('id ID iD');
});

it('单次替换未命中时仅定位，命中后移动到下一处，全部替换可单步撤销', () => {
  open('ab ab ab');
  type('ab');
  click('edit');
  type('XY', replace());
  click('replace');
  expect(editor.getSelectedText()).toBe('ab');
  expect(editor.getDoc()).toBe('ab ab ab');
  click('replace');
  expect(editor.getDoc()).toBe('XY ab ab');
  expect(editor.getSelectedText()).toBe('ab');
  expect(editor.view.state.selection.main.from).toBe(3);
  click('replaceAll');
  expect(editor.getDoc()).toBe('XY XY XY');
  expect(text('notice')).toContain('2 处');
  expect(undo(editor.view)).toBe(true);
  expect(editor.getDoc()).toBe('XY ab ab');
  expect(undo(editor.view)).toBe(true);
  expect(editor.getDoc()).toBe('ab ab ab');
});

it('相邻多处替换逐个保留插入的 CR、CRLF 和未替换的换行，支持撤销重做', () => {
  const source = 'aXX\r\nX\nb\rX';
  open(source);
  type('X');
  click('options');
  click('escapes');
  click('edit');
  type('i\\r\\nJ\\r', replace());
  click('replaceAll');
  const expected = source.replaceAll('X', 'i\r\nJ\r');
  expect(editor.getDoc()).toBe(expected);
  expect(undo(editor.view)).toBe(true);
  expect(editor.getDoc()).toBe(source);
  expect(redo(editor.view)).toBe(true);
  expect(editor.getDoc()).toBe(expected);
});

it('Ctrl+F 带入跨行选区，重开可复用条件，面板关闭后清除标记', () => {
  open('a\\n\r\nb\na\\n\r\nb');
  closeFind(editor.view);
  editor.selectRange(0, 5);
  editor.openSearch();
  expect(search().value).toBe('a\\\\n\\nb');
  settle();
  expect(text('count')).toBe('1/2');
  click('next');
  expect(text('count')).toBe('2/2');
  closeFind(editor.view);
  expect(document.querySelector('.cm-searchMatch')).toBeNull();
  moveFind(editor.view, 'next');
  expect(text('count')).toBe('1/2');
});

it('全选上限与整批替换上限分别生效，不会悄悄只执行前一部分', () => {
  open('a'.repeat(20_001));
  type('a');
  click('options');
  click('select');
  expect(text('notice')).toContain('1000');
  expect(editor.getSelectedText()).toBe('');
  click('edit');
  click('replaceAll');
  expect(text('notice')).toContain('2 万');
  expect(editor.getDoc()).toBe('a'.repeat(20_001));
});

it('正则线程返回前修改条件、替换词、原文或选区，过期结果无权替换', () => {
  vi.stubGlobal('Worker', TestWorker);
  open('a1 a2');
  type('a(\\d)');
  click('options');
  click('regexp');
  click('edit');
  type('b$1', replace());
  click('replaceAll');
  const first = TestWorker.created.at(-1)!;
  expect(first.request.action).toBe('replaceAll');
  type('c$1', replace());
  expect(first.terminate).toHaveBeenCalledOnce();
  first.finish();
  click('replaceAll');
  const second = TestWorker.created.at(-1)!;
  type('a(1)');
  second.finish();
  expect(second.terminate).toHaveBeenCalledOnce();
  click('replaceAll');
  const third = TestWorker.created.at(-1)!;
  editor.selectRange(0, 2);
  third.finish();
  expect(text('notice')).toContain('选区已变化');
  expect(editor.getDoc()).toBe('a1 a2');
  click('replaceAll');
  const fourth = TestWorker.created.at(-1)!;
  editor.setDoc('a1 a3');
  fourth.finish();
  expect(fourth.terminate).toHaveBeenCalledOnce();
  expect(editor.getDoc()).toBe('a1 a3');
  click('replaceAll');
  TestWorker.created.at(-1)!.finish();
  expect(editor.getDoc()).toBe('c1 a3');
  expect(undo(editor.view)).toBe(true);
  expect(editor.getDoc()).toBe('a1 a3');
});

it('工作区切换和关闭清理线程，查找条件随输入工作区恢复', () => {
  vi.stubGlobal('Worker', TestWorker);
  open('ok1');
  type('ok\\d');
  click('options');
  click('regexp');
  click('edit');
  type('changed', replace());
  click('replaceAll');
  const first = TestWorker.created.at(-1)!;
  const snapshot = editor.view.state;
  editor.activate('ok2');
  expect(first.terminate).toHaveBeenCalledOnce();
  first.finish();
  expect(editor.getDoc()).toBe('ok2');
  expect(search()).toBeNull();
  editor.activate('ok1', snapshot);
  expect(search().value).toBe('ok\\d');
  expect(replace().value).toBe('changed');
  click('replaceAll');
  const second = TestWorker.created.at(-1)!;
  click('close');
  second.finish();
  expect(second.terminate).toHaveBeenCalledOnce();
  expect(editor.getDoc()).toBe('ok1');
});

it('线程超时会停止，失效线程与缺少 Worker 时均不会直接执行用户正则', () => {
  vi.stubGlobal('Worker', TestWorker);
  open('abc');
  type('a');
  click('options');
  click('regexp');
  click('edit');
  click('replaceAll');
  vi.advanceTimersByTime(2501);
  expect(text('notice')).toContain('超时');
  expect(TestWorker.created).toHaveLength(1);
  TestWorker.created[0].finish();
  expect(editor.getDoc()).toBe('abc');
  vi.stubGlobal('Worker', undefined);
  click('replaceAll');
  expect(text('notice')).toContain('线程');
  expect(editor.getDoc()).toBe('abc');
});

it('超过 10 万码元的纯文本也交给线程执行，失败时回退到普通文本查找', () => {
  vi.stubGlobal('Worker', TestWorker);
  open('x'.repeat(100_000) + 'end');
  type('end');
  key('Enter');
  expect(TestWorker.created).toHaveLength(1);
  TestWorker.created[0].dispatchEvent(new Event('error', { cancelable: true }));
  expect(editor.getSelectedText()).toBe('end');
  expect(text('count')).toBe('1/1');
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { copyText } from '../../src/ui/clipboard.js';
import { createEditor, type EditorHandle } from '../../src/ui/editor.js';

let editor: EditorHandle | undefined;
beforeEach(() => {
  document.body.innerHTML = '<main></main>';
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'execCommand');
  document.body.replaceChildren();
});

/** 调用 CodeMirror 实际用于 copy、cut 和拖出的过滤器，不依赖 jsdom 的 selection 实现。 */
function copied(handle: EditorHandle): string {
  const { state } = handle.view;
  const plain = state.selection.ranges.filter(r => !r.empty).map(r => state.sliceDoc(r.from, r.to)).join(state.lineBreak);
  return state.facet(EditorView.clipboardOutputFilter).reduce((text, filter) => filter(text, state), plain);
}

it.each([false, true])('输入和只读编辑器在混合换行中按原文复制选区，readOnly=%s', readOnly => {
  const text = 'first\r\n甲\r乙\n🧭\r\nlast';
  editor = createEditor(document.querySelector('main')!, { doc: text, readOnly });
  editor.selectRange(0, editor.view.state.doc.length, false);
  expect(copied(editor)).toBe(text);
  editor.selectRange(6, editor.view.state.doc.length - 2, false);
  expect(copied(editor)).toBe('甲\r乙\n🧭\r\nla');
  editor.setDoc('new\rview\r\nvalue');
  editor.selectRange(0, editor.view.state.doc.length, false);
  expect(copied(editor)).toBe('new\rview\r\nvalue');
  expect(editor.getDoc()).toBe('new\rview\r\nvalue');
});

it('多个选区内部各自恢复换行，选区之间仍按编辑器规则分隔', () => {
  editor = createEditor(document.querySelector('main')!, { doc: 'a\r\nb\nc\rd' });
  editor.view.dispatch({
    selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
  });
  expect(copied(editor)).toBe('a\r\nb\nc\rd');
  expect(editor.getSelectedText()).toBe('a\r\nb\nc\rd');
});

it('备用复制在最上层模态框中获取焦点，保留 CRLF 后再恢复按钮焦点', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) } });
  document.body.innerHTML = '<dialog><button>底层</button></dialog><dialog><button>复制</button></dialog>';
  const [under, top] = Array.from(document.querySelectorAll('dialog'));
  under.showModal();
  top.showModal();
  const trigger = top.querySelector('button')!;
  trigger.focus();
  const setData = vi.fn();
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { setData } });
  let container: Element | null = null;
  document.execCommand = vi.fn(() => {
    const active = document.activeElement!;
    container = active.closest('dialog');
    active.dispatchEvent(event);
    return true;
  });
  expect(await copyText('row1\r\nrow2\rrow3')).toMatchObject({ ok: true, method: 'exec-command' });
  expect(container).toBe(top);
  expect(setData).toHaveBeenCalledWith('text/plain', 'row1\r\nrow2\rrow3');
  expect(event.defaultPrevented).toBe(true);
  expect(document.querySelector('textarea')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('无法聚焦临时文本框时禁止复制此前的无关选择', async () => {
  vi.stubGlobal('navigator', {});
  document.execCommand = vi.fn().mockReturnValue(true);
  const stub = vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(() => {});
  try {
    const res = await copyText('new');
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  } finally {
    stub.mockRestore();
  }
});

it('不可无损复制的代理项不写入剪贴板，原始转义仍可复制', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(await copyText('\ud800')).toMatchObject({ ok: false, method: 'unsupported' });
  expect(writeText).not.toHaveBeenCalled();
  expect((await copyText('"\\ud800"')).ok).toBe(true);
  expect(writeText).toHaveBeenCalledWith('"\\ud800"');
});

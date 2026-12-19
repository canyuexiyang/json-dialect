// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { foldEffect, foldedRanges } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { locate, pathIrFor, resolveSegments, valueTextOf } from '../../src/core/path.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function editor(id = 'editorIn'): EditorView {
  return EditorView.findFromDOM(element(id))!;
}

function cursor(offset: number, id?: string): void {
  editor(id).dispatch({ selection: { anchor: offset } });
}

function button(id: string): HTMLButtonElement {
  return element<HTMLButtonElement>(id);
}

function navigate(id: string): void {
  button(id).click();
}

let app: AppController;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

beforeEach(async () => {
  document.body.innerHTML = '<main id="app"></main>';
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('');
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('结构导航与复制', () => {
  it('按重复键及其祖先的出现顺序定位值，保留相同的显示路径', async () => {
    const text = '{"foo":{"item":1},"foo":{"item":99}}';
    const ir = pathIrFor(text, 'json')!;
    const hit = locate(ir, text, text.indexOf('99'))!;
    expect(hit.path).toBe('$.foo.item');
    expect(valueTextOf(resolveSegments(ir, hit.segments)!)).toBe('99');
    app.setInput(text);
    cursor(text.indexOf('99'));
    navigate('pathCopyValue');
    expect(writeText).toHaveBeenLastCalledWith('99');
    navigate('pathFindKey');
    const selection = editor().state.selection.main;
    expect(editor().state.sliceDoc(selection.from, selection.to)).toBe('1');
    navigate('pathCopyValue');
    expect(writeText).toHaveBeenLastCalledWith('1');
  });

  it('重复键的同级移动以当前出现次数为准，空字符串可复制', () => {
    const text = '{"foo":1,"foo":99,"foo":""}';
    app.setInput(text);
    cursor(text.indexOf('99'));
    navigate('pathNext');
    expect(editor().state.sliceDoc(editor().state.selection.main.from, editor().state.selection.main.to)).toBe('""');
    navigate('pathCopyValue');
    expect(writeText).toHaveBeenLastCalledWith('');
    expect(button('pathNext').disabled).toBe(true);
    navigate('pathPrev');
    navigate('pathCopyValue');
    expect(writeText).toHaveBeenLastCalledWith('99');
  });

  it('从同级导航、高亮、复制特殊键路径，再导航到根复制有效结构', () => {
    const text = String.raw`{"foo":1,"a.b\n":["aa","b\tb"]}`;
    app.setInput(text);
    cursor(text.indexOf('1'));
    navigate('pathNext');
    expect(element('pathText').textContent).toBe(String.raw`$['a.b\n']`);
    const { from, to } = editor().state.selection.main;
    expect(text.slice(from, to)).toBe(String.raw`["aa","b\tb"]`);
    navigate('pathCopy');
    expect(writeText).toHaveBeenLastCalledWith(String.raw`$['a.b\n']`);
    navigate('pathCopyValue');
    expect(JSON.parse(writeText.mock.lastCall![0])).toEqual(['aa', 'b\tb']);
    expect(button('pathFindKey').disabled).toBe(true);
    expect(button('pathFindKey').textContent).toContain('1');
    navigate('pathParent');
    expect(element('pathText').textContent).toBe('$');
    expect(button('pathParent').disabled).toBe(true);
    expect(button('pathCopyValue').disabled).toBe(false);
    navigate('pathCopyValue');
    expect(JSON.parse(writeText.mock.lastCall![0])).toEqual(JSON.parse(text));
  });

  it('按所在窗格和当前文档版本刷新路径', () => {
    app.setInput('{"old":1}');
    cursor(2);
    expect(element('pathText').textContent).toBe('$.old');
    const out = editor('editorOut');
    cursor(out.state.doc.length, 'editorOut');
    expect(button('pathCopy').disabled).toBe(true);
    cursor(2);
    const view = editor();
    const next = '{"replacement":2}';
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, selection: { anchor: next.length } });
    expect(button('pathCopy').disabled).toBe(true);
    app.run(next);
    expect(button('pathCopy').disabled).toBe(true);
    expect(element('pathText').textContent).not.toContain('old');
  });

  it('输出定位上限按 Unicode 码点判定', () => {
    const text = '{"astral":"' + '😀'.repeat(500010) + '"}';
    app.setInput(text);
    const output = editor('editorOut').state.doc;
    expect(output.length).toBeGreaterThan(1_000_000);
    cursor(6, 'editorOut');
    expect(element('pathText').textContent).toBe('$.astral');
    expect(button('pathCopy').disabled).toBe(false);
  });

  it('导航进入折叠区并按前缀后的正确偏移选择值', () => {
    const text = 'INFO event {\n  "id": "first",\n  "nested": {\n    "id": "second"\n  }\n}';
    app.setInput(text);
    element<HTMLButtonElement>('prefixHintBox').querySelector('button')!.click();
    const view = editor();
    cursor(text.indexOf('first'));
    const from = text.indexOf('{', text.indexOf('"nested"')) + 1;
    const to = text.indexOf('}', from);
    view.dispatch({ effects: foldEffect.of({ from, to }) });
    navigate('pathFindKey');
    const selected = view.state.selection.main;
    expect(text.slice(selected.from, selected.to)).toBe('"second"');
    expect(foldedRanges(view.state).size).toBe(0);
  });

  it('日志前缀与 CRLF 同时出现时按编辑器坐标定位', () => {
    const text = 'INFO event\r\n{\r\n  "first": 1,\r\n  "second": "target"\r\n}';
    app.setInput(text);
    element<HTMLButtonElement>('prefixHintBox').querySelector('button')!.click();
    const view = editor();
    const displayed = view.state.doc.toString();
    cursor(displayed.indexOf('1'));
    expect(element('pathText').textContent).toBe('$.first');
    navigate('pathNext');
    const { from, to } = view.state.selection.main;
    expect(displayed.slice(from, to)).toBe('"target"');
    expect(element('pathText').textContent).toBe('$.second');
  });

  it('自动复制失败时选择完整路径和原始字符串值', async () => {
    const path = '$.' + 'branch'.repeat(30);
    app.setInput(`{"${path.slice(2)}":"full value"}`);
    cursor(2);
    element('pathText').textContent = '$…branch';
    writeText.mockRejectedValue(new Error('Clipboard unavailable'));
    navigate('pathCopy');
    await vi.waitFor(() => {
      const selected = document.querySelector<HTMLTextAreaElement>('dialog[open] textarea');
      expect(selected?.value).toBe(path);
      expect(selected?.selectionEnd).toBe(path.length);
    });
    document.querySelector('dialog[open] .structure-copy__close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    navigate('pathCopyValue');
    await vi.waitFor(() => {
      const selected = document.querySelector<HTMLTextAreaElement>('dialog[open] textarea');
      expect(selected?.value).toBe('full value');
      expect(selected?.selectionEnd).toBe('full value'.length);
    });
  });
  it('超长路径仅裁剪显示窗口，完整路径仍可复制且不拆分代理对', () => {
    const name = 'a'.repeat(5000) + '🧭' + 'z'.repeat(4093);
    app.setInput(JSON.stringify({ [name]: 0 }));
    cursor(2);
    const visible = element('pathText').textContent!;
    expect(visible.startsWith('$…')).toBe(true);
    expect(visible.length).toBeLessThanOrEqual(4098);
    expect(visible).not.toMatch(/^\$…[\udc00-\udfff]/);
    navigate('pathCopy');
    expect(writeText).toHaveBeenLastCalledWith("$['" + name + "']");
  });

});

// @vitest-environment jsdom
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { ensureSyntaxTree, foldable, language } from '@codemirror/language';
import { afterEach, describe, expect, it } from 'vitest';
import '../setup/cm6-jsdom.js';
import { computeStats } from '../../src/core/index.js';
import { sourceCoordinates } from '../../src/core/path.js';
import { createEditor, type EditorHandle } from '../../src/ui/editor.js';
import { originalInsertions } from '../../src/ui/findState.js';

let editor: EditorHandle;
function open(doc: string, lang: 'java' | 'json' | 'python' = 'java') {
  const host = document.createElement('main');
  document.body.append(host);
  editor = createEditor(host, { doc, lang });
  return editor.view;
}

afterEach(() => {
  editor?.destroy();
  document.body.replaceChildren();
});

function check(text: string) {
  expect(editor.getDoc() === text, '编辑后的逐字原文').toBe(true);
  expect(editor.getStats()).toEqual(computeStats(text));
}

describe('大文档局部编辑', () => {
  it.each(['\n', '\r', '\r\n', '混合'])('多光标事务、换行原始计划、多次撤销和重做与全量计算等价（%j）', ending => {
    let text = Array.from({ length: 1300 }, (_, i) =>
      '字🍐_' + i + '_'.repeat(80) + (ending === '混合' ? ['\n', '\r\n', '\r'][i % 3] : ending)).join('');
    const view = open(text);
    let seed = 1853;
    const random = (limit: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % limit;
    for (let i = 0; i < 60; i++) {
      const previous = text;
      const coordinates = sourceCoordinates(text);
      const edits = Array.from({ length: 4 }, (_, k) => {
        const from = k * 25000 + random(24980);
        const insert = '<' + ['\r\n', '\n', '🍏', '🌾\r🌾\n', '\udc00', '字', '\ud800', '\r'][random(8)] + '>';
        return { from, to: from + random(18), insert };
      });
      for (const { from, to, insert } of edits.slice().reverse()) {
        text = text.slice(0, coordinates.toSource(from)) + insert + text.slice(coordinates.toSource(to));
      }
      view.dispatch({
        changes: edits,
        annotations: [originalInsertions.of(edits), isolateHistory.of('full')],
      });
      check(text);
      if (i % 10 === 0) {
        expect(undo(view)).toBe(true);
        check(previous);
        expect(redo(view)).toBe(true);
        check(text);
      }
    }
    expect(editor.view.state.doc.length).toBeGreaterThan(100000);
  });

  it('边界上合并与拆开代理对、组合 CRLF，源字符数及行数正确', () => {
    const suffix = 'x'.repeat(101000);
    const original = '\ud840!\udc00\r!\n' + suffix;
    const view = open(original);
    view.dispatch({ changes: [{ from: 1, to: 2 }, { from: 4, to: 5 }] });
    check('\ud840\udc00\r\n' + suffix);
    view.dispatch({ changes: [{ from: 1, insert: '!' }, { from: 3, insert: '!' }], annotations: isolateHistory.of('full') });
    check(original);
    expect(undo(view)).toBe(true);
    check('\ud840\udc00\r\n' + suffix);
    expect(undo(view)).toBe(true);
    check(original);
  });

  it('大量独立更改、超长替换和工作区恢复仍逐字对应', () => {
    const original = 'a_\r\n'.repeat(35000);
    const view = open(original);
    view.dispatch({ changes: Array.from({ length: 300 }, (_, i) => ({ from: i * 3, insert: '1' })) });
    const next = '1a_\r\n'.repeat(300) + original.slice(300 * 4);
    check(next);
    const saved = view.state;
    editor.activate('b\rc\n');
    check('b\rc\n');
    editor.setDoc('\r'.repeat(35000));
    check('\r'.repeat(35000));
    editor.activate(next, saved);
    check(next);
    expect(undo(view)).toBe(true);
    check(original);
  });

  it.each(['json', 'python', 'java'] as const)('超长单行不做全文括号扫描，缩短、切页或撤销会恢复 %s', lang => {
    const small = '{"n":2}';
    // 右括号落在编辑器的虚拟视区外，仅检查左括号处的标记。
    const long = '{"v":"' + 'x'.repeat(200001) + '"}';
    const view = open(small, lang);
    const marks = () => view.dom.querySelectorAll('.cm-matchingBracket,.cm-nonmatchingBracket').length;
    expect(marks()).toBeGreaterThan(0);
    editor.setDoc(long);
    expect(marks()).toBe(0);
    const saved = view.state;
    editor.activate(small);
    expect(marks()).toBeGreaterThan(0);
    editor.activate(long, saved);
    expect(marks()).toBe(0);
    expect(undo(view)).toBe(true);
    expect(marks()).toBeGreaterThan(0);
    editor.activate(long);
    expect(marks()).toBe(0);
    editor.setDoc(small);
    expect(marks()).toBeGreaterThan(0);
  });

  it.each(['json', 'python'] as const)('超长单行停止语言解析，加换行、缩短或撤销时即时恢复 %s', lang => {
    const text = '{"key":"' + 'a'.repeat(200001) + '"}';
    const view = open(text, lang);
    expect(view.state.facet(language)).toBeNull();
    editor.setHighlight(false);
    view.dispatch({ changes: { from: 1, insert: '\n' } });
    expect(view.state.facet(language)).not.toBeNull();
    check('{\n' + text.slice(1));
    expect(undo(view)).toBe(true);
    expect(view.state.facet(language)).toBeNull();
    check(text);
    editor.setDoc('{\n  "nested": [2, 3]\n}');
    expect(view.state.facet(language)).not.toBeNull();
    expect(ensureSyntaxTree(view.state, view.state.doc.length, 150)).toBeTruthy();
    expect(foldable(view.state, 0, 1)).toBeTruthy();
    editor.setDoc(text);
    expect(view.state.facet(language)).toBeNull();
    editor.setLang('java');
    editor.setDoc('{\na\n}');
    expect(view.state.facet(language)).toBeNull();
    editor.setLang(lang);
    expect(view.state.facet(language)).not.toBeNull();
  });
});

it('编辑器标记方向字符和零宽空格，保留组合表情与复制原文，移除后无残留', () => {
  const doc = '👩‍🔬\u200B甲\u202E乙\u202C\u2060';
  const view = open(doc);
  const labels = () => Array.from(view.dom.querySelectorAll('.cm-specialChar'), mark => mark.getAttribute('aria-label'));
  expect(labels()).toEqual(['U+200B · 零宽空格', 'U+202E · 从右至左覆盖', 'U+202C · 结束方向格式', 'U+2060 · 单词连接符']);
  editor.selectRange(0, doc.length, false);
  expect(editor.getSelectedText()).toBe(doc);
  editor.setDoc('👩‍🔬🇨🇳');
  expect(labels()).toEqual([]);
});

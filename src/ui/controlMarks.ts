import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type EditorView, type ViewUpdate } from '@codemirror/view';
import { characterName, codeLabel } from '../core/unicode.js';

// 保留 CM6 的控制字符标记，补充方向嵌入、结束方向格式和连接空格。
// 不替换文字连接符、表情组合和变体选择符。原文和复制内容不经过装饰。
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff\ufff9-\ufffc]/g;

class ControlMark extends WidgetType {
  constructor(private code: number) { super(); }
  override eq(other: ControlMark): boolean { return this.code === other.code; }
  override toDOM(): HTMLElement {
    const mark = document.createElement('span');
    const label = codeLabel(this.code) + ' · ' + characterName(this.code);
    mark.className = 'cm-specialChar';
    mark.textContent = this.code < 32 ? String.fromCharCode(0x2400 + this.code) : '•';
    mark.title = label;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', label);
    return mark;
  }
  override ignoreEvent(): boolean { return false; }
}

const marks = new Map<number, Decoration>();

/** 正则只扫描可见片段。对超长单行直接从光标位置向后匹配会一直扫到行末。 */
function visibleMarks(view: EditorView) {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (const match of text.matchAll(CONTROLS)) {
      const cp = match[0].charCodeAt(0);
      let mark = marks.get(cp);
      if (!mark) {
        mark = Decoration.replace({ widget: new ControlMark(cp) });
        marks.set(cp, mark);
      }
      builder.add(from + match.index, from + match.index + 1, mark);
    }
  }
  return builder.finish();
}

export const controlMarks = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations = visibleMarks(view); }
  update(change: ViewUpdate) {
    if (change.docChanged || change.viewportChanged) this.decorations = visibleMarks(change.view);
  }
}, { decorations: plugin => plugin.decorations });

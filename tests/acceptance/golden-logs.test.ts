// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorView } from '@codemirror/view';
import '../setup/cm6-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

function readSample(name: string, suffix: 'in.txt' | 'out.json'): string {
  return readFileSync(`samples/golden/${name}.${suffix}`, 'utf8');
}

function editor(id: 'editorIn' | 'editorOut'): EditorView {
  return EditorView.findFromDOM(document.getElementById(id)!)!;
}

function confirmPrefix(): void {
  document.querySelector<HTMLButtonElement>('#prefixHintBox button')!.click();
}

let app: AppController;

beforeEach(async () => {
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('');
});

afterEach(() => { document.body.innerHTML = ''; });

describe('黄金日志样本的实际工作区', () => {
  it('确认真实日志前缀后，按输入原文坐标定位中文、点号和长整数', () => {
    const input = readSample('log_json_path', 'in.txt');
    app.setInput(input);
    expect(app.output).toBe('');
    confirmPrefix();
    expect(app.input).toBe(input);
    const source = editor('editorIn');
    expect(source.state.doc.toString()).toBe(input);
    source.dispatch({ selection: { anchor: input.indexOf('上海') } });
    expect(document.getElementById('pathText')?.textContent).toBe("$.request['billing.address']['城市']");
    document.querySelector<HTMLButtonElement>('#pathNext')!.click();
    const { from, to } = source.state.selection.main;
    expect(input.slice(from, to)).toBe('9223372036854775807');
    expect(document.getElementById('pathText')?.textContent).toBe("$.request['billing.address'].sequence");
  });

  it('确认 Java 日志后从转换结果导航，拒绝把带尾部文本的片段当作完整主体', () => {
    const input = readSample('log_java_thread', 'in.txt');
    app.switchTab('convert');
    app.setTarget('json');
    app.setInput(input);
    expect(app.output).toBe('');
    confirmPrefix();
    expect(JSON.parse(app.output)).toEqual(JSON.parse(readSample('log_java_thread', 'out.json')));
    const output = editor('editorOut');
    output.dispatch({ selection: { anchor: output.state.doc.toString().indexOf('杭州') } });
    expect(document.getElementById('pathText')?.textContent).toBe('$.order.city');

    app.setInput(input.trimEnd() + ' cost=32ms');
    expect(document.getElementById('prefixHintBox')).toBeNull();
    expect(app.output).toBe('');
  });
});

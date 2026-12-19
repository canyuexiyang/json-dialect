// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { undo } from '@codemirror/commands';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';
import { processWorker, type WorkerRequest } from '../../src/ui/processTransfer.js';

const workers: Deferred[] = [];
class Deferred extends EventTarget {
  request!: WorkerRequest;
  terminate = vi.fn();
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(request: WorkerRequest) { this.request = structuredClone(request); }
  finish() { this.dispatchEvent(new MessageEvent('message', { data: processWorker(this.request) })); }
}

let app: AppController;
let editors: { in: EditorHandle; out: EditorHandle };
const selector = <T extends HTMLElement = HTMLElement>(name: string) => document.querySelector<T>(name)!;
const click = (name: string) => selector<HTMLButtonElement>(name).click();
const select = (name: string, value: string) => {
  const element = selector<HTMLSelectElement>(name);
  element.value = value;
  element.dispatchEvent(new Event('change', { bubbles: true }));
};
const output = () => selector<HTMLTextAreaElement>('.escape-flow textarea');
const blocked = () => ['copy', 'download', 'send'].every(id => selector<HTMLButtonElement>('.escape-flow__' + id).disabled);
const run = () => click('.escape-flow__start');
const example = '{"name":"张三","id":9007199254740993}';

beforeEach(async () => {
  workers.length = 0;
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('{"previous":1}', { compact: true });
  editors = app as unknown as typeof editors;
  expect(selector('#btnSteps').hidden).toBe(true);
  app.switchTab('escape');
});
afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('空输入使用明确标注的演示，查看任一步时不会误提交；发送到格式化可撤销', () => {
  click('#btnSteps');
  expect(selector('.escape-flow__plan p').textContent).toContain('示例');
  expect(blocked()).toBe(true);
  run();
  expect(app.input).toBe('');
  expect(output().value).toBe(example);
  expect(blocked()).toBe(false);
  select('.escape-flow__view select', '2');
  expect(output().value).toBe(JSON.stringify(example));
  expect(blocked()).toBe(true);
  select('.escape-flow__view select', '3');
  click('.escape-flow__send');
  expect(app.currentTab).toBe('format');
  expect(app.input).toBe(example);
  expect(app.output).toContain('9007199254740993');
  expect(undo(editors.in.view)).toBe(true);
  expect(app.input).toBe('{"previous":1}');
  app.switchTab('escape');
  expect(app.input).toBe('');
});

it('从本页当前配置初始化，编辑风格、方向、顺序与开关都会废弃旧预览', () => {
  app.setEscape('form', 'decode');
  app.setInput('a+b%2Bc');
  click('#btnSteps');
  run();
  expect(output().value).toBe('a b+c');
  select('.step-editor__style', 'url');
  expect(blocked()).toBe(true);
  expect(output().value).toBe('a+b%2Bc');
  run();
  expect(output().value).toBe('a+b+c');
  click('.step-editor__add');
  expect(blocked()).toBe(true);
  select('.step-editor__list li:nth-child(2) .step-editor__dir', 'encode');
  run();
  expect(output().value).toBe('a+b+c');
  click('.step-editor__list li:nth-child(2) .step-editor__flags label:first-child input');
  expect(blocked()).toBe(true);
  run();
  expect(output().value).toBe('"a+b+c"');
  click('.step-editor__down');
  expect(blocked()).toBe(true);
  expect(selector<HTMLSelectElement>('.step-editor__style').value).toBe('json');
  run();
  expect(output().value).toBe('a+b+c');
  click('.step-editor__remove');
  expect(blocked()).toBe(true);
  for (let i = 0; i < 9; i++) click('.step-editor__add');
  expect(document.querySelectorAll('.step-editor__list li')).toHaveLength(8);
  expect(selector<HTMLButtonElement>('.step-editor__add').disabled).toBe(true);
  expect(app.input).toBe('a+b%2Bc');
  expect(app.output).toBe('a b+c');
});

it('前一步预览截断时，精确定位错误的 Base64 字符，不交付前一步结果', () => {
  const first = 'QUJD'.repeat(4000) + '\r\n!xxx';
  app.setInput(encodeURIComponent(first));
  click('#btnSteps');
  select('.step-editor__preset', '1');
  run();
  expect(blocked()).toBe(true);
  expect(selector('.escape-flow [role=status]').textContent).toContain('第 2 步失败');
  expect(selector('.escape-flow__note').textContent).toContain('问题附近');
  expect(output().value.length).toBeLessThanOrEqual(12000);
  click('.escape-flow__locate');
  const field = output();
  expect(document.activeElement).toBe(field);
  expect(field.value.substring(field.selectionStart, field.selectionEnd)).toBe('!');
  select('.escape-flow__view select', '0');
  expect(selector('.escape-flow__locate').hidden).toBe(true);
  expect(blocked()).toBe(true);
  expect(selector('.step-editor__list li:nth-child(2)').classList.contains('is-error')).toBe(true);
});

it('停止、改选项、关闭时取消后台计算，迟到响应不会恢复导出', () => {
  vi.stubGlobal('Worker', Deferred);
  click('#btnSteps');
  run();
  expect(workers[0].request.kind).toBe('steps');
  expect(selector('.escape-flow').getAttribute('aria-busy')).toBe('true');
  click('.escape-flow__stop');
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[0].finish();
  expect(blocked()).toBe(true);
  run();
  select('.step-editor__preset', '3');
  workers[1].finish();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  expect(blocked()).toBe(true);
  run();
  workers[2].finish();
  expect(blocked()).toBe(false);
  run();
  selector('.escape-flow').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(workers[3].terminate).toHaveBeenCalledOnce();
  workers[3].finish();
  expect(document.querySelector('.escape-flow')).toBeNull();
});

it('主页面数据更新后禁止使用旧步骤结果，失败消息也不能恢复导出', () => {
  vi.stubGlobal('Worker', Deferred);
  click('#btnSteps');
  run();
  workers[0].dispatchEvent(new MessageEvent('message', { data: { kind: 'steps', result: { ok: true, output: '伪结果' } } }));
  expect(blocked()).toBe(true);
  expect(selector('.escape-flow [role=status]').textContent).toContain('不完整');
  run();
  workers[1].finish();
  app.setInput('updated');
  click('.escape-flow__send');
  expect(app.input).toBe('updated');
  expect(app.currentTab).toBe('escape');
  expect(blocked()).toBe(true);
  expect(selector('.escape-flow [role=status]').textContent).toContain('已改变');
});

it('合法空结果只能显式下载空文件，避免误清空目标输入和剪贴板', () => {
  app.setEscape('json', 'decode');
  app.setInput('""');
  click('#btnSteps');
  run();
  expect(selector<HTMLButtonElement>('.escape-flow__download').disabled).toBe(false);
  expect(selector<HTMLButtonElement>('.escape-flow__copy').disabled).toBe(true);
  expect(selector<HTMLButtonElement>('.escape-flow__send').disabled).toBe(true);
  expect(selector('.escape-flow [role=status]').textContent).toContain('空字符串');
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import { startProcessJob } from '../../src/ui/processJob.js';
import { processWorker, type WorkerRequest } from '../../src/ui/processTransfer.js';
import type { EditorHandle } from '../../src/ui/editor.js';

const workers: DeferredWorker[] = [];
class DeferredWorker extends EventTarget {
  request!: WorkerRequest;
  terminate = vi.fn();
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(request: WorkerRequest) {
    this.request = structuredClone(request);
  }
  finish() {
    const data = processWorker(this.request);
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

const large = '{"amount":9007199254740993,"paid":true}' + ' '.repeat(100_001);
let dom: ReturnType<typeof mountShell>;
let app: AppController;
let editors: { in: EditorHandle; out: EditorHandle };

beforeEach(async () => {
  workers.length = 0;
  vi.stubGlobal('Worker', DeferredWorker);
  document.body.innerHTML = '<main id="app"></main>';
  dom = mountShell('tab');
  app = new AppController(dom, { surface: 'tab' });
  await app.init('{"id":1}', { compact: true });
  editors = app as unknown as typeof editors;
});

afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('普通输入同步输出，大输入等待期间上次结果不可导出，完成后恢复按钮', () => {
  expect(workers).toHaveLength(0);
  app.setInput(large);
  expect(workers).toHaveLength(1);
  expect(dom.statusMsg.dataset.phase).toBe('processing');
  expect(dom.paneOut?.getAttribute('aria-busy')).toBe('true');
  expect(dom.btnConvert.textContent).toContain('停止');
  expect(dom.btnCopy.disabled && dom.btnDownload.disabled && dom.btnCompare?.disabled).toBe(true);
  expect(dom.staleBadge.hidden).toBe(false);
  expect(editors.out.getDoc()).toContain('"id"');
  expect(app.output).toBe('');
  workers[0].finish();
  expect(workers[0].terminate).toHaveBeenCalledTimes(1);
  expect(dom.btnCopy.disabled || dom.btnDownload.disabled || dom.btnCompare?.disabled).toBe(false);
  expect(dom.paneOut?.hasAttribute('aria-busy')).toBe(false);
  expect(dom.statusMsg.dataset.phase).toBe('ready');
  expect(app.output).toBe('{"amount": 9007199254740993, "paid": true}');
});

it('手动停止保留输入，已排队的完成消息也被丢弃，再处理可成功', () => {
  app.setInput(large);
  dom.btnConvert.click();
  expect(app.input).toBe(large);
  expect(dom.statusMsg.textContent).toContain('已停止');
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[0].finish();
  expect(app.output).toBe('');
  expect(dom.btnDownload.disabled).toBe(true);
  dom.btnConvert.click();
  workers[1].finish();
  expect(app.output).toContain('9007199254740993');
});

it('改输入和切工作区都不会提交旧计算或显示别处的内容', () => {
  app.setInput(large);
  app.setInput('{"paid":false}');
  workers[0].finish();
  expect(app.output).toBe('{"paid": false}');
  app.switchTab('convert');
  app.setInput(large);
  expect(editors.out.getDoc()).toBe('');
  app.switchTab('format');
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  workers[1].finish();
  expect(app.output).toBe('{"paid": false}');
  app.switchTab('convert');
  expect(editors.out.getDoc()).toBe('');
  workers[2].finish();
  expect(app.output).toContain("'paid': True");
});

it('用户开始输入的同一事务即终止旧任务，不等新防抖', () => {
  app.setInput(large);
  editors.in.setDoc('{"new":1}');
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[0].finish();
  expect(app.output).toBe('');
  dom.btnConvert.click();
  expect(app.output).toContain('"new"');
});

it('目标切换后仅最新选项生效', () => {
  app.switchTab('convert');
  app.setInput(large);
  app.setTarget('json');
  workers[1].finish();
  workers[0].finish();
  expect(app.output).toContain('"paid": true');
  expect(dom.btnDownload.textContent).toContain('.json');
});

it('转义使用独立的任务参数，异常消息不会恢复复制', () => {
  app.switchTab('escape');
  app.setEscape('base64', 'encode');
  app.setInput(large);
  workers[0].finish();
  expect(app.output).toBe(Buffer.from(large).toString('base64'));
  expect(dom.btnConvert.textContent).toBe('切换方向');
  app.setEscape('url', 'encode');
  workers[1].dispatchEvent(new Event('messageerror'));
  expect(dom.statusMsg.textContent).toContain('无法接收');
  expect(app.output).toBe('');
  expect(dom.btnCopy.disabled).toBe(true);
  workers[1].finish();
  expect(app.output).toBe('');
});

it('Worker 启动被阻止时仍能本地处理，运行错误不会反复重试', () => {
  app.setInput(large);
  workers[0].dispatchEvent(new ErrorEvent('error'));
  expect(app.output).toContain('9007199254740993');
  app.setInput(large);
  workers[1].dispatchEvent(new MessageEvent('message', { data: { kind: 'failed' } }));
  expect(dom.statusMsg.textContent).toContain('后台处理失败');
  expect(app.output).toBe('');
  expect(workers).toHaveLength(2);
  vi.stubGlobal('Worker', class { constructor() { throw new Error('unavailable'); } });
  app.setInput(large);
  expect(app.output).toContain('9007199254740993');
});

it('超时回收 Worker，超时后不接收结果', () => {
  vi.useFakeTimers();
  const success = vi.fn();
  const fail = vi.fn();
  startProcessJob({ kind: 'convert', text: large, options: {} }, success, fail);
  vi.advanceTimersByTime(8_000);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('超时'));
  workers[0].finish();
  expect(success).not.toHaveBeenCalled();
});

it('超长转义停止后可用原来的方向再次手动启动，无需快捷键', () => {
  vi.useFakeTimers();
  app.switchTab('escape');
  app.setEscape('base64', 'encode');
  app.setInput('a'.repeat(1_000_001));
  expect(workers).toHaveLength(0);
  const manual = () => document.querySelector<HTMLButtonElement>('#oversizeBox button');
  manual()!.click();
  vi.advanceTimersByTime(35);
  expect(dom.btnConvert.textContent).toBe('停止处理');
  dom.btnConvert.click();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(manual()).toBeTruthy();
  manual()!.click();
  vi.advanceTimersByTime(35);
  expect(workers[1].request).toMatchObject({ kind: 'escape', style: 'base64', dir: 'encode' });
  workers[1].dispatchEvent(new Event('messageerror'));
  expect(manual()).toBeTruthy();
});

it('数据不完整时不提交部分结果', () => {
  app.setInput(large);
  workers[0].dispatchEvent(new MessageEvent('message', { data: { kind: 'packed', records: new Uint32Array(0) } }));
  expect(dom.statusMsg.textContent).toContain('结果不完整');
  expect(dom.btnCopy.disabled).toBe(true);
  expect(app.output).toBe('');
});

it('路径预算耗尽时完整转换并提示，保留的覆盖须由用户主动清除', () => {
  app.switchTab('convert');
  app.setTarget('json');
  app.setInput('{"id":1}');
  const select = dom.typePanel.querySelector<HTMLSelectElement>('select.typedrop')!;
  select.value = 'string';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  expect(app.output).toContain('"id": "1"');
  const key = 'a'.repeat(4096);
  const source = '{"id":1,"' + key + '":[' + '0,'.repeat(4999) + '9007199254740993]}';
  app.setInput(source);
  expect(app.output).toBe('');
  expect(dom.btnCopy.disabled).toBe(true);
  const button = document.querySelector<HTMLButtonElement>('#suggestBox button')!;
  expect(button.textContent).toContain('清除类型覆盖');
  button.click();
  expect(app.output.replace(/\s/g, '')).toBe(source);
  expect(dom.fixbar.textContent).toContain('本次不提供类型调整');
  expect(dom.typePanel.hidden).toBe(true);
  expect(dom.btnCopy.disabled).toBe(false);
});

it('后台重排不传原输入和旧输出，密集调整的最新一次生效且不重建类型行', () => {
  app.switchTab('convert');
  app.setTarget('json');
  app.setInput(large);
  workers[0].finish();
  dom.typePanel.querySelector<HTMLButtonElement>('.typepanel__head')!.click();
  const select = dom.typePanel.querySelector<HTMLSelectElement>('select.typedrop')!;
  select.value = 'string';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  expect(workers[1].request).toMatchObject({ kind: 'render', document: { result: { output: '' } } });
  expect(workers[1].request).not.toHaveProperty('text');
  expect(dom.typePanel.hidden).toBe(false);
  expect(dom.btnCopy.disabled).toBe(true);
  app.toggleMinify();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  expect(workers[2].request).toMatchObject({ kind: 'render', options: { minify: true } });
  workers[2].finish();
  workers[1].finish();
  expect(app.output).toBe('{"amount":"9007199254740993","paid":true}');
  expect(dom.typePanel.querySelector('select.typedrop')).toBe(select);
  app.toggleCompact();
  expect(workers[3].request.kind).toBe('render');
  app.setInput('{"new":true}');
  expect(workers[3].terminate).toHaveBeenCalledOnce();
  workers[3].finish();
  expect(app.output).toContain('"new"');
  expect(dom.typePanel.textContent).not.toContain('amount');
});

it('手动处理超大输入后可直接重排。切换来源必须重新确认处理', () => {
  vi.useFakeTimers();
  app.setInput(large + ' '.repeat(1000000));
  document.querySelector<HTMLButtonElement>('#oversizeBox button')!.click();
  vi.advanceTimersByTime(35);
  workers[0].finish();
  app.toggleMinify();
  expect(workers[1].request.kind).toBe('render');
  workers[1].finish();
  expect(app.output).toBe(large.trim());
  app.toggleStrict();
  expect(document.querySelector('#oversizeBox button')).toBeTruthy();
  expect(workers).toHaveLength(2);
  expect(app.output).toBe('');
});

it('错误重排响应不恢复复制或继续使用已过期的面板', () => {
  app.switchTab('convert');
  app.setInput(large);
  workers[0].finish();
  app.toggleCompact();
  workers[1].dispatchEvent(new MessageEvent('message', { data: { kind: 'rendered', result: { output: '旧' } } }));
  expect(dom.statusMsg.textContent).toContain('结果不完整');
  expect(dom.typePanel.hidden).toBe(true);
  expect(dom.btnCopy.disabled).toBe(true);
  expect(app.output).toBe('');
  app.toggleCompact();
  expect(workers[2].request.kind).toBe('convert');
});

it('字段类型错误不会劝用户换格式，改回推断可恢复。输入改变时仍按新文本解析', () => {
  app.switchTab('convert');
  app.setTarget('json');
  app.setInput('{"id":"alpha"}');
  const select = dom.typePanel.querySelector<HTMLSelectElement>('select.typedrop')!;
  const choose = (value: string) => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  choose('number');
  expect(app.output).toBe('');
  expect(dom.btnCopy.disabled).toBe(true);
  expect(document.querySelector('#suggestBox')?.textContent ?? '').not.toContain('切换来源');
  expect(dom.typePanel.hidden).toBe(false);
  choose('infer');
  expect(app.output).toBe('{"id": "alpha"}');
  editors.in.setDoc('{"id":"beta"}');
  app.toggleMinify();
  expect(app.output).toBe('{"id":"beta"}');
});

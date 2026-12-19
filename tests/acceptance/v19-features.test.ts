// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { ActionRegistry } from '../../src/ui/actions.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

async function setup(surface: 'panel' | 'tab' = 'panel', initial = '') {
  document.body.innerHTML = '<main id="app"></main>';
  const dom = mountShell(surface);
  const app = new AppController(dom, { surface });
  await app.init(initial, { compact: false });
  return { dom, app };
}
function key(init: Partial<KeyboardEventInit> = {}) {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('v1.9.0 · FR-X 一致性与可发现性', () => {
  it('AC-177 键盘/按钮/命令浮层来自同一动作表', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const run = vi.spyOn(ActionRegistry.prototype, 'run');
    const { app, dom } = await setup('panel', '{"a":true}');
    expect(app.output).toBe('{\n  "a": true\n}');

    dom.btnCopy.click();
    expect(writeText).toHaveBeenCalledTimes(1);
    const shortcut = key({ altKey: true, code: 'KeyC', key: 'ç' });
    dom.btnCopy.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(2);

    dom.btnCopy.dispatchEvent(key({ altKey: true, code: 'KeyK', key: 'k' }));
    const command = document.querySelector<HTMLButtonElement>('#commandHelp #command-copy')!;
    expect(command.disabled).toBe(false);
    command.click();
    expect(document.getElementById('commandHelp')).toBeNull();
    expect(writeText.mock.calls).toEqual([[app.output], [app.output], [app.output]]);
    expect(run.mock.calls.filter(([id]) => id === 'copy')).toHaveLength(3);
  });

  it('AC-178 Alt+K 打开按区域过滤的帮助，Esc 关闭', async () => {
    await setup();
    document.dispatchEvent(key({ altKey: true, code: 'KeyK', key: 'k' }));
    const help = document.getElementById('commandHelp');
    expect(help).not.toBeNull();
    expect(help!.textContent).toContain('复制输出');
    expect((help as HTMLElement).getAttribute('role')).toBe('dialog');
    help!.dispatchEvent(key({ key: 'Escape' }));
    expect(document.getElementById('commandHelp')).toBeNull();
  });

  it('AC-178 按当前焦点区域过滤命令', async () => {
    const { dom, app } = await setup();
    expect(document.getElementById('commandHelp')).toBeNull();
    // 焦点落在输入 pane 内时，帮助应包含输入区动作
    dom.paneIn!.setAttribute('tabindex', '0');
    dom.paneIn!.focus();
    expect(document.activeElement).toBe(dom.paneIn);
    expect(app.actionRegion).toBe('input');
    // 直接调当前实例的入口：document keydown 监听器在多个测试间残留，会互相干扰
    (app as unknown as { openCommands(): void }).openCommands();
    const help = document.getElementById('commandHelp')!;
    expect(help.textContent).toContain('当前：输入区');
    expect(help.textContent).toContain('清空输入');
    help.dispatchEvent(key({ key: 'Escape' }));
  });

  it('AC-172 迟到交接遇到新输入被丢弃', async () => {
    const { app } = await setup('tab');
    app.setInput('{"mine":1}');
    app.inheritFromSession('{"theirs":2}', { tab: 'format' });
    expect(app.input).toBe('{"mine":1}');
  });

  it('AC-174 隐式重算经过闸门：切换档位不再直接 run 大文本', async () => {
    const { app } = await setup();
    const big = '{"a":1}' + ' '.repeat(1_000_001);
    app.setInput(big);
    const runSpy = vi.spyOn(app, 'run');
    app.toggleStrict();
    expect(runSpy).not.toHaveBeenCalled();
    expect(document.getElementById('oversizeBox')).not.toBeNull();
  });

  it('AC-175 延迟任务在切页或变更设置时失效', async () => {
    vi.useFakeTimers();
    const { app } = await setup();
    app.setInput('{"a":1}' + ' '.repeat(1_000_001));
    const runSpy = vi.spyOn(app, 'run');
    document.querySelector<HTMLButtonElement>('#oversizeBox button')!.click();
    app.toggleStrict();
    await vi.advanceTimersByTimeAsync(100);
    expect(runSpy).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('#oversizeBox button')!.click();
    app.switchTab('escape');
    await vi.advanceTimersByTimeAsync(100);
    expect(runSpy.mock.calls.map(([text]) => text)).toEqual(['']);
  });

  it('AC-180 长错误可通过按钮打开完整详情', async () => {
    const { app, dom } = await setup();
    app.setInput('{"a":');
    expect(dom.btnErrorDetail!.hidden).toBe(false);
    dom.btnErrorDetail!.click();
    const detail = document.getElementById('errorDetail');
    expect(detail).not.toBeNull();
    expect(detail!.textContent).toContain('完整错误');
    detail!.dispatchEvent(key({ key: 'Escape' }));
    expect(document.getElementById('errorDetail')).toBeNull();
  });

  it('AC-183 独立页宽屏左右分栏 + 输出聚焦，侧边栏不进入分栏', async () => {
    const tab = await setup('tab');
    tab.dom.btnWide!.click();
    expect(tab.dom.root!.classList.contains('is-wide')).toBe(true);
    expect(tab.dom.btnFocusOut!.hidden).toBe(false);
    tab.dom.btnWide!.click();
    expect(tab.dom.root!.classList.contains('is-wide')).toBe(false);

    const panel = await setup('panel');
    expect(panel.dom.btnWide!.hidden).toBe(true);
    panel.dom.btnWide!.click(); // 侧边栏形态点击无效
    expect(panel.dom.root!.classList.contains('is-wide')).toBe(false);
  });

  it('AC-192 可见文件选择入口触发真实 input', async () => {
    const { dom } = await setup();
    const click = vi.spyOn(dom.fileInput!, 'click').mockImplementation(() => {});
    dom.btnOpenFile!.click();
    expect(click).toHaveBeenCalled();
  });

  it('AC-176 等待、处理中、就绪与错误状态关联实际可导出的输出', async () => {
    vi.useFakeTimers();
    const { app, dom } = await setup();
    const phase = () => dom.statusLed!.dataset.phase;
    expect(phase()).toBe('idle');
    app.setInput('{"a":1}');
    expect(phase()).toBe('ready');
    app.setInput('{"a":1}' + ' '.repeat(1_000_001));
    expect(phase()).toBe('pending');
    expect(dom.staleBadge.hidden).toBe(false);
    expect(app.output).toBe('');
    document.querySelector<HTMLButtonElement>('#oversizeBox button')!.click();
    expect(phase()).toBe('processing');
    expect(dom.btnDownload.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(phase()).toBe('ready');
    expect(JSON.parse(app.output)).toEqual({ a: 1 });
    expect(dom.staleBadge.hidden).toBe(true);
    app.setInput('{"a":');
    expect(phase()).toBe('error');
    expect(dom.staleBadge.hidden).toBe(false);
    expect(dom.btnCopy.disabled && dom.btnDownload.disabled).toBe(true);
  });
});

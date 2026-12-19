// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';
import { safePrefs } from '../../src/ui/stateValidation.js';
import { VISIBLE_ESCAPE_STYLES } from '../../src/core/escapeText.js';

let editors: { in: EditorHandle; out: EditorHandle };
async function setup(style = 'json') {
  document.body.innerHTML = '<main id="app"></main>';
  const dom = mountShell('panel');
  const app = new AppController(dom, { surface: 'panel' });
  await app.init('', { tab: 'escape', escapeStyle: style, escapeDir: 'decode' });
  editors = app as unknown as typeof editors;
  return { app, dom };
}
afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('兼容旧 Java 偏好且使用可见选项标签，新风格可以随工作区恢复并同步控件', async () => {
  const { app, dom } = await setup('java');
  const select = dom.escapeStyleSelect!;
  expect(Array.from(select.options, o => o.value)).toEqual(VISIBLE_ESCAPE_STYLES);
  expect(select.value).toBe('json');
  expect(select.parentElement?.querySelector('.sel__value')?.textContent).toContain('JSON');
  for (const style of ['base64url', 'form']) {
    select.value = style;
    select.dispatchEvent(new Event('change'));
    expect(safePrefs(app.snapshotState()).escapeStyle).toBe(style);
    expect(document.getElementById('strictJson')?.parentElement?.hidden).toBe(true);
  }
  app.setInput('x+y%2Bz');
  expect(app.output).toBe('x y+z');
});

it('兼容带引号空串，严格 JSON 错误在详情与原文精确定位', async () => {
  const { app, dom } = await setup();
  app.setInput('""');
  expect(dom.statusMsg.textContent).toContain('已自动去除外层引号');
  expect(dom.statusMsg.textContent).toContain('结果为空字符串');
  document.getElementById('strictJson')!.click();
  app.setInput('\r\n \t"🌱\\u00QQ"');
  expect(dom.statusMsg.textContent).toContain('第 2 行第 5 列');
  dom.btnErrorDetail!.click();
  document.querySelector<HTMLButtonElement>('#errorDetail button')!.click();
  expect(editors.in.getSelectedText()).toBe('\\u00QQ');
  dom.btnErrorDetail!.click();
  app.setInput('ok');
  expect(dom.btnErrorDetail?.hidden).toBe(true);
  expect(document.getElementById('errorDetail')).toBeNull();
});

it('复制成功后立刻修改文本或风格，不向新结果展示旧的复制反馈', async () => {
  const { app, dom } = await setup('form');
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  app.setInput('abc%20d');
  dom.btnCopy.click();
  await vi.waitFor(() => expect(dom.copyLabel?.textContent).toBe('已复制'));
  expect(writeText).toHaveBeenCalledWith('abc d');
  app.setInput('abc%');
  expect(dom.btnCopy.disabled).toBe(true);
  expect(dom.copyLabel?.textContent).toBe('复制');
  expect(dom.btnCopy.classList.contains('btn--flash')).toBe(false);
});

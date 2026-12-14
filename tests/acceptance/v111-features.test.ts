// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import '../setup/cm6-jsdom.js';
import { convert } from '../../src/core/index.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

async function setup(initial = '') {
  document.body.innerHTML = '<main id="app"></main>';
  const dom = mountShell('panel');
  const app = new AppController(dom, { surface: 'panel' });
  await app.init(initial, { compact: false });
  return { dom, app };
}
afterEach(() => {
  document.querySelector<HTMLButtonElement>('#compareOverlay button[aria-label="关闭"]')?.click();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('v1.11.0 · FR-Z 对齐对比与真正最小化', () => {
  it('AC-202 最小化输出去逗号/冒号后空格；压缩保持历史行为', () => {
    const src = '{"a":1,"b":[2,3]}';
    const pretty = convert(src, { target: 'json' });
    const compact = convert(src, { compact: true, target: 'json' });
    const minify = convert(src, { minify: true, target: 'json' });
    expect(pretty.status).toBe('ok');
    // 压缩保留 ", " ": "（FR-Z3 历史行为不变）
    expect(compact.output).toContain(', ');
    expect(compact.output).toContain(': ');
    // 最小化彻底去空格
    expect(minify.output).toBe('{"a":1,"b":[2,3]}');
    expect(minify.output).not.toContain(' ');
  });

  it('AC-202 最小化只影响 JSON 目标，python/java 目标保持', () => {
    const src = '{"a":1}';
    for (const target of ['python', 'java'] as const) {
      const standard = convert(src, { target });
      const minified = convert(src, { target, minify: true });
      expect(standard.status).toBe('ok');
      expect(minified.status).toBe('ok');
      expect(minified.outputLang).toBe(target);
      expect(minified.output).toBe(standard.output);
      const roundTrip = convert(minified.output, { force: target, strictOnly: true, target: 'json' });
      expect(roundTrip.status).toBe('ok');
      expect(JSON.parse(roundTrip.output)).toEqual({ a: 1 });
    }
  });

  it('AC-201 对比浮层显示差异计数与导航按钮、视图切换', async () => {
    const { dom } = await setup('{"a":1}');
    dom.btnCompare!.click();
    const overlay = document.getElementById('compareOverlay')!;
    expect(overlay.querySelector('.cmp__diffcount')?.textContent).toBe('0/3 处差异');
    expect(overlay.querySelectorAll('.cmp__colwrap')).toHaveLength(2);
    const view = overlay.querySelector<HTMLButtonElement>('.cmp__tools button[aria-pressed]')!;
    view.click();
    expect(overlay.querySelector('.cmp__col--unified')).not.toBeNull();
    expect(view.textContent).toBe('并排视图');
    view.click();
    expect(overlay.querySelector('.cmp__col--unified')).toBeNull();
    expect(overlay.querySelectorAll('.cmp__colwrap')).toHaveLength(2);
    overlay.click();
    expect(document.getElementById('compareOverlay')).toBeNull();
  });

  it('AC-200 格式化新增中间一行，后续不误报', async () => {
    const input = '{\n  "a": [1,\n    2\n  ],\n  "b": 3\n}';
    const { app, dom } = await setup(input);
    expect(app.output).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": 3\n}');
    dom.btnCompare!.click();
    const overlay = document.getElementById('compareOverlay')!;
    const output = overlay.querySelector('[aria-label="输出内容"]')!;
    expect(overlay.querySelector('.cmp__diffcount')?.textContent).toBe('0/2 处差异');
    expect(Array.from(output.querySelectorAll('.cmp__line--added .cmp__rowtext'), row => row.textContent)).toEqual(['    1,']);
    expect(Array.from(output.querySelectorAll('.cmp__line--equal .cmp__rowtext'), row => row.textContent)).toEqual(['{', '    2', '  ],', '  "b": 3', '}']);
  });

  it('AC-201 下一/上一差异循环导航，计数更新', async () => {
    const { dom } = await setup('{"a":1,"b":2,"c":3}');
    dom.btnCompare!.click();
    const overlay = document.getElementById('compareOverlay')!;
    const prev = overlay.querySelector<HTMLButtonElement>('button[aria-label="上一处差异"]')!;
    const next = overlay.querySelector<HTMLButtonElement>('button[aria-label="下一处差异"]')!;
    const count = overlay.querySelector('.cmp__diffcount')!;
    const current = () => overlay.querySelector('[aria-label="输出内容"] .cmp__row--cursor .cmp__rowtext')?.textContent;
    expect(count.textContent).toBe('0/5 处差异');
    expect(prev.disabled || next.disabled).toBe(false);
    prev.click();
    expect(count.textContent).toBe('5/5 处差异');
    expect(current()).toBe('}');
    next.click();
    expect(count.textContent).toBe('1/5 处差异');
    expect(current()).toBe('{');
    next.click();
    expect(count.textContent).toBe('2/5 处差异');
    expect(current()).toBe('  "a": 1,');
    prev.click();
    expect(count.textContent).toBe('1/5 处差异');
  });

  it('AC-203 超限内容给出提示而非静默比较', async () => {
    const { app, dom } = await setup(JSON.stringify({ text: 'x'.repeat(120_000) }));
    expect(app.output.length).toBeGreaterThan(120_000);
    expect(dom.btnCompare!.disabled).toBe(false);
    dom.btnCompare!.click();
    expect(document.getElementById('compareOverlay')).toBeNull();
    expect(dom.statusMsg.textContent).toContain('200,000');
    expect(dom.statusMsg.textContent).toContain('拆分');
  });

  it('统一视图显示替换前后的文本，并排统计使用原始行数', async () => {
    const { app } = await setup('{"name":"demo"}');
    (app as unknown as { openCompare(): void }).openCompare();
    const overlay = document.getElementById('compareOverlay')!;
    const columns = Array.from(overlay.querySelectorAll('.cmp__colcount'));
    expect(columns.map((column) => column.textContent)).toEqual(['1 行', '3 行']);
    overlay.querySelector<HTMLButtonElement>('.cmp__tools button')!.click();
    const changed = Array.from(overlay.querySelectorAll('.cmp__urow.cmp__row--diff'));
    expect(changed.some((row) => row.textContent === '−{"name":"demo"}')).toBe(true);
    expect(changed.some((row) => row.textContent === '+{')).toBe(true);
  });

  it('跳转差异保留并排列 DOM，更新两侧选中行', async () => {
    const { app } = await setup('{"a":1,"b":2}');
    (app as unknown as { openCompare(): void }).openCompare();
    const overlay = document.getElementById('compareOverlay')!;
    const columns = Array.from(overlay.querySelectorAll('.cmp__col'));
    overlay.querySelector<HTMLButtonElement>('button[aria-label="下一处差异"]')!.click();
    expect(overlay.querySelectorAll('.cmp__col')[0]).toBe(columns[0]);
    expect(overlay.querySelectorAll('.cmp__col')[1]).toBe(columns[1]);
    expect(columns.map((column) => column.querySelectorAll('.cmp__row--cursor').length)).toEqual([1, 1]);
    columns[0].scrollTop = 42;
    columns[0].dispatchEvent(new Event('scroll'));
    expect(columns[1].scrollTop).toBe(42);
  });

  it('对比消耗 Esc，解析失败后快速对比不使用旧结果', async () => {
    const { app, dom } = await setup('{"a":1}');
    (app as unknown as { openCompare(): void }).openCompare();
    const close = document.querySelector<HTMLButtonElement>('#compareOverlay button[aria-label="关闭"]')!;
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.getElementById('compareOverlay')).toBeNull();
    expect(dom.statusMsg.textContent).not.toContain('再按一次');
    app.setInput('{"a":');
    (app as unknown as { openCompare(): void }).openCompare();
    expect(document.getElementById('compareOverlay')).toBeNull();
    expect(dom.statusMsg.textContent).toContain('没有可对比的当前结果');
  });

  it('反转义比较标题按两侧实际方向标注', async () => {
    const { app } = await setup();
    app.switchTab('escape');
    app.setEscape('url', 'decode');
    app.setInput('hello%20world');
    (app as unknown as { openCompare(): void }).openCompare();
    const names = Array.from(document.querySelectorAll('#compareOverlay .cmp__collang'), (el) => el.textContent);
    expect(names).toEqual(['转义串', '纯文本']);
  });

  it('空工作区可打开独立对比，差异路径可跳到原文并恢复入口焦点', async () => {
    const { app, dom } = await setup();
    const trigger = dom.tabFormat!;
    trigger.focus();
    (app as unknown as { openIndependentCompare(trigger: HTMLElement): void }).openIndependentCompare(trigger);
    const overlay = document.getElementById('compareOverlay')!;
    const [left, right] = Array.from(overlay.querySelectorAll('.cmp__editor textarea')) as HTMLTextAreaElement[];
    expect(left.value).toBe('');
    expect(right.value).toBe('');
    expect(document.activeElement).toBe(left);
    left.value = '{\n"item": 1, "note": "<img src=x>", "changed": 0\n}';
    right.value = '{\n"item": "2", "note": "<img src=y>", "changed": 9\n}';
    overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    expect(overlay.querySelector('.cmp__summary')?.textContent).toContain('类型变化 1');
    expect(overlay.querySelector<HTMLSelectElement>('[aria-label="差异路径"]')?.options).toHaveLength(3);
    const filter = overlay.querySelector<HTMLInputElement>('[aria-label="筛选差异路径"]')!;
    filter.value = '$.note';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(overlay.querySelector<HTMLSelectElement>('[aria-label="差异路径"]')?.options).toHaveLength(1);
    expect(overlay.querySelector('.cmp__values')?.textContent).toContain('<img src=y>');
    expect(overlay.querySelector('img')).toBeNull();
    overlay.querySelector<HTMLButtonElement>('button[aria-label="在右侧定位第 2 行"]')!.click();
    expect(document.activeElement).toBe(right);
    expect(right.value.slice(right.selectionStart, right.selectionEnd)).toBe('"<img src=y>"');
    right.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.getElementById('compareOverlay')).toBeNull();
    expect(app.input).toBe('');
    expect(document.activeElement).toBe(trigger);
  });

  it('独立对比复制及导出当前差异，编辑或校验失败后撤销报告', async () => {
    const { app } = await setup();
    (app as unknown as { openIndependentCompare(): void }).openIndependentCompare();
    const overlay = document.getElementById('compareOverlay')!;
    const [left, right] = Array.from(overlay.querySelectorAll('.cmp__editor textarea')) as HTMLTextAreaElement[];
    const reportTools = overlay.querySelector<HTMLElement>('.cmp__tools--export')!;
    const [copy, download] = Array.from(reportTools.querySelectorAll('button'));
    const submit = overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const downloads = vi.fn((_blob: Blob) => 'blob:diff');
    const revoke = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = downloads;
      static revokeObjectURL = revoke;
    });
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      expect(reportTools.hidden).toBe(true);
      left.value = '{"id":1}';
      right.value = '{"id":2}';
      submit.click();
      expect(reportTools.hidden).toBe(false);
      copy.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
      expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({
        mode: 'structure', changes: [{ before: { path: '$.id', text: '1' }, after: { text: '2' } }],
      });
      vi.useFakeTimers();
      download.click();
      expect(downloads.mock.calls[0][0].type).toBe('application/json');
      expect(anchor).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1000);
      expect(revoke).toHaveBeenCalledWith('blob:diff');
      right.value = '{';
      right.dispatchEvent(new Event('input', { bubbles: true }));
      expect(reportTools.hidden).toBe(true);
      submit.click();
      expect(right.getAttribute('aria-invalid')).toBe('true');
      expect(reportTools.hidden).toBe(true);
      copy.click();
      download.click();
      expect(writeText).toHaveBeenCalledOnce();
      expect(anchor).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('AC-204 最小化按钮存在、切换更新 aria-pressed', async () => {
    const { dom, app } = await setup('{"a":1}');
    const btn = dom.btnMinify!;
    expect(app.output).toContain('\n');
    expect(btn).toBeTruthy();
    btn.click();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(app.output).toBe('{"a":1}');
    expect(dom.statusMeta?.textContent).toContain('最小化');
    btn.click();
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('AC-205 本版不改变隐私/权限：manifest 仍仅 storage+sidePanel', () => {
    // 静态读取源码断言
    const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
    expect(manifest.permissions).toEqual(['storage', 'sidePanel']);
    expect(manifest.host_permissions).toBeUndefined();
  });
});

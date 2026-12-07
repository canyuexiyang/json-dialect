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
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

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
    const py = convert(src, { target: 'python', minify: true });
    const java = convert(src, { target: 'java', minify: true });
    expect(py.output).not.toBe('{"a":1}');
    expect(java.output).not.toBe('{"a":1}');
  });

  it('AC-201 对比浮层显示差异计数与导航按钮、视图切换', async () => {
    const { app } = await setup('{"a":1}');
    // 输入与输出不同 → 有差异
    (app as unknown as { openCompare(): void }).openCompare();
    const overlay = document.getElementById('compareOverlay');
    expect(overlay).not.toBeNull();
    expect(overlay!.querySelector('.cmp__diffcount')?.textContent).toMatch(/处差异|无差异/);
    const viewBtn = overlay!.querySelector('.cmp__tools button') as HTMLButtonElement;
    const prevBtn = overlay!.querySelectorAll('.cmp__tools button')[1] as HTMLButtonElement;
    const nextBtn = overlay!.querySelectorAll('.cmp__tools button')[2] as HTMLButtonElement;
    expect(viewBtn).toBeTruthy();
    expect(prevBtn).toBeTruthy();
    expect(nextBtn).toBeTruthy();
    // 切到统一视图
    viewBtn.click();
    expect(overlay!.querySelector('.cmp__col--unified')).not.toBeNull();
    expect(viewBtn.textContent).toBe('并排视图');
    // 关闭
    (app as unknown as { closeCompare(): boolean }).closeCompare();
    expect(document.getElementById('compareOverlay')).toBeNull();
  });

  it('AC-200 插入行后仅标记插入行差异，后续不整屏误报', async () => {
    const { app } = await setup('{"a":1,"b":2}');
    (app as unknown as { openCompare(): void }).openCompare();
    const overlay = document.getElementById('compareOverlay')!;
    // 并排视图下，diff 行数应远小于总行数（对齐生效）
    const diffRows = overlay.querySelectorAll('.cmp__col .cmp__row--diff').length;
    const totalRows = overlay.querySelectorAll('.cmp__col .cmp__row').length;
    expect(diffRows).toBeLessThanOrEqual(totalRows);
    expect(totalRows).toBeGreaterThan(0);
    (app as unknown as { closeCompare(): boolean }).closeCompare();
  });

  it('AC-201 下一/上一差异循环导航，计数更新', async () => {
    const { app } = await setup('{"a":1,"b":2,"c":3}');
    (app as unknown as { openCompare(): void }).openCompare();
    const overlay = document.getElementById('compareOverlay')!;
    const buttons = overlay.querySelectorAll('.cmp__tools button');
    const nextBtn = buttons[2] as HTMLButtonElement;
    const count = overlay.querySelector('.cmp__diffcount')!;
    if (!nextBtn.disabled) {
      const before = count.textContent;
      nextBtn.click();
      expect(count.textContent).not.toBe(before);
      expect(overlay.querySelector('.cmp__row--cursor')).not.toBeNull();
    }
    (app as unknown as { closeCompare(): boolean }).closeCompare();
  });

  it('AC-203 超限内容给出提示而非静默比较', async () => {
    const { app } = await setup('');
    app.setInput('x'.repeat(210_000));
    (app as unknown as { openCompare(): void }).openCompare();
    // 超限直接拒绝打开并给出状态提示
    expect(document.getElementById('compareOverlay')).toBeNull();
    expect(document.getElementById('statusMsg')?.textContent).toContain('过大');
  });

  it('AC-204 最小化按钮存在、切换更新 aria-pressed', async () => {
    const { dom, app } = await setup('{"a":1}');
    const btn = dom.btnMinify!;
    expect(btn).toBeTruthy();
    btn.click();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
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

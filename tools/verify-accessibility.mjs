/** 在隔离 Chromium 页面运行可选 axe-core 扫描。扩展源码、构建和用户数据均不引用 axe。 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { exercise } from './browser/states.mjs';
import { withBrowser } from './ui-harness.mjs';
import { contrastHints } from './browser/contrast.mjs';

const axeScript = process.env.JSON_DIALECT_AXE_SCRIPT || createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const report = [];
const incomplete = new Map();
fs.mkdirSync('.tmp', { recursive: true });

async function scan(page, name) {
  const result = await page.evaluate(async () => {
    const missing = [];
    // axe 无法确定折叠菜单与隐藏目标之间的关系，独立确认各控件指向现存、唯一的 id。
    for (const attr of ['aria-controls', 'aria-labelledby', 'aria-activedescendant', 'aria-describedby']) {
      for (const el of document.querySelectorAll('[' + attr + ']')) {
        for (const id of el.getAttribute(attr).trim().split(/\s+/)) {
          if (!id || document.querySelectorAll('#' + CSS.escape(id)).length !== 1) {
            missing.push({ owner: el.id || el.className, attr, id });
          }
        }
      }
    }
    // 两个按钮可以控制同一个菜单。逐一核对弹出内容的角色和真实展开状态。
    const popups = document.querySelectorAll('[aria-haspopup][aria-controls]');
    for (const owner of popups) {
      const id = owner.getAttribute('aria-controls');
      const popup = document.getElementById(id);
      if (!popup) continue; // 引用检查已报告
      const role = popup.getAttribute('role');
      const expanded = !!popup.getClientRects().length && getComputedStyle(popup).visibility === 'visible';
      if (role !== owner.getAttribute('aria-haspopup') || String(expanded) !== owner.getAttribute('aria-expanded')) {
        missing.push({ owner: owner.id || owner.className, attr: 'popup', id, role, expanded });
      }
    }
    const { violations, incomplete } = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      resultTypes: ['violations', 'incomplete'],
    });
    const details = all => all.map(({ id, impact, nodes }) => ({
      id, impact, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
    }));
    return { version: window.axe.version, violations: details(violations), incomplete: details(incomplete), missing, popups: popups.length };
  });
  const contrast = await page.evaluate(contrastHints, result.incomplete);
  report.push({ name, ...result, contrast });
  for (const rule of result.incomplete) incomplete.set(rule.id, (incomplete.get(rule.id) ?? 0) + 1);
  const ok = !result.violations.length && !result.missing.length;
  console.log(ok ? '✓' : '✗', name, ok ? '' : JSON.stringify([result.violations, result.missing]));
  fs.writeFileSync('.tmp/verify-a11y.json', JSON.stringify(report, null, 2) + '\n');
  if (!ok) process.exitCode = 1;
}

await withBrowser(async (browser, base) => {
  for (const viewport of [
    { width: 320, height: 780 }, { width: 1140, height: 820 },
    { width: 360, height: 820, dark: true }, { width: 1140, height: 800, dark: true },
  ]) {
    const suffix = [viewport.width, viewport.dark ? 'dark' : 'light'].join('-');
    await exercise(browser, base, viewport, (page, id) => scan(page, id + '-' + suffix),
      // 测试驱动直接执行本地检查器，页面自身的 script-src 仍然禁止内联脚本。
      page => page.evaluate(fs.readFileSync(axeScript, 'utf8')));
  }
});
const passed = report.filter(r => !r.violations.length && !r.missing.length).length;
console.log('axe-core ' + report[0].version + ' · ' + passed + '/' + report.length + ' 个状态未发现自动可检出问题。');
const hints = report.flatMap(r => r.contrast);
const low = hints.filter(row => row.estimated < 4.5);
console.log('已核对', report.reduce((n, r) => n + r.popups, 0), '处弹出控件关系。');
console.log('待人工复核的对比度项', hints.length, '处，按纯色估算低于 4.5 的有', low.length, '处。');
console.log('需人工核查的规则与涉及状态数', Object.fromEntries(incomplete), '详见 .tmp/verify-a11y.json');

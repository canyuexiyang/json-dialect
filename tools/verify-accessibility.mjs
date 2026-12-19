/** 在隔离 Chromium 页面运行可选 axe-core 扫描。扩展源码、构建和用户数据均不引用 axe。 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { preparePage, withBrowser } from './ui-harness.mjs';
import { contrastHints } from './browser/contrast.mjs';

const axeScript = process.env.JSON_DIALECT_AXE_SCRIPT || createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const report = [];
const incomplete = new Map();
fs.mkdirSync('.tmp', { recursive: true });

async function scan(page, name) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    // 让淡入、定位和代码着色完成，避免把中间帧的透明度误报为低对比度。
    await Promise.all(document.getAnimations()
      .filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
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

async function exercise(browser, base, { width, height, dark = false }) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const panel = width <= 500;
  const external = await preparePage(page, base);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await page.setViewport({ width, height });
  await page.goto(base + (panel ? '/panel.html' : '/app.html'));
  await page.waitForSelector('#editorIn .cm-content');
  // 测试驱动直接执行本地检查器，页面自身的 script-src 仍然禁止内联脚本。
  await page.evaluate(fs.readFileSync(axeScript, 'utf8'));
  const audit = async (id, selector) => {
    if (selector) await page.waitForSelector(selector, { visible: true });
    await scan(page, [id, width, dark ? 'dark' : 'light'].join('-'));
  };
  const paste = text => page.evaluate(text => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, text);
  const open = async (selector, alwaysMenu = false) => {
    if (panel || alwaysMenu) await page.click('#moreActions');
    await page.click(selector);
  };
  const esc = () => page.keyboard.press('Escape');

  await audit('empty', '#emptyHints');
  await page.click('[data-example=library]');
  await audit('examples', '.examples[open]');
  await page.keyboard.type('no-such-example');
  await audit('no-example', '.examples__preview');
  await esc();
  await page.click('.sel__trigger');
  await page.keyboard.press('End');
  await audit('source', '.sel__menu:not([hidden])');
  await esc();
  await page.click('#tabConvert');
  await paste('{"id":9007199254740993,"id":10,"clients":[{"name":"Amy","phone":"123","token":"exam\u202Eple"}],"ok":true}');
  await open('#btnCharacters', true);
  await audit('characters', '.chars__list');
  await page.click('.chars__export');
  await audit('explicit', '.char-export');
  await esc();
  await esc();
  await page.click('.typepanel__head');
  await audit('convert', '.typepanel__row');
  await page.click('.typepanel__row .sel__trigger');
  await page.keyboard.press('End');
  await audit('type-menu', '.typepanel__row .sel__menu:not([hidden])');
  await esc();
  await page.focus('#editorIn .cm-content');
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier);
  try { await page.keyboard.press('f'); } finally { await page.keyboard.up(modifier); }
  await page.waitForSelector('input.cm-textfield');
  await page.keyboard.type('name');
  await audit('search', '.cm-search');
  await page.click('.jd-find button[name=options]');
  await page.click('.jd-find button[name=edit]');
  await page.click('.jd-find button[name=next]');
  await audit('replace', '.jd-find__edit');
  await esc();
  await page.click('.typepanel__batch');
  await audit('types', '.type-batch[open]');
  await esc();
  await page.click('.fixbar__review');
  await audit('review', '.review[open]');
  await esc();
  await page.click('#moreActions');
  await audit('menu', '#moreMenu');
  await esc();
  await open('#btnExplorer');
  await audit('explorer', '.structure-explorer[open]');
  await esc();
  await open('#btnRedact', true);
  await page.waitForSelector('.redact__copy:enabled');
  await audit('redact', '.redact__rules');
  await page.click('.redact__keys');
  await audit('redact-keys', '.redact-keys[open]');
  await esc();
  await page.type('.redact [data-paths]', '$.absent');
  await audit('redact-miss', '.redact [data-paths][aria-invalid=true]');
  await esc();
  await open('#btnBatch');
  await audit('batch', '.batch-dialog[open]');
  await page.click('.batch-dialog [data-start]');
  await audit('batch-done', '.batch-dialog [data-summary]');
  await page.click('.batch-dialog [data-files]');
  await audit('batch-files', '.batch-files[open]');
  await page.$eval('.batch-files', dialog => {
    const data = new DataTransfer();
    data.items.add(new File(['INFO {"id":2}\r\n{"id":}'], '订单.log'));
    data.items.add(new File(['{"id":3}'], '补录.log'));
    dialog.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await audit('batch-list', '.batch-files__start:enabled');
  await page.click('.batch-files__start');
  await audit('batch-multi', '.batch-records tr[data-file="2"]');
  await page.click('.batch-records [data-line="2"] summary');
  await page.waitForSelector('.batch-row__edit', { visible: true });
  await page.click('.batch-row__edit');
  await audit('repair', '[data-repair-input]');
  await esc();
  await page.click('.batch-dialog [data-partial]');
  await page.click('.batch-dialog [data-explore]');
  await page.type('#structure-query', '/0/id');
  await page.keyboard.press('Enter');
  await audit('batch-query', '.structure-explorer__extract:enabled');
  await page.click('.structure-explorer__extract');
  await audit('records', '.records__copy:enabled');
  await page.click('.records [role=group] button:last-child');
  await page.click('.records__redact');
  await page.type('.redact [data-paths]', '$[*]');
  await page.waitForSelector('.redact__copy:enabled');
  if (panel) await page.click('.redact__show');
  await audit('masked-rows', '.redact__preview');
  await esc();
  await esc();
  await esc();
  await esc();
  await open('#btnIndependent', true);
  await audit('compare', '.cmp__inputs');
  await page.click('.cmp__advanced summary');
  await audit('compare-options', '.cmp__array-key');
  await page.click('.cmp__advanced summary');
  await page.$$eval('.cmp__inputs textarea', fields => fields.forEach((field, i) => {
    field.value = JSON.stringify({ status: i ? 'ready' : 'pending', count: i }, null, 2);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }));
  await page.click('.cmp__actions button[type=submit]');
  await audit('compared', '.cmp__summary');
  await esc();
  await page.click('#tabEscape');
  await open('#btnSteps');
  await audit('steps', '.escape-flow[open]');
  await page.click('.escape-flow__start');
  await audit('steps-done', '.escape-flow__copy:enabled');
  await esc();
  await page.click('#tabFormat');
  await paste('{"a":}');
  await audit('error', '#btnErrorDetail');
  await page.click('#btnErrorDetail');
  await audit('error-details', '#errorDetail[open]');
  await esc();
  await page.click('#btnCommands');
  await audit('commands', '#commandHelp');
  await page.keyboard.type('unavailable');
  await audit('no-command', '.cmdhelp__empty');
  await esc();
  await page.click('#btnClear');
  await paste('[{"key":1,"name":"First"},{"key":3,"name":"Second"}]');
  await open('#btnExplorer');
  await page.click('.structure-explorer__table');
  await audit('table', '.record-table__extract:enabled');
  await page.click('.record-table__choose');
  await audit('columns', '.columns__apply');
  await esc();
  await page.click('.record-table__profile');
  await audit('profile', '.profile__list [role=option]');
  await page.click('.profile__apply');
  await audit('pinned', '.record-table__pinned button');
  await page.select('.record-table [data-match]', 'gte');
  await audit('invalid-number', '.record-table [aria-invalid=true]');
  await esc();
  await esc();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  await page.close();
}

await withBrowser(async (browser, base) => {
  for (const viewport of [
    { width: 320, height: 780 }, { width: 1140, height: 820 },
    { width: 360, height: 820, dark: true }, { width: 1140, height: 800, dark: true },
  ]) await exercise(browser, base, viewport);
});
const passed = report.filter(r => !r.violations.length && !r.missing.length).length;
console.log('axe-core ' + report[0].version + ' · ' + passed + '/' + report.length + ' 个状态未发现自动可检出问题。');
const hints = report.flatMap(r => r.contrast);
const low = hints.filter(row => row.estimated < 4.5);
console.log('已核对', report.reduce((n, r) => n + r.popups, 0), '处弹出控件关系。');
console.log('待人工复核的对比度项', hints.length, '处，按纯色估算低于 4.5 的有', low.length, '处。');
console.log('需人工核查的规则与涉及状态数', Object.fromEntries(incomplete), '详见 .tmp/verify-a11y.json');

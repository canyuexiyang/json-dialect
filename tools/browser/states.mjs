/** 通过实际交互进入待检查的页面状态，供布局和辅助功能检查共用。 */
import assert from 'node:assert/strict';
import { preparePage } from '../ui-harness.mjs';

async function waitForPaint() {
  await document.fonts.ready;
  // 让淡入、定位和代码着色完成，避免把中间帧的透明度误报为低对比度。
  await Promise.all(document.getAnimations()
    .filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
}

export async function exercise(browser, base, { width, height, dark = false }, scan, setup) {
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
  await setup?.(page);
  const audit = async (id, selector) => {
    if (selector) await page.waitForSelector(selector, { visible: true });
    await page.evaluate(waitForPaint);
    await scan(page, id);
  };
  const paste = text => page.evaluate(text => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, text);
  const open = async selector => {
    if (await page.$eval(selector, el => Boolean(el.closest('#moreMenu')))) await page.click('#moreActions');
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
  await open('#btnCharacters');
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
  await open('#btnRedact');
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
  // 矮窗口的底部操作栏吸附在可视区。用实际 Tab 导航让浏览器滚动列表，再核对命中位置。
  await page.focus('.batch-records [data-line="1"] summary');
  await page.keyboard.press('Tab');
  const problem = '.batch-records [data-line="2"] summary';
  assert.ok(await page.$eval(problem, el => {
    const rect = el.getBoundingClientRect();
    return document.activeElement === el && el.contains(document.elementFromPoint(
      rect.left + rect.width / 2, rect.top + rect.height / 2));
  }), width + '×' + height + ' 键盘聚焦的问题行不可见');
  await page.click(problem);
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
  if (await page.$eval('.redact__show', el => el.getClientRects().length > 0)) await page.click('.redact__show');
  await audit('masked-rows', '.redact__preview');
  await esc();
  await esc();
  await esc();
  await esc();
  await open('#btnIndependent');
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

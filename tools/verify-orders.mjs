/** 按示例说明读取两份磁盘文件，校对三次真实下载。 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { withBrowser, selectAll } from './ui-harness.mjs';
import { workflow, downloaded, watchWrites } from './browser/helpers.mjs';

const dir = path.resolve('samples/orders');
const inputs = ['01-orders.ndjson', '02-orders.ndjson'].map(file => path.join(dir, 'input', file));
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const original = inputs.map(file => fs.readFileSync(file, 'utf8'));
function check(name, ok, details) {
  assert.ok(ok, name + ' ' + JSON.stringify(details));
  console.log('✓', name);
}
await withBrowser(async (browser, base) => {
  for (const width of [320, 1120]) {
    const panel = width === 320;
    await workflow({ browser, base, check }, '两份订单文件 ' + width, width, async page => {
      async function compare(selector, name) {
        const { file, text } = await downloaded(page, selector);
        assert.ok(file.endsWith('.ndjson'));
        assert.equal(text, read(path.join(dir, 'expected', name)));
        console.log('✓', width, name, Buffer.byteLength(text), '字节');
      }
      await watchWrites(page);
      const picker = page.waitForFileChooser();
      await page.click('#btnOpenFile');
      await (await picker).accept(inputs);
      await page.waitForSelector('.batch-files__start:enabled');
      assert.equal(await page.$eval('.batch-files select', el => el.value), 'ndjson');
      await page.click('.batch-files__start');
      const bad = '.batch-records [data-file="2"][data-line="1"] summary';
      await page.waitForSelector(bad);
      const summary = () => page.$eval('.batch-dialog [data-summary]', el => el.textContent);
      assert.match(await summary(), /成功 3 · 失败 1/);
      assert.ok(await page.$eval('.batch-dialog [data-download]', el => el.disabled));
      await page.focus(bad);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.batch-row__edit');
      await page.click('.batch-row__edit');
      await page.waitForSelector('[data-repair-input]');
      await page.focus('[data-repair-input]');
      await selectAll(page);
      await page.keyboard.type(original[1].split(/\r?\n/)[0].replace('"amount":,', '"amount":15.00,'));
      await page.click('.batch-repair__check');
      await page.waitForSelector('.batch-repair__apply:enabled');
      await page.click('.batch-repair__apply');
      await page.waitForSelector('.batch-dialog [data-download]:enabled');
      assert.match(await summary(), /成功 4 · 失败 0.*已修订 1/);
      await compare('.batch-dialog [data-download]', 'repaired.ndjson');
      await page.click('.batch-dialog [data-explore]');
      await page.waitForSelector('.structure-explorer__table:enabled');
      await page.click('.structure-explorer__table');
      await page.waitForSelector('.record-table input[type=search]:enabled');
      await page.type('.record-table input[type=search]', '已付');
      await page.waitForFunction(() => document.querySelector('.record-table__summary strong')?.textContent === '2 / 4 行');
      await page.click('.record-table__choose');
      await page.click('.columns__tools button:last-child');
      await page.click('.columns input[value="0"]');
      await page.click('.columns input[value="2"]');
      await page.click('.columns__apply');
      await page.click('.record-table__extract');
      await page.click('.records [role=group] button:last-child');
      await page.waitForSelector('.records__download:enabled');
      await compare('.records__download', 'paid.ndjson');
      await page.click('.records__redact');
      await page.type('.redact [data-paths]', '$[*].id');
      await page.waitForFunction(() => document.querySelector('.redact__status')?.textContent.includes('已替换 2 处'));
      if (panel) await page.click('.redact__show');
      await compare('.redact__download', 'shared.ndjson');
      assert.ok(await page.evaluate(() => Object.values(window.__writeCounts).every(n => n === 0)));
      assert.deepEqual(inputs.map(file => fs.readFileSync(file, 'utf8')), original);
    }, { panel, dark: panel });
  }
});

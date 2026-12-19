/**
 * 同一份 NDJSON 的三种输入。分别记录调用返回、单值检查和整批完成的用时。
 * 用合成粘贴、文件和 CDP 插入文本，不读系统剪贴板，不模拟物理键入速度。
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { withBrowser, preparePage, isolatedClipboard } from './ui-harness.mjs';

const rows = 25_000;
const text = Array(rows).fill('{"id":9007199254740993,"ok":true}').join('\n');
const methods = ['drop', 'paste', 'insert'];
const selected = process.argv.slice(2);
for (const name of selected) assert(methods.includes(name), '未知入口 ' + name);
assert(isolatedClipboard, '测量大文本时请使用默认的内存剪贴板');

async function measure(browser, base, method) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.setViewport({ width: 1050, height: 780 });
  const external = await preparePage(page, base);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '/app.html');
  const selector = '#editorIn .cm-content';
  await page.waitForSelector(selector);
  await page.focus(selector);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  if (method === 'insert') {
    await page.keyboard.sendCharacter(text);
  } else {
    await page.evaluate((selector, method, text) => {
      const data = new DataTransfer();
      const opts = { bubbles: true, cancelable: true };
      if (method === 'paste') data.setData('text/plain', text);
      else data.items.add(new File([text], 'records.ndjson'));
      document.querySelector(selector).dispatchEvent(method === 'paste'
        ? new ClipboardEvent('paste', { ...opts, clipboardData: data })
        : new DragEvent('drop', { ...opts, dataTransfer: data }));
    }, selector, method, text);
  }
  const dispatchMs = elapsed(); // 文件异步读取，此时不保证内容已可见。
  await page.waitForFunction(() => document.querySelector('#statusMsg').dataset.phase === 'error');
  const singleMs = elapsed();
  const stats = await page.$eval('#statsIn', el => el.textContent);
  assert.equal(Number(stats.match(/字符 (\d+)/)?.[1]), text.length);
  assert(await page.$eval('#btnCopy', el => el.disabled), '多条记录不应作为单值输出');
  const beginBatch = performance.now();
  await page.evaluate(() => {
    document.querySelector('#btnBatch').click();
    document.querySelector('.batch-dialog [data-start]').click();
  });
  await page.waitForFunction(() => !document.querySelector('.batch-dialog [data-results]').hidden);
  const batchMs = Math.round(performance.now() - beginBatch);
  const totalMs = elapsed();
  const summary = await page.$eval('.batch-dialog [data-summary]', el => el.textContent.replaceAll(',', ''));
  assert(summary.includes('成功 ' + rows + ' · 失败 0'), summary);
  await page.close();
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  return { method, rows, dispatchMs, singleMs, batchMs, totalMs };
}

await withBrowser(async (browser, base) => {
  console.log(await browser.version());
  for (const method of selected.length ? selected : methods) {
    console.log(JSON.stringify(await measure(browser, base, method)));
  }
});

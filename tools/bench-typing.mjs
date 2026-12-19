/**
 * Chromium 连续编辑诊断。每次用独立页面接收合成文件。延迟包含输入分发和读取统计的往返，
 * 不是硬件无关的断言。第一个字符用于预热，随后十二次取中位数。每次均核对码点数。
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { withBrowser, preparePage, isolatedClipboard } from './ui-harness.mjs';

const scenarios = ['lf', 'crlf', 'mixed', 'long', 'emoji', 'gate'];
const selected = process.argv.slice(2);
const keys = Array.from('a北🍏bcd数字12345');
assert(isolatedClipboard, '测量大文本时请使用默认的内存剪贴板');
for (const name of selected) assert(scenarios.includes(name), '未知场景 ' + name);

async function measure(browser, base, scenario) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.setViewport({ width: 1150, height: 770 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const external = await preparePage(page, base);
  await page.goto(base + '/app.html');
  await page.waitForSelector('#editorIn .cm-content');
  const info = await page.evaluate(kind => {
    const row = '{"id":9007199254740993,"status":"missing","amount":-0}';
    const text = kind === 'long' ? 'a'.repeat(8 * 1024 * 1024)
      : kind === 'gate' ? 'a'.repeat(20 * 1024 * 1024 - 128)
      : kind === 'emoji' ? '🍐'.repeat(1200011)
      : kind === 'mixed' ? (row + '\r' + row + '\r\n' + row + '\n').repeat(40000)
      : (row + (kind === 'crlf' ? '\r\n' : '\n')).repeat(120000);
    const chars = kind === 'emoji' ? 1200011 : text.length;
    const data = new DataTransfer();
    data.items.add(new File([text], 'data.txt'));
    const start = performance.now();
    document.querySelector('#editorIn .cm-content').dispatchEvent(
      new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return { chars, start };
  }, scenario);
  await page.waitForSelector('#oversizeBox button');
  await page.focus('#editorIn .cm-content');
  const initialMs = await page.evaluate(start => Math.round(performance.now() - start), info.start);
  const samples = [];
  for (const [i, ch] of keys.entries()) {
    const start = performance.now();
    await page.keyboard.sendCharacter(ch);
    const stats = await page.$eval('#statsIn', el => el.textContent);
    samples.push(Math.round(performance.now() - start));
    assert.equal(Number(stats.match(/字符 (\d+)/)?.[1]), info.chars + i + 1);
  }
  const sorted = samples.slice(1).sort((a, b) => a - b);
  const medianMs = (sorted[5] + sorted[6]) / 2;
  await page.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  return { scenario, chars: info.chars, initialMs, medianMs, samples };
}

await withBrowser(async (browser, base) => {
  console.log(await browser.version());
  for (const scenario of selected.length ? selected : scenarios) {
    console.log(JSON.stringify(await measure(browser, base, scenario)));
  }
});

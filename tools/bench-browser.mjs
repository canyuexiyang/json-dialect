/**
 * Chromium 实测。拖入合成 UTF-8 文件，测从 drop 到界面给出结果的用时和主线程长任务。
 * 不把样本写入仓库，不抓取系统剪贴板。只做可重复的诊断，不给不同硬件设置同一阈值。
 */
import assert from 'node:assert/strict';
import { withBrowser, preparePage, isolatedClipboard } from './ui-harness.mjs';

const cases = [
  { name: 'items', rows: 10_000, kind: 'array' },
  { name: 'log', rows: 25_000, kind: 'ndjson' },
  { name: 'string', chars: 800_000, kind: 'long' },
  { name: 'manual', chars: 1_100_000, kind: 'long', manual: true },
  { name: 'gate', chars: 20 * 1024 * 1024 - 32, kind: 'long', gate: true },
];
const selected = process.argv.slice(2);
assert(isolatedClipboard, '大文本测量需要内存剪贴板，请勿设置 JSON_DIALECT_TEST_CLIPBOARD=system');
for (const name of selected) assert(cases.some(item => item.name === name), '未知场景 ' + name);

async function measure(browser, base, scenario) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760 });
  const errors = [];
  let workers = 0;
  page.on('workercreated', () => workers++);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const external = await preparePage(page, base);
  await page.goto(base + '/app.html');
  await page.waitForSelector('#editorIn .cm-content');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const metric = await page.evaluate(async ({ kind, chars, rows, gate, manual }) => {
    const data = new DataTransfer();
    const output = document.querySelector('#btnCopy');
    const status = document.querySelector('#statusMsg');
    const editor = document.querySelector('#editorIn');
    const line = '{"id":9007199254740993,"ok":true}';
    const text = kind === 'array' ? '[' + Array(rows).fill(line).join(',\n') + ']'
      : kind === 'ndjson' ? (line + '\n').repeat(rows) : '{"text":"' + 'a'.repeat(chars) + '"}';
    data.items.add(new File([text], 'sample.json', { type: 'text/plain' }));
    const tasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) tasks.push(entry.duration);
    });
    observer.observe({ type: 'longtask' });
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    const start = performance.now();
    const wait = async done => {
      while (!done()) {
        if (performance.now() - start > 60_000) throw new Error('等待超时 ' + status.textContent);
        await frame();
      }
    };
    editor.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    if (manual || gate) {
      await wait(() => document.querySelector('#oversizeBox'));
      if (!output.disabled) throw new Error('大文本确认前存在有效输出');
      if (manual) document.querySelector('#oversizeBox button').click();
    }
    if (!gate) await wait(() => ['ready', 'error'].includes(status.dataset.phase));
    const firstResult = Math.round(performance.now() - start);
    if (kind === 'ndjson') {
      if (status.dataset.phase !== 'error' || !output.disabled) throw new Error('多条记录被当作单值');
      document.querySelector('#btnBatch').click();
      document.querySelector('.batch-dialog [data-start]').click();
      await wait(() => !document.querySelector('.batch-dialog [data-results]').hidden);
    }
    await frame();
    const elapsed = Math.round(performance.now() - start);
    // 让 PerformanceObserver 收齐本次更新产生的长任务。
    await new Promise(resolve => setTimeout(resolve, 150));
    observer.disconnect();
    if (kind === 'ndjson') {
      const summary = document.querySelector('.batch-dialog [data-summary]').textContent.replaceAll(',', '');
      if (!summary.includes('成功 ' + rows + ' ') || document.querySelector('.batch-dialog [data-copy]').disabled) {
        throw new Error('批次未完成 ' + summary);
      }
    } else if (!gate) {
      if (output.disabled) throw new Error(status.textContent);
      output.click();
      const copied = await navigator.clipboard.readText();
      if (kind === 'array' ? (copied.match(/9007199254740993/g) ?? []).length !== rows : JSON.parse(copied).text.length !== chars) {
        throw new Error('处理结果不完整');
      }
    }
    return { size: text.length, firstResult, elapsed, longTasks: tasks.length, longest: Math.max(0, ...tasks) };
  }, scenario);
  const heapAfterMiB = Math.round((await page.metrics()).JSHeapUsedSize / 2 ** 20);
  await page.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  return { name: scenario.name, ...metric, workers, heapAfterMiB };
}

await withBrowser(async (browser, base) => {
  console.log(await browser.version());
  for (const scenario of cases) {
    if (selected.length && !selected.includes(scenario.name)) continue;
    console.log(JSON.stringify(await measure(browser, base, scenario)));
  }
});

/**
 * 连续任务资源诊断。只统计页面可见的 JS 堆样本和实际批量 Worker 生命周期。
 * 页面堆不包含进程全部内存，采样最大值也不等于运行时峰值。
 */
import assert from 'node:assert/strict';
import { withBrowser, preparePage, isolatedClipboard } from './ui-harness.mjs';

assert(isolatedClipboard, '请使用默认的内存剪贴板');
const MiB = 1024 ** 2;
const mb = bytes => Math.round(bytes * 10 / MiB) / 10;

await withBrowser(async (browser, base) => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 730 });
  page.setDefaultTimeout(15000);
  const session = await page.createCDPSession();
  const errors = [];
  const live = new Set();
  let opened = 0, closed = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('workercreated', worker => {
    if (worker.url().includes('batch.worker-')) { live.add(worker); opened++; }
  });
  page.on('workerdestroyed', worker => { if (live.delete(worker)) closed++; });
  const external = await preparePage(page, base);
  await page.goto(base + '/app.html');
  await page.waitForSelector('#editorIn .cm-content');

  async function measure() {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await session.send('HeapProfiler.collectGarbage');
    const { JSHeapUsedSize, Nodes, JSEventListeners } = await page.metrics();
    return { retainedMiB: mb(JSHeapUsedSize), nodes: Nodes, listeners: JSEventListeners, opened, closed };
  }

  const size = await page.evaluate(() => {
    const rows = Array.from({ length: 100_000 }, (_, i) => '{"id":9007199254740993,"seq":' + i + ',"amount":18.50}');
    const text = rows.join('\n');
    const data = new DataTransfer();
    data.items.add(new File([text], 'session.ndjson'));
    document.querySelector('#editorIn .cm-content').dispatchEvent(
      new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return text.length;
  });
  await page.waitForSelector('#oversizeBox button');
  assert.equal(size, 5088889);
  console.log(JSON.stringify({ version: await browser.version(), size, initial: await measure() }));
  const actions = ['finish', 'stop', 'finish', 'dismiss', 'finish', 'stop', 'finish', 'dismiss', 'finish', 'finish'];
  for (const [cycle, action] of actions.entries()) {
    const held = [];
    const created = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('批量工作线程未启动')), 15000);
      timer.unref();
      function onCreate(worker) {
        if (worker.url().includes('batch.worker-')) {
          clearTimeout(timer);
          page.off('workercreated', onCreate);
          resolve();
        }
      }
      page.on('workercreated', onCreate);
    });
    const ready = () => page.$eval('.batch-dialog', dialog => ({
      complete: !dialog.querySelector('[data-results]').hidden && dialog.getAttribute('aria-busy') === 'false',
      ready: !dialog.querySelector('[data-copy]').disabled,
    }));
    await Promise.all([
      created,
      page.evaluate(() => {
        document.querySelector('#btnBatch').click();
        document.querySelector('.batch-dialog [data-start]').click();
      }),
    ]);
    const limit = Date.now() + 15000;
    async function sample() {
      if (Date.now() > limit) throw new Error('批量任务未及时完成或工作线程未退出');
      held.push((await page.metrics()).JSHeapUsedSize);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
    await sample();
    if (action === 'finish') {
      while (!(await ready()).complete) await sample();
      assert((await ready()).ready);
      const summary = await page.$eval('.batch-dialog [data-summary]', el => el.textContent);
      assert(summary.includes('成功 100000 · 失败 0'), summary);
      await sample();
    } else if (action === 'stop') {
      await page.$eval('.batch-dialog [data-stop]', el => el.click());
      assert.deepEqual(await ready(), { complete: false, ready: false });
    }
    await page.$eval('.batch-dialog [data-close]', el => el.click());
    await page.waitForSelector('.batch-dialog', { hidden: true });
    while (live.size) await sample();
    assert.equal(closed, cycle + 1);
    assert.equal(opened, closed);
    const after = await measure();
    console.log(JSON.stringify({ cycle: cycle + 1, action, samples: held.length, sampleMaxMiB: mb(Math.max(...held)), ...after }));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  await page.close();
});

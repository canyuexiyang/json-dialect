/**
 * Chromium 大批次诊断。准备含不重复行号的文件，待手动处理提示出现后开始计时。
 * 不计文件载入和导出时间。每次都逐字核对完整复制结果（使用隔离剪贴板）。
 */
import assert from 'node:assert/strict';
import { withBrowser, preparePage, isolatedClipboard } from './ui-harness.mjs';

const cases = [
  { name: 'small', rows: 25_000 },
  { name: 'large', rows: 100_000 },
  { name: 'mixed', rows: 100_000, mixed: true },
];
const trace = process.argv.includes('--trace');
const selected = process.argv.slice(2).filter(name => name !== '--trace');
assert(isolatedClipboard, '请使用内存剪贴板测量批次处理');
for (const name of selected) assert(cases.some(item => item.name === name), '未知场景 ' + name);

async function measure(browser, base, scenario) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1120, height: 780 });
  const errors = [];
  let workers = 0;
  page.on('workercreated', worker => { if (worker.url().includes('batch.worker-')) workers++; });
  page.on('pageerror', error => errors.push(error.message));
  const external = await preparePage(page, base);
  await page.goto(base + '/app.html');
  await page.waitForSelector('#editorIn .cm-content');
  const metric = await page.evaluate(async ({ rows, mixed, trace }) => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const limit = performance.now() + 30_000;
    const wait = async done => {
      while (!(await done())) {
        if (performance.now() > limit) throw new Error('等待批次超时');
        await frame();
      }
    };
    const records = Array.from({ length: rows }, (_, n) => mixed && n % 20 === 0
      ? '{"seq":' + n + ',"amount":}' : '{"id":9007199254740993,"seq":' + n + ',"amount":18.50}');
    const input = records.join('\n');
    const data = new DataTransfer();
    data.items.add(new File([input], 'batch.ndjson', { type: 'text/plain' }));
    document.querySelector('#editorIn').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('#oversizeBox button'));
    document.querySelector('#btnBatch').click();
    const dialog = document.querySelector('.batch-dialog');
    await frame();
    await frame();
    // 可选诊断只在测试页包装这一次批次消息，分别计量读取 data 和整个同步回调。
    // 首次读取包含浏览器对消息的延迟反序列化，回调还包含还原行对象和生成首页。
    let delivery;
    if (trace) {
      const BrowserWorker = window.Worker;
      window.Worker = class extends BrowserWorker {
        constructor(url, options) {
          super(url, options);
          if (!String(url).includes('batch.worker-')) return;
          this.addEventListener = (type, listener, options) => {
            if (type !== 'message') return super.addEventListener(type, listener, options);
            super.addEventListener(type, event => {
              const before = performance.now();
              const data = event.data;
              const read = performance.now();
              listener.call(this, event);
              if (data.type !== 'progress') {
                delivery = { message: data.type, readMs: +(read - before).toFixed(1),
                  callbackMs: +(performance.now() - before).toFixed(1) };
              }
            }, options);
          };
        }
      };
    }
    const tasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) tasks.push(entry.duration);
    });
    observer.observe({ type: 'longtask' });
    const start = performance.now();
    dialog.querySelector('[data-start]').click();
    await wait(() => !dialog.querySelector('[data-results]').hidden && dialog.getAttribute('aria-busy') === 'false');
    await frame();
    const elapsed = Math.round(performance.now() - start);
    await new Promise(resolve => setTimeout(resolve, 150));
    observer.disconnect();
    const summary = dialog.querySelector('[data-summary]').textContent.replaceAll(',', '');
    const expected = records.filter((_, n) => !mixed || n % 20 !== 0);
    const copy = dialog.querySelector('[data-copy]');
    if (!summary.includes('成功 ' + expected.length + ' · 失败 ' + (rows - expected.length)) || copy.disabled !== !!mixed) {
      throw new Error('统计或部分导出状态异常 ' + summary);
    }
    if (mixed) dialog.querySelector('[data-partial]').click();
    copy.click();
    await wait(async () => (await navigator.clipboard.readText()).length > 0);
    if (await navigator.clipboard.readText() !== '[\n' + expected.join(',\n') + '\n]\n') throw new Error('导出不完整');
    if (trace && !delivery) throw new Error('未收到完整的后台批次消息');
    return { rows, size: input.length, elapsed, longest: Math.max(0, ...tasks), longTasks: tasks.length, ...delivery };
  }, { ...scenario, trace });
  await page.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(workers, 1);
  return { name: scenario.name, ...metric };
}

await withBrowser(async (browser, base) => {
  console.log(await browser.version());
  for (const scenario of cases) {
    if (selected.length && !selected.includes(scenario.name)) continue;
    console.log(JSON.stringify(await measure(browser, base, scenario)));
  }
});

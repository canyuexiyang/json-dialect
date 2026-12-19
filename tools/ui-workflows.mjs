/** 新增工作流的浏览器级验收。真实渲染、键盘和 Worker，扩展接口由 ui-harness 提供。 */
import { preparePage } from './ui-harness.mjs';

async function workflow({ browser, base, check }, name, width, run, options = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.setViewport({ width, height: options.height ?? 780 });
  if (options.dark) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  const external = await preparePage(page, base);
  const errors = [];
  const workers = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('workercreated', worker => workers.push(worker.url().split('/').at(-1)));
  try {
    await page.goto(base + (options.panel ? '/panel.html' : '/app.html'));
    await page.waitForSelector('#editorIn .cm-content');
    await run(page, workers);
    check(name + ' · 无异常及外部请求', !errors.length && !external.length, { errors, external });
  } catch (error) {
    check(name + ' · 完成完整交互', false, { message: error.stack, errors, external });
  } finally {
    await page.close();
  }
}

// 在同一事件循环中触发粘贴和停止/换页，避免计时器和机器快慢影响断言。
async function pasteIntoEmpty(page, text, action) {
  return page.evaluate((text, action) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    const processing = document.querySelector('#paneOut').getAttribute('aria-busy') === 'true'
      && document.querySelector('#btnConvert').textContent === '停止处理';
    if (action) document.querySelector(action).click();
    return {
      processing,
      status: document.querySelector('#statusMsg').textContent,
      disabled: ['#btnCopy', '#btnDownload', '#btnCompare'].every(id => document.querySelector(id).disabled),
    };
  }, text, action);
}

async function copiedOutput(page) {
  await page.waitForSelector('#btnCopy:enabled');
  await page.click('#btnCopy');
  return page.evaluate(() => navigator.clipboard.readText());
}

export async function verifyProcessing(ctx) {
  const { check } = ctx;
  await workflow(ctx, '大文本后台处理', 1140, async (page, workers) => {
    const source = '{"id":9007199254740993,"id":1.2300e+10}' + ' '.repeat(100001);
    const stopped = await pasteIntoEmpty(page, source, '#btnConvert');
    check('真实页面大文本可立即停止，复制、下载及对比均禁用',
      stopped.processing && stopped.disabled && stopped.status.includes('已停止'), stopped);
    await page.click('#btnConvert');
    const json = await copiedOutput(page);
    check('停止后手动重试保留重复字段和数值原文', json.replace(/\s/g, '') === source.trim(), json.slice(0, 100));
    await page.click('#tabConvert');
    const switched = await pasteIntoEmpty(page, '{id=0012, ok=true}' + ' '.repeat(100001), '#tabFormat');
    await page.waitForSelector('#btnCopy:enabled');
    const back = await copiedOutput(page);
    check('切换工作区中断旧任务，未覆盖该工作区结果', switched.processing && back === json, switched);
    await page.click('#tabConvert');
    await page.waitForSelector('#btnCopy:enabled');
    await page.click('.typepanel__head');
    await page.select('.typepanel__row[data-path="/id"] select', 'string');
    const python = await copiedOutput(page);
    check('实际 Worker 回传的 Map 值仍可按原文覆盖类型', python.includes("'id': '0012'") && python.includes("'ok': True"), python.slice(0, 100));
    check('实际构建产物加载独立的本地处理 Worker',
      workers.filter(file => file.includes('process.worker-')).length >= 3, workers);
  });
}

export async function verifyLimits(ctx) {
  const { check } = ctx;
  await workflow(ctx, '大文档容量保护', 1080, async page => {
    const source = '['.repeat(185) + '0,'.repeat(119999) + '1' + ']'.repeat(185);
    await pasteIntoEmpty(page, source);
    await page.waitForSelector('#suggestBox button');
    const rejected = await page.evaluate(() => [
      document.querySelector('#statusMsg').textContent,
      document.querySelector('#btnCopy').disabled,
      document.querySelector('#suggestBox button').textContent,
    ]);
    check('嵌套缩进膨胀过大时保留输入并提示重试', rejected[0].includes('结果过大') && rejected[1] && rejected[2].includes('压缩'), rejected);
    await page.click('#suggestBox button');
    const compact = await copiedOutput(page);
    check('压缩后重试得到所有 12 万个值', compact.replace(/ /g, '') === source, compact.length);
  });
}

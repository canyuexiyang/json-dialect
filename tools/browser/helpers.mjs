import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { preparePage, selectAll } from '../ui-harness.mjs';

export async function workflow({ browser, base, check }, name, width, run, options = {}) {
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
export async function pasteIntoEmpty(page, text, action) {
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

export async function copiedOutput(page) {
  await page.waitForSelector('#btnCopy:enabled');
  await page.click('#btnCopy');
  return page.evaluate(() => navigator.clipboard.readText());
}

export async function screenshot(page, file) {
  const dir = process.env.JSON_DIALECT_UI_SHOTS ?? '.tmp/verify-ui';
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, file + '.png') });
}

/** 读取测试浏览器下载的文件。只写本次验证的空目录，避免命中旧文件或系统下载目录。 */
export async function downloaded(page, button) {
  const parent = path.resolve('.tmp', 'downloads');
  fs.mkdirSync(parent, { recursive: true });
  const downloadPath = fs.mkdtempSync(path.join(parent, 'case-'));
  const session = await page.createCDPSession();
  try {
    await session.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath });
    await page.click(button);
    for (let i = 0; i < 100; i++) {
      const file = fs.readdirSync(downloadPath).find(name => name.startsWith('json-dialect-') && !name.endsWith('.crdownload'));
      if (file) return { file, text: fs.readFileSync(path.join(downloadPath, file), 'utf8') };
      await delay(40);
    }
    throw new Error('下载超时');
  } finally {
    await session.detach();
  }
}

export async function editorClipboardEvent(page) {
  await selectAll(page);
  return page.evaluate(() => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  });
}

export async function enterExplorer(page, panel) {
  if (panel) await page.click('#moreActions');
  await page.click('#btnExplorer');
  await page.waitForSelector('.structure-explorer[open]');
}

/** 只统计写入次数，不记录正文、字段、命令参数或剪贴板内容。 */
export async function watchWrites(page) {
  await page.evaluate(() => {
    const calls = { extensions: 0, webStorage: 0, clipboard: 0 };
    window.__writeCounts = calls;
    for (const area of [chrome.storage.local, chrome.storage.session]) {
      const set = area.set.bind(area);
      area.set = (...args) => { calls.extensions++; return set(...args); };
    }
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (...args) {
      calls.webStorage++;
      return setItem.apply(this, args);
    };
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (...args) => { calls.clipboard++; return writeText(...args); };
  });
}

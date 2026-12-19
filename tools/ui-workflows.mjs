/** 新增工作流的浏览器级验收。真实渲染、键盘和 Worker，扩展接口由 ui-harness 提供。 */
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { preparePage, selectAll } from './ui-harness.mjs';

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

async function screenshot(page, file) {
  const dir = process.env.JSON_DIALECT_UI_SHOTS ?? '.tmp/verify-ui';
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, file + '.png') });
}

export async function verifyReview(ctx) {
  const { check } = ctx;
  for (const width of [320, 1080]) {
    await workflow(ctx, '逐项检查 ' + width, width, async page => {
      await page.click('#tabConvert');
      await pasteIntoEmpty(page, "{\r\n  'items': [{'id': 7, 'id': 8}],\r\n  'meta': {1: 'int', '1': 'str'},\r\n  'valid': True, 'rows': [None,],\r\n  'name': 'Example', 'name': 'Demo'\r\n}");
      await page.waitForSelector('.fixbar__review');
      const bar = await page.$eval('#fixbar', node => [node.scrollWidth, node.clientWidth, node.textContent]);
      check(width + ' · 重复键与冲突均有提示，检查入口无横向溢出',
        bar[0] <= bar[1] + 1 && bar[2].includes('转换后键名冲突') && bar[2].includes('重复键 2 个'), bar);
      await page.click('.fixbar__review');
      await page.waitForSelector('.review[open]');
      const info = await page.evaluate(() => {
        const dialog = document.querySelector('.review');
        return {
          focus: document.activeElement.classList.contains('review__search'),
          duplicates: dialog.querySelectorAll('[data-kind="duplicate"]').length,
          collisions: dialog.querySelectorAll('[data-kind="collision"]').length,
          fits: [dialog, dialog.querySelector('.review__list')].every(el => el.scrollWidth <= el.clientWidth + 1),
        };
      });
      check(width + ' · 检查窗口分组与搜索焦点正确，列表适配当前宽度',
        info.focus && info.duplicates === 2 && info.collisions === 1 && info.fits, info);
      await screenshot(page, 'review-' + width);
      await page.keyboard.type('id');
      const visible = await page.$$eval('.review__item', rows => rows.map(e => e.textContent));
      check(width + ' · 可筛选键名', visible.length === 1 && visible[0].includes('id'), visible);
      await page.click('.review__locate:last-of-type');
      await page.waitForSelector('.review[open]', { hidden: true });
      const selection = await page.evaluate(() => ({
        selected: getSelection()?.toString(),
        editor: document.querySelector('#editorIn').contains(document.activeElement),
      }));
      check(width + ' · 点击第二处选中原文键并回到编辑器', selection.selected === "'id'" && selection.editor, selection);
      await page.click('.fixbar__review');
      await page.keyboard.press('Escape');
      check(width + ' · Escape 关闭后焦点回到调用按钮',
        await page.evaluate(() => document.activeElement.classList.contains('fixbar__review') && !document.querySelector('.review')));
    }, { panel: width === 320, dark: width === 320 });
  }
}

export async function verifyClipboard(ctx) {
  const { check } = ctx;
  await workflow(ctx, '选区与弹窗复制', 1080, async page => {
    const source = '{"items":[\r\n  1,\r  2,\n  3]}';
    await pasteIntoEmpty(page, source);
    await page.focus('#editorIn .cm-content');
    await selectAll(page);
    const copied = await page.evaluate(() => {
      const data = new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData('text/plain');
    });
    check('编辑器实际复制事件保持混合换行', copied === source, JSON.stringify(copied));
    await page.click('#btnExplorer');
    await page.waitForSelector('.structure-explorer[open]');
    // 在独立测试页模拟 Clipboard API 被拒绝，拦截备用命令，避免触碰系统剪贴板。
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('denied'); };
      document.execCommand = command => {
        if (command !== 'copy') return false;
        const data = new DataTransfer();
        const active = document.activeElement;
        active.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
        window.__fallback = [!!active.closest('dialog[open]'), data.getData('text/plain')];
        return true;
      };
    });
    const result = await page.evaluate(async () => {
      const button = [...document.querySelectorAll('.structure-explorer__actions button')].find(node => node.textContent === '复制选区');
      button.focus();
      button.click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { payload: window.__fallback, focused: document.activeElement === button, clean: !document.querySelector('textarea') };
    });
    check('权限被拒后在活动弹窗内复制完整选区并恢复焦点',
      result.payload?.[0] && result.payload?.[1] === source && result.focused && result.clean, result);
  });
}

/** 读取测试浏览器下载的文件。只写本次验证的空目录，避免命中旧文件或系统下载目录。 */
async function downloaded(page, button) {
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

async function editorClipboardEvent(page) {
  await selectAll(page);
  return page.evaluate(() => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  });
}

async function enterExplorer(page, panel) {
  if (panel) await page.click('#moreActions');
  await page.click('#btnExplorer');
  await page.waitForSelector('.structure-explorer[open]');
}

export async function verifyExtraction(ctx) {
  const { check } = ctx;
  for (const width of [320, 1180]) {
    const panel = width === 320;
    await workflow(ctx, '结构查询与提取 ' + width, width, async page => {
      const rows = ['{"id":9007199254740993,"status":"待确认"}', '{"id":9007199254740994,"status":"完成"}', '{"id":9007199254740995,"status":"a\\nb"}'];
      const source = '{\r\n  "items": [\n' + rows.join(',\r\n') + '\r] }';
      await pasteIntoEmpty(page, source);
      await enterExplorer(page, panel);
      await page.type('#structure-query', '$.items[*]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.structure-explorer__extract:enabled');
      await screenshot(page, 'matches-' + width);
      await page.click('.structure-explorer__extract');
      await page.waitForSelector('.records__copy:enabled');
      const preview = await page.$eval('.records', dialog => ({
        text: dialog.querySelector('textarea').value,
        fits: dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight + 1,
        focus: document.activeElement.getAttribute('aria-pressed'),
      }));
      const json = '[\n  ' + rows.join(',\n  ') + '\n]\n';
      check(width + ' · 查询结果含完整整数，提取窗口尺寸和键盘焦点正确',
        preview.text === json && preview.fits && preview.focus === 'true', preview);
      await screenshot(page, 'extract-' + width);
      await page.click('.records__copy');
      check(width + ' · 完整数组复制保持精度和转义', await page.evaluate(() => navigator.clipboard.readText()) === json);
      await page.click('.records [role=group] button:last-child');
      const file = await downloaded(page, '.records__download');
      check(width + ' · 下载 NDJSON 逐字验证通过，文件名不含用户字段',
        /^json-dialect-matches-\d{8}-\d{6}-\d{3}\.ndjson$/.test(file.file) && file.text === rows.join('\n') + '\n', file);
      await page.click('.records__reuse');
      await page.click('.batch-dialog [data-start]');
      await page.waitForSelector('.batch-dialog [data-copy]:enabled');
      await page.click('.batch-dialog [data-copy]');
      const batch = await page.evaluate(() => navigator.clipboard.readText());
      check(width + ' · 批处理读取全部提取行', batch.replace(/\s/g, '') === json.replace(/\s/g, ''), batch);
      await page.keyboard.press('Escape');
      await page.click('.structure-explorer__extract');
      await page.click('.records__reuse');
      await page.waitForSelector('.structure-explorer', { hidden: true });
      check(width + ' · 替换后输入区拿到数组和焦点', await editorClipboardEvent(page) === json);
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.down(modifier);
      try { await page.keyboard.press('z'); }
      finally { await page.keyboard.up(modifier); }
      const restored = await editorClipboardEvent(page);
      check(width + ' · 一次键盘撤销可恢复混合换行的原文', restored === source, JSON.stringify(restored));
    }, { panel, dark: panel });
  }
}

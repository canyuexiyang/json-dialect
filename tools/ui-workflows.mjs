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

export async function verifyTable(ctx) {
  const { check } = ctx;
  for (const width of [320, 1140]) {
    const panel = width === 320;
    await workflow(ctx, '表格与投影 ' + width, width, async page => {
      const id = i => String(9007199254740993n + BigInt(i));
      const source = Array.from({ length: 94 }, (_, i) => {
        const extra = i % 3 ? ',"owner":"' + ['张敏', '陈宁', '刘洋', '王晓'][i % 4] + '"' : '';
        return '{"id":' + id(i) + ',"state":"' + (i % 2 ? 'active' : 'pending') + '"' + extra +
          ',"steps":' + (i % 5 ? i % 7 : 'null') + ',"online":' + (i % 4 !== 0) +
          ',"tags":["review","v' + i % 4 + '"],"id":' + (8000 + i) + '}';
      });
      await pasteIntoEmpty(page, '[\r\n' + source.join(',\r\n') + '\r\n]');
      await enterExplorer(page, panel);
      await page.click('.structure-explorer__table');
      await page.waitForSelector('.record-table__extract:enabled');
      const info = await page.evaluate(() => {
        const dialog = document.querySelector('.record-table');
        const visible = [...dialog.querySelectorAll('header, .record-table__filters, footer')].every(block =>
          block.scrollWidth <= block.clientWidth + 1 && block.getBoundingClientRect().bottom < innerHeight);
        return {
          visible, focus: document.activeElement.getAttribute('aria-label'),
          rows: dialog.querySelectorAll('tbody tr').length,
          columns: [...dialog.querySelectorAll('.table-grid__field')].map(node => node.textContent),
          count: dialog.querySelector('.record-table__summary strong').textContent,
          fits: dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight + 1,
        };
      });
      check(width + ' · 表格分页、同名键分列与控件布局正确',
        info.visible && info.fits && info.focus === '筛选值' && info.rows === 40 && info.count === '94 / 94 行' &&
        info.columns[0] === 'id #1' && info.columns.at(-2) === 'id #2' && info.columns.at(-1) === 'owner', info);
      await screenshot(page, 'table-' + width);
      await page.click('.table-grid__cell');
      await page.keyboard.down('Control');
      try { await page.keyboard.press('End'); }
      finally { await page.keyboard.up('Control'); }
      // 第一行没有 owner，按首次出现顺序，它在第 2 个 id 后才出现。
      const missing = await page.evaluate(() => document.activeElement.dataset.kind === 'missing'
        && document.querySelector('.record-table__copy').disabled);
      await page.keyboard.press('ArrowLeft');
      const moved = await page.evaluate(() => {
        const active = document.activeElement;
        const cell = active.getBoundingClientRect();
        const visible = active.contains(document.elementFromPoint(cell.x + cell.width / 2, cell.y + cell.height / 2));
        return [active.textContent, document.querySelector('.record-table__detail code').textContent, visible];
      });
      check(width + ' · 键盘可在缺失项和同名键之间移动，焦点与原文位置一致',
        missing && moved[0] === '8039' && moved[1] === '$[39].id #2' && moved[2], moved);
      await page.select('.record-table [data-column]', '1');
      await page.type('.record-table input[type=search]', 'ACTIVE');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.record-table__summary strong')?.textContent === '47 / 94 行');
      await page.click('.record-table__choose');
      await screenshot(page, 'columns-' + width);
      await page.click('.columns__tools button:last-child');
      const blocked = await page.$eval('.columns__apply', el => el.disabled);
      await page.click('.columns input[value="0"]');
      await page.click('.columns__apply');
      await page.click('.record-table footer nav button:last-child');
      const summary = await page.evaluate(() => [
        document.querySelector('.record-table__hint').textContent,
        document.querySelectorAll('.record-table tbody tr').length,
        document.querySelector('.table-grid__cell').textContent,
      ]);
      check(width + ' · 选列不可为空、隐藏筛选列有提示、切页保留原始索引',
        blocked && summary[0].includes('隐藏列') && summary[1] === 7 && summary[2] === id(81), summary);
      await page.click('.record-table__extract');
      const file = await downloaded(page, '.records__download');
      const expected = '[\n  ' + Array.from({ length: 47 }, (_, i) => '{"id":' + id(i * 2 + 1) + '}').join(',\n  ') + '\n]\n';
      check(width + ' · 下载所有匹配页的选中字段，逐字保留 47 个长整数，不含其他字段',
        file.file.startsWith('json-dialect-rows-') && file.text === expected, file.file);
      await page.keyboard.press('Escape');
      await page.click('.record-table__locate');
      const selected = await page.evaluate(() => [getSelection()?.toString(), !document.querySelector('dialog[open]')]);
      check(width + ' · 表格定位精确选中第 82 条原始记录的第一个 id',
        selected[0] === id(81) && selected[1], selected);
    }, { panel, dark: panel });
  }
}

/** 只统计写入次数，不记录正文、字段、命令参数或剪贴板内容。 */
async function watchWrites(page) {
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

export async function verifyRedaction(ctx) {
  const { check } = ctx;
  for (const width of [320, 1110]) {
    const panel = width === 320;
    await workflow(ctx, '本地脱敏 ' + width, width, async page => {
      const source = '{"project":"本地联调","auth":{"token":"private-A"},"rows":[' +
        '{"id":9007199254740993,"email":"private-B","name":"private-C","state":"ready"},' +
        '{"id":9007199254740994,"phone":"private-D","name":"private-E","state":"active"}],' +
        '"X-API-KEY":"private-F","client_ip":"private-G","customKey":"private-H","price":1.2300e-9}';
      await pasteIntoEmpty(page, source);
      await page.waitForSelector('#btnCopy:enabled');
      await watchWrites(page);
      await page.click('#moreActions');
      await page.click('#btnRedact');
      await page.waitForSelector('.redact__copy:enabled');
      await page.click('.redact__keys');
      await page.waitForSelector('.redact-keys[open]');
      await page.keyboard.press('Escape');
      check(width + ' · 词表只关闭一层并恢复焦点',
        await page.evaluate(() => document.activeElement.classList.contains('redact__keys') && !!document.querySelector('.redact[open]')));
      await page.type('.redact [data-paths]', '$.absent');
      const pending = await page.evaluate(() => !document.querySelector('.redact__preview').value &&
        document.querySelector('.redact__copy').disabled && document.querySelector('.redact__download').disabled);
      await page.waitForSelector('.redact [data-paths][aria-invalid=true]');
      check(width + ' · 规则变更立即清空预览，未命中无可导出内容',
        pending && await page.$eval('.redact__status', el => el.textContent.includes('第 1 行')));
      await selectAll(page);
      await page.keyboard.type('$.rows[*].name');
      await page.type('.redact [data-fields]', 'customKey');
      await page.waitForFunction(() => document.querySelector('.redact__status')?.textContent.includes('已替换 8 处'));
      if (panel) {
        await screenshot(page, 'redact-rules-' + width);
        await page.click('.redact__show');
      }

      const safe = await page.evaluate(() => {
        const el = document.querySelector('.redact');
        const preview = el.querySelector('.redact__preview').value;
        return {
          count: preview.split('[已脱敏]').length - 1,
          noSecrets: !preview.includes('private-') && !el.textContent.includes('private-'),
          exact: preview.includes('9007199254740993') && preview.includes('1.2300e-9'),
          fits: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1,
          backdrop: getComputedStyle(el, '::backdrop').backgroundColor,
          writes: window.__writeCounts,
        };
      });
      check(width + ' · 预览遮盖所有指定值和原始编辑器，保留大整数与小数写法',
        safe.count === 8 && safe.noSecrets && safe.exact && safe.fits && safe.backdrop.startsWith('rgb('), safe);
      check(width + ' · 预览期间无存储或剪贴板写入', Object.values(safe.writes).every(count => count === 0), safe.writes);
      await screenshot(page, 'redact-' + width);
      const expected = await page.$eval('.redact__preview', field => field.value);
      await page.click('.redact__copy');
      const clipboard = await page.evaluate(() => navigator.clipboard.readText());
      const file = await downloaded(page, '.redact__download');
      check(width + ' · 主动复制与本地下载只得到已审核的完整副本',
        clipboard === expected && file.text === expected && file.file.startsWith('json-dialect-redacted-'), file.file);
      await page.keyboard.press('Escape');
      const after = await page.evaluate(() => ({
        focus: document.activeElement.id,
        closed: !document.querySelector('.redact[open]'),
        writes: window.__writeCounts,
      }));
      const original = await copiedOutput(page);
      check(width + ' · 关闭后回到更多操作，原结果未变且无脱敏规则存储写入',
        after.focus === 'moreActions' && after.closed && after.writes.clipboard === 1 &&
        !after.writes.extensions && !after.writes.webStorage && original.replace(/\s/g, '') === source, after);
    }, { panel, dark: panel, height: panel ? 720 : 780 });
  }
}

export async function verifyBatchReview(ctx) {
  const { check } = ctx;
  for (const width of [320, 1120]) {
    const panel = width === 320;
    await workflow(ctx, '逐条修订 ' + width, width, async (page, workers) => {
      const source = '{"id":9007199254740993,"price":26.50}\r\n{"id":9007199254740994,"price":}\r{"id":3,"price":-0}';
      const fixed = '{"id":9007199254740994,"price":1.2300e-9}';
      const lines = source.split(/\r\n?/);
      lines[1] = fixed;
      const array = '[\n' + lines.join(',\n') + '\n]\n';
      await pasteIntoEmpty(page, source);
      await page.waitForSelector('#suggestBox button');
      await page.click('#suggestBox button');
      await page.click('.batch-dialog [data-start]');
      await page.waitForSelector('.batch-dialog [data-summary]', { visible: true });
      await watchWrites(page);
      const file = await downloaded(page, '.batch-dialog [data-issues]');
      const issue = JSON.parse(file.text);
      check(width + ' · 下载的问题清单仅包含第 2 行，保留大整数原文及错误位置',
        file.file.endsWith('.ndjson') && file.file.includes('-issues-') && issue.line === 2 && issue.error?.line === 2 &&
        issue.source === source.split(/\r\n?/)[1] && !file.text.includes('26.50'), file.file);
      await page.click('.batch-records [data-line="2"] summary');
      await page.waitForSelector('.batch-row__edit');
      const mark = await page.$eval('.batch-records mark', el => el.textContent);
      check(width + ' · 展开原文标注出错字符，未经确认不能导出部分记录', mark === '}' &&
        await page.$eval('.batch-dialog [data-copy]', el => el.disabled), mark);
      await page.click('.batch-row__edit');
      await page.waitForSelector('[data-repair-input]');
      await selectAll(page);
      await page.keyboard.type('{\n"id":9007199254740994,\n"price":1.2300e-9\n}');
      await page.click('.batch-repair__check');
      await page.waitForSelector('.batch-repair__apply:enabled');
      await screenshot(page, 'batch-repair-' + width);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.discard-dialog__keep:focus');
      await page.keyboard.press('Escape');
      const saved = await page.$eval('.batch-repair', el => ({
        preview: el.querySelector('[data-repair-preview]').value,
        fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
      }));
      check(width + ' · Esc 保护未应用的手工修订，预览逐字保留数值', saved.preview === fixed && saved.fits, saved);
      await page.click('.batch-repair__apply');
      await page.waitForSelector('.batch-dialog [data-copy]:enabled');
      await page.select('.batch-dialog [data-filter]', 'repaired');
      const result = await page.$eval('.batch-dialog', el => ({
        summary: el.querySelector('[data-summary]').textContent,
        rows: el.querySelectorAll('tbody tr').length,
        filtered: el.querySelector('[data-scope]').textContent.includes('筛选不改变导出范围'),
        fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        writes: window.__writeCounts,
      }));
      check(width + ' · 修订进批次后无需再排除记录，无自动保存或复制',
        result.summary.includes('已修订 1') && result.rows === 1 && result.filtered && result.fits &&
        Object.values(result.writes).every(value => !value), result);
      await page.click('.batch-dialog [data-copy]');
      const clipboard = await page.evaluate(() => navigator.clipboard.readText());
      const batch = await downloaded(page, '.batch-dialog [data-download]');
      check(width + ' · 已筛选时仍完整复制 JSON 数组、下载三条准确的 NDJSON',
        clipboard === array && batch.text === lines.join('\n') + '\n' && batch.file.includes('-batch-'), batch.file);
      await page.click('.batch-dialog [data-replace]');
      await page.waitForSelector('.batch-dialog [data-cancel]:focus');
      await page.click('.batch-dialog [data-cancel]');
      await page.click('.batch-dialog [data-replace]');
      await page.click('.batch-dialog [data-apply]');
      const replaced = await editorClipboardEvent(page);
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.down(mod);
      await page.keyboard.press('z');
      await page.keyboard.up(mod);
      const restored = await editorClipboardEvent(page);
      check(width + ' · 确认替换后一次撤销逐字还原 CRLF、CR 及原错误',
        replaced === array && restored === source && workers.filter(file => file.includes('batch.worker-')).length === 2,
        { replaced, restored, workers });
    }, { panel, dark: panel, height: panel ? 720 : 780 });
  }

  await workflow(ctx, '逐行日志的局部确认', 1120, async page => {
    const source = [
      '{"id":9007199254740993,"state":"ready"}', '{"id":2,"state":}', 'INFO {"id":3,"state":"ok"}',
      'WARN [', '  {"id":4},', '  {"id":5}', ']', '{"id":6,"id":7}', 'true', '', '{"valid":1}',
    ].join('\r\n');
    await pasteIntoEmpty(page, source);
    await page.click('#btnBatch');
    await page.select('.batch-dialog [data-mode]', 'logs');
    await page.click('.batch-dialog [data-start]');
    await page.waitForSelector('.batch-dialog [data-select-all]', { visible: true });
    await screenshot(page, 'batch-logs-1120');
    await page.click('.batch-dialog [data-partial]');
    await page.type('.batch-dialog [data-search]', 'warn');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.batch-records tbody')?.children.length === 1);
    await page.click('.batch-dialog [data-select-all]');
    await page.click('.batch-dialog [data-confirm]');
    await page.waitForFunction(() => document.querySelector('[data-summary]')?.textContent.includes('待确认 1'));
    const after = await page.$eval('.batch-dialog', el => ({
      disabled: el.querySelector('[data-copy]').disabled && !el.querySelector('[data-partial]').checked,
      line: el.querySelector('tbody th')?.textContent,
      content: el.querySelector('tbody summary')?.textContent,
    }));
    check('确认筛选内的一条跨行日志，重置部分导出勾选，余下候选仍然保留',
      after.disabled && after.line === '4–7' && after.content === '修正 1 处 · [{"id":4},{"id":5}]', after);
    const file = await downloaded(page, '.batch-dialog [data-issues]');
    const issues = file.text.trimEnd().split('\n').map(s => JSON.parse(s));
    check('问题清单跨筛选包含失败和未确认记录，排除已确认的跨行日志',
      issues.length === 2 && issues[0].status === 'error' && issues[1].status === 'candidate' &&
      issues[1].source === 'INFO {"id":3,"state":"ok"}', issues);
  });

  await workflow(ctx, '批量停止及主线程降级', 1000, async page => {
    const source = '{"id":1}\n'.repeat(3999) + '{"id":9007199254740993}';
    await pasteIntoEmpty(page, source);
    await page.click('#btnBatch');
    const stopped = await page.$eval('.batch-dialog', el => {
      el.querySelector('[data-start]').click();
      el.querySelector('[data-stop]').click();
      return el.querySelector('.batch-status').textContent.includes('已停止') && el.querySelector('[data-results]').hidden;
    });
    check('立即取消本地 Worker 后没有半成品记录', stopped);
    await page.evaluate(() => { Object.defineProperty(window, 'Worker', { value: undefined }); });
    await page.click('.batch-dialog [data-start]');
    await page.waitForSelector('.batch-dialog [data-copy]:enabled');
    await page.click('.batch-dialog [data-next]');
    const state = await page.$eval('.batch-dialog', el => ({
      first: el.querySelector('tbody th').textContent,
      rows: el.querySelectorAll('tbody tr').length,
      page: el.querySelector('[data-page]').textContent,
    }));
    await page.click('.batch-dialog [data-copy]');
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    check('Worker 不可用时可重跑 4000 条，按 40 条分页且完整导出',
      state.first === '41' && state.rows === 40 && state.page === '2 / 100' &&
      clipboard === '[\n' + source.split('\n').join(',\n') + '\n]\n', state);
  });
}

async function chooseCompareFile(page, index, file) {
  const chooser = page.waitForFileChooser();
  const buttons = await page.$$('.cmp__open');
  await buttons[index].click();
  await (await chooser).accept([file]);
  await page.waitForFunction((i, name) => document.querySelectorAll('.cmp__source')[i]?.textContent === name,
    {}, index, path.basename(file));
}

export async function verifyComparison(ctx) {
  const { check } = ctx;
  const parent = path.resolve('.tmp', 'compare-input');
  fs.mkdirSync(parent, { recursive: true });
  const files = fs.mkdtempSync(path.join(parent, 'case-'));
  const before = '{\r\n  "orders": [\r\n    {"id":9007199254740993,"state":"pending","price":26.50},\r' +
    '    {"id":2,"state":"paid","price":1.50}\n  ],\r\n  "old":true,\n  "count":2\n}';
  const after = '{\r\n  "orders": [\r    {"id":2,"state":"paid","price":1.5},\r\n' +
    '    {"id":9007199254740993,"state":"ready","price":28.50}\n  ],\n  "new":false,\n  "count":"2"\n}';
  fs.writeFileSync(path.join(files, 'before.json'), before);
  fs.writeFileSync(path.join(files, 'after.json'), after);
  for (const width of [320, 1120]) {
    const panel = width === 320;
    await workflow(ctx, '文件结构对比 ' + width, width, async page => {
      await pasteIntoEmpty(page, '{"workspace":"kept"}');
      await page.waitForSelector('#btnCopy:enabled');
      await page.click('#moreActions');
      await page.click('#btnIndependent');
      await page.waitForSelector('#compareLeft');
      await watchWrites(page);
      await chooseCompareFile(page, 0, path.join(files, 'before.json'));
      await chooseCompareFile(page, 1, path.join(files, 'after.json'));
      await page.click('.cmp__advanced summary');
      await page.type('.cmp__array-key', 'id');
      await page.click('.cmp__number');
      await page.click('.cmp__advanced summary');
      await page.focus('#compareRight');
      await page.keyboard.down('Control');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Control');
      await page.waitForSelector('.cmp__summary');
      const review = await page.$eval('.cmp__workspace', el => ({
        count: el.querySelector('.cmp__summary').textContent,
        range: el.querySelector('.cmp__selection').textContent,
        marks: Array.from(el.querySelectorAll('.cmp__value-text mark'), mark => mark.textContent),
        fits: [el, el.querySelector('.cmp__structure'), el.querySelector('.cmp__values')].every(node => node.scrollWidth <= node.clientWidth + 1),
        writes: window.__writeCounts,
      }));
      check(width + ' · 成功读取两份文件并按长整数配对，快捷键对比突出行内变化且无自动存储',
        review.fits && review.count === '新增 1 · 删除 1 · 修改 3 · 类型变化 1' &&
        review.range.includes('$.orders[0].state → $.orders[1].state') &&
        review.marks.join('/') === 'pending/ready' && Object.values(review.writes).every(n => n === 0), review);
      await screenshot(page, 'diff-' + width);
      await page.click('[aria-label="复制右侧差异路径"]');
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      await page.click('[aria-label="在右侧定位第 4 行"]');
      const selection = await page.$eval('#compareRight', field => ({
        active: document.activeElement === field, text: field.value.slice(field.selectionStart, field.selectionEnd),
      }));
      check(width + ' · 两侧位置独立，复制右侧路径后可在混合换行文件精确选中对应值',
        copied === '$.orders[1].state' && selection.active && selection.text === '"ready"', { copied, selection });

      await page.select('.cmp__kind', 'numberFormat');
      await page.click('.cmp__scope input');
      const single = await downloaded(page, '.cmp__tools--export button:last-child');
      const part = JSON.parse(single.text);
      check(width + ' · 显式限定后下载仅有数字写法变化，保留全量统计且不携带文件名与无关值',
        single.file.startsWith('json-dialect-diff-filtered-') && part.selection === 'filtered' && part.changes.length === 1 &&
        part.counts.modified === 1 && part.totalCounts.modified === 3 &&
        part.changes[0].before.text === '1.50' && part.changes[0].after.text === '1.5' &&
        !single.text.includes('before.json') && !single.text.includes('pending'), single.file);
      await page.click('.cmp__scope input');
      await page.click('.cmp__tools--export button:first-of-type');
      const full = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
      const exact = full.changes.every(({ before: a, after: b }) =>
        (!a || before.slice(a.start, a.end) === a.text) && (!b || after.slice(b.start, b.end) === b.text));
      check(width + ' · 恢复完整范围后所有报告偏移都指向原文件对应字面量', exact && full.changes.length === 6, full.counts);
      await page.click('.cmp__swap');
      const stale = await page.$eval('.cmp__workspace', el => !el.querySelector('.cmp__structure') &&
        el.querySelector('.cmp__tools--export').hidden && el.querySelector('#compareLeft').value.includes('ready'));
      await page.keyboard.press('Escape');
      const kept = await copiedOutput(page);
      check(width + ' · 交换两侧后立即撤销报告，退出不改变主工作区', stale && kept.replace(/\s/g, '') === '{"workspace":"kept"}');
    }, { dark: panel, panel, height: panel ? 720 : 820 });
  }

  await workflow(ctx, '文本行内标记', 340, async page => {
    await page.click('#moreActions');
    await page.click('#btnIndependent');
    await page.type('#compareLeft', 'A\norder-0001\nB\ntotal 26.50\nC');
    await page.type('#compareRight', 'A\norder-0009\nB\ntotal 28.50\nC');
    await page.select('.cmp__mode select', 'text');
    await page.click('.cmp__actions button[type=submit]');
    await page.click('.cmp__changes-only input');
    await page.click('.cmp__results [aria-label="下一处差异"]');
    const unified = await page.$$eval('.cmp__row--cursor mark', marks => marks.map(n => n.textContent));
    await page.click('.cmp__tools button[aria-pressed]');
    await page.click('.cmp__results [aria-label="下一处差异"]');
    const sideBySide = await page.$eval('.cmp__workspace', el => ({
      marks: Array.from(el.querySelectorAll('.cmp__row--cursor mark'), n => n.textContent),
      lines: Array.from(el.querySelectorAll('.cmp__row--cursor .cmp__rowno'), n => n.textContent),
      equal: el.querySelectorAll('.cmp__line--equal').length, fits: el.scrollWidth <= el.clientWidth,
    }));
    check('统一和并排视图仅显示变动行，保留真实行号与连续差异边界',
      unified.join('') === '19' && sideBySide.marks.join('') === '68' && sideBySide.lines.join('') === '44' &&
      !sideBySide.equal && sideBySide.fits, { unified, sideBySide });
  }, { panel: true, height: 655 });

  await workflow(ctx, '压缩长行定位', 380, async page => {
    await page.click('#moreActions');
    await page.click('#btnIndependent');
    await page.$$eval('.cmp__inputs textarea', fields => fields.forEach((field, i) => {
      field.value = JSON.stringify({ msg: 'a'.repeat(4000), x: i, tail: 'b'.repeat(5000) });
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }));
    await page.click('.cmp__actions button[type=submit]');
    await page.click('[aria-label="在左侧定位第 1 行"]');
    const visible = await page.$eval('#compareLeft', field => {
      const ruler = document.createElement('span');
      ruler.style.font = getComputedStyle(field).font;
      ruler.style.whiteSpace = 'pre';
      ruler.textContent = field.value.slice(0, field.selectionStart);
      document.body.appendChild(ruler);
      const x = ruler.getBoundingClientRect().width - field.scrollLeft;
      ruler.remove();
      return { x, width: field.clientWidth, selected: field.value.slice(field.selectionStart, field.selectionEnd) };
    });
    check('定位 9000 字符的单行 JSON 时选区实际进入可见区域', visible.selected === '0' &&
      visible.x >= 0 && visible.x < visible.width - 10, visible);
  }, { panel: true, height: 640 });
}

export async function verifyRefresh(ctx) {
  const { check, base } = ctx;
  await workflow(ctx, '多工作区刷新与下载', 1080, async (page, workers) => {
    const escaped = '第一行\r\n"第二行"\r第三行\n🌱';
    const formatted = '{"id":9007199254740993, "id":2.00}\r\n';
    const large = '{"n":9007199254740993,"payload":"' + 'a'.repeat(5600000) + '"}\r\n';
    await pasteIntoEmpty(page, formatted);
    await page.click('#tabEscape');
    await pasteIntoEmpty(page, escaped);
    await page.click('#tabConvert');
    await page.select('#fmtSelect', 'json');
    await watchWrites(page);
    await pasteIntoEmpty(page, large);
    const ready = '#refreshStatus[data-state="packed"]';
    await page.waitForSelector(ready);
    const before = await page.evaluate(() => [sessionStorage.length, window.__writeCounts.webStorage]);
    check('大输入压缩就绪，离页前 sessionStorage 为空且期间未写入', before.every(n => n === 0), before);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector(ready);
    const after = await page.evaluate(() => [
      document.querySelector('#app').dataset.channel, document.getElementById('statsIn').textContent,
      document.getElementById('resetAuto').hidden, sessionStorage.length,
    ]);
    check('超额刷新后恢复当前工作区、原文长度和来源锁定，立即消费快照',
      after[0] === 'convert' && after[1].includes(String(large.length)) && !after[2] && after[3] === 0, after);
    await page.click('#tabEscape');
    const count = workers.filter(name => name.includes('refresh.worker-')).length;
    check('切换工作区只更新设置，不再出现等待压缩的间隙', !!(await page.$(ready)) && count === 2, workers);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector(ready);
    check('切换后连续刷新回到转义工作区', await page.$eval('#app', el => el.dataset.channel === 'escape'));
    await page.click('#moreActions');
    await page.click('#btnSaveInput');
    await page.waitForSelector('.input-files[open]');
    check('原文下载只列非空工作区，焦点在当前输入',
      await page.evaluate(() => document.querySelectorAll('.input-files li').length === 3 &&
        document.activeElement.dataset.workspace === 'escape' && sessionStorage.length === 0));
    await screenshot(page, 'inputs-1080');
    for (const [id, input] of [['format', formatted], ['escape', escaped], ['convert', large]]) {
      const { text, file } = await downloaded(page, '.input-files button[data-workspace=' + id + ']');
      check('原文下载保留 ' + id + ' 的全部内容与换行',
        file.startsWith('json-dialect-input-' + id + '-') && file.endsWith('.txt') && text === input, [file, text.length]);
    }
    await page.keyboard.press('Escape');
    check('下载窗口关闭后返回更多操作', await page.evaluate(() => document.activeElement.id === 'moreActions'));
  });

  await workflow(ctx, '刷新异常与存储禁用', 320, async page => {
    await page.evaluate(() => sessionStorage.setItem('json-dialect-refresh-snapshot', 'json-dialect-gzip-1:invalid'));
    await page.goto(base + '/app.html');
    await page.waitForSelector('#refreshStatus[data-state="invalid"]');
    check('损坏的快照给出提示且不再重放', await page.evaluate(() =>
      !document.getElementById('refreshStatus').hidden && sessionStorage.length === 0));
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, 'sessionStorage', {
        get() { throw new DOMException('Storage denied', 'SecurityError'); },
      });
    });
    await page.reload();
    await page.waitForSelector('#editorIn .cm-content');
    const source = '{"ready":true}';
    await pasteIntoEmpty(page, source);
    await page.waitForSelector('#refreshStatus[data-state="unavailable"]');
    const output = await copiedOutput(page);
    check('禁用会话存储后仍可正常启动、提示风险、生成与复制', JSON.parse(output).ready);
    await page.click('#refreshStatus button');
    await page.waitForSelector('.input-files[open]');
    const fits = await page.$eval('.input-files', el => el.scrollWidth <= el.clientWidth + 1);
    const saved = await downloaded(page, '.input-files [data-workspace=format]');
    check('窄屏可直接从风险提示下载本地输入', fits && saved.text === source);
  }, { panel: true, dark: true });
}

export async function verifyStringExplorer(ctx) {
  const { check } = ctx;
  const inspect = '.structure-explorer__inspect';
  const layer = '.structure-explorer__layer:not([hidden])';
  const primary = '.structure-explorer__primary';
  const query = async (page, value) => {
    await page.focus('#structure-query');
    await selectAll(page);
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
  };
  for (const width of [320, 1100]) {
    const panel = width === 320;
    await workflow(ctx, '内层字符串 ' + width, width, async page => {
      const raw = '{"total":2, "items":[{"id":9007199254740993,"state":"pending"},\r\n' +
        '{"id":9007199254740994,"state":"active"}]}\r';
      const original = JSON.stringify({ event: 'sale', payload: raw, debug: 'outer-only' });
      await pasteIntoEmpty(page, original);
      await enterExplorer(page, panel);
      await query(page, '$.payload');
      const accessible = await page.$eval(inspect, el => {
        const rect = el.getBoundingClientRect();
        return rect.width && rect.height && el === document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      });
      check(width + ' · 长字符串的查看入口无需先滚动预览', accessible);
      await page.click(inspect);
      await page.waitForSelector(layer);
      await query(page, '$.items[*].id');
      const view = await page.$eval('.structure-explorer', el => ({
        layer: el.querySelector('.structure-explorer__layer span').textContent,
        value: el.querySelector('.structure-explorer__value').textContent,
        position: el.querySelector('.structure-explorer__position').textContent,
        fits: [el, ...el.querySelectorAll('header, .structure-explorer__layer, .structure-explorer__primary')]
          .every(item => item.scrollWidth <= item.clientWidth + 1),
      }));
      check(width + ' · 本层独立查询、精确数字与来源说明', view.fits && view.value === '9007199254740993' &&
        view.position === '1 / 2' && view.layer.includes('$.payload'), view);
      await screenshot(page, 'string-' + width);
      await page.keyboard.press('Escape');
      const restored = await page.evaluate(() => [
        document.getElementById('structure-query').value,
        document.activeElement.classList.contains('structure-explorer__inspect'),
      ]);
      check(width + ' · Esc 逐层返回并恢复查询和焦点', restored[0] === '$.payload' && restored[1], restored);
      await page.click(inspect);
      await page.waitForSelector(layer);
      await page.click('.structure-explorer__reuse');
      const focus = await page.evaluate(() => document.getElementById('editorIn').contains(document.activeElement));
      const text = await editorClipboardEvent(page);
      check(width + ' · 只替换为本层原文，焦点回到输入区', focus && text === raw, text.length);
      await page.keyboard.down('Control');
      try { await page.keyboard.press('z'); } finally { await page.keyboard.up('Control'); }
      check(width + ' · 一次撤销恢复外层正文', await editorClipboardEvent(page) === original);
    }, { panel, dark: panel });
  }

  await workflow(ctx, '带外壳的内层字符串', 1100, async (page, workers) => {
    const payload = '{"a":"skip","data":"duplicate","data":"\\u4e2d"}' + ' '.repeat(110000);
    const text = ' \r\n' + JSON.stringify(JSON.stringify({ payload }));
    await pasteIntoEmpty(page, text);
    await page.waitForSelector('#btnCopy:enabled');
    await enterExplorer(page, false);
    await query(page, '/payload');
    const option = await page.$eval('.structure-explorer select', el => el.selectedOptions[0].textContent);
    const processWorkers = () => workers.filter(name => name.includes('process.worker-')).length;
    const before = processWorkers();
    check('Java 外壳按解码输入打开', option === '输入（解码）', option);
    await page.evaluate(selector => {
      document.querySelector(selector).click();
      document.querySelector(selector).click();
    }, inspect);
    check('大字符串本地读取可中止，原查询未丢失',
      await page.$eval('.structure-explorer__status', el => el.textContent.includes('已停止')) &&
      await page.$eval('#structure-query', el => el.value === '/payload'));
    await page.click(inspect);
    await page.waitForSelector(layer);
    await query(page, '$.data');
    await page.focus('.structure-explorer__viewport');
    await page.keyboard.press('End');
    await page.click(primary + ' button:first-child');
    const selected = await page.evaluate(() => getSelection()?.toString());
    const encoded = s => JSON.stringify(s).slice(1, -1);
    check('两层转义后精确选中第二个同名键的原始转义值', selected === encoded(encoded('"\\u4e2d"')), selected);
    // 同一轮事件中被中止的线程可能早于 workercreated 事件退出，只核对成功读取新增的线程。
    check('载入大字符串使用实际处理线程', before >= 1 && processWorkers() > before, workers);
  });
}

export async function verifyTypeBatch(ctx) {
  const { check } = ctx;
  for (const width of [320, 1130]) {
    await workflow(ctx, '批量类型 ' + width, width, async page => {
      const order = i => '{id=00' + (100 + i) + ',name=商品' + i + ',qty=' + (i === 3 ? 'N/A' : 5 + i) + '}';
      const body = '{orders=[' + Array.from({ length: 26 }, (_, i) => order(i)).join(',') + '],id=9876}';
      const text = body + ' '.repeat(100001);
      await page.click('#tabConvert');
      await pasteIntoEmpty(page, text);
      const original = await copiedOutput(page);
      await watchWrites(page);
      await page.click('.typepanel__batch');
      await page.select('.type-batch__scope', 'path');
      const input = '.type-batch__filter input';
      await page.type(input, '$.orders[*].id');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.type-batch__apply:enabled');
      const stats = await page.evaluate(() => ({
        rows: document.querySelectorAll('.type-batch__list li').length,
        current: document.activeElement === document.querySelector('.type-batch__filter input'),
        preview: document.querySelector('.type-batch__list li').textContent,
        total: document.querySelector('.type-batch__apply').textContent,
        fits: ['.type-batch', '.type-batch__list'].every(s => {
          const el = document.querySelector(s);
          return el.scrollWidth <= el.clientWidth + 1;
        }),
      }));
      check(width + ' · 分页调整预览显示原始前导零，焦点与布局正确', stats.rows === 12 && stats.current
        && stats.preview.includes('100→"00100"') && stats.total.includes('26') && stats.fits, stats);
      await screenshot(page, 'type-batch-' + width);
      await page.click('.type-batch__pager button:last-child');
      const second = await page.$eval('.type-batch__list li', e => e.textContent);
      check(width + ' · 批量调整第二页按文档顺序继续', second.includes('orders[12].id'), second);
      await page.click('.type-batch__apply');
      await page.waitForSelector('#btnCopy:enabled');
      const changed = await page.evaluate(() => ({
        count: document.querySelector('.typepanel__head').textContent,
        writes: window.__writeCounts, focus: document.activeElement.classList.contains('typepanel__batch'),
      }));
      check(width + ' · 后台重排后焦点回到入口，未写剪贴板或存储', changed.count.includes('已覆盖 26/79')
        && changed.focus && Object.values(changed.writes).every(n => n === 0), changed);
      const python = await copiedOutput(page);
      check(width + ' · 修改全部分页命中的 26 个字段，其他同名键不受影响',
        (python.match(/'id': '00\d+'/g) ?? []).length === 26 && python.includes("'id': 9876"), python.slice(-90));
      await page.click('.typepanel__head');
      await page.click('.typepanel__row[data-path="/orders/0/id"] .typepanel__field');
      const located = await page.evaluate(() => getSelection()?.toString());
      check(width + ' · 类型行直接选中 Map 中完整的原始数字', located === '00100', located);
      await screenshot(page, 'type-panel-' + width);
      await page.click('.typepanel__undo');
      const undone = await copiedOutput(page);
      check(width + ' · 一次撤销精确恢复全部原始输出', undone === original);
      await page.click('.typepanel__batch');
      await page.select('.type-batch__target', 'number');
      await page.type(input, 'qty');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.type-batch__summary.is-error');
      const failure = await page.evaluate(() => ({
        disabled: document.querySelector('.type-batch__apply').disabled,
        details: document.querySelector('.type-batch__list').textContent,
      }));
      check(width + ' · 单个不兼容字段阻止整批，标出具体路径和值',
        failure.disabled && failure.details.includes('orders[3].qty') && failure.details.includes('N/A'), failure);
      await page.keyboard.press('Escape');
      check(width + ' · 关闭预览未提交任何更改', await copiedOutput(page) === original);
    }, { panel: width === 320, dark: width === 320, height: 856 });
  }
}

export async function verifyEscapes(ctx) {
  const { check } = ctx;
  for (const width of [320, 1100]) {
    await workflow(ctx, '文本转义 ' + width, width, async page => {
      await page.click('#tabEscape');
      await page.click('#escapeDirDecode');
      await page.select('#escapeStyleSelect', 'url');
      await pasteIntoEmpty(page, '%F0%9F%98%80+a%2Bb');
      const url = await copiedOutput(page);
      await page.select('#escapeStyleSelect', 'form');
      const form = await copiedOutput(page);
      check(width + ' · 相同输入按 URL 组件或表单值分别解码加号',
        url === '😀+a+b' && form === '😀 a+b', { url, form });
      await page.click('#btnClear');
      await page.select('#escapeStyleSelect', 'base64url');
      await pasteIntoEmpty(page, '"8J-YgGE"');
      check(width + ' · 无补位 Base64url 解码完整 UTF-8 文本', await copiedOutput(page) === '😀a');
      await page.select('#escapeStyleSelect', 'base64');
      const guard = await page.evaluate(() => ({
        disabled: ['#btnReuse', '#btnCopy', '#btnDownload'].every(sel => document.querySelector(sel).disabled),
        copyReset: document.querySelector('#copyLabel').textContent === '复制',
        error: document.querySelector('#statusMsg').textContent, stale: !document.querySelector('#staleBadge').hidden,
      }));
      check(width + ' · 不混用字母表，失败时旧输出禁止复用或复制',
        guard.disabled && guard.copyReset && guard.stale && guard.error.includes('Base64url'), guard);
      await page.click('#btnErrorDetail');
      await page.waitForSelector('#errorDetail .errdetail__head button');
      await page.click('#errorDetail .errdetail__head button');
      check(width + ' · 从错误详情选中首个非法字符', await page.evaluate(() => getSelection().toString()) === '-');
      await page.click('#btnClear');
      await pasteIntoEmpty(page, '\r\n  "5Lit\r\nZ h=="');
      await page.keyboard.down('Alt');
      await page.keyboard.press('e');
      await page.keyboard.up('Alt');
      const position = await page.evaluate(() => ({
        selection: getSelection().toString(), message: document.querySelector('#statusMsg').textContent,
        fits: ['.detectbar', '.toolbar'].every(s => {
          const el = document.querySelector(s);
          return el.scrollWidth <= el.clientWidth + 1;
        }),
      }));
      check(width + ' · Alt+E 越过引号、CRLF 和空白，定位非零填充位且无横向滚动',
        position.selection === 'h' && position.message.includes('第 3 行第 2 列') && position.fits, position);
      await screenshot(page, 'escape-error-' + width);
      await page.click('#btnClear');
      await page.select('#escapeStyleSelect', 'json');
      await page.click('#escapeDirEncode');
      await pasteIntoEmpty(page, "  'abc' ");
      const encoded = await copiedOutput(page);
      await page.click('#btnReuse');
      await page.click('#escapeDirDecode');
      const original = await copiedOutput(page);
      check(width + ' · 转义结果送回输入可还原单引号及外围空格',
        encoded.includes('\\u0027') && original === "  'abc' ", { encoded, original });
    }, { panel: width === 320, dark: width === 320, height: 820 });
  }
}

export async function verifyEscapeFlow(ctx) {
  const { check } = ctx;
  for (const width of [320, 1140]) {
    const panel = width === 320;
    await workflow(ctx, '多步转义 ' + width, width, async (page, workers) => {
      const previous = '{"previous":true}';
      const raw = '{"id":9007199254740993,"中文":"✈️","id":2}\r\n';
      const encoded = encodeURIComponent(Buffer.from(JSON.stringify(raw)).toString('base64'));
      await pasteIntoEmpty(page, previous);
      await page.click('#tabEscape');
      await pasteIntoEmpty(page, encoded);
      await watchWrites(page);
      if (panel) await page.click('#moreActions');
      await page.click('#btnSteps');
      await page.select('.step-editor__preset', '1');
      const canceled = await page.evaluate(() => {
        const q = selector => document.querySelector(selector);
        q('.escape-flow__start').click();
        const busy = !q('.escape-flow__stop').hidden;
        q('.escape-flow__stop').click();
        return busy && q('.escape-flow__copy').disabled && q('.escape-flow [role=status]').textContent.includes('已停止');
      });
      check(width + ' · 多步操作可以中止，结果不交付', canceled);
      await page.click('.escape-flow__start');
      await page.waitForSelector('.escape-flow__copy:enabled');
      const view = await page.evaluate(() => ({
        frames: document.querySelector('.escape-flow__view select').options.length,
        writes: window.__writeCounts, focus: document.activeElement.classList.contains('escape-flow__start'),
        fits: ['.escape-flow', '.step-editor__list', '.escape-flow__view', '.escape-flow footer'].every(s => {
          const el = document.querySelector(s);
          return el.scrollWidth <= el.clientWidth + 1;
        }),
      }));
      check(width + ' · 真实线程运行三步，不写历史，布局与焦点正常',
        view.frames === 4 && view.fits && view.focus && Object.values(view.writes).every(n => n === 0)
        && workers.some(file => file.includes('process.worker-')), view);
      await screenshot(page, 'steps-' + width);
      await page.select('.escape-flow__view select', '2');
      const internal = await page.evaluate(() => [
        document.querySelector('.escape-flow textarea').value,
        ['copy', 'download', 'send'].every(s => document.querySelector('.escape-flow__' + s).disabled),
      ]);
      check(width + ' · 查看第二步只预览，不允许误交付', internal[0] === JSON.stringify(raw) && internal[1], internal);
      await page.select('.escape-flow__view select', '3');
      await page.click('.escape-flow__copy');
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const file = await downloaded(page, '.escape-flow__download');
      check(width + ' · 最终结果复制与本地下载保留 CRLF、重复键和大整数',
        copied === raw && file.text === raw && file.file.endsWith('.txt'), { copied, file });
      await page.click('.escape-flow__send');
      check(width + ' · 送到格式化工作区得到解码结果', await editorClipboardEvent(page) === raw);
      await page.keyboard.down('Control');
      try { await page.keyboard.press('z'); } finally { await page.keyboard.up('Control'); }
      check(width + ' · 一次撤销恢复前一份格式化输入', await editorClipboardEvent(page) === previous);
      await page.click('#tabEscape');
      await page.focus('#editorIn .cm-content');
      check(width + ' · 转义原文仍然保留', await editorClipboardEvent(page) === encoded);
    }, { panel, dark: panel, height: 820 });
  }

  await workflow(ctx, '局部预览定位', 375, async page => {
    const input = encodeURIComponent('5Lit'.repeat(7000) + '\r\nX!YZ');
    await page.click('#tabEscape');
    await pasteIntoEmpty(page, input);
    await page.click('#moreActions');
    await page.click('#btnSteps');
    await page.select('.step-editor__preset', '1');
    await page.click('.escape-flow__start');
    await page.waitForSelector('.escape-flow__locate:not([hidden])');
    await page.click('.escape-flow__locate');
    const failure = await page.$eval('.escape-flow textarea', field => ({
      excerpt: field.value.substring(field.selectionStart, field.selectionEnd),
      top: field.scrollTop, bottom: field.scrollHeight - field.scrollTop - field.clientHeight,
      blocked: document.querySelector('.escape-flow__copy').disabled,
      error: document.querySelector('.escape-flow [role=status]').textContent,
    }));
    check('截断预览在原始步骤内定位错误并滚动到选区，后续步骤不执行',
      failure.excerpt === '!' && failure.blocked && failure.error.includes('第 2 步') && failure.bottom < 30, failure);
    await screenshot(page, 'steps-error-375');
  }, { panel: true, height: 674 });
}

/** 读取浏览器实际暴露的名称、值与只读标记。DOM 属性正确时无障碍树仍可能错误。 */
async function accessibleNames(page) {
  const client = await page.createCDPSession();
  try {
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    return nodes.filter(n => !n.ignored).map(n => ({
      role: n.role?.value, name: n.name?.value, value: n.value?.value,
      readOnly: n.properties?.find(p => p.name === 'readonly')?.value?.value,
    }));
  } finally { await client.detach(); }
}

export async function verifyKeyboard(ctx) {
  const { check } = ctx;
  for (const width of [320, 1100]) {
    const panel = width === 320;
    await workflow(ctx, '键盘和焦点 ' + width, width, async page => {
      const key = name => page.keyboard.press(name);
      const focus = selector => page.evaluate(s => document.activeElement.matches(s), selector);
      const accessibility = await accessibleNames(page);
      const has = (role, name) => accessibility.find(node => node.role === role && node.name === name);
      check(width + ' · 读屏可区分输入/输出、编辑与只读、标题和面板',
        has('heading', 'JSON Dialect') && has('tabpanel', '格式化 输入') && has('tabpanel', '格式化 输出') &&
        has('textbox', '输入编辑器')?.readOnly === false && has('textbox', '输出编辑器')?.readOnly === true,
        accessibility.filter(n => ['heading', 'textbox', 'tabpanel'].includes(n.role)));
      await page.focus('.sel__trigger');
      await key('End');
      await key('Enter');
      const chosen = (await accessibleNames(page)).find(n => n.role === 'combobox' && n.name === '来源格式');
      check(width + ' · 组合框的名称与实际选择值分开读出', chosen?.value === 'Map.toString()', chosen);
      await page.click('#resetAuto');
      await pasteIntoEmpty(page, '{"name":"local","ok":true}');
      const opener = panel ? '#modeChip' : '#moreActions';
      await page.focus(opener);
      await key('ArrowUp');
      const last = await focus('#btnSaveInput');
      await key('Enter');
      await page.waitForSelector('dialog[open]');
      await key('Escape');
      check(width + ' · 从菜单末项打开子窗口后，Esc 恢复原入口', last && await focus(opener));
      await page.focus('#editorIn .cm-content');
      await page.keyboard.down('Alt');
      try { await key('k'); } finally { await page.keyboard.up('Alt'); }
      const modal = await accessibleNames(page);
      await key('Tab');
      const tabbed = await focus('.cmdhelp__close');
      await key('Tab');
      const searched = await focus('.cmdhelp__search');
      await key('ArrowDown');
      const selected = await page.$eval('.cmdhelp__search', el => {
        const current = document.getElementById(el.getAttribute('aria-activedescendant'));
        return current?.matches('[aria-selected=true][role=option]:not(:disabled)') &&
          el.parentElement.querySelectorAll('[aria-selected=true]').length === 1;
      });
      check(width + ' · 命令窗口隔离后台焦点，Tab 循环，方向键只选择一个可用项',
        !modal.some(n => n.name === '输入编辑器') && tabbed && searched && selected);
      await page.keyboard.type('no-such-command');
      const empty = await page.$eval('.cmdhelp__search', el => el.getAttribute('aria-expanded') === 'false' &&
        !el.hasAttribute('aria-activedescendant'));
      await key('Enter');
      await key('Escape');
      check(width + ' · 空搜索回车不执行，Esc 返回编辑器', empty && await focus('#editorIn .cm-content'));
      await page.click('#btnCommands');
      await page.keyboard.type('Alt+3');
      await key('Enter');
      check(width + ' · 再次打开命令并执行仅有的匹配项', await focus('#tabConvert[aria-selected=true]'));
      await page.click('#tabEscape');
      await page.setViewport({ width, height: 366 });
      const styles = '.sel:has(#escapeStyleSelect) .sel__trigger';
      await page.focus(styles);
      await key('End');
      await page.waitForFunction(() => !document.getAnimations().some(a => a.animationName === 'pop-in'));
      const menu = await page.$eval(styles, button => {
        const list = document.getElementById(button.getAttribute('aria-controls'));
        const active = document.getElementById(button.getAttribute('aria-activedescendant'));
        const box = list.getBoundingClientRect();
        const item = active?.getBoundingClientRect();
        return { visible: !list.hidden && box.top >= 0 && box.bottom <= innerHeight && item &&
          item.top >= box.top && item.bottom <= box.bottom, active: active?.textContent,
          height: list.clientHeight, scrolled: list.scrollTop, bounds: [box.y, box.bottom, item?.y, item?.bottom],
          style: list.getAttribute('style'), trigger: button.getBoundingClientRect().toJSON() };
      });
      await key('Escape');
      check(width + ' · 矮窗口最后一个编码选项仍可见，取消后留在组合框', menu.visible && await focus(styles), menu);
    }, { panel, dark: panel, height: 710 });
  }
}

export async function verifyFindPanel(ctx) {
  const { check } = ctx;
  for (const width of [320, 1100]) {
    const panel = width === 320;
    await workflow(ctx, '编辑器查找 ' + width, width, async (page, workers) => {
      const source = '{\r\n  "name":"item-12",\r  "memo":"row\\nitem-34",\n  "id":9007199254740993\r\n}';
      await pasteIntoEmpty(page, source);
      await page.waitForSelector('#btnCopy:enabled');
      const key = name => page.keyboard.press(name);
      const ctrl = async name => {
        await page.keyboard.down('Control');
        try { await key(name); } finally { await page.keyboard.up('Control'); }
      };
      const count = value => page.waitForFunction(text =>
        document.querySelector('#editorIn .jd-find__count')?.textContent === text, {}, value);
      const click = name => page.click('#editorIn .jd-find button[name="' + name + '"]');
      await page.focus('#editorIn .cm-content');
      await ctrl('f');
      await page.keyboard.type('\\n');
      await count('1 处');
      await key('Enter');
      await count('1/1');
      const initial = await page.$eval('.jd-find', panel => ({
        compact: panel.clientHeight <= 42, fits: panel.scrollWidth <= panel.clientWidth + 1,
        selection: getSelection()?.toString(), name: panel.getAttribute('aria-label'),
        focused: document.activeElement.matches('input[name=search]'),
      }));
      check(width + ' · 查找默认仅一行，原文反斜杠和 n 只命中一次',
        initial.name === '查找输入' && initial.compact && initial.fits && initial.focused, initial);
      await click('options');
      await click('escapes');
      await count('4 处');
      await click('escapes');
      await click('regexp');
      const field = '#editorIn input[name=search]';
      await page.focus(field);
      await selectAll(page);
      await page.keyboard.type('item-(\\d+)');
      await count('2 处');
      await key('Enter');
      await count('2/2');
      await page.keyboard.down('Shift');
      try { await key('Enter'); } finally { await page.keyboard.up('Shift'); }
      await count('1/2');
      await click('edit');
      await page.keyboard.type('sku-$1');
      const layout = await page.$eval('.jd-find', panel => ({
        visible: panel.scrollWidth <= panel.clientWidth && panel.parentElement.scrollHeight <= panel.parentElement.clientHeight + 1,
        replacement: panel.querySelector('input[name=replace]').value,
        marks: [...document.querySelectorAll('#editorIn .cm-searchMatch')].map(n => n.textContent).join(''),
        active: document.querySelector('#editorIn .cm-searchMatch-selected')?.textContent,
      }));
      check(width + ' · 正则线程定位前后两处，高亮与替换控件可见',
        workers.some(n => n.startsWith('find.worker')) && layout.visible &&
        layout.marks === 'item-12item-34' && layout.active === 'item-12' && layout.replacement === 'sku-$1', layout);
      await screenshot(page, 'find-' + width);
      await click('replaceAll');
      await page.waitForFunction(() => document.querySelector('.jd-find__notice')?.textContent.includes('已替换 2 处'));
      await key('Escape');
      check(width + ' · 关闭查找后返回输入，捕获组替换保留原始混合换行',
        await editorClipboardEvent(page) === source.replaceAll('item-', 'sku-'));
      await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
      try { await key('z'); } finally { await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control'); }
      const restored = await editorClipboardEvent(page);
      check(width + ' · 整批替换只需一次撤销', restored === source, restored.length);
      await page.waitForSelector('#btnCopy:enabled');
      await page.focus('#editorOut .cm-content');
      await ctrl('f');
      await page.keyboard.type('item');
      await page.waitForFunction(() => document.querySelector('#editorOut .jd-find__count')?.textContent === '2 处');
      await key('F3');
      const output = await page.$eval('#editorOut .jd-find', panel => ({
        readOnly: !panel.querySelector('[name=edit], [name=replace], [name=replaceAll]'),
        position: panel.querySelector('.jd-find__count').textContent,
      }));
      check(width + ' · 只读输出可用 F3 查找，没有替换入口',
        output.readOnly && output.position === '1/2', output);
      await key('Escape');
    }, { panel, dark: panel, height: 800 });
  }
}

export async function verifyExamples(ctx) {
  const { check } = ctx;
  for (const width of [320, 1140]) {
    const panel = width === 320;
    await workflow(ctx, '示例库 ' + width, width, async page => {
      const key = name => page.keyboard.press(name);
      const visible = selector => page.waitForSelector(selector, { visible: true });
      const open = async () => {
        await page.click('#moreActions');
        await page.click('#btnExamples');
        await visible('.examples input');
      };
      const empty = await page.$eval('#emptyHints', hints => {
        const buttons = [...hints.querySelectorAll('[data-example]')].map(node => {
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return hit === node ? node.dataset.example : '';
        });
        return { buttons, overflow: hints.scrollHeight - hints.clientHeight, label: document.querySelector('.sel__value').textContent };
      });
      check(width + ' · 空白输入能点击四种来源和示例库，不残留上次来源',
        empty.label === '自动识别' && empty.overflow <= 1 && empty.buttons.join() === 'json,python,java,map,library', empty);
      await screenshot(page, 'empty-' + width);
      await page.click('[data-example=library]');
      await visible('.examples input');
      await screenshot(page, 'examples-' + width);
      await key('ArrowUp');
      const last = await page.$eval('.examples input', field => {
        const option = document.getElementById(field.getAttribute('aria-activedescendant'));
        const item = option.getBoundingClientRect();
        const list = option.parentNode.getBoundingClientRect();
        return { id: option.id, visible: item.top >= list.top - 1 && item.bottom <= list.bottom + 1,
          panes: document.querySelectorAll('.examples pre').length, bounds: [item.y, item.bottom, list.y, list.bottom],
          scroll: [option.parentNode.scrollTop, option.parentNode.scrollHeight] };
      });
      check(width + ' · 方向键循环到末项，两篇对比原文并存', last.id === 'example-compare' && last.visible && last.panes === 2, last);
      await page.keyboard.type('jsonpath');
      await key('Enter');
      await visible('.structure-explorer__viewport[role=listbox] [role=option]');
      const hits = await page.$$eval('.structure-explorer__viewport [role=option]', rows => rows.map(row => row.textContent));
      check(width + ' · 点一次示例直接查询真实订单', hits.length === 2 && hits[0].includes('101') && hits[1].includes('102'), hits);
      await key('Escape');
      const before = await copiedOutput(page);
      await open();
      await key('Enter');
      const guarded = await page.$eval('.examples__start', button => button.disabled);
      await page.keyboard.type('ndjson');
      await page.click('#example-ndjson');
      await key('Enter');
      await visible('.batch-dialog [data-start]');
      await page.click('.batch-dialog [data-start]');
      await visible('.batch-dialog [data-summary]');
      const summary = await page.$eval('.batch-dialog [data-summary]', node => node.textContent);
      await key('Escape');
      const preserved = await page.evaluate(() => document.activeElement.id === 'moreActions');
      check(width + ' · 已有输入只试用独立批次，确认焦点与原始结果都恢复',
        guarded && preserved && summary.includes('成功 2 · 失败 1') && await copiedOutput(page) === before, { guarded, preserved, summary });
      await page.focus('#editorOut .cm-content');
      await page.keyboard.down('Alt');
      try { await key('k'); } finally { await page.keyboard.up('Alt'); }
      await page.keyboard.type('cmd f');
      const choice = await page.$eval('.cmdhelp__search', field => field.getAttribute('aria-activedescendant'));
      await key('Enter');
      const target = await page.evaluate(() => document.activeElement.matches('#editorOut .jd-find input'));
      check(width + ' · 从输出区搜索命令优先打开只读查找', choice === 'command-findOut' && target, { choice, target });
    }, { panel, dark: !panel, height: panel ? 640 : 780 });
  }
}

export async function verifyCharacters(ctx) {
  const { check } = ctx;
  for (const [width, height, dark] of [[320, 640, false], [380, 482, true], [1080, 765, false]]) {
    await workflow(ctx, '字符检查 ' + width, width, async page => {
      const source = '{\r\n\t"file\u202Ename": "ok\u202E",\r  "b":"\\u200B\u200b\u00a0","c":"\u2068示例\u2069👨‍👩‍👧",\n' +
        '  "n":90071992547409931, "n":-0.00e+7\n}';
      const expected = source.replace(/[\u202E\u200b\u00a0\u2068\u2069\u200d]/g, x =>
        '\\u' + x.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase());
      const key = name => page.keyboard.press(name);
      await pasteIntoEmpty(page, source);
      await page.waitForSelector('#btnCopy:enabled');
      await watchWrites(page);
      await page.click('#moreActions');
      await page.click('#btnCharacters');
      await page.waitForSelector('.chars__context mark');
      const result = await page.$eval('.chars', el => {
        const hit = selector => {
          const button = el.querySelector(selector);
          const box = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        };
        return {
          visible: ['.chars__list [aria-selected=true]', '.chars__filter input', '.chars__prev', '.chars__next',
            '.chars__context mark', '.chars__locate', '.chars__copy', '.chars__export'].every(hit),
          width: el.scrollWidth - el.clientWidth, size: el.querySelector('.chars__summary').textContent,
          groups: el.querySelector('.chars__counts').textContent, start: el.querySelector('.chars__coordinates').textContent,
        };
      });
      check(width + ' · 文本计数与混合换行正确，检索、前后跳转、底栏同时可见',
        result.size.includes('UTF-8 ' + Buffer.byteLength(source) + ' 字节') &&
        result.size.includes('混合换行 · CRLF 1 · LF 2 · CR 1 · Tab 1') && result.groups.includes('实际 8 处 · 转义 1 处') &&
        result.start.includes('偏移 ' + source.indexOf('\u202E')) && result.width <= 1 && result.visible, result);
      await screenshot(page, 'characters-' + width);
      await page.click('.chars__next');
      const second = await page.$eval('.chars__coordinates', el => el.textContent);
      await page.click('.chars__export');
      await page.waitForSelector('.char-export__copy:enabled');
      const writes = await page.evaluate(() => window.__writeCounts);
      check(width + ' · 逐处核对与预览均不写入存储或剪贴板',
        second.endsWith('偏移 ' + source.lastIndexOf('\u202E')) && Object.values(writes).every(n => n === 0), { second, writes });
      await screenshot(page, 'explicit-' + width);
      await page.$eval('.char-export textarea', el => { el.value = 'partial'; });
      const file = await downloaded(page, '.char-export__download');
      await page.click('.char-export__copy');
      const copy = await page.evaluate(() => navigator.clipboard.readText());
      check(width + ' · 下载与复制保留 CRLF、CR、重复键和数字，原有转义不变',
        file.file.endsWith('.json') && file.text === expected && copy === expected, { file, copy, expected });
      await key('Escape');
      await page.select('.chars__filter select', 'escaped');
      await page.focus('.chars__filter input');
      await page.keyboard.type('u+200b');
      await key('ArrowDown');
      await key('Enter');
      const selected = await page.evaluate(() => getSelection()?.toString());
      check(width + ' · Enter 回到第三行并选中原始的六个转义字符', selected === '\\u200B', selected);
      await page.click('#btnClear');
      await pasteIntoEmpty(page, '{\r\n"note":"表情🍏\\q"}');
      await page.keyboard.down('Alt');
      try { await key('e'); } finally { await page.keyboard.up('Alt'); }
      const error = await page.evaluate(() => getSelection()?.toString());
      check(width + ' · 严格 JSON 下 Alt+E 选中 emoji 后的无效转义', error === '\\q', error);
    }, { panel: width < 500, height, dark });
  }
}

export async function verifyTableProfile(ctx) {
  const { check } = ctx;
  for (const width of [320, 1120]) {
    const panel = width < 500;
    await workflow(ctx, '字段分布 ' + width, width, async page => {
      const records = Array.from({ length: 140 }, (_, i) => ({
        id: String(9007199254740990n + BigInt(i)), amount: i % 4 ? i + 0.6 : 12300,
        state: i % 3 ? 'payment failed' : 'completed',
        owner: i % 6 ? ['小周', '小李', '小刚', '王晓', '王兵', '小张', '小毛', '小杨', '小杨', '王佳', '小周', '小王', ''][i % 13] : null,
      }));
      const raw = row => '{"id":' + row.id + ',"state":"' + row.state + '","金额":' +
        (row.amount === 12300 ? '1.2300e4' : row.amount) + ',"人员":' + JSON.stringify(row.owner) + '}';
      await pasteIntoEmpty(page, '[\n' + records.map(raw).join(',\n') + '\n]');
      await enterExplorer(page, panel);
      await page.click('.structure-explorer__table');
      await page.waitForSelector('.record-table__profile:enabled');
      await watchWrites(page);
      const filter = (selector, value) => page.select('.record-table [data-' + selector + ']', value);
      const enter = async text => {
        await page.type('.record-table input[type=search]', text);
        await page.keyboard.press('Enter');
      };
      const total = () => page.$eval('.record-table__summary strong', el => el.textContent);
      await filter('column', '1');
      await enter('fail');
      await page.click('.record-table__pin');
      await filter('column', '2');
      await filter('match', 'gte');
      await enter('1e');
      const invalid = await page.$eval('.record-table', el => ({
        gridEmpty: !el.querySelector('.table-grid__cell'),
        disabled: ['profile', 'extract', 'pin'].every(name => el.querySelector('.record-table__' + name).disabled),
        invalid: el.querySelector('input[type=search]').getAttribute('aria-invalid'),
      }));
      check(width + ' · 未完成的指数不展示旧行，不可固定、统计和提取',
        invalid.gridEmpty && invalid.disabled && invalid.invalid === 'true', invalid);
      await enter('2');
      const rows = records.filter(row => row.state.includes('fail') && row.amount >= 100);
      await page.click('.record-table__profile');
      await page.waitForSelector('.profile__apply:enabled');
      const numeric = await page.$eval('.profile', el => ({
        count: el.querySelector('.profile__head span').textContent,
        range: el.querySelector('.profile__range').textContent,
        first: el.querySelector('.profile__list strong').textContent,
        fits: el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
      }));
      check(width + ' · 分布仅统计同时满足状态和金额的行，范围保留指数写法',
        numeric.count === '当前 ' + rows.length + ' 行' && numeric.fits && numeric.range.includes('最小 101.6') &&
        numeric.range.includes('最大 1.2300e4') && +numeric.first === rows.filter(row => row.amount === 12300).length, numeric);
      await screenshot(page, 'profile-numeric-' + width);
      await page.select('.profile__head select', '3');
      await page.select('.profile__filters select', 'repeated');
      await screenshot(page, 'profile-owner-' + width);
      await page.focus('.profile__filters input');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      const subset = rows.filter(row => row.owner === '小杨');
      const state = await page.$eval('.record-table', el => {
        const chips = [...el.querySelectorAll('.record-table__pinned button')];
        return {
          visible: [...chips, el.querySelector('.record-table__extract')].every(button => {
            const box = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          }),
          text: chips.map(button => button.textContent), writes: window.__writeCounts,
          count: el.querySelector('.record-table__summary strong').textContent,
          first: el.querySelector('.table-grid__cell').textContent,
        };
      });
      check(width + ' · 键盘按重复值进一步筛选，多条条件和导出按钮均可直接访问，无自动写入',
        state.visible && state.text.length === 2 && state.text[1].includes('小杨') &&
        state.count === subset.length + ' / 140 行' && state.first === subset[0].id &&
        Object.values(state.writes).every(n => n === 0), state);
      await screenshot(page, 'table-filtered-' + width);
      await page.click('.record-table__extract');
      const file = await downloaded(page, '.records__download');
      const expected = '[\n  ' + subset.map(raw).join(',\n  ') + '\n]\n';
      check(width + ' · 三个条件求交，下载行、顺序与数字原文全部相符', file.text === expected, file.file);
      await page.keyboard.press('Escape');
      await page.click('.record-table__pinned button:last-child');
      const restored = await total();
      await page.click('.record-table__reset');
      await filter('column', '0');
      await filter('match', 'gt');
      await enter('9007199254740992');
      const big = await page.$eval('.table-grid__cell', el => el.textContent);
      check(width + ' · 移除最后一条恢复 43 行，重置后可精确比较超过安全整数的 id',
        restored === rows.length + ' / 140 行' && big === '9007199254740993' &&
        await total() === '137 / 140 行', { restored, big });
    }, { panel, dark: !panel, height: panel ? 640 : 780 });
  }
}

export async function verifyBatchFiles(ctx) {
  const { check } = ctx;
  await workflow(ctx, '批次到表格的后台查询', 1120, async (page, workers) => {
    // 下标、物理行号与分页号故意不同。共 4100 条数据，查询最后一条。
    const first = '{"id":12,"status":"active","amount":26.50}\n'.repeat(4099);
    const last = '{"id":9007199254740993,"status":"missing","amount":-0}';
    await page.$eval('#editorIn .cm-content', (editor, first, last) => {
      const data = new DataTransfer();
      data.items.add(new File([first], '处理完成.jsonl'));
      data.items.add(new File(['\r\n' + last], '需复核.jsonl'));
      editor.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    }, first, last);
    await page.click('.batch-files__start');
    await page.waitForSelector('.batch-dialog [data-explore]:enabled', { visible: true });
    const stopped = await page.$eval('.batch-dialog', dialog => {
      dialog.querySelector('[data-explore]').click();
      const pending = !dialog.querySelector('[data-stop]').hidden && dialog.querySelector('[data-download]').disabled;
      dialog.querySelector('[data-stop]').click();
      return pending && !dialog.querySelector('[data-download]').disabled && !document.querySelector('.structure-explorer');
    });
    check('停止读取大批次时完整保留原始可导出的成功行', stopped);
    await page.click('.batch-dialog [data-explore]');
    await page.waitForSelector('.structure-explorer__table', { visible: true });
    await page.click('.structure-explorer__table');
    await page.waitForSelector('.record-table input[type=search]:enabled', { visible: true });
    await page.type('.record-table input[type=search]', 'missing');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.record-table__summary strong')?.textContent === '1 / 4100 行');
    await page.click('.table-grid__cell');
    const metadata = await page.$eval('.record-table__detail code', node => node.textContent);
    check('大批次由独立 Worker 解析，表格筛选后仍显示原始路径与文件来源',
      workers.some(file => file.includes('process.worker-')) && metadata === '$[4099].id · #2 需复核.jsonl · 第 2 行',
      { workers, metadata });
    await screenshot(page, 'batch-table-1120');
    await page.click('.record-table__locate');
    await page.waitForSelector('.batch-records details[open] pre');
    const location = await page.$eval('.batch-dialog', el => ({
      page: el.querySelector('[data-page]').textContent,
      raw: el.querySelector('details[open] pre').textContent,
      focus: document.activeElement.closest('tr')?.dataset.file,
    }));
    check('从单元格返回原批次第 103 页，焦点与原文均对应第 2 份文件',
      location.page === '103 / 103' && location.raw === last && location.focus === '2', location);
  });
  const base = path.resolve('.tmp', 'batch-input');
  fs.mkdirSync(base, { recursive: true });
  const files = fs.mkdtempSync(path.join(base, 'case-'));
  const group = [
    ['订单服务.log', 'INFO {"id":9007199254740993}\r{"id":44}\r{"id":}'],
    ['订单服务.log', 'WARN [\r\n  1,\r\n  2\r\n]\r\n{"id":23.50}'],
    ['补录.log', '{"id":55}\n{"id":56}\n{"id":57}'],
  ];
  const paths = group.map(([name, text], i) => {
    const dir = path.join(files, String(i));
    fs.mkdirSync(dir);
    const entry = path.join(dir, name);
    fs.writeFileSync(entry, text);
    return entry;
  });
  for (const width of [320, 1120]) {
    const panel = width === 320;
    await workflow(ctx, '文件批次 ' + width, width, async (page, workers) => {
      const input = '{"workspace":"保留"}\r\n';
      await pasteIntoEmpty(page, input);
      await page.waitForSelector('#btnCopy:enabled');
      await watchWrites(page);
      if (panel) {
        await page.$eval('#editorIn .cm-content', (editor, group) => {
          const data = new DataTransfer();
          for (const [name, text] of group) data.items.add(new File([text], name));
          editor.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        }, group);
      } else {
        const picker = page.waitForFileChooser();
        await page.click('#btnOpenFile');
        await (await picker).accept(paths);
      }
      await page.waitForSelector('.batch-files__start:enabled');
      await page.click('.batch-files li:last-child .batch-files__up');
      const ordered = await page.$eval('.batch-files', dialog => ({
        labels: [...dialog.querySelectorAll('bdi')].map(node => node.textContent),
        mode: dialog.querySelector('select').value,
        fits: dialog.scrollWidth === dialog.clientWidth,
      }));
      check(width + ' · 多选或拖入后按屏幕顺序分配同名文件编号并建议日志',
        ordered.mode === 'logs' && ordered.fits && ordered.labels.join(' / ') === '#1 订单服务.log / #2 补录.log / #3 订单服务.log', ordered);
      await screenshot(page, 'batch-files-' + width);
      await page.click('.batch-files__start');
      await page.waitForSelector('.batch-records [data-file="3"] input');
      const layout = await page.$eval('.batch-dialog', dialog => ({
        summary: dialog.querySelector('[data-summary]').textContent,
        first: [...dialog.querySelectorAll('tbody tr[data-line="1"] th')].map(node => node.title),
        block: dialog.querySelector('[data-download]').disabled,
        fits: dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight + 1,
        writes: window.__writeCounts,
      }));
      check(width + ' · 各文件从第 1 行独立处理，禁用部分导出，处理不写存储或剪贴板',
        layout.summary.includes('成功 5 · 失败 1 · 待确认 2') && layout.first.length === 3 &&
        layout.first[2].endsWith('第 1–4 行') && layout.block && layout.fits && Object.values(layout.writes).every(value => !value), layout);
      await screenshot(page, 'batch-multi-' + width);
      await page.select('.batch-dialog [data-source-filter]', '3');
      await page.click('.batch-dialog [data-select-all]');
      await page.click('.batch-dialog [data-confirm]');
      await page.waitForFunction(() => document.querySelector('[data-summary]')?.textContent.includes('成功 6 · 失败 1 · 待确认 1'));
      await page.click('.batch-records summary');
      await page.waitForSelector('.batch-row__label');
      const row = await page.$eval('.batch-records', table => ({
        label: table.querySelector('.batch-row__label').textContent, data: table.querySelector('pre').textContent,
        records: table.querySelectorAll('tbody tr').length,
      }));
      check(width + ' · 单文件筛选后只剥离该文件首条日志，原文保留 CRLF',
        row.records === 2 && row.label === '#3 订单服务.log · 原文' && row.data === 'WARN [\r\n  1,\r\n  2\r\n]', row);
      const issueFile = await downloaded(page, '.batch-dialog [data-issues]');
      const issues = issueFile.text.trimEnd().split('\n').map(line => JSON.parse(line));
      check(width + ' · 问题清单包含准确的未处理文件号、原名、行号和原文',
        issues.length === 2 && issues.every(item => item.fileNo === 1 && item.fileName === '订单服务.log') &&
        issues[0].line === 1 && issues[0].source === 'INFO {"id":9007199254740993}' &&
        issues[1].line === 3 && issues[1].error.line === 3 && issues[1].source === '{"id":}', issues);
      await page.click('.batch-dialog [data-partial]');
      const { text } = await downloaded(page, '.batch-dialog [data-download]');
      check(width + ' · 明确选择仅导出成功行后按调整后的文件顺序下载，保留数字写法',
        text === '{"id":44}\n{"id":55}\n{"id":56}\n{"id":57}\n[1,2]\n{"id":23.50}\n' &&
        workers.filter(file => file.includes('batch.worker-')).length === 2, { text, workers });
      await page.click('.batch-dialog [data-explore]');
      await page.waitForSelector('#structure-query:focus');
      await page.type('#structure-query', '$..id');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.structure-explorer__extract:enabled', { visible: true });
      const details = await page.$eval('.structure-explorer', el => ({
        path: el.querySelector('.structure-explorer__fields').textContent,
        matched: el.querySelector('.structure-explorer__position').textContent,
        fits: el.scrollWidth <= el.clientWidth,
      }));
      check(width + ' · 跨文件查询全部成功行，选中结果能看到原文件编号和行号',
        details.matched === '1 / 5' && details.path.includes('#1 订单服务.log · 第 2 行') && details.fits, details);
      await screenshot(page, 'batch-query-' + width);
      await page.click('.structure-explorer__extract');
      await page.waitForSelector('.records__copy:enabled');
      const extracted = await page.$eval('.records', el => ({
        text: el.querySelector('textarea').value, readOnly: el.querySelector('.records__reuse').hidden,
      }));
      check(width + ' · 提取视图保留 23.50，查询成功行无法误替换编辑器',
        extracted.readOnly && extracted.text === '[\n  44,\n  55,\n  56,\n  57,\n  23.50\n]\n', extracted);
      await page.keyboard.press('Escape');
      await page.click('.structure-explorer__redact');
      await page.waitForSelector('.redact__copy:enabled');
      const masked = await page.$eval('.redact__preview', el => el.value);
      check(width + ' · 从批次查询脱敏，仅对成功行中的匹配值生成副本',
        masked.split('[已脱敏]').length === 6 && !masked.includes('9007199254740993') &&
        !masked.includes('23.50') && JSON.parse(masked)[4][1] === 2, masked);
      await page.keyboard.press('Escape');
      await page.click('.structure-explorer__primary .btn--primary');
      await page.waitForSelector('.batch-records tr[data-file="1"][data-line="2"] summary:focus');
      await page.waitForSelector('.batch-records details[open] pre');
      check(width + ' · 跨文件回查自动清除遮挡原记录的筛选并展开原文',
        await page.$eval('.batch-records details[open] pre', el => el.textContent) === '{"id":44}');
      await page.click('.batch-dialog [data-return]');
      await page.click('.batch-dialog [data-close]');
      const focus = await page.evaluate(() => document.activeElement.id);
      await page.focus('#editorIn .cm-content');
      const raw = await editorClipboardEvent(page);
      check(width + ' · 退出多文件批次恢复打开按钮焦点与编辑器原始换行',
        (panel || focus === 'btnOpenFile') && raw === input, { focus, raw });
    }, { panel, dark: !panel, height: panel ? 640 : 780 });
  }
}

export async function verifyTyping(ctx) {
  const { check } = ctx;
  await workflow(ctx, '整段键入', 1140, async page => {
    const editor = '#editorIn .cm-content';
    await page.focus(editor);
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const undo = async () => {
      await page.keyboard.down(mod);
      try { await page.keyboard.press('z'); } finally { await page.keyboard.up(mod); }
    };
    const text = Array(25_000).fill('{"id":9007199254740993,"ok":true}').join('\n');
    await page.keyboard.sendCharacter(text);
    check('一次键入 25,000 行后复制可得完整原始记录', await editorClipboardEvent(page) === text);
    await page.waitForFunction(() => document.querySelector('#statusMsg').dataset.phase === 'error');
    check('单值处理正确拒绝多行数据并禁用复制', await page.$eval('#btnCopy', el => el.disabled));
    await page.evaluate(() => {
      document.querySelector('#btnBatch').click();
      document.querySelector('.batch-dialog [data-start]').click();
    });
    await page.waitForFunction(() => !document.querySelector('.batch-dialog [data-results]').hidden);
    const summary = await page.$eval('.batch-dialog [data-summary]', el => el.textContent.replaceAll(',', ''));
    check('继续按行处理 25,000 条全部成功', summary.includes('成功 25000 · 失败 0'), summary);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.batch-dialog', { hidden: true });
    await page.focus(editor);
    await selectAll(page);
    const replacement = '{\r\n  "数据": "' + '🍏'.repeat(1030) + '"\r     }';
    await page.keyboard.sendCharacter(replacement);
    const changed = await editorClipboardEvent(page);
    check('整段替换选区保留混合换行、代理对和末行缩进', changed === replacement,
      [changed.length, changed.slice(0, 10), changed.slice(-10)]);
    await undo();
    check('单次撤销恢复被替换的 25,000 行', await editorClipboardEvent(page) === text);
    await undo();
    check('再撤销一次即回到空文档', await page.$eval('#statsIn', el => el.textContent.includes('字符 0')));
  });
  await workflow(ctx, '大文档连续输入', 1150, async page => {
    const suffix = 'z'.repeat(1000012);
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await pasteIntoEmpty(page, suffix);
    await page.waitForSelector('#oversizeBox');
    await page.focus('#editorIn .cm-content');
    const read = async () => {
      const text = await editorClipboardEvent(page);
      await page.keyboard.press('ArrowLeft');
      return text;
    };
    const command = async key => {
      await page.keyboard.down(mod);
      try { await page.keyboard.press(key); } finally { await page.keyboard.up(mod); }
    };
    await page.keyboard.type('ab');
    await page.keyboard.sendCharacter('🪐');
    const typed = await read();
    await command('z');
    const reverted = await read();
    if (mod === 'Meta') {
      await page.keyboard.down('Shift');
      try { await command('KeyZ'); } finally { await page.keyboard.up('Shift'); }
    } else await command('y');
    const restored = await read();
    check('超长行键入、一次撤销与重做逐字一致', typed === 'ab🪐' + suffix && reverted === suffix && restored === typed,
      [typed, reverted, restored].map(text => [text.length, text.slice(0, 8)]));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.down('Shift');
    try { await page.keyboard.press('ArrowRight'); } finally { await page.keyboard.up('Shift'); }
    await page.keyboard.type('T');
    const replaced = await read();
    const session = await page.createCDPSession();
    try {
      await session.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
      await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      await session.send('Input.insertText', { text: '中文' });
    } finally { await session.detach(); }
    const composed = await read();
    check('选区替换和输入法组合沿用浏览器语义，不重复提交中间文字',
      replaced === 'aT🪐' + suffix && composed === '中文' + replaced);
    await page.keyboard.type('Z');
    await page.keyboard.sendCharacter('\u200b');
    const expected = 'Z\u200b' + composed;
    await page.waitForSelector('#editorIn .cm-specialChar');
    const properties = await page.evaluate(() => ({
      name: document.querySelector('#editorIn .cm-specialChar').getAttribute('aria-label'),
      stats: document.querySelector('#statsIn').textContent,
      guarded: !!document.querySelector('#oversizeBox') && document.querySelector('#btnCopy').disabled,
    }));
    check('零宽字符标记有中文名称，复制保留原文，统计按码点且仍处于手动处理状态',
      properties.name === 'U+200B · 零宽空格' && properties.stats.includes('字符 1000019') &&
      properties.guarded && await read() === expected, properties);
    await page.keyboard.type('{}');
    check('输入大括号后保留单个开闭对', await read() === '{}' + expected);
  });
}

/** 仅在自建本地站点上执行反向检查。目标是本地清单，无用户数据、无外网地址。 */
export async function verifyPolicy({ browser, base, check }) {
  if (process.env.JSON_DIALECT_UI_URL) return;
  const policy = JSON.parse(fs.readFileSync('dist/manifest.json', 'utf8')).content_security_policy?.extension_pages;
  for (const file of ['panel.html', 'app.html']) {
    const page = await browser.newPage();
    try {
      const external = await preparePage(page, base);
      // 前序用例已访问过两个入口。条件请求返回 304 时，CDP 不会重复提供缓存的策略头。
      await page.setCacheEnabled(false);
      const response = await page.goto(base + '/' + file);
      await page.waitForSelector('#editorIn .cm-content');
      const header = response.headers()['content-security-policy'];
      check(file + ' · 测试页面沿用构建清单的安全策略', !!policy && response.status() === 200 && header === policy,
        { status: response.status(), header });
      const sent = [];
      page.on('request', req => sent.push(req.url()));
      const denied = await page.evaluate(async () => {
        const blocked = new Promise(resolve => {
          const timer = setTimeout(() => resolve('未收到策略事件'), 1500);
          document.addEventListener('securitypolicyviolation', event => {
            clearTimeout(timer);
            resolve(event.effectiveDirective);
          }, { once: true });
        });
        try {
          await fetch('/manifest.json?policy-check', { cache: 'no-store' });
          return '未拦截';
        } catch { return blocked; }
      });
      check(file + ' · 浏览器在网络请求发出前拒绝同源连接',
        denied === 'connect-src' && !sent.some(url => url.includes('policy-check')) && !external.length,
        { denied, sent, external });
    } finally { await page.close(); }
  }
}

/** Chromium 模拟浅深两套系统配色。只检查状态辨认和可操作性，不代替 Windows 实机。 */
export async function verifyForcedColors(ctx) {
  const { check } = ctx;
  for (const width of [320, 1080]) {
    const panel = width === 320;
    await workflow(ctx, '系统对比度 ' + width, width, async page => {
      const session = await page.createCDPSession();
      try {
        await session.send('Emulation.setEmulatedMedia', { features: [
          { name: 'forced-colors', value: 'active' },
          { name: 'prefers-color-scheme', value: panel ? 'light' : 'dark' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ] });
        await page.waitForFunction(() => matchMedia('(forced-colors: active)').matches);
        // 减少动画时仍可能采样到过渡的起始帧，待下一帧布局完成再取激活项颜色。
        const painted = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const highlighted = selector => page.$eval(selector, el => {
          const style = getComputedStyle(el);
          const label = el.querySelector('span, strong');
          // 同色文字背板会完全遮住文字。仅选中项用系统前景/背景配对且单独关闭背板。
          return style.forcedColorAdjust === 'none' && style.color !== style.backgroundColor &&
            style.backgroundColor !== 'rgba(0, 0, 0, 0)' && (!label || getComputedStyle(label).color === style.color);
        });
        await page.click('[data-example=library]');
        await page.waitForSelector('.examples input');
        const first = await page.$eval('.examples [aria-selected=true]', el => el.id);
        await page.keyboard.press('ArrowDown');
        await painted();
        const current = await page.$eval('.examples [aria-selected=true]', el => el.id);
        check(width + ' · 对比度模式下示例高亮随键盘移动且选项名称不被背板遮挡',
          current !== first && await highlighted('.examples [aria-selected=true]') &&
          !await highlighted('.examples [aria-selected=false]'));
        await screenshot(page, 'contrast-examples-' + width);
        await page.keyboard.press('Escape');
        await page.click('#tabEscape');
        await page.click('#escapeDirDecode');
        await painted();
        check(width + ' · 系统色显示当前页和切换后的转义方向',
          await highlighted('#tabEscape') && !await highlighted('#tabFormat') &&
          await highlighted('#escapeDirDecode') && !await highlighted('#escapeDirEncode'));
        await page.click('#stripQuotes');
        await page.click('#stripQuotes');
        const native = await page.$eval('#stripQuotes', el => el.checked && getComputedStyle(el).appearance === 'auto');
        await page.focus('#editorIn .cm-content');
        await page.waitForSelector('#editorIn .cm-editor.cm-focused');
        const status = await page.$eval('#editorIn .cm-editor', el => ({
          outline: getComputedStyle(el).outlineStyle,
          reduced: matchMedia('(prefers-reduced-motion: reduce)').matches &&
            document.getAnimations().every(a => a.effect.getTiming().duration <= 1),
          fits: document.documentElement.scrollWidth <= innerWidth,
        }));
        check(width + ' · 复选框使用系统外观，编辑器焦点可见，减少动画且无页面横向溢出',
          native && status.outline === 'solid' && status.reduced && status.fits, { native, status });
        await screenshot(page, 'contrast-escape-' + width);
      } finally { await session.detach(); }
    }, { panel, height: 720 });
  }
}

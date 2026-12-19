import { workflow, pasteIntoEmpty, copiedOutput, screenshot, downloaded, editorClipboardEvent, watchWrites } from './helpers.mjs';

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
    const start = await page.$eval('.escape-flow textarea', field => {
      field.focus();
      return [field.selectionStart, field.scrollTop, field.scrollHeight > field.clientHeight];
    });
    check('截断预览首次聚焦保持在开头', start[0] === 0 && start[1] === 0 && start[2], start);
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

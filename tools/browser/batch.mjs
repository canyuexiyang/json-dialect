import fs from 'node:fs';
import path from 'node:path';
import { selectAll } from '../ui-harness.mjs';
import { workflow, pasteIntoEmpty, screenshot, downloaded, editorClipboardEvent, watchWrites } from './helpers.mjs';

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
      await page.$eval('[data-repair-input]', field => {
        field.value = '{"title":"' + '12345'.repeat(1600) + '",\n"price":}';
        field.setSelectionRange(0, 0);
        field.scrollTop = 0;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.click('.batch-repair__check');
      await page.waitForSelector('[data-repair-input][aria-invalid="true"]:focus');
      const invalid = await page.$eval('[data-repair-input]', field => ({
        selected: field.value.substring(field.selectionStart, field.selectionEnd),
        top: field.scrollTop, bottom: field.scrollHeight - field.scrollTop - field.clientHeight,
      }));
      check(width + ' · 修订长文本失败后选中并显示末尾错误',
        invalid.selected === '}' && invalid.top > 0 && invalid.bottom < 30, invalid);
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
        replaced === array && restored === source && workers.filter(file => file.includes('batch.worker-')).length === 3,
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

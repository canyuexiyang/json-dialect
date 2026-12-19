import fs from 'node:fs';
import path from 'node:path';
import { workflow, pasteIntoEmpty, copiedOutput, screenshot, downloaded, watchWrites } from './helpers.mjs';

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

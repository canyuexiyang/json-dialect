import { selectAll } from '../ui-harness.mjs';
import { workflow, pasteIntoEmpty, copiedOutput, screenshot, downloaded, editorClipboardEvent, enterExplorer, watchWrites } from './helpers.mjs';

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
      const arrows = '.record-table__scroll';
      if (panel) {
        await page.waitForSelector(arrows, { visible: true });
        const position = () => page.evaluate(() => {
          const grid = document.querySelector('.table-grid');
          const nav = document.querySelector('.record-table__scroll');
          return {
            x: grid.scrollLeft, last: grid.scrollWidth - grid.clientWidth,
            left: nav.firstElementChild.getAttribute('aria-disabled'), right: nav.lastElementChild.getAttribute('aria-disabled'),
            row: document.querySelector('.table-grid [aria-current]').textContent,
            count: document.querySelector('.record-table__extract').textContent,
          };
        });
        const start = await position();
        await page.focus(arrows + ' button:last-child');
        await page.keyboard.press('Enter');
        const advanced = await position();
        await page.$eval('.table-grid', grid => { grid.scrollLeft = grid.scrollWidth; });
        await page.waitForSelector(arrows + ' button:last-child[aria-disabled=true]');
        const end = await position();
        await page.click(arrows + ' button:first-child');
        const back = await position();
        check('横移支持键盘和鼠标，自由滚动同步两端状态，选中值与提取范围保持不变',
          start.left === 'true' && advanced.x > start.x && end.right === 'true' && end.x === end.last &&
          back.x < end.x && [start, advanced, end, back].every(pos => pos.row === id(0) && pos.count === '提取 94 行'),
          { start, advanced, end, back });
        await page.setViewport({ width: 1140, height: 780 });
        await page.waitForSelector(arrows, { hidden: true });
        await page.setViewport({ width: 320, height: 780 });
        await page.waitForSelector(arrows, { visible: true });
        check('表格由窄变宽后自动收起横移按钮，再次变窄后恢复', (await position()).x === 0);
      } else {
        check('宽屏列可完整展示时不占用额外导航位置', await page.$eval(arrows, el => el.hidden));
      }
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

export async function verifyFilteredRedaction(ctx) {
  const { check } = ctx;
  for (const width of [320, 1100]) {
    const panel = width === 320;
    await workflow(ctx, '筛选后生成脱敏副本 ' + width, width, async page => {
      const id = n => String(9007199254740993n + BigInt(n));
      const rows = Array.from({ length: 94 }, (_, n) =>
        '{"id":' + id(n) + ',"state":"' + (n % 2 ? 'skip' : 'keep') + '","token":"sample-' + n +
        '","amount":18.50,"debug":true}');
      const original = '[\r\n' + rows.join(',\r\n') + '\r\n]';
      await pasteIntoEmpty(page, original);
      await enterExplorer(page, panel);
      await page.click('.structure-explorer__table');
      await page.waitForSelector('.record-table__extract:enabled');
      await watchWrites(page);
      await page.type('.record-table input[type=search]', 'keep');
      await page.waitForFunction(() => document.querySelector('.record-table__summary strong')?.textContent === '47 / 94 行');
      await page.click('.record-table__choose');
      await page.click('.columns input[value="1"]');
      await page.click('.columns input[value="4"]');
      await page.click('.columns__apply');
      await page.click('.record-table__extract');
      await page.click('.records [role=group] button:last-child');
      await page.waitForSelector('.records__redact:enabled');
      await page.click('.records__redact');
      await page.type('.redact [data-paths]', '/0/id');
      await page.waitForFunction(() => document.querySelector('.redact__status')?.textContent.includes('已替换 48 处'));
      if (panel) await page.click('.redact__show');
      const state = await page.evaluate(() => {
        const el = document.querySelector('.redact[open]');
        return {
          writes: window.__writeCounts,
          scope: el.querySelector('.redact__notice').textContent,
          title: el.querySelector('.redact__result h3').textContent,
          fits: [el, el.querySelector('header'), el.querySelector('footer')].every(n => n.scrollWidth <= n.clientWidth + 1),
        };
      });
      check(width + ' · 仅预览筛选后的 47 项，未写入剪贴板或存储，包含跨页行', state.fits &&
        state.title === 'NDJSON 预览' && state.scope.includes('47 项') &&
        Object.values(state.writes).every(n => n === 0), state);
      const startsAtFirst = await page.$eval('.redact__preview', async field => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        return { start: field.selectionStart, scroll: field.scrollTop, first: field.value.startsWith('{"id":"[已脱敏]"') };
      });
      check(width + ' · 完整预览从首条记录开始，切入窄栏预览时光标不跳到末尾',
        startsAtFirst.first && startsAtFirst.start === 0 && startsAtFirst.scroll === 0, startsAtFirst);
      await screenshot(page, 'masked-rows-' + width);
      const file = await downloaded(page, '.redact__download');
      const expected = Array.from({ length: 47 }, (_, n) =>
        '{"id":' + (n === 0 ? '"[已脱敏]"' : id(2 * n)) + ',"token":"[已脱敏]","amount":18.50}\n').join('');
      check(width + ' · 下载仅含已选列，按新行号遮盖首条编号，保留精度与末尾换行',
        file.file.endsWith('.ndjson') && file.text === expected, { file: file.file, size: file.text.length });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.redact[open]', { hidden: true });
      check(width + ' · 返回未脱敏的提取窗口，焦点回到入口', await page.evaluate(() =>
        document.activeElement.classList.contains('records__redact') &&
        document.querySelector('.records textarea').value.includes('"sample-0"')));
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await page.focus('#editorIn .cm-content');
      check(width + ' · 整个过程未改动 CRLF 及未选列', await editorClipboardEvent(page) === original);
    }, { panel, dark: panel, height: panel ? 640 : 780 });
  }
}

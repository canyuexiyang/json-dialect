import { selectAll } from '../ui-harness.mjs';
import { workflow, pasteIntoEmpty, screenshot, downloaded, editorClipboardEvent, watchWrites } from './helpers.mjs';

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

/** 文件落在正文区时必须由应用在捕获阶段接管，否则 CM 也会异步读取、插入并选中整段。 */
export async function verifyFileDrop(ctx) {
  const { check } = ctx;
  await workflow(ctx, '编辑器内拖入文件', 360, async page => {
    const editor = '#editorIn .cm-content';
    const original = '{"previous":9007199254740993}';
    const input = '{\r\n  "events": [\r    "🍵",\n    "第二条"\r\n  ]\n}';
    await pasteIntoEmpty(page, original);
    await page.waitForSelector('#btnCopy:enabled');
    const drop = source => page.$eval(editor, (el, source) => {
      const data = new DataTransfer();
      data.items.add(new File([source ?? new Uint8Array([123, 0xff, 125])], '本地.json'));
      let received = 0;
      const inner = () => { received++; };
      el.addEventListener('drop', inner, true);
      const event = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      el.removeEventListener('drop', inner, true);
      return event.defaultPrevented && !received;
    }, source);
    const rejected = await drop(null);
    await page.waitForFunction(() => document.querySelector('#statusMsg').textContent.includes('UTF-8'));
    await page.focus(editor);
    check('无效 UTF-8 在正文区被拦截，未替换原有记录', rejected && await editorClipboardEvent(page) === original);
    await page.keyboard.press('ArrowLeft');
    const valid = await drop(input);
    await page.waitForFunction(() => document.querySelector('#statusMsg').dataset.phase === 'ready');
    await page.focus(editor);
    const collapsed = await page.evaluate(() => getSelection()?.isCollapsed);
    check('有效文件只装入一次，光标未全选，混合换行与字符完全一致',
      valid && collapsed && await editorClipboardEvent(page) === input);
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(mod);
    try { await page.keyboard.press('z'); } finally { await page.keyboard.up(mod); }
    check('正文拖入后一次撤销恢复上个输入', await editorClipboardEvent(page) === original);
  }, { panel: true });
}

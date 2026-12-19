import { workflow, pasteIntoEmpty, copiedOutput, screenshot } from './helpers.mjs';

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

/** 展开类型、错误和查找后重新计算最小空间，不能让工具栏盖住末行或使编辑器消失。 */
export async function verifyShortWorkspace(ctx) {
  const { check } = ctx;
  for (const [width, height, panel] of [[320, 500, true], [640, 360, false], [1140, 400, false]]) {
    const title = width + ' × ' + height;
    await workflow(ctx, '低高度工作区 ' + title, width, async page => {
      await page.click('#tabConvert');
      await pasteIntoEmpty(page, '{"id":1,"id":2,"items":[' + Array.from({ length: 51 }, (_, i) => i).join(',') + ']}');
      await page.waitForSelector('#btnCopy:enabled');
      await page.click('.typepanel__head');
      const measure = () => page.evaluate(async () => {
        // 入场动画会短暂移动底栏，但不会改变布局本身。
        await Promise.all(document.getAnimations()
          .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
          .map(animation => animation.finished.catch(() => {})));
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const query = s => document.querySelector(s);
        const height = s => query(s).getBoundingClientRect().height;
        const extra = s => query(s).scrollHeight - query(s).clientHeight;
        return {
          input: height('#editorIn .cm-scroller'), output: height('#editorOut .cm-scroller'),
          clipped: Math.max(extra('#paneIn'), extra('#paneOut')),
          list: height('#typePanel') - height('.typepanel__summary'),
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          actions: query('.toolbar').getBoundingClientRect().bottom - innerHeight,
        };
      });
      const fit = box => box.input >= 24 && box.output >= 24 && box.clipped <= 1 && box.pageOverflow <= 1;
      const opened = await measure();
      check(title + ' · 类型列表、输入和输出都有操作空间', fit(opened) && opened.list >= 30, opened);
      if (panel) check(title + ' · 初次展开后底栏仍然可见', opened.actions <= 1, opened);
      const last = '.typepanel__row:last-child .sel__trigger';
      const ready = await page.$eval(last, button => {
        button.scrollIntoView({ block: 'center' });
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      });
      check(title + ' · 能滚动到当前页末行并直接点选', ready);
      if (!ready) return;
      await page.click(last);
      const box = await page.$eval('.typepanel__row:last-child .sel__menu', menu => {
        const rect = menu.getBoundingClientRect();
        return { visible: !menu.hidden && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight + 1 };
      });
      check(title + ' · 末行类型菜单在视口内', box.visible, box);
      await page.keyboard.press('Escape');
      await page.focus('#splitter');
      await page.keyboard.press('Home');
      await page.click('.fixbar__summary');
      await page.focus('#editorIn .cm-content');
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.down(mod);
      try { await page.keyboard.press('f'); } finally { await page.keyboard.up(mod); }
      await page.click('.jd-find button[name=edit]');
      const expanded = await measure();
      check(title + ' · 极限分栏同时显示修正明细和查找时仍能读写', fit(expanded), expanded);
      await page.keyboard.press('Escape');
      await page.click('.fixbar__summary');
      await page.click('.typepanel__head');
      await page.focus('#splitter');
      await page.keyboard.press('End');
      const collapsed = await measure();
      check(title + ' · 收起后反向调整仍保留输入、输出和类型入口', fit(collapsed), collapsed);
      await page.focus('#splitter');
      for (let n = 0; n < 6; n++) await page.keyboard.press('ArrowUp');
      await page.click('.typepanel__head');
      await screenshot(page, 'short-workspace-' + width);
    }, { height, dark: !panel, panel });
  }
}

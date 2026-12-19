import fs from 'node:fs';
import { preparePage } from '../ui-harness.mjs';
import { workflow, pasteIntoEmpty, copiedOutput, screenshot, downloaded, watchWrites } from './helpers.mjs';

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

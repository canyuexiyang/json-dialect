/**
 * 浏览器页面验收（puppeteer-core 22.x）。沿用原文件名，避免打断既有脚本。
 * 以本地 HTTP 服务托管 dist，替代 chrome.*。原生 MV3 交接另测。
 * JSON_DIALECT_TEST_CLIPBOARD=memory 时使用隔离剪贴板，仅验证传递的字符串。
 * 覆盖：AC-89/90/92/93/94/95/96/97/98/99/101 + AC-37 零网络回归 + AC-102 观感
 * 覆盖不了：AC-81/82（依赖真实扩展上下文与 service worker）
 *
 * v1.5（全面梳理报告的贯穿性建议）：本脚本升级为「改 UI 必跑」的第二门禁，
 * 固化三类 jsdom 测不出的断言 ——
 *  ① D2：CM6 部件（行号槽 / 活动行）令牌是否落地（getComputedStyle）
 *  ② D7：resize 后路径条中段省略是否仍无溢出
 *  ③ D10：类型面板里的自绘下拉浮层是否被滚动容器裁切
 *  另测 Ctrl+F 打开编辑器搜索、宽屏调整、文件读入、结构查询、批处理与双输入对比。
 *
 * v1.5.1：新增真实键盘回归（jsdom 测不出） —— N04 Tab 焦点链、N02 macOS
 * Option 特殊字符按 e.code 切 tab、N05 非空输入下 Esc 二次确认才关面板。
 * v1.6：新增深色 computed style 与窄栏底部工具栏可见性断言。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.JSON_DIALECT_PUPPETEER_MODULE;
const { default: puppeteer } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'puppeteer-core');
const CHROME = process.env.JSON_DIALECT_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.JSON_DIALECT_UI_URL ?? 'http://127.0.0.1:8794';
const OUT = process.env.JSON_DIALECT_UI_SHOTS ?? '.tmp/verify-ui';
fs.mkdirSync(OUT, { recursive: true });

const WIDTHS = [320, 360, 500];
const DOC = '{"data":{"list":[{"userName":"Alice","amount":120},{"userName":"Bob","amount":200}]},"ok":true}';
const DEEP = '{"aVeryLongParentName":{"anotherLongLevelName":{"thirdLevelName":{"fourthLevelName":{"targetFieldName":1}}}}}';

const isolatedClipboard = process.env.JSON_DIALECT_TEST_CLIPBOARD === 'memory';
const makeChromeStub = (memoryClipboard) => {
  if (memoryClipboard) {
    let clipboard = '';
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { clipboard = text; },
      readText: async () => clipboard,
    } });
  }
  const store = {};
  window.chrome = {
    runtime: {
      getURL: (p) => `${window.__V14_BASE__}/${p}`,
      onInstalled: { addListener() {}, removeListener() {} },
      onStartup: { addListener() {}, removeListener() {} },
    },
    windows: { getCurrent: async () => ({ id: 1 }) },
    sidePanel: {
      setPanelBehavior: async () => {},
      getPanelBehavior: async () => ({ openPanelOnActionClick: true }),
      open: async () => {},
      close: async () => {
        window.__V14_PANEL_CLOSE__ = (window.__V14_PANEL_CLOSE__ || 0) + 1;
      },
    },
    storage: {
      local: {
        get: async (k) => (k in store ? { [k]: store[k] } : {}),
        set: async (items) => Object.assign(store, items),
        remove: async (k) => delete store[k],
      },
      session: {
        get: async (k) => {
          try {
            const raw = window.localStorage.getItem(k);
            return raw ? { [k]: JSON.parse(raw) } : {};
          } catch { return {}; }
        },
        set: async (items) => {
          for (const [k, v] of Object.entries(items)) window.localStorage.setItem(k, JSON.stringify(v));
        },
        remove: async (k) => window.localStorage.removeItem(k),
      },
    },
  };
};

const report = [];
const errors = [];
const fail = [];

function check(name, cond, detail) {
  report.push({ name, ok: !!cond, detail });
  if (!cond) {
    fail.push(`${name}${detail === undefined ? '' : ' → ' + JSON.stringify(detail)}`);
    console.log(`❌ ${name}  ${JSON.stringify(detail)}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 在指定编辑器里，把鼠标点到某个 token 内部（依赖 Range 的实测坐标） */
async function clickToken(page, editorSel, needle, nth = 0) {
  const pt = await page.evaluate((sel, text, index) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    let seen = 0;
    while ((node = walker.nextNode())) {
      let from = 0;
      for (;;) {
        const i = node.textContent.indexOf(text, from);
        if (i < 0) break;
        if (seen === index) {
          const range = document.createRange();
          range.setStart(node, i + 1);
          range.setEnd(node, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + 1, y: r.top + r.height / 2 };
        }
        seen++;
        from = i + text.length;
      }
    }
    return null;
  }, editorSel, needle, nth);
  if (!pt) throw new Error(`未找到 token: ${needle} #${nth}`);
  await page.mouse.click(pt.x, pt.y);
  await sleep(120);
}

async function readPath(page) {
  return page.evaluate(() => ({
    text: document.getElementById('pathText')?.textContent?.trim() ?? '',
    kind: document.getElementById('pathKind')?.hidden ? '' : (document.getElementById('pathKind')?.textContent?.trim() ?? ''),
    copyDisabled: document.getElementById('pathCopy')?.disabled,
    hidden: document.getElementById('pathBar')?.hidden,
    ellipsis: (document.getElementById('pathText')?.textContent ?? '').includes('…'),
    overflow: (() => {
      const el = document.getElementById('pathText');
      return el ? el.scrollWidth > el.clientWidth + 1 : false;
    })(),
  }));
}

async function fill(page, text) {
  // 直接聚焦而非坐标点击：空态示例层覆盖在编辑器上方，点中心可能被示例按钮接走
  await page.focus('#editorIn .cm-content');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.keyboard.press('a');
  await page.keyboard.up(mod);
  await page.keyboard.type(text);
  await sleep(420);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'shell',
  args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'],
  ignoreDefaultArgs: ['--disable-extensions'],
});

try {
  if (!isolatedClipboard) await browser.defaultBrowserContext().overridePermissions(BASE, ['clipboard-read', 'clipboard-write']);
} catch (e) {
  errors.push('overridePermissions: ' + e.message);
}

for (const width of WIDTHS) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(`[${width}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${width}] console: ${m.text()}`); });

  const external = [];
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (!req.url().startsWith(BASE) && !req.url().startsWith('data:')) external.push(req.url());
    req.continue();
  });

  await page.evaluateOnNewDocument(`window.__V14_BASE__ = ${JSON.stringify(BASE)};`);
  await page.evaluateOnNewDocument(makeChromeStub, isolatedClipboard);
  await page.goto(`${BASE}/panel.html`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.cm-editor', { timeout: 8000 });

  await fill(page, DOC);
  await sleep(300);

  // ── v1.5 / D2：CM6 部件令牌落地（jsdom 无布局，只能在这里量） ──
  const cmTheme = await page.evaluate(() => {
    const gutters = document.querySelector('#editorIn .cm-gutters');
    const active = document.querySelector('#editorIn .cm-activeLine');
    const cs = gutters ? getComputedStyle(gutters) : null;
    return {
      hasGutters: !!gutters,
      gutterBg: cs ? cs.backgroundColor : '(missing)',
      gutterFont: cs ? cs.fontFamily : '(missing)',
      // CM6 默认活动行色是 #fffecc / 透明 —— 令牌化后应是 signal 的浅混合色
      activeBg: active ? getComputedStyle(active).backgroundColor : '(none)',
    };
  });
  check(
    `D2/${width}px CM6 行号槽已令牌化（非默认灰条）`,
    cmTheme.hasGutters &&
      cmTheme.gutterBg !== 'rgba(0, 0, 0, 0)' &&
      cmTheme.gutterBg !== 'rgb(245, 242, 240)' && // CM6 默认 gutters 底色
      cmTheme.gutterFont.includes('Plex Mono'),
    cmTheme,
  );
  check(
    `D2/${width}px CM6 活动行已令牌化（非默认黄条）`,
    cmTheme.activeBg !== '(none)' &&
      cmTheme.activeBg !== 'rgba(0, 0, 0, 0)' &&
      cmTheme.activeBg !== 'rgb(255, 254, 204)', // CM6 默认活动行色
    cmTheme,
  );

  // ── v1.6 / E4：Ctrl+F 恢复编辑器内查找（浏览器原生查找对 CM6 虚拟滚动无效） ──
  // macOS 的 Mod 是 Cmd，Cmd+F 被浏览器查找占用；编辑器显式补了 Control-f 键位。
  // 注意：必须放在 FR-T 块之前 —— tab 往返会改变编辑器语言档，影响面板行为（探针实测）。
  await page.focus('#editorIn .cm-content');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyF');
  await page.keyboard.up('Control');
  await sleep(180);
  const searchPanel = await page.evaluate(() => {
    const p = document.querySelector('.cm-panels');
    if (!p) return { open: false };
    const input = p.querySelector('input');
    return {
      open: true,
      hasInput: !!input,
      bg: getComputedStyle(p).backgroundColor,
      font: getComputedStyle(p).fontFamily,
      inputBg: input ? getComputedStyle(input).backgroundColor : '',
    };
  });
  check(`E4/${width}px Ctrl+F 打开编辑器内查找面板`, searchPanel.open && searchPanel.hasInput, searchPanel);
  check(`E4/${width}px 搜索面板已令牌化（非 CM6 默认浅灰）`,
    searchPanel.open && searchPanel.font.includes('Archivo') &&
      searchPanel.bg !== 'rgb(245, 242, 240)' && searchPanel.bg !== 'rgba(0, 0, 0, 0)', searchPanel);
  // 收起面板，避免它影响后续布局断言
  await page.keyboard.press('Escape');
  await sleep(120);

  // ── 布局：路径条自身与关键控件不得被裁（AC-98） ──
  const layout = await page.evaluate((vw) => {
    const doc = document.documentElement;
    const res = { hScroll: doc.scrollWidth > doc.clientWidth + 1, clipped: [], heights: {} };
    for (const id of ['pathBar', 'pathText', 'pathCopy', 'btnCopy', 'btnDownload', 'btnConvert', 'enlarge']) {
      const el = document.getElementById(id);
      if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.left < -0.5 || r.right > vw + 0.5) res.clipped.push(id);
      res.heights[id] = Math.round(r.height);
    }
    const out = document.querySelector('.pane--out')?.getBoundingClientRect();
    res.heights.paneOut = out ? Math.round(out.height) : -1;
    return res;
  }, width);
  check(`AC-98/${width}px 无横向滚动且控件不裁切`, !layout.hScroll && layout.clipped.length === 0, layout);
  check(`AC-98/${width}px 路径条高度 ≤ 34px（不挤占版面）`, layout.heights.pathBar <= 34, layout.heights);

  // ── 点键 / 点值（AC-89 / AC-90） ──
  await clickToken(page, '#editorIn', 'userName');
  let p = await readPath(page);
  check(`AC-89/${width}px 点 key → $.data.list[0].userName`, p.text === '$.data.list[0].userName' && p.kind === '键', p);
  await page.screenshot({ path: `${OUT}/path-${width}-key.png` });

  await clickToken(page, '#editorIn', '120');
  p = await readPath(page);
  check(`AC-90/${width}px 点 value → 同一路径 + 数字徽标`, p.text === '$.data.list[0].amount' && p.kind === '数字', p);

  // ── 分隔符保持上一次（AC-94） ──
  const before = p.text;
  await clickToken(page, '#editorIn', ',');
  p = await readPath(page);
  check(`AC-94/${width}px 点逗号 → 路径不变`, p.text === before, p);

  // ── 复制（AC-95） ──
  await page.click('#pathCopy');
  await sleep(220);
  const btnText = await page.evaluate(() => document.getElementById('pathCopy')?.textContent?.trim());
  let clip = '';
  try {
    clip = await page.evaluate(() => navigator.clipboard.readText());
  } catch (e) {
    errors.push(`[${width}] clipboard.readText 不可用: ${e.message}`);
  }
  check(`AC-95/${width}px 复制按钮 → 按钮反馈`, btnText === '已复制', btnText);
  check(`AC-95/${width}px 剪贴板内容 = 路径纯串`, clip === '$.data.list[0].amount', clip);

  // ── 双击路径文本复制（AC-96） ──
  await page.evaluate(() => { window.__CLIP_RESET__ = 1; });
  try { await page.evaluate(() => navigator.clipboard.writeText('__reset__')); } catch { /* 无权限则跳过 */ }
  await page.click('#pathText', { clickCount: 2 });
  await sleep(220);
  let clip2 = '';
  try { clip2 = await page.evaluate(() => navigator.clipboard.readText()); } catch { /* ignore */ }
  check(`AC-96/${width}px 双击路径文本 → 复制`, clip2 === '$.data.list[0].amount', clip2);

  // ── 输出区口径一致（AC-101） ──
  await clickToken(page, '#editorOut', 'userName');
  p = await readPath(page);
  check(`AC-101/${width}px 输出区同一字段路径一致`, p.text === '$.data.list[0].userName', p);

  // ── 空文档占位 ──
  await page.evaluate(() => {
    document.querySelector('#editorIn .cm-content')?.focus();
  });

  // ── 长路径中段省略（320px 最容易触发） ──
  await fill(page, DEEP);
  await sleep(350);
  await clickToken(page, '#editorIn', 'targetFieldName');
  p = await readPath(page);
  check(`AC-98/${width}px 长路径不撑破（省略后无溢出）`, !p.overflow, p);
  if (width === 320) {
    check(`AC-98/320px 溢出时保留尾部字段`, !p.ellipsis || p.text.endsWith('targetFieldName'), p);
  }

  // ── v1.5 / D7：视口宽度变化后路径省略仍成立（resize → rAF → fitPath） ──
  if (width > 320) {
    await page.setViewport({ width: width - 60, height: 900 });
    await sleep(260);
    p = await readPath(page);
    check(`D7/${width}px 收窄 60px 后路径仍无溢出`, !p.overflow, p);
    await page.setViewport({ width, height: 900 });
    await sleep(260);
  }
  await page.screenshot({ path: `${OUT}/path-${width}-deep.png` });

  // ── 报错态（AC-99） ──
  await fill(page, '{"a":1}');
  await sleep(350);
  const priorOutStats = await page.$eval('#statsOut', (el) => el.textContent);
  await clickToken(page, '#editorIn', '}');
  await page.keyboard.press('End');
  await page.keyboard.type(' x');
  await sleep(450);
  await clickToken(page, '#editorIn', 'a');
  p = await readPath(page);
  check(`AC-99/${width}px 严格档报错 → 明示无法定位并禁用复制`,
    p.text === '语法错误，无法定位路径' && p.copyDisabled === true, p);
  const staleOut = await page.evaluate(() => ({
    stats: document.getElementById('statsOut')?.textContent,
    flagged: !document.getElementById('staleBadge')?.hidden,
  }));
  check(`审查回归/${width}px 输出过期时统计与仍显示的内容一致`,
    staleOut.flagged && staleOut.stats === priorOutStats && priorOutStats !== '行 1 · 字符 0', staleOut);
  // 报错时会挂出「可尝试手动切换来源格式」建议条 —— 它在 360px 下曾经溢出（v1.4 自测发现并修复）
  const suggest = await page.evaluate((vw) => {
    const box = document.getElementById('suggestBox');
    if (!box) return { present: false };
    const clipped = [];
    for (const btn of box.querySelectorAll('button')) {
      const r = btn.getBoundingClientRect();
      if (r.right > vw + 0.5 || r.width <= 0) clipped.push(Math.round(r.right));
    }
    const r = box.getBoundingClientRect();
    return { present: true, clipped, right: Math.round(r.right), width: Math.round(r.width) };
  }, width);
  check(`FR-S3/${width}px 建议条不溢出（${suggest.present ? '出现' : '未出现'}）`,
    !suggest.present || (suggest.clipped.length === 0 && suggest.right <= width + 0.5), suggest);
  if (width === 360) await page.screenshot({ path: `${OUT}/path-360-error.png` });

  // ── 切 tab 隐藏（AC-97） ──
  await page.click('[data-tab="escape"]');
  await sleep(260);
  p = await readPath(page);
  check(`AC-97/${width}px 转义 tab 隐藏路径条`, p.hidden === true, p);
  await page.click('[data-tab="format"]');
  await sleep(260);
  p = await readPath(page);
  check(`AC-97/${width}px 切回格式化回到占位`, p.text === '点选输入或输出中的键或值' && p.copyDisabled === true, p);

  // ── v1.5 / D10：类型面板下拉浮层不被滚动容器裁切（360px 专项） ──
  if (width === 360) {
    await fill(page, '{a=1, b=2, c=3, d=4, e=5, f=6, g=7, h=8}');
    await sleep(350);
    const triggers = await page.$$eval('.typepanel .sel__trigger', (els) => els.length);
    if (triggers > 0) {
      if (await page.$('.typepanel.is-collapsed')) await page.click('.typepanel__head');
      await page.click('.typepanel .sel__trigger');
      await sleep(160);
      const menu = await page.evaluate(() => {
        const m = document.querySelector('.typepanel .sel__menu');
        if (!m) return { open: false };
        const r = m.getBoundingClientRect();
        return {
          open: !m.hidden,
          position: getComputedStyle(m).position,
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          right: Math.round(r.right),
          vh: innerHeight,
          vw: innerWidth,
        };
      });
      check(
        'D10/360px 类型面板下拉不被裁切（fixed 且在视口内）',
        menu.open && menu.position === 'fixed' && menu.bottom <= menu.vh + 1 && menu.right <= menu.vw + 1,
        menu,
      );
      await page.keyboard.press('Escape');
    } else {
      errors.push('D10: 类型面板未渲染（.sel__trigger 数量为 0）');
    }

    // ── v1.5 / D12：空态一键示例 ──
    // fill(page, '') 无法清空（全选后 type('') 不产生任何输入），先填一个字符再退格
    await fill(page, 'x');
    await page.keyboard.press('Backspace');
    await sleep(400);
    // ── v1.8.1 / 空态输入回归：提示层不得拦截点击与粘贴 ──
    // 在编辑器靠左上角的空白处点击（不是示例按钮），验证 pointer-events 点穿。
    const editorPoint = await page.evaluate(() => {
      const el = document.querySelector('#editorIn .cm-content');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + 18, y: r.top + 14 };
    });
    if (editorPoint) await page.mouse.click(editorPoint.x, editorPoint.y);
    await sleep(140);
    await page.keyboard.type('abc');
    await sleep(320);
    const typedFromEmpty = await page.evaluate(() => {
      const text = document.querySelector('#editorIn .cm-content')?.textContent ?? '';
      const hints = document.getElementById('emptyHints');
      return { hasText: text.includes('abc'), hintsHidden: !!hints?.hidden };
    });
    check(
      'v1.8.1/360px 空态可直接点击输入区键入（提示层点穿）',
      typedFromEmpty.hasText && typedFromEmpty.hintsHidden,
      typedFromEmpty,
    );

    // 清空回到空态
    await page.keyboard.down('Meta');
    await page.keyboard.press('a');
    await page.keyboard.up('Meta');
    await page.keyboard.press('Backspace');
    await sleep(450);

    // 空输入且焦点不在编辑器时，直接 Ctrl/Cmd+V 也要能粘贴进工具
    const pasted = await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '{"paste":"v181"}');
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: dt });
      document.body.dispatchEvent(ev);
      return true;
    });
    await sleep(420);
    const pastedState = await page.evaluate(() => {
      const text = document.querySelector('#editorIn .cm-content')?.textContent ?? '';
      return { hasPaste: text.includes('v181'), hintsHidden: !!document.getElementById('emptyHints')?.hidden };
    });
    check(
      'v1.8.1/360px 空态可直接粘贴（无需先聚焦编辑器）',
      pasted && pastedState.hasPaste && pastedState.hintsHidden,
      pastedState,
    );

    // 清空，供 D12 示例断言使用
    await page.keyboard.down('Meta');
    await page.keyboard.press('a');
    await page.keyboard.up('Meta');
    await page.keyboard.press('Backspace');
    await sleep(450);

    const emptyState = await page.evaluate(() => {
      const hints = document.getElementById('emptyHints');
      const label = document.getElementById('fmtLabel')?.textContent?.trim();
      const buttons = hints ? hints.querySelectorAll('[data-example]').length : 0;
      return { visible: !!hints && !hints.hidden, label, buttons };
    });
    check(
      'D12/360px 空态示例可见且判定条为「待输入」',
      emptyState.visible && emptyState.buttons === 3 && emptyState.label === '待输入',
      emptyState,
    );
    await page.click('[data-example="json"]');
    await sleep(300);
    const filled = await page.evaluate(() => {
      const view = document.querySelector('#editorIn .cm-content');
      return view ? view.textContent.length > 10 : false;
    });
    check('D12/360px 点击示例即灌入输入区', filled);
    await page.screenshot({ path: `${OUT}/v15-360-empty-examples.png` });

    // ── v1.8.1 / 转义空态文案 + 风格切换后的模式 chip ──
    await page.click('[data-tab="escape"]');
    await sleep(320);
    const escapeEmpty = await page.evaluate(() => ({
      out: document.getElementById('emptyOut')?.textContent?.trim() ?? '',
      title: document.querySelector('.emptyhints__title')?.textContent?.trim() ?? '',
    }));
    check(
      'v1.8.1/360px 转义空态文案不再说「自动识别方言」',
      escapeEmpty.out.includes('转义结果') && escapeEmpty.title.includes('任意文本'),
      escapeEmpty,
    );
    await page.evaluate(() => {
      const sel = document.getElementById('escapeStyleSelect');
      if (!sel) return;
      sel.value = 'base64';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(320);
    const escapeChip = await page.evaluate(() => document.getElementById('modeChip')?.textContent?.trim() ?? '');
    check('v1.8.1/360px 转义风格变化同步状态 chip', escapeChip.includes('Base64'), { escapeChip });
    await page.evaluate(() => {
      const sel = document.getElementById('escapeStyleSelect');
      if (!sel) return;
      sel.value = 'json';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('[data-tab="format"]');
    await sleep(350);

    // ── v1.8.1 / 手动锁定来源后不能同时显示「自动识别」 ──
    const lockState = await page.evaluate(() => {
      const sel = document.getElementById('fmtSelect');
      if (sel) {
        sel.value = 'python';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return {
        autoHidden: !!document.getElementById('autoBadge')?.hidden,
        lockHidden: !!document.getElementById('lockBadge')?.hidden,
        resetHidden: !!document.getElementById('resetAuto')?.hidden,
      };
    });
    await sleep(260);
    const unlockState = await page.evaluate(() => {
      document.getElementById('resetAuto')?.click();
      return {
        autoHidden: !!document.getElementById('autoBadge')?.hidden,
        lockHidden: !!document.getElementById('lockBadge')?.hidden,
        resetHidden: !!document.getElementById('resetAuto')?.hidden,
      };
    });
    await sleep(280);
    check(
      'v1.8.1/360px 手动锁定/重置时自动识别徽章状态正确',
      lockState.autoHidden && !lockState.lockHidden && !lockState.resetHidden &&
        !unlockState.autoHidden && unlockState.lockHidden && unlockState.resetHidden,
      { lockState, unlockState },
    );

    // ── v1.8.2 / 下载图标必须是 DSH 官方实心图标，不是线性倒三角 ──
    const downloadIcon = await page.evaluate(() => {
      const svg = document.querySelector('#btnDownload .ico');
      if (!svg) return { present: false };
      const path = svg.querySelector('path');
      const cs = getComputedStyle(svg);
      const r = svg.getBoundingClientRect();
      return {
        present: true,
        fill: cs.fill,
        stroke: cs.stroke,
        d: path?.getAttribute('d') ?? '',
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });
    check(
      'v1.8.2/360px 下载按钮使用 DSH 实心下载图标（非倒三角）',
      downloadIcon.present &&
        downloadIcon.fill !== 'none' &&
        downloadIcon.stroke === 'none' &&
        downloadIcon.d.startsWith('M15.3695') &&
        downloadIcon.w === 14 &&
        downloadIcon.h === 14,
      downloadIcon,
    );

    // ── v1.9 / FR-X4：命令入口可见 + Alt+K 帮助按区域生成 ──
    const cmdProbe = await page.evaluate(() => {
      const btn = document.getElementById('btnCommands');
      if (!btn) return { present: false };
      const r = btn.getBoundingClientRect();
      btn.click();
      const help = document.getElementById('commandHelp');
      const text = help?.textContent ?? '';
      const role = help?.getAttribute('role') ?? '';
      help?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return {
        present: true,
        visible: r.width > 0 && r.height > 0,
        inside: r.right <= innerWidth + 1,
        opened: !!help,
        role,
        hasCopy: text.includes('复制输出'),
        hasReserved: text.includes('Mod+Shift+C'),
        closed: !document.getElementById('commandHelp'),
      };
    });
    check(
      'v1.9/FR-X4 命令入口可见，Alt+K 帮助按区域生成并可 Esc 关闭',
      cmdProbe.present && cmdProbe.visible && cmdProbe.inside && cmdProbe.opened &&
        cmdProbe.role === 'dialog' && cmdProbe.hasCopy && cmdProbe.hasReserved && cmdProbe.closed,
      cmdProbe,
    );

    // ── v1.9 / FR-X6：输入区可见文件入口 ──
    const fileProbe = await page.evaluate(() => {
      const btn = document.getElementById('btnOpenFile');
      const input = document.getElementById('fileInput');
      const r = btn?.getBoundingClientRect();
      return {
        present: !!btn && !!input,
        visible: !!r && r.width > 0 && r.height > 0,
        inside: !!r && r.right <= innerWidth + 1,
        hiddenInput: input?.hidden === true,
      };
    });
    check(
      'v1.9/FR-X6 输入区可见「打开文件」按钮（隐藏原生 input）',
      fileProbe.present && fileProbe.visible && fileProbe.inside && fileProbe.hiddenInput,
      fileProbe,
    );

    // ── v1.10 / FR-Y1/Y3/Y8：路径条导航按钮启用 + 三档不溢出 ──
    await fill(page, '{"a":{"b":[{"c":1},{"c":2}]}}');
    await sleep(350);
    await clickToken(page, '#editorIn', 'c');
    const navProbe = await page.evaluate(() => {
      const ids = ['pathParent', 'pathPrev', 'pathNext', 'pathFindKey', 'pathCopyValue'];
      const btns = ids.map((id) => document.getElementById(id));
      return {
        present: btns.every(Boolean),
        pathShown: !document.getElementById('pathBar')?.hidden,
        navShown: !document.getElementById('pathNav')?.hidden,
        enabled: btns.filter((b) => b && !b.disabled).map((b) => b.id),
        labels: btns.map((b) => b?.getAttribute('aria-label') ?? ''),
        inside: btns.every((b) => {
          const r = b?.getBoundingClientRect();
          return !!r && r.width > 0 && r.right <= innerWidth + 1;
        }),
      };
    });
    check(
      `${width}px v1.10/FR-Y1 路径导航按钮存在、点选后启用、三档不溢出`,
      navProbe.present && navProbe.pathShown && navProbe.navShown && navProbe.inside &&
        navProbe.enabled.includes('pathParent') &&
        navProbe.enabled.includes('pathFindKey') &&
        navProbe.enabled.includes('pathCopyValue') &&
        navProbe.labels.every((l) => l.length > 0),
      navProbe,
    );
    // 复位输入，避免影响后续菜单断言
    await fill(page, DOC);
    await sleep(250);

    // ── v1.8 / 侧边栏更多菜单：默认收拢，打开后不越界，chip 也能开 ──
    const menuProbe = await page.evaluate(() => {
      const trigger = document.getElementById('moreActions');
      const menu = document.getElementById('moreMenu');
      const chip = document.getElementById('modeChip');
      const actions = [...document.querySelectorAll('.toolbar__actions .btn')].map((b) => b.id);
      if (!trigger || !menu) return { present: false };
      trigger.click();
      const r = menu.getBoundingClientRect();
      const open = !menu.hidden;
      const inside = r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1;
      const items = [...menu.querySelectorAll('.btn:not([hidden])')].map((b) => b.id);
      chip?.click();
      const closed = menu.hidden;
      return { present: true, open, inside, items, closed, actions, chip: chip?.textContent?.trim() ?? '' };
    });
    check(
      `V1.8/${width}px 更多菜单默认收拢 / 打开不越界 / chip 可开合`,
      menuProbe.present &&
        menuProbe.open &&
        menuProbe.inside &&
        menuProbe.items.length >= 3 &&
        menuProbe.closed &&
        menuProbe.actions.includes('btnCopy') &&
        menuProbe.actions.includes('btnDownload') &&
        menuProbe.chip.length > 0,
      menuProbe,
    );

    // ── v1.5.1 / N04：Tab 不再被 CM6 的 indentWithTab 截留 ──
    await page.evaluate(() => document.querySelector('#editorIn .cm-content')?.focus());
    await page.keyboard.press('Tab');
    const tabFocus = await page.evaluate(() => ({
      stillInInput: !!document.activeElement?.closest('#editorIn'),
      tag: document.activeElement?.tagName ?? '',
      id: document.activeElement?.id ?? '',
    }));
    check('N04/360px Tab 能离开输入区编辑器', !tabFocus.stillInInput, tabFocus);
    let reached = false;
    for (let i = 0; i < 16 && !reached; i++) {
      reached = await page.evaluate(() => document.activeElement?.id === 'btnConvert');
      if (!reached) await page.keyboard.press('Tab');
    }
    check('N04/360px 纯键盘焦点链能到达「转换」按钮', reached, { reached });

    // ── v1.5.1 / N02：macOS Option 的 e.key 是 ¡/™/£，必须按 e.code 判定 ──
    const macKeys = await page.evaluate(() => {
      const fire = (key, code) => document.dispatchEvent(new KeyboardEvent('keydown', {
        key, code, altKey: true, bubbles: true, cancelable: true,
      }));
      const sel = (tab) => document.querySelector(`[data-tab="${tab}"]`)?.getAttribute('aria-selected');
      fire('¡', 'Digit2');
      const escapeOn = sel('escape');
      fire('£', 'Digit3');
      const convertOn = sel('convert');
      fire('¡', 'Digit1');
      const formatOn = sel('format');
      return { escapeOn, convertOn, formatOn };
    });
    check('N02/360px macOS Option 特殊字符仍可切 tab（e.code）',
      macKeys.escapeOn === 'true' && macKeys.convertOn === 'true' && macKeys.formatOn === 'true', macKeys);

    // ── v1.5.1 / N05：非空输入时首次 Esc 只警告，3s 内第二次才关面板 ──
    // 先按一次清掉可能残留的浮层/下拉，再等过 3s 确认窗口，避免 armed 状态串扰。
    await page.keyboard.press('Escape');
    await sleep(3100);
    const escState = await page.evaluate(async () => {
      window.__V14_PANEL_CLOSE__ = 0;
      document.getElementById('btnCopy')?.focus();
      const fire = () => document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
      }));
      fire();
      const first = {
        closes: window.__V14_PANEL_CLOSE__ || 0,
        msg: document.getElementById('statusMsg')?.textContent?.trim() ?? '',
      };
      fire();
      // closeSidePanel() 内部要 await windows.getCurrent / withTimeout，计数落在微任务之后
      await new Promise((r) => setTimeout(r, 80));
      const second = window.__V14_PANEL_CLOSE__ || 0;
      return { first, second };
    });
    check('N05/360px 首次 Esc 不关面板且给出明确警告',
      escState.first.closes === 0 && escState.first.msg.includes('再按一次 Esc'), escState.first);
    check('N05/360px 3s 内第二次 Esc 才真正关闭', escState.second === 1, escState);

    // ── v1.6 / N14：窄栏下底部工具栏不得被永久裁掉 ──
    const barFit = await page.evaluate((vw) => {
      const bar = document.querySelector('.toolbar');
      if (!bar) return { present: false };
      const r = bar.getBoundingClientRect();
      return {
        present: true,
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        vh: innerHeight,
        hScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        vw,
      };
    }, width);
    check(`N14/${width}px 底部工具栏在视口内且无横向滚动`,
      barFit.present && barFit.bottom <= barFit.vh + 1 && barFit.top >= 0 && !barFit.hScroll, barFit);

    // ── v1.6 / N08：>50 值真降级（真机量 DOM 行数，而不是只改标题文案） ──
    await page.click('[data-tab="convert"]');
    await sleep(220);
    const many = '{' + Array.from({ length: 64 }, (_, i) => `"k${i}":${i}`).join(',') + '}';
    await fill(page, many);
    await sleep(480);
    if (await page.$('.typepanel.is-collapsed')) await page.click('.typepanel__head');
    const degraded = await page.evaluate(() => {
      const panel = document.getElementById('typePanel');
      if (!panel || panel.hidden) return { visible: false };
      return {
        visible: true,
        rows: panel.querySelectorAll('.typepanel__row').length,
        head: panel.querySelector('.typepanel__head')?.textContent ?? '',
        hasSearch: !!panel.querySelector('.typepanel__search'),
        hasPager: !!panel.querySelector('.typepanel__page'),
        first: panel.querySelector('.typepanel__path')?.textContent ?? '',
        visibleSearch: panel.querySelector('.typepanel__search')?.offsetWidth > 0,
      };
    });
    check('N08/360px 64 个值降到 ≤20 行且给出搜索 + 分页',
      degraded.visible && degraded.rows === 20 && degraded.visibleSearch && degraded.hasSearch && degraded.hasPager &&
        degraded.head.includes('降级'), degraded);
    check('N08/360px 面板使用 JSONPath',
      degraded.first === '$.k0', degraded);
    await page.screenshot({ path: `${OUT}/v16-360-typepanel-degraded.png` });
  }

  // ── v1.7 / FR-T：折叠 gutter 落地 + 点击折叠/恢复 + 占位符 [+] 文本 ──
  // 折叠要求节点跨行（单行 JSON 的折叠区间 value.to <= line.to 不成立）。
  // 放在所有路径条 / 搜索面板断言之后：tab 往返会切换输入区语言档，
  // 其后的 Ctrl+F / 路径点选行为与首进入时不同（既有行为，与本批次无关），
  // 故本块自包含收尾（后面只剩 AC-37 零网络断言，不依赖编辑器状态）。
  const FOLD_DOC = '{\n  "data": {\n    "list": [\n      {"userName": "Alice"},\n      {"userName": "Bob"}\n    ]\n  },\n  "ok": true\n}';
  await fill(page, FOLD_DOC);
  await sleep(400);

  const foldCheck = await page.evaluate(() => {
    const g = document.querySelector('#editorIn .cm-foldGutter');
    const markers = g ? g.querySelectorAll('.cm-gutterElement span') : [];
    return { hasGutter: !!g, markerCount: markers.length };
  });
  check(`FR-T/${width}px 输入区出现折叠槽与折叠箭头`, foldCheck.hasGutter && foldCheck.markerCount > 0, foldCheck);

  // 用真实鼠标坐标点击折叠箭头（合成事件无坐标，CM6 gutter 依赖 posAtDOM）
  const foldMarkerBox = await page.evaluate(() => {
    const markers = document.querySelectorAll('#editorIn .cm-foldGutter .cm-gutterElement span');
    for (const m of markers) {
      const r = m.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: m.textContent };
    }
    return null;
  });
  if (foldMarkerBox) {
    await page.mouse.click(foldMarkerBox.x, foldMarkerBox.y);
    await sleep(200);
    const foldStateAfter = await page.evaluate(() => {
      const ph = document.querySelector('#editorIn .cm-foldPlaceholder');
      return {
        hasPlaceholder: !!ph,
        phText: ph ? (ph.textContent ?? '').trim() : '',
      };
    });
    check(`FR-T/${width}px 点击箭头折叠出 [+] 占位符`,
      foldStateAfter.hasPlaceholder && foldStateAfter.phText === '[+]', foldStateAfter);

    // 点占位符恢复（真实坐标）
    if (foldStateAfter.hasPlaceholder) {
      const phBox = await page.evaluate(() => {
        const ph = document.querySelector('#editorIn .cm-foldPlaceholder');
        if (!ph) return null;
        const r = ph.getBoundingClientRect();
        return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      });
      if (phBox) {
        await page.mouse.click(phBox.x, phBox.y);
        await sleep(200);
        const unfoldState = await page.evaluate(() => ({
          phCount: document.querySelectorAll('#editorIn .cm-foldPlaceholder').length,
        }));
        check(`FR-T/${width}px 点击 [+] 占位符恢复展开`, unfoldState.phCount === 0, unfoldState);
      }
    }
  } else {
    check(`FR-T/${width}px 点击箭头折叠出 [+] 占位符`, false, { reason: 'no fold marker' });
  }

  // 折叠槽令牌：铭牌底色（非 CM6 默认透明/白）
  const foldStyle = await page.evaluate(() => {
    const g = document.querySelector('#editorIn .cm-foldGutter');
    if (!g) return { present: false };
    const cs = getComputedStyle(g);
    return { present: true, bg: cs.backgroundColor, font: cs.fontFamily, borderRight: cs.borderRightWidth };
  });
  check(`FR-T/${width}px 折叠槽已令牌化（非默认透明）`,
    foldStyle.present && foldStyle.bg !== 'rgba(0, 0, 0, 0)' && foldStyle.font.includes('Plex Mono'), foldStyle);

  // 转义 tab（无高亮档）无折叠点：FOLD_DOC 保留在输入区，切过去断言，再切回
  await page.click('[data-tab="escape"]');
  await sleep(350);
  const escapeFold = await page.evaluate(() => {
    const g = document.querySelector('#editorIn .cm-foldGutter');
    const markers = g ? g.querySelectorAll('.cm-gutterElement span') : [];
    return { hasGutter: !!g, markerCount: markers.length };
  });
  check(`FR-T/${width}px 转义 tab（无高亮档）无折叠箭头`, escapeFold.markerCount === 0, escapeFold);
  await page.click('[data-tab="format"]');
  await sleep(300);

  // ── v1.7.2 / FR-U9：切 tab 后焦点留在 tab 按钮上，Ctrl+F 由全局兜底接管 ──
  // 上一步点击「格式化」后，真实 Chrome 的焦点停在 tab 按钮上 —— 这正是
  // 「切 tab 后首次查找打不开」的真实状态（CM6 keymap 只监听编辑器内部）。
  const tabFocus = await page.evaluate(() => ({
    isTab: !!document.activeElement?.closest?.('.tab'),
    inCm: !!document.activeElement?.closest?.('.cm-editor'),
  }));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyF');
  await page.keyboard.up('Control');
  await sleep(200);
  const tabSearch = await page.evaluate(() => {
    const panel = document.querySelector('#editorIn .cm-panels');
    return {
      open: !!panel,
      hasInput: !!panel?.querySelector('input'),
      focusedInEditor: !!document.activeElement?.closest?.('#editorIn'),
    };
  });
  check(`E5/${width}px 切 tab 后焦点在 tab 上，Ctrl+F 仍打开输入区查找`,
    tabFocus.isTab && !tabFocus.inCm &&
      tabSearch.open && tabSearch.hasInput && tabSearch.focusedInEditor,
    { tabFocus, tabSearch });
  await page.keyboard.press('Escape');
  await sleep(120);

  // ── v1.11 / FR-Z2：对比浮层差异导航 + 统一视图 ──
  await fill(page, '{"a":1,"b":2}');
  await page.waitForFunction(() => !document.getElementById('btnCompare').disabled, {timeout: 2500});
  await page.click('#moreActions');
  await page.click('#btnCompare');
  const cmpProbe = await page.evaluate(() => {
    const ov = document.getElementById('compareOverlay');
    if (!ov) return { opened: false };
    const tools = ov.querySelectorAll('.cmp__tools button');
    const count = ov.querySelector('.cmp__diffcount')?.textContent ?? '';
    const viewBtn = tools[0];
    const before = !!ov.querySelector('.cmp__col--unified');
    viewBtn?.click();
    const after = !!document.getElementById('compareOverlay')?.querySelector('.cmp__col--unified');
    const columns = ov.querySelectorAll('.cmp__col').length;
    const viewSwitched = before !== after && columns === (after ? 1 : 2);
    viewBtn?.click();
    const restored = !!ov.querySelector('.cmp__col--unified') === before;
    // 关闭
    document.querySelector('#compareOverlay button[aria-label="关闭"]')?.click();
    return {
      opened: true,
      tools: tools.length,
      count,
      hasCount: /处差异|无差异/.test(count),
      viewSwitched: viewSwitched && restored,
      closed: !document.getElementById('compareOverlay'),
    };
  });
  for (const method of ['escape', 'backdrop']) {
    await page.click('#moreActions');
    await page.click('#btnCompare');
    await page.waitForSelector('#compareOverlay');
    if (method === 'escape') await page.keyboard.press('Escape');
    else await page.mouse.click(2, 2);
    cmpProbe[method] = await page.evaluate(() =>
      !document.getElementById('compareOverlay') && !document.getElementById('statusMsg').textContent.includes('再按一次 Esc'));
  }
  check(
    `${width}px v1.11/FR-Z2 对比差异导航/计数/统一视图切换/三退路`,
    cmpProbe.opened && cmpProbe.tools >= 3 && cmpProbe.hasCount && cmpProbe.viewSwitched && cmpProbe.closed && cmpProbe.escape && cmpProbe.backdrop,
    cmpProbe,
  );

  check(`AC-37/${width}px 零外部请求`, external.length === 0, external);
  await page.close();
}

// ── v1.6 / N13：深色 computed style（jsdom 无布局，只能真机量） ──
{
  const dark = await browser.newPage();
  await dark.setViewport({ width: 360, height: 900, deviceScaleFactor: 2 });
  await dark.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await dark.evaluateOnNewDocument(`window.__V14_BASE__ = ${JSON.stringify(BASE)};`);
  await dark.evaluateOnNewDocument(makeChromeStub, isolatedClipboard);
  dark.on('pageerror', (e) => errors.push(`[dark] pageerror: ${e.message}`));
  dark.on('console', (m) => { if (m.type() === 'error') errors.push(`[dark] console: ${m.text()}`); });
  await dark.goto(`${BASE}/panel.html`, { waitUntil: 'networkidle0' });
  await dark.waitForSelector('.cm-editor', { timeout: 8000 });
  await fill(dark, DOC);
  const d = await dark.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--bg-inset)';
    document.body.appendChild(probe);
    const inset = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const cm = document.querySelector('#editorIn .cm-editor');
    const bar = document.querySelector('.toolbar');
    return {
      themeDark: document.body.classList.contains('theme-dark'),
      inset,
      cmBg: cm ? getComputedStyle(cm).backgroundColor : '(missing)',
      cmColor: cm ? getComputedStyle(cm).color : '(missing)',
      toolbarShadow: bar ? getComputedStyle(bar).boxShadow : '(missing)',
      // 深色令牌挂在 body.theme-dark 上（不是 :root），必须读 body 的 computed 值
      faint: getComputedStyle(document.body).getPropertyValue('--text-faint').trim().toLowerCase(),
    };
  });
  check('N13/dark 深色令牌由同步段落地（body.theme-dark）', d.themeDark, d);
  check('N13/dark CM6 底色与 --bg-inset 一致（不再被 oneDark 接管）',
    d.inset === d.cmBg && d.cmBg !== 'rgba(0, 0, 0, 0)', d);
  check('N13/dark toolbar 阴影不再硬编码浅色值',
    !d.toolbarShadow.includes('26, 28, 33'), d);
  check('N13/dark 小字令牌对比度已提升', d.faint === '#8b939c', d);

  // ── v1.7 / FR-T：深色下折叠槽令牌（AC-156） ──
  const darkFold = await dark.evaluate(() => {
    const g = document.querySelector('#editorIn .cm-foldGutter');
    if (!g) return { present: false };
    const cs = getComputedStyle(g);
    const ph = document.querySelector('#editorIn .cm-foldPlaceholder');
    return {
      present: true,
      bg: cs.backgroundColor,
      font: cs.fontFamily,
      phClass: ph ? ph.className : '(none)',
    };
  });
  check('FR-T/dark 深色折叠槽令牌生效（非默认、Plex Mono）',
    darkFold.present && darkFold.bg !== 'rgba(0, 0, 0, 0)' && darkFold.font.includes('Plex Mono'), darkFold);

  await dark.screenshot({ path: `${OUT}/v16-360-dark.png` });
  await dark.close();
}

// 独立页用真实文件选择、编辑器输入和布局测量覆盖工作区、查询、批处理和结构对比。
{
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setViewport({ width: 1280, height: 760 });
  await page.evaluateOnNewDocument(makeChromeStub, isolatedClipboard);
  const external = [];
  let workers = 0;
  page.on('pageerror', e => errors.push('[app] ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('[app] ' + m.text()); });
  page.on('workercreated', worker => { if (worker.url().includes('/batch.worker-')) workers++; });
  page.on('request', req => {
    if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== new URL(BASE).origin) external.push(req.url());
  });
  await page.goto(BASE + '/app.html', { waitUntil: 'networkidle0' });
  const chooser = page.waitForFileChooser();
  await page.click('#btnOpenFile');
  await (await chooser).accept([path.resolve('samples/golden/json_precise_same.in.txt')]);
  await page.waitForFunction(() => !document.getElementById('btnCopy').disabled);
  const loaded = await page.$eval('#editorOut .cm-content', node => node.textContent);
  check('文件实际读入，保留大整数、重复字段与小数位',
    loaded.includes('9223372036854775807') && loaded.includes('1.2300') &&
    loaded.includes('beta') && loaded.includes('stable'), loaded);

  await page.click('#btnWide');
  const panes = () => page.$$eval('.pane', nodes => nodes.map(el => {
    const { x, y, width } = el.getBoundingClientRect();
    return { x, y, width };
  }));
  const before = await panes();
  const split = await (await page.$('#splitter')).boundingBox();
  await page.mouse.move(split.x + 2, split.y + 22);
  await page.mouse.down();
  await page.mouse.move(split.x + 130, split.y + 22, { steps: 5 });
  await page.mouse.up();
  const after = await panes();
  await page.focus('#splitter');
  await page.keyboard.press('ArrowLeft');
  const adjusted = await panes();
  check('宽屏左右分栏可横拖及按方向键调整',
    before.length === 2 && before[0].y === before[1].y && before[0].x + before[0].width <= before[1].x &&
    after[0].width > before[0].width + 80 && adjusted[0].width < after[0].width - 45,
    { before, after, adjusted });

  const replaceInput = async text => {
    await page.focus('#editorIn .cm-content');
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(mod);
    await page.keyboard.press('a');
    await page.keyboard.up(mod);
    await page.keyboard.sendCharacter(text);
  };
  await replaceInput('{"id":1,"tags":[1,2]}');
  await page.waitForFunction(() => document.querySelector('#editorOut .cm-content').textContent.includes('"tags"'));
  await page.click('#btnExplorer');
  await page.type('#structure-query', '$.tags[*]');
  await page.keyboard.press('Enter');
  const options = '[aria-label="JSONPath 匹配项"] [role="option"]';
  await page.waitForSelector(options);
  const rows = await page.$$eval(options, nodes => nodes.map(n => n.textContent));
  check('JSONPath 查询定位两个不同数组成员', rows.length === 2 && rows[0].includes('[0]') && rows[1].includes('[1]'), rows);
  await page.keyboard.press('Escape');

  await page.click('#moreActions');
  await page.click('#btnIndependent');
  const right = (await page.$$('.cmp__inputs textarea'))[1];
  await right.focus();
  await right.evaluate(node => node.select());
  await page.keyboard.sendCharacter('{"id":"1","tags":[1],"ok":true}');
  await page.click('.cmp__actions .btn');
  const summary = await page.$eval('.cmp__summary', node => node.textContent);
  await right.type(' ');
  const invalidated = await page.$eval('.cmp__tools--export', node => node.hidden);
  check('结构对比分类计数准确，编辑后旧报告不可导出',
    /新增 1/.test(summary) && /删除 1/.test(summary) && /修改 0/.test(summary) && /类型变化 1/.test(summary) && invalidated,
    { summary, invalidated });
  await page.keyboard.press('Escape');

  await replaceInput('{"n":1}\n{"n":}\n{"n":3}');
  await page.click('#btnBatch');
  await page.click('[data-start]');
  await page.waitForSelector('[data-summary]', { visible: true });
  const totals = await page.$eval('[data-summary]', el => el.textContent);
  const disabled = await page.$eval('[data-download]', el => el.disabled);
  await page.click('[data-partial]');
  const enabled = await page.$eval('[data-download]', el => !el.disabled);
  check('本地 Worker 逐行统计，部分失败需确认才能导出',
    workers === 1 && totals.includes('成功 2 · 失败 1') && disabled && enabled,
    { workers, totals, disabled, enabled });
  await page.click('.batch-records tbody tr:nth-child(2) summary');
  const locate = '.batch-records details[open] button';
  await page.waitForSelector(locate);
  await page.click(locate);
  await page.waitForFunction(() => document.activeElement.closest('#editorIn') && window.getSelection().toString());
  const selection = await page.evaluate(() => window.getSelection().toString());
  check('从失败记录定位并选中原文', selection === '{"n":}', selection);
  await page.click('#btnClear');
  await replaceInput('{"recovered":true}');
  await page.waitForFunction(() => document.querySelector('#editorOut .cm-content').textContent.includes('recovered'));
  const recovered = await page.$eval('#editorOut .cm-content', el => el.textContent);
  check('清空多行报错文档后继续输入，旧行标记不会破坏编辑器',
    JSON.parse(recovered).recovered === true, recovered);
  await page.setViewport({ width: 320, height: 700 });
  await page.goto(BASE + '/panel.html');
  await page.waitForSelector('#widthHintClose');
  await page.click('#widthHintClose');
  await page.click('[data-example="json"]');
  await page.click('#moreActions');
  await sleep(180);
  const hit = await page.evaluate(() => {
    const menu = document.getElementById('moreMenu');
    const bounds = menu.getBoundingClientRect();
    const y = document.getElementById('splitter').getBoundingClientRect().y + 2;
    const target = document.elementFromPoint(bounds.x + bounds.width / 2, y);
    return { overlaps: y > bounds.top && y < bounds.bottom, inMenu: menu.contains(target) };
  });
  check('320px 菜单与分隔条重叠处点击仍落在菜单内', hit.overlaps && hit.inMenu, hit);
  check('独立页及本地 Worker 无外部请求', external.length === 0, external);
  await page.close();
}

await browser.close();

const okCount = report.filter((r) => r.ok).length;
for (const r of report) console.log(`${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : '  ' + JSON.stringify(r.detail)}`);
for (const e of errors) console.log('⚠️  ' + e);
console.log(`\n${okCount}/${report.length} 通过`);
if (fail.length || errors.length) {
  console.log('失败项：\n' + [...fail, ...errors].join('\n'));
  process.exit(1);
}

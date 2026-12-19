/** 本地页面回归共用入口。只服务已构建的 dist/，不启动开发服务器。 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const modulePath = process.env.JSON_DIALECT_PUPPETEER_MODULE;
const { default: puppeteer } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'puppeteer-core');
const chrome = process.env.JSON_DIALECT_CHROME ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find(file => fs.existsSync(file));

export const isolatedClipboard = process.env.JSON_DIALECT_TEST_CLIPBOARD !== 'system';

export async function withBrowser(run) {
  if (!chrome) throw new Error('请设置 JSON_DIALECT_CHROME 指向 Chrome 或 Chromium');
  let base = process.env.JSON_DIALECT_UI_URL?.replace(/\/+$/, '');
  let server;
  let browser;
  try {
    if (!base) {
      for (const file of ['panel.html', 'app.html']) {
        if (!fs.existsSync(path.join('dist', file))) throw new Error('缺少 dist/' + file + '，请先运行 npm run build');
      }
      // 在 loopback 上还原构建后的扩展页面策略，避免验收时误放宽 Worker、字体或联网限制。
      const manifest = JSON.parse(fs.readFileSync('dist/manifest.json', 'utf8'));
      const policy = manifest.content_security_policy?.extension_pages;
      server = await preview({
        configFile: false,
        logLevel: 'error',
        preview: {
          host: '127.0.0.1', port: 0, open: false,
          headers: policy ? { 'Content-Security-Policy': policy } : {},
        },
      });
      base = 'http://127.0.0.1:' + server.httpServer.address().port;
    }
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: 'shell',
      args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'],
      ignoreDefaultArgs: ['--disable-extensions'],
    });
    if (!isolatedClipboard) {
      await browser.defaultBrowserContext().overridePermissions(new URL(base).origin, ['clipboard-read', 'clipboard-write']);
    }
    await run(browser, base);
  } finally {
    try { await browser?.close(); }
    finally { await server?.close(); }
  }
}

export async function selectAll(page) {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  try { await page.keyboard.press('a'); }
  finally { await page.keyboard.up(mod); }
}

export const makeChromeStub = (memoryClipboard, base) => {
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
      getURL: (p) => `${base}/${p}`,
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

/** 对比完整 origin，阻止测试页将数据发往其他地址。 */
export async function preparePage(page, base) {
  const origin = new URL(base).origin;
  const external = [];
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.protocol === 'data:' || url.origin === origin) return req.continue();
    external.push(url.origin);
    return req.abort();
  });
  await page.evaluateOnNewDocument(makeChromeStub, isolatedClipboard, base);
  return external;
}

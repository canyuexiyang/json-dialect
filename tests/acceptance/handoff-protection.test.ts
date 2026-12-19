// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import { acknowledgeSession } from '../../src/ui/sessionState.js';

class ImmediateChannel {
  static channels = new Set<ImmediateChannel>();
  onmessage: ((event: { data: unknown }) => void) | undefined;
  constructor(readonly name: string) { ImmediateChannel.channels.add(this); }
  postMessage(data: unknown) {
    for (const ch of ImmediateChannel.channels) if (ch !== this && ch.name === this.name) ch.onmessage?.({ data });
  }
  close() { ImmediateChannel.channels.delete(this); }
}

let app: AppController;
const spyOpen = () => vi.spyOn(window, 'open');
let open: ReturnType<typeof spyOpen>;
let set: ReturnType<typeof vi.fn<() => Promise<void>>>;
let getWindow: ReturnType<typeof vi.fn<() => Promise<{ id: number }>>>;
let remove: ReturnType<typeof vi.fn<() => Promise<void>>>;
let close: ReturnType<typeof vi.fn<() => Promise<void>>>;
const button = () => document.querySelector<HTMLButtonElement>('#enlarge')!;
const status = () => document.getElementById('statusMsg')!.textContent;
const start = () => (app as unknown as { handleEnlarge(): Promise<void> }).handleEnlarge();

beforeEach(async () => {
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('BroadcastChannel', ImmediateChannel);
  set = vi.fn(async () => {});
  remove = vi.fn(async () => {});
  close = vi.fn(async () => {});
  getWindow = vi.fn(async () => ({ id: 7 }));
  vi.stubGlobal('chrome', {
    runtime: { getURL: (file: string) => 'chrome-extension://test/' + file },
    windows: { getCurrent: getWindow }, sidePanel: { close },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { set, remove } },
  });
  open = spyOpen().mockImplementation(url => {
    acknowledgeSession(String(url).split('#')[1]);
    return window;
  });
  vi.spyOn(window, 'close').mockImplementation(() => {});
  app = new AppController(mountShell('panel'), { surface: 'panel' });
  await app.init('{"id":1}');
});

afterEach(() => {
  app.setInput('');
  document.body.innerHTML = '';
  ImmediateChannel.channels.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('侧栏交接的并发编辑保护', () => {
  it('单独手动锁定来源也阻止迟到的交接覆盖当前文档', () => {
    const select = document.querySelector<HTMLSelectElement>('#fmtSelect')!;
    select.value = 'python';
    select.dispatchEvent(new Event('change'));
    expect(app.canInherit()).toBe(false);
    expect(app.inheritFromSession('other', { tab: 'convert' })).toBe(false);
    expect(app.input).toBe('{"id":1}');
  });

  it('接收方在 window.open 返回前即回执仍能收妥，只通过片段传递会话标识', async () => {
    await start();
    expect(close).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][0]).toMatch(/^chrome-extension:\/\/test\/app\.html#[a-f0-9-]{36}$/);
    expect(window.close).not.toHaveBeenCalled();
    expect(ImmediateChannel.channels.size).toBe(0);
  });

  it('写入期间编辑立即放弃旧交接，不打开过期标签页且清理一次性数据', async () => {
    let release!: () => void;
    set.mockImplementationOnce(() => new Promise(done => { release = done; }));
    const pending = start();
    app.setInput('{"id":2}');
    release();
    await pending;
    expect(open).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
    expect(app.input).toBe('{"id":2}');
    expect(status()).toContain('已更新');
  });

  it('收到回执后等待窗口信息时发生编辑，两条关闭路径均不再执行', async () => {
    let resolve!: (value: { id: number }) => void;
    getWindow.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = start();
    await vi.waitFor(() => expect(getWindow).toHaveBeenCalledOnce());
    app.setInput('{"id":3}');
    resolve({ id: 7 });
    await pending;
    expect(close).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    expect(app.input).toBe('{"id":3}');
    expect(status()).toContain('已更新');
  });

  it('关闭接口失败时如输入已变，不能再回退到 window.close', async () => {
    let reject!: (error: Error) => void;
    close.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const pending = start();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    app.setInput('{"id":4}');
    reject(new Error('unavailable'));
    await pending;
    expect(window.close).not.toHaveBeenCalled();
    expect(status()).toContain('已更新');
  });

  it('浏览器拦截标签页、标识不可用时均保留输入并释放回执监听和按钮', async () => {
    open.mockReturnValueOnce(null);
    await start();
    expect(status()).toContain('未能打开');
    expect(ImmediateChannel.channels.size).toBe(0);
    vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => { throw new Error('unavailable'); });
    await start();
    expect(close).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
    expect(status()).toContain('交接失败');
    expect(app.input).toBe('{"id":1}');
  });
});

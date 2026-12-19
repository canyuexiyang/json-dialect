// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/dialog-jsdom.js';
import type { AppController } from '../../src/ui/controller.js';
import { guardRefresh } from '../../src/ui/refresh.js';
import { openInputFiles } from '../../src/ui/inputFiles.js';
import { PACKED_PREFIX, REFRESH_KEY, UNAVAILABLE, type RefreshRequest, type RefreshResponse } from '../../src/ui/refreshCodec.js';
import { takeRefresh, type RefreshRead } from '../../src/ui/refreshStorage.js';
import type { RefreshSnapshot } from '../../src/ui/stateValidation.js';

const workers: DeferredWorker[] = [];
class DeferredWorker extends EventTarget {
  terminate = vi.fn();
  request!: RefreshRequest;
  constructor() { super(); workers.push(this); }
  postMessage(request: RefreshRequest) { this.request = request; }
  respond(data: RefreshResponse) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

const snapshot = (input: string): RefreshSnapshot => ({ tab: 'format', workspaces: { format: { input } } });
const payload = PACKED_PREFIX + '{"tab":"format","modes":[{},null,null]}\nbody';
const previous = { type: 'packed', payload } as const;
const state = () => document.getElementById('refreshStatus')!.dataset.state;
const leave = (persisted = false) => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
let guard: ReturnType<typeof guardRefresh>;
let current: RefreshSnapshot;
let edited: boolean;
const inherit = vi.fn((_input: string, data: RefreshSnapshot) => {
  if (edited) return false;
  current = { tab: data.tab, workspaces: data.workspaces };
  return true;
});
function start(value: RefreshRead = { type: 'none' }) {
  const controller = {
    canInherit: () => !edited, snapshotState: () => current, inheritFromSession: inherit,
  };
  guard = guardRefresh(document.body, controller as unknown as AppController, value);
}

beforeEach(() => {
  sessionStorage.clear();
  document.body.innerHTML = '<div class="topbar"></div>';
  vi.useFakeTimers();
  vi.stubGlobal('Worker', DeferredWorker);
  workers.length = 0;
  current = snapshot('');
  edited = false;
  inherit.mockClear();
});

afterEach(() => {
  guard?.destroy();
  sessionStorage.clear();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('刷新准备与离页竞争', () => {
  it('编辑时没有存储写入，进往返缓存时保留内存，真正离开才导出最新状态', async () => {
    start();
    current = snapshot('a\r\nb');
    guard.changed();
    await Promise.resolve();
    leave(true);
    expect(sessionStorage.length).toBe(0);
    current = snapshot('c');
    leave();
    expect(takeRefresh()).toEqual({ type: 'plain', snapshot: current });
    expect(workers).toHaveLength(0);
  });

  it('等长替换取消旧任务，忽略迟到结果，离页不会保存一份旧正文', async () => {
    const text = 'a'.repeat(5300000);
    current = snapshot(text + '1');
    start();
    vi.advanceTimersByTime(500);
    expect(workers[0].request.type).toBe('prepare');
    current = snapshot(text + '2');
    guard.changed();
    await Promise.resolve();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    workers[0].respond(previous);
    expect(state()).toBe('pending');
    expect(sessionStorage.length).toBe(0);
    leave();
    expect(sessionStorage.getItem(REFRESH_KEY)).toBe(UNAVAILABLE);
  });

  it('准备途中和准备完成后改设置都不重新压缩，离页只更新设置', async () => {
    current = snapshot('a'.repeat(5300000));
    start();
    vi.advanceTimersByTime(500);
    current = { ...current, compact: true };
    guard.changed();
    await Promise.resolve();
    workers[0].respond(previous);
    current = { ...current, tab: 'escape', workspaces: { ...current.workspaces, escape: { input: '' } } };
    guard.changed();
    await Promise.resolve();
    vi.advanceTimersByTime(13000);
    expect(workers).toHaveLength(1);
    expect(state()).toBe('packed');
    expect(sessionStorage.length).toBe(0);
    leave();
    const raw = sessionStorage.getItem(REFRESH_KEY)!;
    expect(JSON.parse(raw.split('\n')[0].slice(PACKED_PREFIX.length))).toEqual({ tab: 'escape', compact: true, modes: [{}, {}, null] });
    expect(raw.endsWith('\nbody')).toBe(true);
  });

  it('解压未完成再次刷新，没有用户编辑时沿用原包', () => {
    start(previous);
    expect(state()).toBe('restoring');
    leave();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    workers[0].respond({ type: 'restored', snapshot: snapshot('old') });
    expect(inherit).not.toHaveBeenCalled();
    expect(takeRefresh()).toEqual(previous);
  });

  it('恢复期间输入优先，旧结果无法替换或写回最新输入', async () => {
    start(previous);
    edited = true;
    current = snapshot('new');
    guard.changed();
    await Promise.resolve();
    expect(state()).toBe('interrupted');
    workers[0].respond({ type: 'restored', snapshot: snapshot('old') });
    expect(inherit).not.toHaveBeenCalled();
    leave();
    expect(takeRefresh()).toEqual({ type: 'plain', snapshot: current });
  });

  it('解压成功后再次刷新可复用相同的包，无需等待另一个计时器', () => {
    start(previous);
    workers[0].respond({ type: 'restored', snapshot: snapshot('x'.repeat(5300000)) });
    expect(inherit).toHaveBeenCalledOnce();
    expect(state()).toBe('packed');
    leave();
    expect(takeRefresh()).toEqual(previous);
  });

  it('超时会释放线程并警告，用户可以关闭提示且继续编辑', async () => {
    current = snapshot('x'.repeat(5300000));
    start();
    vi.advanceTimersByTime(13000);
    expect(state()).toBe('risk');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    document.querySelector<HTMLButtonElement>('#refreshStatus button:last-child')!.click();
    expect(document.getElementById('refreshStatus')!.hidden).toBe(true);
    current = snapshot('new');
    guard.changed();
    await Promise.resolve();
    expect(state()).toBe('plain');
  });

  it.each(['missed', 'invalid', 'unavailable'] as const)('失效分支 %s 告知用户', type => {
    if (type === 'unavailable') current = snapshot('text');
    start({ type });
    expect(state()).toBe(type);
    expect(document.getElementById('refreshStatus')!.hidden).toBe(false);
  });
});

describe('显式下载原文', () => {
  it('不含其他工作区或结果，遇到孤立代理项明确转成可逆 JSON 字符串', () => {
    const value = '含\ud800和\r\n';
    current = { ...snapshot(value), workspaces: { format: { input: value }, convert: { input: 'other' } } };
    const blob = vi.fn((_parts: string[]) => ({}));
    const create = vi.fn(() => 'blob:test');
    vi.stubGlobal('Blob', blob);
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: () => {} });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    openInputFiles(() => current);
    const button = document.querySelector<HTMLButtonElement>('[data-workspace=format]')!;
    expect(button.textContent).toContain('.json');
    expect(document.body.textContent).toContain('孤立代理项');
    button.click();
    expect(blob.mock.calls[0][0]).toEqual([JSON.stringify(value)]);
    expect(click).toHaveBeenCalledOnce();
    expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toMatch(/^json-dialect-input-format-.*\.json$/);
    current = snapshot('updated');
    button.click();
    expect(button.disabled).toBe(true);
    expect(create).toHaveBeenCalledOnce();
  });

  it('空白工作区不创建下载按钮', () => {
    openInputFiles(() => current);
    expect(document.querySelector('[data-workspace]')).toBeNull();
    expect(document.activeElement?.textContent).toBe('关闭');
  });
});

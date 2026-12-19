import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeHandoff, safePrefs, safeSnapshot } from '../../src/ui/stateValidation.js';
import { consumeSession, savePrefs, writeSession } from '../../src/ui/sessionState.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('工作区数据边界', () => {
  const inherited = {
    input: 'INFO {"a":1}', source: 'json', locked: true, strippedPrefix: 'INFO ',
    overrides: [['/a', 'string']], output: 'secret', selection: 2, folds: [3], snippets: ['secret'],
  };
  const data = {
    ...inherited, tab: 'convert', target: 'java', compact: false, hintWidth: true, splitRatio: 0.6,
    strict: 'false', wideLayout: true, unknown: 'secret',
    workspaces: { convert: inherited, escape: { input: 'a\r\nb' }, unknown: { input: 'secret' } },
  };

  it('持久化偏好只接受有效选项，未知字段与输入、结果、类型、片段都不进入存储', async () => {
    const set = vi.fn(async (_p: unknown) => {});
    vi.stubGlobal('chrome', { storage: { local: { set } } });
    const prefs = { tab: 'convert', target: 'java', compact: false, hintWidth: true, splitRatio: 0.6, wideLayout: true };
    expect(safePrefs(data)).toEqual(prefs);
    expect(safePrefs({ tab: '__proto__', target: 'map', strict: 1, splitRatio: Infinity, escapeStyle: 'unknown' })).toEqual({});
    await savePrefs({ ...data, strict: false });
    expect(set).toHaveBeenCalledWith({ 'json-dialect-prefs': { ...prefs, strict: false } });
    expect(JSON.stringify(set.mock.calls)).not.toContain('secret');
  });

  it('刷新快照仅恢复三工作区约定字段，刷新时拒绝复用类型覆盖', () => {
    const value = safeSnapshot(data);
    expect(value).toEqual({
      tab: 'convert', target: 'java', compact: false, wideLayout: true,
      workspaces: {
        convert: { input: 'INFO {"a":1}', source: 'json', locked: true, strippedPrefix: 'INFO ' },
        escape: { input: 'a\r\nb' },
      },
    });
    expect(JSON.stringify(value)).not.toContain('secret');
    expect(safeSnapshot({ ...data, tab: 'constructor' })).toBeNull();
    expect(safeSnapshot({ tab: 'format', workspaces: {} })).toBeNull();
    expect(safeSnapshot({ tab: 'format', workspaces: { format: { input: 'x', strippedPrefix: 'other' } } })).toBeNull();
    expect(safeSnapshot({ tab: 'escape', workspaces: { escape: { input: 'x' }, convert: null } })).toBeNull();
  });

  it('交接允许有效的类型覆盖，未知字段不传递，源和目标两侧均拒绝残缺交接', async () => {
    const value = safeHandoff(data);
    expect(value?.overrides).toEqual([['/a', 'string']]);
    expect(value?.workspaces?.convert.overrides).toEqual(value?.overrides);
    expect(JSON.stringify(value)).not.toContain('secret');
    for (const invalid of [
      { input: 1 }, { input: 'a', overrides: [[null, 'string']] }, { input: 'a', overrides: [['/x', 'other']] },
      { input: 'a', workspaces: { format: { input: '', overrides: [null] } } },
    ]) expect(safeHandoff(invalid)).toBeNull();
    const set = vi.fn();
    const remove = vi.fn(async () => {});
    const get = vi.fn(async (key: string) => ({ [key]: { input: 'a', overrides: [null] } }));
    vi.stubGlobal('chrome', { storage: { session: { set, remove, get } } });
    expect(await writeSession({ input: 'x', locked: true, source: 'other' })).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(await consumeSession('test')).toBeNull();
    expect(remove).toHaveBeenCalledWith('json-dialect-session:test');
  });

  it('交接读取后清除超时不能假装已消费', async () => {
    vi.useFakeTimers();
    const get = async (key: string) => ({ [key]: { input: 'important' } });
    vi.stubGlobal('chrome', { storage: { session: { get, remove: () => new Promise(() => {}) } } });
    const result = consumeSession('one');
    await vi.advanceTimersByTimeAsync(1100);
    expect(await result).toBeNull();
  });

  it('延迟返回的旧偏好不能覆盖同页较新的选择', async () => {
    let resolve!: (data: unknown) => void;
    const get = vi.fn().mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockResolvedValue({ 'json-dialect-prefs': { wideLayout: true, input: 'secret' } });
    const set = vi.fn(async (_p: unknown) => {});
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });
    const stale = savePrefs({ tab: 'format' });
    await savePrefs({ tab: 'escape' });
    resolve({ 'json-dialect-prefs': { wideLayout: false } });
    await stale;
    expect(set).toHaveBeenCalledOnce();
    expect(set).toHaveBeenCalledWith({ 'json-dialect-prefs': { tab: 'escape', wideLayout: true } });
  });
});

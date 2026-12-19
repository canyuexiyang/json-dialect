import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  MAX_REFRESH_UNITS, MAX_RESTORE_BYTES, PACKED_PREFIX, REFRESH_KEY, UNAVAILABLE,
  sameInputs, transformSnapshot, updateSettings,
} from '../../src/ui/refreshCodec.js';
import { storeRefresh, takeRefresh } from '../../src/ui/refreshStorage.js';
import type { RefreshSnapshot } from '../../src/ui/stateValidation.js';

function state(input = 'INFO {"a":1}'): RefreshSnapshot {
  return {
    tab: 'convert', wideLayout: true, target: 'python', compact: false,
    workspaces: {
      format: { input: 'x\r\ny\rz\n', strippedPrefix: '' },
      escape: { input: '汉字🌱\x00\ud800', strippedPrefix: '' },
      convert: { input, source: 'json', locked: true, strippedPrefix: 'INFO ' },
    },
  };
}

function storage(value?: string, limit = MAX_REFRESH_UNITS) {
  const data = new Map<string, string>();
  if (value !== undefined) data.set(REFRESH_KEY, value);
  const area = () => ({
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, item: string) => {
      if (item.length > limit) throw new Error('quota');
      data.set(key, item);
    },
  });
  return { data, area };
}

function frame(raw: string | Uint8Array, modes: unknown[] = [{}, null, null]) {
  const header = JSON.stringify({ tab: 'format', modes });
  return PACKED_PREFIX + header + '\n' + gzipSync(raw).toString('base64');
}

describe('单次刷新快照', () => {
  it('小输入仍按旧版明文格式保存，恢复一次即移除，只包含白名单字段', async () => {
    const { area, data } = storage();
    const original = state();
    original.workspaces.convert.overrides = [['/a', 'string']];
    expect(await transformSnapshot({ type: 'prepare', snapshot: original })).toEqual({ type: 'plain' });
    expect(storeRefresh(original, undefined, area)).toBe(true);
    expect(JSON.parse(data.get(REFRESH_KEY)!)).toEqual(state());
    expect(takeRefresh(area)).toEqual({ type: 'plain', snapshot: state() });
    expect(takeRefresh(area)).toEqual({ type: 'none' });
  });

  it('配额不足只留无正文标记，禁用时不抛错，均不回放旧数据', () => {
    const { area, data } = storage('old', UNAVAILABLE.length);
    expect(storeRefresh(state(), undefined, area)).toBe(false);
    expect([...data.values()]).toEqual([UNAVAILABLE]);
    expect(takeRefresh(area)).toEqual({ type: 'missed' });
    expect(data.size).toBe(0);
    const denied = () => { throw new Error('denied'); };
    expect(takeRefresh(denied)).toEqual({ type: 'unavailable' });
    expect(storeRefresh(state(), undefined, denied)).toBe(false);
  });

  it('损坏或超额数据立即清除', () => {
    for (const value of ['', 'null', '{', '{"tab":"escape","workspaces":{}}', '1'.repeat(MAX_REFRESH_UNITS + 1)]) {
      const { area, data } = storage(value);
      expect(takeRefresh(area)).toEqual({ type: 'invalid' });
      expect(data.size).toBe(0);
    }
  });

  it('切换到之前从未访问的空白工作区不必压缩，等长修改和前缀变化都需要重新压缩', () => {
    const a = state();
    const b = state();
    b.tab = 'escape';
    b.workspaces.escape = { input: '', locked: false };
    delete a.workspaces.escape;
    expect(sameInputs(a, b)).toBe(true);
    b.workspaces.convert.input = 'INFO {"b":1}';
    expect(sameInputs(a, b)).toBe(false);
    b.workspaces.convert.input = a.workspaces.convert.input;
    b.workspaces.convert.strippedPrefix = '';
    expect(sameInputs(a, b)).toBe(false);
  });

  it('三工作区超额后压缩，设置独立更新，原始换行、前缀、代理项和数字逐字恢复', async () => {
    const original = state('INFO ' + '{"x":9007199254740993,"x":"🧭"}\r\n'.repeat(170000));
    const result = await transformSnapshot({ type: 'prepare', snapshot: original });
    if (result.type !== 'packed') throw new Error('expected packed');
    expect(result.payload.length).toBeLessThan(MAX_REFRESH_UNITS);
    expect(result.payload.includes('INFO')).toBe(false);
    original.tab = 'escape';
    original.strict = true;
    original.workspaces.convert.locked = false;
    const updated = updateSettings(original, result.payload)!;
    expect(updated.slice(updated.indexOf('\n')) === result.payload.slice(result.payload.indexOf('\n'))).toBe(true);
    const { area } = storage();
    expect(storeRefresh(original, updated, area)).toBe(true);
    const read = takeRefresh(area);
    if (read.type !== 'packed') throw new Error('expected saved payload');
    expect(takeRefresh(area)).toEqual({ type: 'none' });
    expect(await transformSnapshot({ type: 'restore', payload: read.payload })).toEqual({ type: 'restored', snapshot: original });
  });

  it('JSON 转义后才超额也会压缩，解压上限在处理巨型转义数据前检查', async () => {
    const input = 'INFO ' + '\0\ud800'.repeat(455000);
    const packed = await transformSnapshot({ type: 'prepare', snapshot: state(input) });
    if (packed.type !== 'packed') throw new Error('expected packed');
    const loaded = await transformSnapshot({ type: 'restore', payload: packed.payload });
    expect(loaded.type === 'restored' && loaded.snapshot.workspaces.convert.input === input).toBe(true);
    const large = 'INFO ' + '\0'.repeat(Math.ceil(MAX_RESTORE_BYTES / 6));
    expect(await transformSnapshot({ type: 'prepare', snapshot: state(large) })).toEqual({ type: 'failed' });
  });

  it('损坏的帧、缺失工作区、非字符串或错误前缀均不能恢复', async () => {
    const good = frame('[["abc",""],["",""],["",""]]');
    const cases = [
      'bad', PACKED_PREFIX + '{}', good.slice(0, -8), good.replace('\n', '\n!'),
      frame('null'), frame('[["x",""],["y",""],["",""]]'), frame('[[1,""],["",""],["",""]]'),
      frame('[["x","bad"],["",""],["",""]]'), frame('[["x",""],["",""],["",""]]', [null]),
      frame(new Uint8Array([0xfe, 0x01])), frame('x'.repeat(MAX_RESTORE_BYTES + 1)),
    ];
    for (const payload of cases) {
      expect(await transformSnapshot({ type: 'restore', payload })).toEqual({ type: 'failed' });
    }
  });
});

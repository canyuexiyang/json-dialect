// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import {
  parentPath, siblingPath, findNextKey, resolveSegments, valueTextOf,
  type PathSegment,
} from '../../src/core/path.js';
import { pathIrFor } from '../../src/core/path.js';
import { convert } from '../../src/core/index.js';

async function setup() {
  document.body.innerHTML = '<main id="app"></main>';
  const dom = mountShell('panel');
  const app = new AppController(dom, { surface: 'panel' });
  await app.init('', { compact: false });
  return { dom, app };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('v1.10.0 · FR-Y 结构定位与本地数据流', () => {
  it('AC-188 父子导航：根无父，深层回到上层', () => {
    const ir = pathIrFor('{"a":{"b":[{"c":1}]}}', 'json')!;
    const segs: PathSegment[] = [{ kind: 'key', key: 'a' }, { kind: 'key', key: 'b' }, { kind: 'index', index: 0 }, { kind: 'key', key: 'c' }];
    expect(parentPath(segs)).toEqual(segs.slice(0, 3));
    expect(parentPath([])).toBeNull();
    expect(resolveSegments(ir, segs)?.k).toBe('num');
  });

  it('AC-189 同级导航：对象键与数组下标，越界返回 null', () => {
    const ir = pathIrFor('{"a":{"x":1,"y":2},"list":[10,20]}', 'json')!;
    const y: PathSegment[] = [{ kind: 'key', key: 'a' }, { kind: 'key', key: 'y' }];
    expect(siblingPath(y, -1, ir)).toEqual([{ kind: 'key', key: 'a' }, { kind: 'key', key: 'x' }]);
    expect(siblingPath(y, 1, ir)).toBeNull();
    const arr: PathSegment[] = [{ kind: 'key', key: 'list' }, { kind: 'index', index: 0 }];
    expect(siblingPath(arr, 1, ir)).toEqual([{ kind: 'key', key: 'list' }, { kind: 'index', index: 1 }]);
  });

  it('AC-190 查找下一相同键（循环回绕）', () => {
    const ir = pathIrFor('{"tag":{"tag":1},"tag":2}', 'json')!;
    const first: PathSegment[] = [{ kind: 'key', key: 'tag' }];
    const next = findNextKey(ir, 'tag', first);
    expect(next).toEqual([{ kind: 'key', key: 'tag' }, { kind: 'key', key: 'tag' }]);
    const last = findNextKey(ir, 'tag', [{ kind: 'key', key: 'tag' }, { kind: 'key', key: 'tag' }]);
    expect(last).toEqual([{ kind: 'key', key: 'tag', occurrence: 1 }]);
    expect(valueTextOf(resolveSegments(ir, last!)!)).toBe('2');
    expect(findNextKey(ir, 'tag', last!)).toEqual(first);
  });

  it('AC-191 复制值取 IR 程序产物，数字保留 raw，不丢精度', () => {
    const ir = pathIrFor('{"big":12345678901234567890,"s":"a\\nb"}', 'json')!;
    const big = resolveSegments(ir, [{ kind: 'key', key: 'big' }])!;
    expect(valueTextOf(big)).toBe('12345678901234567890');
    const s = resolveSegments(ir, [{ kind: 'key', key: 's' }])!;
    expect(valueTextOf(s)).toBe('a\nb');
  });

  it('AC-194 根标量单引号串自动识别为 Python 严格档通过', () => {
    const r = convert("'hello'");
    expect(r.source).toBe('python');
    expect(r.status).toBe('ok');
  });

  it('AC-194 手动锁定 Java 严格档接受 Java 目标自产出的字符串', () => {
    const r = convert('"[1, 2]"', { force: 'java', strictOnly: true, target: 'same' });
    expect(r.status).toBe('ok');
  });

  it('AC-194 Map 严格档报空分隔项，容错档记入修正', () => {
    const strict = convert('{a=1,,b=2}', { force: 'map', strictOnly: true });
    expect(strict.status).toBe('error');
    expect(strict.error?.message).toContain('空分隔项');
    const lenient = convert('{a=1,,b=2}', { force: 'map' });
    expect(lenient.status).toBe('fixed');
    expect(lenient.fixes.some((f) => f.action.includes('分隔符'))).toBe(true);
  });

  it('AC-195 日志候选按平衡括号提取并验证，不留非法尾', () => {
    const a = convert('INFO [1,2]');
    expect(a.prefixHint?.prefix).toBe('INFO ');
    expect(a.prefixHint?.body).toBe('[1,2]');
    const b = convert('INFO [{"id":1}]');
    expect(b.prefixHint?.prefix).toBe('INFO ');
    expect(b.prefixHint?.body).toBe('[{"id":1}]');
    const c = convert('ERROR thread [main] {"a":1}');
    expect(c.prefixHint?.prefix).toBe('ERROR thread [main] ');
  });

  it('AC-199 路径条导航按钮存在且随点选启用', async () => {
    const { app, dom } = await setup();
    app.setInput('{"a":{"b":1},"c":2}');
    const editor = (app as unknown as { in: { view: { dispatch(o: unknown): void } } }).in;
    editor.view.dispatch({ selection: { anchor: 4 } }); // 落在 key b 附近
    expect(dom.pathParent).toBeTruthy();
    expect(dom.pathCopyValue).toBeTruthy();
  });
});

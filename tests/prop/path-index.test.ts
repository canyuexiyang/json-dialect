import { expect, it } from 'vitest';
import fc from 'fast-check';
import { convert, type JVal } from '../../src/core/index.js';
import { keyToString } from '../../src/core/ir.js';
import {
  locate, pathIrFor, pathNodeAt, resolveSegments, siblingPath, type PathSegment, type PathTarget,
} from '../../src/core/path.js';

/** 基于每个节点实际覆盖的字符构造朴素参照表，不使用待测的二分查找。 */
function verifyOffsetMap(source: string, ir: JVal): void {
  const targets = new Map<number, { target: PathTarget; segments: PathSegment[]; value: JVal }>();
  function visit(node: JVal, segments: PathSegment[]) {
    if (node.k === 'obj' || node.k === 'arr') {
      for (const p of [node.span.start, node.span.end - 1]) targets.set(p, { target: 'container', segments, value: node });
    }
    if (node.k === 'obj') {
      const names = new Map<string, number>();
      for (const { key, val } of node.entries) {
        const name = keyToString(key);
        const occurrence = names.get(name) ?? 0;
        names.set(name, occurrence + 1);
        const segment: PathSegment = occurrence ? { kind: 'key', key: name, occurrence } : { kind: 'key', key: name };
        const path = [...segments, segment];
        for (let p = key.span.start; p < key.span.end; p++) targets.set(p, { target: 'key', segments: path, value: val });
        visit(val, path);
      }
    } else if (node.k === 'arr') {
      node.items.forEach((item, index) => visit(item, [...segments, { kind: 'index', index }]));
    } else {
      for (let p = node.span.start; p < node.span.end; p++) targets.set(p, { target: 'value', segments, value: node });
    }
  }
  visit(ir, []);
  for (let p = 0; p < source.length; p++) {
    const expected = targets.get(p);
    const hit = locate(ir, source, p);
    if (!expected && !hit) continue;
    if (!hit || !expected || hit.target !== expected.target
      || JSON.stringify(hit.segments) !== JSON.stringify(expected.segments)
      || resolveSegments(ir, hit.segments) !== expected.value
      || pathNodeAt(ir, hit.segments)?.node !== expected.value) {
      throw new Error('偏移 ' + p + ' 定位错误 ' + JSON.stringify({ expected, hit }));
    }
  }
}

it('随机 JSON 所有字符的位置、命中类型和节点身份与朴素参照一致', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.integer({ min: 0, max: 3 }), (value, indent) => {
    const source = '  \r\n' + JSON.stringify(value, null, indent).replace(/\n/g, '\r\n') + '\t';
    verifyOffsetMap(source, pathIrFor(source, 'json')!);
  }), { numRuns: 120 });
});

it('宽对象索引保留特殊键、重复父键和重复项顺序', () => {
  const source = '{' + Array.from({ length: 87 }, (_, i) =>
    JSON.stringify(i % 3 === 2 ? '__proto__' : i % 3 === 0 ? '' : 'item') + ':{"[]":' + i + ',"[]":null}').join(', ') + '}';
  const ir = pathIrFor(source, 'json')!;
  verifyOffsetMap(source, ir);
  const last: PathSegment[] = [{ kind: 'key', key: '__proto__', occurrence: 28 }];
  expect(siblingPath(last, -1, ir)).toEqual([{ kind: 'key', key: 'item', occurrence: 28 }]);
  expect(siblingPath(last, 1, ir)).toBeNull();
  expect(resolveSegments(ir, [{ kind: 'key', key: '__proto__', occurrence: 29 }])).toBeNull();
});

it.each([
  ['python', "{(1, 'a'): (True, {False: 'b'}), 'list': [1, 2]}"],
  ['map', '{root={items=[☕,中文], message=hi there}, id=1, id=2}'],
] as const)('%s 的非字符串键和裸值也使用原文区间', (force, source) => {
  verifyOffsetMap(source, convert(source, { force }).ir!);
});

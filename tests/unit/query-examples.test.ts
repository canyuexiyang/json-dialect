import { expect, it } from 'vitest';
import fc from 'fast-check';
import { pathIrFor, pathNodeChildren, rootPathNode } from '../../src/core/path.js';
import { queryDocument } from '../../src/core/query.js';
import { queryExamples } from '../../src/core/queryExamples.js';

it('每个示例都能在自己的文档中命中，特殊键的点号或方括号原样保留', () => {
  fc.assert(fc.property(fc.fullUnicodeString(), fc.fullUnicodeString(), (parent, key) => {
    const text = JSON.stringify({ [parent]: [{ [key]: 1 }, { [key]: 2 }] });
    const root = pathIrFor(text, 'json')!;
    const selection = rootPathNode(root);
    for (const node of [selection, pathNodeChildren(selection)[0]]) {
      const examples = queryExamples(node);
      expect(examples.length).toBeGreaterThan(0);
      for (const { label, expression } of examples) {
        const matches = queryDocument(root, expression);
        expect(matches.length).toBeGreaterThan(0);
        if (label === '数组各项') expect(matches).toHaveLength(2);
      }
    }
  }), { numRuns: 120 });
});

it('选择含重复键的路径时不提供指向该键的模糊 Pointer 示例', () => {
  const root = pathIrFor('{"x":{"id":0},"x":{"id":42}}', 'json')!;
  const node = queryDocument(root, '$.x')[1];
  const examples = queryExamples(node);
  expect(examples.some(e => e.label === 'JSON Pointer')).toBe(false);
  expect(examples.some(e => e.expression === '$..id')).toBe(true);
});

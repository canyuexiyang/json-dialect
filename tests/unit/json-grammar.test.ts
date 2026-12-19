import { expect, it } from 'vitest';
import { convert } from '../../src/core/index.js';

// 逐个插入、替换、删除字符，直接用原生语法验证严格 JSON 接受边界。
// 原生解析会取最后一个同名键并舍入数字，这两条额外保证由独立的原文测试覆盖。
const seeds = [
  '[]', '{}', '""', '-0.23e+17', '10000000000000000000000000', 'true', 'false', 'null', '0', '[0,1,2]',
  '{"a":1, "b":true,"c":[false,null]}', '["a","b"]', '{"x":"\\n\\b\\u0020\\/\\\\\\""}', '{"a":""}',
  '{"A":1,"A":2}', '["a\\te\\r\\n",null,2]', '{"你好":"\\ud800\\u005f"}',
];
const chars = '0123409_Ee+-.nNaAtTrRuUoOvVzZ[]{}()\'"=:/#;!$*\\,，；🙂<> \t\u0000\f\v\r\n\u00a0\u2060\u2028\u2029\u200b\ufeff';

it('严格 JSON 与原生解析的单处变体对照，保留文件开头 BOM 兼容约定', () => {
  const cases = new Set<string>();
  for (const seed of seeds) {
    for (let i = 0; i <= seed.length; i++) {
      const left = seed.slice(0, i);
      for (const char of chars) {
        cases.add(left + char + seed.slice(i));
        cases.add(left + char + seed.slice(i + 1));
      }
      cases.add(left + seed.slice(i + 1));
    }
  }
  let accepted = 0;
  let rejected = 0;
  for (const input of cases) {
    if (!input.trim()) continue;
    let expected: unknown;
    try { expected = JSON.parse(input.replace(/^\ufeff/, '')); } catch { /* 非法输入 */ }
    const r = convert(input, { force: 'json', target: 'json', strictOnly: true, compact: true, collectValues: false });
    if (expected === undefined) {
      rejected++;
      if (r.status !== 'error' || r.output) throw new Error('误接受 ' + JSON.stringify(input));
    } else {
      accepted++;
      if (!r.output || JSON.stringify(JSON.parse(r.output)) !== JSON.stringify(expected)) {
        throw new Error('未按原义读回 ' + JSON.stringify(input) + '，结果 ' + r.output);
      }
    }
  }
  expect({ accepted, rejected }).toEqual({ accepted: 4802, rejected: 20418 });
}, 20_000);

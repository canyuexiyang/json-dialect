import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { convert, type JVal } from '../../src/core/index.js';
import { Deadline, TimeoutError } from '../../src/core/errors.js';
import { pathIrFor } from '../../src/core/path.js';
import { toJson } from '../../src/core/serialize/toJson.js';
import { arr, obj, str, EMPTY_SPAN } from '../../src/core/ir.js';
import { queryDocument } from '../../src/core/query.js';
import {
  DEFAULT_GROUPS, MASK, REDACTION_GROUPS, redactDocument, type RedactionRules,
} from '../../src/core/redaction.js';

function redact(input: string | JVal, rules: Partial<RedactionRules> = {}) {
  const ir = typeof input === 'string' ? convert(input, { target: 'json' }).ir! : input;
  const job = redactDocument(ir, { groups: DEFAULT_GROUPS, ...rules });
  for (;;) {
    const next = job.next();
    if (next.done) return next.value;
    expect(typeof next.value).toBe('number');
  }
}

function ok(input: string | JVal, rules: Partial<RedactionRules> = {}) {
  const result = redact(input, rules);
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe('脱敏预览 · 仅按显式规则替换值', () => {
  it('大小写与常用分隔符等价，完整键名匹配，不按子串、内容或普通 ID 猜测', () => {
    const result = ok('{"PASS_Word":"hide","X-Api-Key":"hide","access.Token":1,"session id":"x","Cookie":"hide",' +
      '"id":9007199254740993,"tokenCount":1.2300e-9,"isPasswordSet":true,"message":"password: visible","status":null}');
    expect(result.counts).toMatchObject({ secret: 5, field: 0, path: 0 });
    expect(result.count).toBe(5);
    expect(result.text).toContain('"id": 9007199254740993');
    expect(result.text).toContain('"tokenCount": 1.2300e-9');
    expect(result.text).toContain('"message": "password: visible"');
    expect(result.text).not.toContain('hide');
    expect(JSON.parse(result.text).isPasswordSet).toBe(true);
  });

  it('每种内置键都可以独立启停，无规则时不导出', () => {
    for (const group of REDACTION_GROUPS) {
      const input = Object.fromEntries(group.keys.map(k => [k, 'do-not-share']));
      const result = ok(JSON.stringify(input), { groups: [group.id] });
      expect(result.counts[group.id]).toBe(group.keys.length);
      expect(JSON.stringify(result)).not.toContain('do-not-share');
      expect(redact(JSON.stringify(input), { groups: DEFAULT_GROUPS.filter(key => key !== group.id) }).ok).toBe(false);
    }
    expect(redact('{"pwd":1}', { groups: [] })).toEqual({ ok: false, message: expect.stringContaining('请选择') });
  });

  it('保留重复键、空字段、数值拼写与 Unicode，输入 IR 不发生改变', () => {
    const source = '{"a":[],"p\\u0077d":"hide1","pwd":"hide2","email":{"name":"hide3"},"":-0,"a":"\\ud800"}';
    const ir = pathIrFor(source, 'json')!;
    const before = toJson(ir);
    const result = ok(ir);
    expect(result).toMatchObject({ count: 3, duplicates: 2, compact: false, counts: { secret: 2, contact: 1 } });
    expect(result.text).toBe('{\n  "a": [],\n  "pwd": "' + MASK + '",\n  "pwd": "' + MASK + '",\n' +
      '  "email": "' + MASK + '",\n  "": -0,\n  "a": "\\ud800"\n}');
    expect(toJson(ir)).toBe(before);
    expect(JSON.stringify(result)).not.toContain('hide');
  });

  it('自定义字段精确匹配，标点、空格、原型键都按普通字符处理', () => {
    const result = ok('{"A":1,"a":2," a ":3,"a,b":4,"[x]":5,"__proto__":6,"constructor":7,"值":8}', {
      groups: [], fields: 'A\r\n a \n\na,b\r[x]\n__proto__\nconstructor\n值',
    });
    expect(result.counts.field).toBe(7);
    const value = JSON.parse(result.text);
    expect(value.a).toBe(2);
    expect(value[' a ']).toBe(MASK);
    expect(value.__proto__).toBe(MASK);
  });

  it('JSONPath、Pointer、含控制字符的 URI 片段与尾空格字段可一起使用，路径重复不多计', () => {
    const result = ok('{"a/b":{"q~":["hide","keep"]},"":[],"end ":0,"\\n":"hide","rows":[{"id":1},{"id":2}]}', {
      groups: [], paths: '$.rows[*].id\n/a~1b/q~0/0\n/\n/end \n#/%0A\n/rows/1/id',
    });
    expect(result.counts.path).toBe(6);
    expect(JSON.parse(result.text)).toEqual({
      'a/b': { 'q~': [MASK, 'keep'] }, '': MASK, 'end ': MASK, '\n': MASK, rows: [{ id: MASK }, { id: MASK }],
    });
  });

  it('父级命中后子级不重复计数，子树内手工规则仍校验。路径优先于字段', () => {
    const source = '{"auth":{"pwd":"hidden","token":1,"field":"hidden"},"email":"hidden","visible":1}';
    const result = ok(source, { fields: 'field\nemail', paths: '$.auth.token\n/auth' });
    expect(result).toMatchObject({ count: 2, counts: { field: 1, path: 1, secret: 0, contact: 0 } });
    expect(JSON.parse(result.text)).toEqual({ auth: MASK, email: MASK, visible: 1 });
    expect(redact(source, { fields: 'field\nnot-present', paths: '#' })).toMatchObject({
      ok: false, invalid: 'fields', message: expect.stringContaining('第 2 行'),
    });
    expect(JSON.parse(ok(source, { paths: '#', fields: 'field' }).text)).toBe(MASK);
  });

  it('未命中、歧义指针、错误规则及任一遗漏都不返回可外发文本，也不回显输入', () => {
    const source = '{"token":"SENSITIVE","x":1,"x":2}';
    for (const rule of [
      { groups: [] as const, paths: '$.nothing' }, { fields: 'TOKEN' }, { paths: '/x' },
      { paths: '/token\n\n$.absent' }, { paths: '$[?(@.price>1)]' }, { paths: '#/%ZZ' },
      { paths: '$\n'.repeat(33) }, { fields: 'f\n'.repeat(257) }, { fields: 'x'.repeat(70_000) },
      { paths: '$.token\n/__proto__' },
    ]) {
      const result = redact(source, rule);
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty('text');
      expect(JSON.stringify(result)).not.toContain('SENSITIVE');
    }
    expect(redact('{"foo":0}')).toMatchObject({ ok: false, message: expect.stringContaining('尚未匹配') });
    expect(redact(source, { paths: '/token\n\n$.absent' })).toMatchObject({
      ok: false, invalid: 'paths', message: expect.stringContaining('第 3 行'),
    });
  });

  it('Python 非字符串键仅在已整体遮盖子树中允许，元组说明只统计可见部分', () => {
    expect(redact("{'token': 'abc', 1: 'value'}")).toMatchObject({ ok: false, message: expect.stringContaining('非字符串键') });
    const result = ok("{'token': {1: 'hide', 'n': (2,)}, 'v': (True, None), 'ip': 'hide'}");
    expect(result.tuples).toBe(1);
    expect(JSON.parse(result.text)).toEqual({ token: MASK, v: [true, null], ip: MASK });
    expect(JSON.parse(ok('{email=user, clientId=0012, sessionId=do-not-share}').text)).toMatchObject({
      email: MASK, sessionId: MASK,
    });
  });

  it('默认保留未选部分的内容和顺序，不把 secret 当作无差别前缀', () => {
    const source = '{"secretValue":"shown","secret":true,"message":"x\\ny","test":"<script>","balance":1.000}';
    const result = ok(source, { fields: 'test' });
    expect(result.text).toContain('"secretValue": "shown"');
    expect(result.text).toContain('"balance": 1.000');
    expect(JSON.parse(result.text).message).toBe('x\ny');
    expect(JSON.stringify(result)).not.toContain('<script>');
  });

  it('深层缩进过大自动改为紧凑预览，完整输出仍超限或超时则不返回文本', () => {
    const source = '{"pwd":1,"v":' + '['.repeat(140) + '1,'.repeat(8100) + '2' + ']'.repeat(140) + '}';
    const compact = ok(source);
    expect(compact.compact).toBe(true);
    expect(compact.text).toBe(source.replace('"pwd":1', '"pwd":"' + MASK + '"'));
    const large = obj([
      { key: str('token', EMPTY_SPAN), val: str('secret', EMPTY_SPAN) },
      { key: str('huge', EMPTY_SPAN), val: str('z'.repeat(2 * 1024 * 1024), EMPTY_SPAN) },
    ], EMPTY_SPAN);
    expect(redact(large)).toEqual({ ok: false, message: expect.stringContaining('无法完整预览') });
    const clock = vi.spyOn(Deadline.prototype, 'check').mockImplementation(() => { throw new TimeoutError(); });
    try {
      expect(redact(large)).toEqual({ ok: false, message: expect.stringContaining('超时') });
    } finally {
      clock.mockRestore();
    }
  });

  it('随机嵌套值遮盖后可由 JSON 重读，相邻分支保持一致，报告中没有原始值', () => {
    fc.assert(fc.property(fc.jsonValue(), fc.jsonValue(), fc.string(), (privatePart, visible, salt) => {
      const secret = 'never-export-' + salt;
      fc.pre(!JSON.stringify(visible).includes('never-export-') && !JSON.stringify(visible).includes('"api-key"'));
      const text = JSON.stringify({
        note: { children: visible }, list: [{ 'api-key': privatePart, id: 1 }, { 'api-key': secret, id: 2 }],
        metadata: { nested: { a: privatePart }, stable: visible },
      });
      const expected = JSON.parse(text);
      expected.list[0]['api-key'] = expected.list[1]['api-key'] = expected.metadata.nested = MASK;
      const result = ok(text, { groups: [], fields: 'api-key', paths: '/metadata/nested' });
      expect(JSON.parse(result.text)).toStrictEqual(expected);
      expect(JSON.stringify(result)).not.toContain('never-export-');
      expect(result.count).toBe(3);
    }), { numRuns: 120 });
  });
});

describe('只对本次提取的记录生成脱敏副本', () => {
  function exported(input: JVal, format: 'json' | 'ndjson', paths: string, fields?: string) {
    const job = redactDocument(input, { groups: [], fields, paths }, format);
    for (;;) {
      const next = job.next();
      if (next.done) return next.value;
    }
  }

  it('递归查询既命中父级又命中子级时，按路径遮盖只影响指定记录里的那一次出现', () => {
    const original = '{"part":{"text":"外","part":{"text":"内","id":9007199254740993}}}';
    const ir = convert(original, { target: 'json' }).ir!;
    const matches = queryDocument(ir, '$..part');
    const rows = arr(matches.map(ref => ref.node), EMPTY_SPAN);
    const second = exported(rows, 'ndjson', '/1/text');
    expect(second).toMatchObject({
      ok: true, count: 1,
      text: '{"text":"外","part":{"text":"内","id":9007199254740993}}\n' +
        '{"text":"[已脱敏]","id":9007199254740993}\n',
    });
    const nested = exported(rows, 'json', '$[0].part.text');
    if (!nested.ok) throw new Error(nested.message);
    expect(nested.count).toBe(1);
    const parsed = JSON.parse(nested.text);
    expect([parsed[0].part.text, parsed[1].text]).toEqual([MASK, '内']);
    expect(toJson(ir, { minify: true })).toBe(original);
  });

  it('重复项、同名字段和换行安全输出，每条记录只占一行且顺序不变', () => {
    const ir = convert('[{"alias":"A","alias":"B","v":18.50,"note":"x\\ny"},-0,1e+9]', { target: 'json' }).ir!;
    const result = exported(ir, 'ndjson', '/1', 'alias');
    expect(result).toMatchObject({
      ok: true, count: 3, duplicates: 1,
      text: '{"alias":"[已脱敏]","alias":"[已脱敏]","v":18.50,"note":"x\\ny"}\n"[已脱敏]"\n1e+9\n',
    });
    expect(exported(ir, 'ndjson', '$[*]')).toMatchObject({ text: ('"' + MASK + '"\n').repeat(3), count: 3 });
  });

  it.each(['json', 'ndjson'] as const)('保留 %s 记录集合的数量，拒绝覆盖集合本身和不存在的路径', format => {
    const ir = convert('[{"n":1}]', { target: 'json' }).ir!;
    for (const path of ['$', '#', '/1/n']) {
      const result = exported(ir, format, path);
      expect(result).toMatchObject({ ok: false, invalid: 'paths' });
      expect(result).not.toHaveProperty('text');
    }
    expect(exported(str('abc', EMPTY_SPAN), format, '$')).toMatchObject({ ok: false });
  });

  it('整批 NDJSON 必须能完整预览，超限后不泄露任何部分结果', () => {
    const row = str('x'.repeat(1024 * 1024), EMPTY_SPAN);
    const result = exported(arr([row, row, row], EMPTY_SPAN), 'ndjson', '/0');
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('过大') });
    expect(result).not.toHaveProperty('text');
  });
});

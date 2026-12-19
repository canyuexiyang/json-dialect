import { describe, expect, it } from 'vitest';
import { convert, type SourceFormat } from '../../src/core/index.js';

describe('只在需要时生成完整的类型调整索引', () => {
  const examples: [SourceFormat, string][] = [
    ['json', '{"v":[1,-0,"x",true,null]}'],
    ['python', "{'v': (1, -0, 'x', True, None)}"],
    ['java', JSON.stringify('{"v":[1,-0,"x",true,null]}')],
    ['map', '{v=[1, -0, x, true, null]}'],
  ];
  it.each(examples)('%s 在不建索引时仍保留相同节点和输出', (force, text) => {
    const opts = { force, target: 'json' } as const;
    const indexed = convert(text, opts);
    expect(indexed.values).toHaveLength(5);
    expect(convert(text, { ...opts, collectValues: false })).toStrictEqual({ ...indexed, values: [] });
    expect(convert(text, { ...opts, mapOverridesOnly: true }).values).toHaveLength(force === 'map' ? 5 : 0);
    const overridden = convert(text, { ...opts, collectValues: false, overrides: new Map([['/v/0', 'string']]) });
    expect(JSON.parse(overridden.output).v[0]).toBe('1');
  });

  it('Map 的等长注释替换保留多行、引号内的井号和 Unicode 偏移', () => {
    const input = '# 开头\r{a=1, # 第一条📋\r\nb="x # 原值", c=红#茶, # 第三条\nd=003} # 结尾';
    const result = convert(input, { force: 'map', target: 'json' });
    expect(JSON.parse(result.output)).toEqual({ a: 1, b: 'x # 原值', c: '红#茶', d: 3 });
    expect(result.fixes.filter(f => f.action.includes('注释'))).toHaveLength(4);
    expect(result.values.at(-1)?.node.span).toEqual({ start: input.indexOf('003'), end: input.indexOf('003') + 3, line: 4, col: 2 });
    expect(result.values.at(-1)?.raw).toBe('003');
  });

  it.each(['json', 'map'] as const)('%s 长父键下的数组超出路径预算时不返回片段或跳过用户覆盖', force => {
    const key = 'x'.repeat(4096);
    const list = '[' + '0,'.repeat(4999) + '9007199254740993]';
    const text = force === 'json' ? '{"' + key + '":' + list + '}' : '{' + key + '=' + list + '}';
    const opts = { force, target: 'json', minify: true } as const;
    const r = convert(text, opts);
    expect(r.output).toBe('{"' + key + '":' + list + '}');
    expect(r.valueIndexOmitted).toBe(true);
    expect(r.values).toEqual([]);
    expect(convert(text, { ...opts, collectValues: false }).valueIndexOmitted).toBeUndefined();
    const failed = convert(text, { ...opts, overrides: new Map([['/' + key + '/0', 'string']]) });
    expect(failed).toMatchObject({ status: 'error', output: '', error: { kind: 'value_index_limit' } });
  });
});

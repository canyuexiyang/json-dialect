import { describe, expect, it, vi } from 'vitest';
import { convert } from '../../src/core/index.js';
import { escapeText } from '../../src/core/escapeText.js';
import { Deadline } from '../../src/core/errors.js';
import * as detection from '../../src/core/detect.js';
import * as lexer from '../../src/core/lexer.js';
import { suggestFormats } from '../../src/core/suggestFormat.js';

describe('安全剥离日志前缀', () => {
  it.each([
    ['{"a":1}', '\n'],
    ['{"a":1}', ','],
    ['[1,2]', '\n'],
    ['[1]', '\n'],
    ['"first"', '\n'],
    ['1', '\n'],
    ['1_000', '\n'],
    ['true', ' '],
    ['INFO {"a":1}', '\n'],
    ['INFO [1]', '\n'],
    ['[worker]', ' '],
  ])('保留 %s 开头的首条记录', (first, separator) => {
    const prefix = first + separator;
    const text = prefix + '{"b":2}';
    expect(convert(text)).toMatchObject({ status: 'error', output: '', prefixHint: undefined });
    expect(convert(text, { strippedPrefix: prefix })).toMatchObject({ status: 'error', output: '' });
  });

  it.each(['INFO {"a":1} tail', 'INFO [{"a":1}] trailing', 'INFO {"a":1}# comment'])(
    '锁定严格 JSON 时不建议剥离 %s',
    (text) => {
      expect(convert(text, { force: 'json', strictOnly: true }).prefixHint).toBeUndefined();
    },
  );

  it.each([
    ['INFO [123] ', '{"x":4}', 'json', { x: 4 }],
    ['INFO [123] ', '[{"x":4}]', 'json', [{ x: 4 }]],
    ['INFO ', '{"x":4}\n ', 'json', { x: 4 }],
    ['INFO ', JSON.stringify('{"x":4}'), 'java', { x: 4 }],
    ['INFO ', '"42"', 'java', 42],
  ] as const)('验证并转换原样后缀 %s%s', (prefix, body, force, expected) => {
    const text = prefix + body;
    const opts = { force, strictOnly: true, target: 'json' } as const;
    expect(convert(text, opts).prefixHint).toEqual({ prefix, body });
    const converted = convert(text, { ...opts, strippedPrefix: prefix });
    expect(JSON.parse(converted.output)).toEqual(expected);
    expect(converted.fixes.some((fix) => fix.action === '剥离日志前缀')).toBe(true);
  });

  it('日志处理使用整个转换的截止时间', () => {
    const checks = vi.spyOn(Deadline.prototype, 'check');
    try {
      expect(convert('INFO {"a":1}').prefixHint?.body).toBe('{"a":1}');
      expect(new Set(checks.mock.contexts).size).toBe(1);
    } finally {
      checks.mockRestore();
    }
    const now = vi.spyOn(Date, 'now').mockImplementationOnce(() => 0).mockImplementationOnce(() => 0).mockReturnValue(10);
    try {
      const result = convert('INFO ' + '{"a":1}\n'.repeat(8000), { timeoutMs: 5 });
      expect(result).toMatchObject({ status: 'timeout', output: '' });
      expect(result.prefixHint).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('确认剥离后，覆盖失败和修正记录继续指向原文', () => {
    const text = 'INFO prefix\n{\n  "amount": "no"\n}';
    const result = convert(text, {
      strippedPrefix: 'INFO prefix\n',
      overrides: new Map([['/amount', 'number']]),
    });
    expect(result).toMatchObject({ status: 'error', sourceOffset: 12, error: { line: 3, col: 12 } });
    expect(result.error?.message).toContain('第 3 行第 12 列');
    const fixed = convert('INFO {"a":1,}', { strippedPrefix: 'INFO ' });
    expect(fixed.fixes[0]).toMatchObject({ line: 1, col: 0 });
    expect(fixed.fixes.find((fix) => fix.before === ',')).toMatchObject({ line: 1, col: 11 });
  });
});

describe('Python 字面量保真', () => {
  it.each(['python', 'same'] as const)('同语言目标 %s 保留值与键类型', (target) => {
    const r = convert("{'a': (1,), 1: True, None: (), (1,): 'tuple'}", { force: 'python', target, compact: true });
    expect(r.status).toBe('ok');
    expect(r.output).toBe("{'a': (1,), 1: True, None: (), (1,): 'tuple'}");
    expect(r.fixes).toEqual([]);
  });

  it('跨语言转换保留不同元组键的区别，并显示实际发生的键转换', () => {
    const r = convert("{(1,): 2, ('1',): 3, (('x',), True): 4, False: 5, None: 6}", { force: 'python', target: 'json' });
    expect(JSON.parse(r.output)).toEqual({ '(1,)': 2, "('1',)": 3, "(('x',), True)": 4, False: 5, None: 6 });
    expect(r.fixes.filter((fix) => fix.action === '非字符串键转换为字符串')).toHaveLength(5);
    expect(r.fixes.some((fix) => fix.before === ',')).toBe(false);
  });

  it('新键碰撞单独提示且保留两个条目', () => {
    const r = convert("{'1': 'string', 1: 'number'}", { force: 'python', target: 'json', compact: true });
    expect(r.output).toBe('{"1": "string", "1": "number"}');
    expect(r.fixes.some((fix) => fix.action.includes('键冲突'))).toBe(true);
    expect(r.duplicates).toBeUndefined();
  });

  it('同语言求值能识别布尔和数值键冲突，精确区分任意长整数', () => {
    const r = convert('{True: 1, 1: 2, (False,): 3, (0.0,): 4, 9007199254740992: 5, 9007199254740993: 6}', { force: 'python', target: 'same' });
    expect(r.duplicates?.count).toBe(2);
  });

  it('拒绝不可哈希的 Python 键', () => {
    expect(convert('{([1],): 1}', { force: 'python' }).error?.message).toContain('不可哈希');
  });

  it('支持 Python 小数和数字分组，拒绝非法的下划线', () => {
    const opts = { force: 'python', strictOnly: true, target: 'json' } as const;
    expect(JSON.parse(convert('[-.5, +.5, 1_000, 1.5_0e+1_0]', opts).output)).toEqual([-0.5, 0.5, 1000, 15_000_000_000]);
    for (const input of ['1__0', '1_', '1_.0', '01_0', '1e_4']) {
      expect(convert(input, opts).status).toBe('error');
    }
    expect(convert('1_000', { force: 'json', strictOnly: true }).status).toBe('error');
  });

  it('拒绝不支持的 Unicode 名称转义', () => {
    expect(convert(String.raw`'\N{SNOWMAN}'`, { force: 'python', strictOnly: true }).status).toBe('error');
  });

  it('独立 Python 代理转义无法保真时明确拒绝，保留普通字符和 JSON 成对转义', () => {
    const input = "{'\\ud83d\\ude00': 1, '😀': 2}";
    expect(convert(input, { target: 'python' })).toMatchObject({ source: 'python', status: 'error', output: '' });
    expect(convert(input, { force: 'python', target: 'python', strictOnly: true }).error?.message).toContain('代理');
    const python = convert("['\\U0001F600', '😀', '\\\\ud83d\\\\ude00']", { force: 'python', target: 'json' });
    expect(JSON.parse(python.output)).toEqual(['😀', '😀', '\\ud83d\\ude00']);
    expect(JSON.parse(convert('"\\ud83d\\ude00"', { force: 'json', target: 'json' }).output)).toBe('😀');
  });
});

describe('Map 与 Java 严格解析', () => {
  it('格式化工作区策略仅对 Map 输入应用值覆盖', () => {
    const opts = { mapOverridesOnly: true, target: 'json', overrides: new Map([['/k', 'string' as const]]) } as const;
    expect(JSON.parse(convert('{"k":1}', opts).output)).toEqual({ k: 1 });
    expect(JSON.parse(convert('{k=1}', opts).output)).toEqual({ k: '1' });
  });

  it.each(['{}', '[]', '{a=[], b={}}'])('接受空容器 %s', (text) => {
    expect(convert(text, { force: 'map', strictOnly: true }).status).toBe('ok');
  });

  it('将顶层键值分隔与裸值中的撇号按 Map 处理', () => {
    const opts = { strictOnly: true, target: 'json' } as const;
    expect(convert('{active=true}', opts).source).toBe('map');
    expect(JSON.parse(convert("{name=O'Reilly, id=1, publisher='a, b', version=1}", opts).output)).toEqual({
      name: "O'Reilly", id: 1, publisher: 'a, b', version: 1,
    });
  });

  it.each(['1', '-3.25', 'true', 'false', 'null', '"文字"', '""', '{"x":3}', '[true, null]'])(
    '锁定 Java 后回读目标自产出的 %s',
    (json) => {
      const java = convert(json, { force: 'json', target: 'java' });
      const back = convert(java.output, { force: 'java', strictOnly: true, target: 'json' });
      expect(back.status).toBe('ok');
      expect(JSON.parse(back.output)).toEqual(JSON.parse(json));
    },
  );

  it.each([String.raw`"{"x":1}"`, String.raw`"{\"x\":1\q}"`, String.raw`"{\"x\":1}\"`])(
    '拒绝 Java 非法外壳 %s',
    (text) => {
      expect(convert(text, { force: 'java', strictOnly: true }).status).toBe('error');
    },
  );

  it('自动识别保留合法的 JSON 字符串语义', () => {
    for (const input of ['"1"', '"true"', '"null"', '"[1]"', '"\\"hello\\""']) {
      const r = convert(input, { target: 'json', strictOnly: true });
      expect(r.source).toBe('json');
      expect(r.output).toBe(input);
    }
  });

  it('内层不是完整严格 JSON 时，自动识别保留外层 JSON 字符串', () => {
    const inner = '{"a":1,}';
    const outer = JSON.stringify(inner);
    expect(convert(outer, { target: 'json' })).toMatchObject({ source: 'json', status: 'ok', output: outer });
    expect(convert(outer, { force: 'java', strictOnly: true }).status).toBe('error');
    expect(convert(outer, { force: 'java', target: 'json', minify: true })).toMatchObject({
      source: 'java', status: 'fixed', output: '{"a":1}',
    });
  });
});

describe('格式边界与转义', () => {
  it('格式建议复用转换失败时的判定分数', () => {
    const input = '{"a": True, "b":}';
    const failed = convert(input, { strictOnly: true });
    expect(failed).toMatchObject({ status: 'error', source: 'json', formatScores: { python: 3, json: 4 } });
    const lex = vi.spyOn(lexer, 'lex');
    const detect = vi.spyOn(detection, 'detect');
    try {
      expect(suggestFormats(input, failed.source, 2, failed.formatScores)[0]?.format).toBe('python');
      expect(lex).not.toHaveBeenCalled();
      expect(detect).not.toHaveBeenCalled();
    } finally {
      lex.mockRestore();
      detect.mockRestore();
    }
  });

  it('JSON 仅接受开头的 BOM，并在主格式中定位 EOF', () => {
    const opts = { force: 'json', strictOnly: true } as const;
    expect(convert('\uFEFF{"a":1}', opts).status).toBe('ok');
    expect(convert('{"a":\uFEFF1}', opts).error).toMatchObject({ line: 1, col: 5 });
    expect(convert('{"a":\n  ', opts).error).toMatchObject({ line: 2, col: 2 });
  });

  it.each(['1 2', '{} 2', '{} "a"', 'true false'])('将 %s 识别成并列值', (text) => {
    expect(convert(text).error?.kind).toBe('multiple_values');
  });

  it('非法 JSON 转义保留字面量并显示修正', () => {
    const result = convert(String.raw`"\q"`, { force: 'json', target: 'json' });
    expect(result.status).toBe('fixed');
    expect(JSON.parse(result.output)).toBe(String.raw`\q`);
    expect(result.fixes.some((fix) => fix.action.includes('转义'))).toBe(true);
  });

  it('JSON、Python 和 Java 输出不会裸写孤立 Unicode 代理项', () => {
    const input = String.raw`["\ud800", "\udc00", "😀"]`;
    const expected = ['\ud800', '\udc00', '😀'];
    for (const target of ['json', 'python', 'java'] as const) {
      const converted = convert(input, { force: 'json', target });
      expect(converted.output).toContain('\\ud800');
      expect(converted.output).toContain('😀');
      expect(JSON.parse(convert(converted.output, { force: target, target: 'json', strictOnly: true }).output)).toEqual(expected);
    }
  });

  it('Base64 往返保留原有 BOM', () => {
    const text = '\ufeff你好';
    expect(escapeText(escapeText(text, 'base64', 'encode').output, 'base64', 'decode').output).toBe(text);
  });

  it('末尾带反斜杠转义的引号不当作外层引号', () => {
    expect(escapeText(String.raw`'abc\'`, 'json', 'decode')).toMatchObject({ ok: true, output: "'abc'", note: undefined });
  });

  it('纯文本往返保留单引号，严格 JSON 拒绝八进制转义', () => {
    expect(escapeText("'abc'", 'json', 'decode', { stripQuotes: false }).output).toBe("'abc'");
    expect(escapeText('\\123', 'json', 'decode').output).toBe('S');
    expect(escapeText('\\123', 'json', 'decode', { strictJson: true }).ok).toBe(false);
    expect(escapeText('"\\n"', 'json', 'decode', { strictJson: true }).output).toBe('\n');
  });

  it('URL 解码区分格式错误和 UTF-8 错误', () => {
    expect(escapeText('%ZZ', 'url', 'decode').error).toContain('十六进制');
    expect(escapeText('%E4', 'url', 'decode').error).toContain('UTF-8');
  });
});

import { describe, expect, it } from 'vitest';
import { computeStats, convert, lex } from '../../src/core/index.js';
import { batchOutputParts, createBatchJob } from '../../src/core/batch.js';
import { sourceCoordinates } from '../../src/core/path.js';
import { escapeText } from '../../src/core/escapeText.js';

describe('源文档换行与编辑器坐标', () => {
  it('长文本前缀直接计数，尾部的换行、代理对及孤立代理项仍精确', () => {
    for (const n of [4095, 4096, 4097, 2097152]) {
      const prefix = 'x'.repeat(n);
      expect(computeStats(prefix)).toEqual({ lines: 1, chars: n });
      expect(computeStats(prefix + '中\udfff')).toEqual({ lines: 1, chars: n + 2 });
      expect(computeStats(prefix + '\r\n🍇\r\n\ud800')).toEqual({ lines: 3, chars: n + 6 });
      expect(computeStats(prefix + '🍇\ud800\r')).toEqual({ lines: 2, chars: n + 3 });
    }
  });

  it('行数按 LF、CRLF 和 CR 统计，字符数仍按原文码点计', () => {
    expect(computeStats('😀a\r\nb\rc\nd\r')).toEqual({ lines: 5, chars: 10 });
    expect(computeStats('\r\r\n')).toEqual({ lines: 3, chars: 3 });
    expect(computeStats('\r\n\r')).toEqual({ lines: 3, chars: 3 });
  });

  it.each(['\n', '\r', '\r\n'])('使用 %j 时词法、错误、注释、元数据定位采用同一行号', newline => {
    const json = { force: 'json', strictOnly: true } as const;
    const bad = ['{', '  "😀": 1,', '  "x": }'].join(newline);
    const token = lex(bad).tokens.at(-1)!;
    expect(token).toMatchObject({ line: 3, col: 7, raw: '}', start: bad.length - 1 });
    expect(convert(bad, json).error).toMatchObject({ line: 3, col: 7 });
    expect(convert(['{', '  "x":', '  '].join(newline), json).error).toMatchObject({ line: 3, col: 2 });
    expect(convert(['{', 'a=1,', 'b', '}'].join(newline), { force: 'map', strictOnly: true }).error)
      .toMatchObject({ kind: 'missing_colon', line: 3, col: 0 });
    const prefix = 'INFO event' + newline + '  ';
    const logged = convert(prefix + "{'id':1}", { strippedPrefix: prefix, force: 'json', target: 'json' });
    expect(logged.fixes).toContainEqual(expect.objectContaining({ line: 2, col: 3 }));
    const coords = sourceCoordinates(bad);
    expect(coords.toEditor(token.start)).toBe(bad.replace(/\r\n?/g, '\n').length - 1);
    expect(coords.toSource(coords.toEditor(token.start))).toBe(token.start);
  });

  it.each(['\n', '\r', '\r\n'])('Python 源码换行 %j 不吞掉注释后面的字段或续行', newline => {
    const python = { force: 'python', target: 'json', strictOnly: true } as const;
    const input = ["{'a':1, # first", "'b':2}"].join(newline);
    expect(convert(input, python).output).toContain('"b": 2');
    const map = convert(['{a=1, # first', 'b=2}'].join(newline), { force: 'map', target: 'json', strictOnly: true });
    expect(map.output).toContain('"b": 2');
    expect(convert("'ab\\" + newline + "cd'", python).output).toBe('"abcd"');
    const source = "'''ab" + newline + "cd\\r'''";
    expect(convert(source, python).output).toBe('"ab\\ncd\\r"');
    // 转义工作区只处理文本，不能对原始换行作 Python 源码规范化。
    expect(escapeText(source, 'base64', 'encode').output).toBe(Buffer.from(source).toString('base64'));
  });

  it('多行未闭合引号修正位置不应产生负列号', () => {
    const { marks } = lex('"""abc\ndef\n');
    expect(marks).toContainEqual(expect.objectContaining({ type: 'quote_fixed', line: 1, col: 0 }));
    expect(marks.every(mark => mark.col >= 0)).toBe(true);
  });

  it('严格 Python 单行字符串不能跨越未转义的 CR', () => {
    expect(convert("'a\rb'", { force: 'python', strictOnly: true }).error?.kind).toBe('unclosed_quote');
  });

  it('混合换行 NDJSON 逐行解析、定位和部分导出均保留原文边界', () => {
    const input = '1\r2\r\n\r{"broken":}\n"😀"\r';
    const job = createBatchJob({ input, mode: 'ndjson' });
    expect(job.step()).toBe(true);
    expect(job.result.rows.map(row => [row.line, input.slice(row.start, row.end)])).toEqual([
      [1, '1'], [2, '2'], [3, ''], [4, '{"broken":}'], [5, '"😀"'],
    ]);
    expect(job.result.rows[3]).toMatchObject({ status: 'error', error: { line: 4, col: 10 } });
    expect(batchOutputParts(job.result, 'ndjson', true)?.join('')).toBe('1\n2\n"😀"\n');
  });

  it('日志边界与批次限制不会漏算单独的 CR', () => {
    const job = createBatchJob({ input: 'INFO [\r1,\r2\r]\r{"x":true}', mode: 'logs' });
    job.step();
    expect(job.result.rows).toMatchObject([
      { line: 1, endLine: 4, status: 'candidate' }, { line: 5, status: 'success' },
    ]);
    const tooLong = createBatchJob({ input: '\r'.repeat(100_000) + 'true', mode: 'logs' });
    expect(tooLong.result.error).toContain('100,000');
    expect(tooLong.result.rows).toHaveLength(0);
  });
});

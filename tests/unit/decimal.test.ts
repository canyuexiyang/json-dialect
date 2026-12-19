import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { compareDecimals, decimalIdentity, decimalOrder } from '../../src/core/decimal.js';
import { compareStructure } from '../../src/core/structuralDiff.js';

describe('精确十进制标识', () => {
  it('数学相等的值共享标识，保留全部有效位，统一正负零', () => {
    for (const [expected, ...list] of [
      ['0', '0', '-0.00', '0.0E+123', '-0e-9999999999999999999'],
      ['1e0', '1', '10e-1', '100.0E-00002', '0.10e+1'],
      ['-123e-6', '-0.0001230', '-12300e-8', '-12.3000e-5'],
      ['9007199254740993e0', '9007199254740993', '9.0071992547409930E+15'],
      ['19e1000000000000000', '190e999999999999999', '1.9e1000000000000001'],
      ['19e-99999999999999', '190e-100000000000000', '1.9e-99999999999998'],
    ]) for (const value of list) expect(decimalIdentity(value)).toBe(expected);
    expect(decimalIdentity('9007199254740993')).not.toBe(decimalIdentity('9007199254740992'));
  });

  it('极长连续零、指数进位和负指数退位均可用于比较和数组配对', () => {
    const zeros = '0'.repeat(42000);
    const nines = '9'.repeat(42000);
    expect(decimalIdentity('1' + zeros + '2')).toBe('1' + zeros + '2e0');
    expect(decimalIdentity('10e' + nines)).toBe('1e1' + zeros);
    expect(decimalIdentity('10e-1' + zeros)).toBe('1e-' + nines);
    expect(compareStructure('[{"id":10e' + nines + '},{"id":1}]', '[{"id":1},{"id":1e1' + zeros + '}]', {
      arrayKey: 'id',
    })).toMatchObject({ ok: true, arrayFallbackCount: 0, changes: [] });
  });

  it('随机正负指数和小数位移与独立整数计算一致', () => {
    const digit = fc.integer({ min: 0, max: 9 });
    const digits = fc.array(digit, { minLength: 1, maxLength: 120 }).map(values => values.join(''));
    fc.assert(fc.property(fc.boolean(), fc.boolean(), digits, digits, digits, (negative, minus, whole, fraction, exponent) => {
      const sign = negative ? '-' : '';
      whole = String(BigInt(whole));
      const text = sign + whole + '.' + fraction + 'E' + (minus ? '-' : '+') + exponent;
      let position = BigInt(exponent) * (minus ? -1n : 1n) - BigInt(fraction.length);
      let significant = BigInt(whole + fraction);
      while (significant && significant % 10n === 0n) {
        position++;
        significant /= 10n;
      }
      const expected = significant ? sign + String(significant) + 'e' + String(position) : '0';
      expect(decimalIdentity(text)).toBe(expected);
    }), { numRuns: 1500 });
  });
});

describe('精确十进制大小比较', () => {
  const compare = (a: string, b: string) => compareDecimals(decimalOrder(a), decimalOrder(b));

  it('不损失小数、整数、接近零的值或超长指数，绝对值跨数量级时正确排序', () => {
    const zeros = '0'.repeat(12000);
    const nines = '9'.repeat(12000);
    const ordered = [
      '-1e1' + zeros, '-1e' + nines, '-9007199254740993', '-9007199254740992',
      '-1.200000000000000001', '-1.2', '-1.11', '-1.01', '-1', '-1e-100000', '-1e-1' + zeros,
      '-0.0', '1e-1' + zeros, '1e-' + nines, '1e-100000', '0.00000001',
      '0.99999', '1', '1.000000000000000001', '1.1', '1.2', '1.2000000000001',
      '9.99', '10', '9007199254740992', '9007199254740993', '1e' + nines, '1e1' + zeros,
    ];
    const parts = ordered.map(decimalOrder);
    parts.forEach((a, i) => parts.forEach((b, j) => expect(compareDecimals(a, b)).toBe(Math.sign(i - j))));
    expect(compare('-0e' + nines, '0')).toBe(0);
    expect(compare('-1.200e-1', '-0.12')).toBe(0);
    expect(compare('1000e' + nines, '1e1' + zeros.slice(0, -1) + '2')).toBe(0);
  });

  it('随机小数与独立 BigInt 比例换算结果一致，反向比较和等价标识一致', () => {
    const entry = fc.tuple(
      fc.bigInt({ min: -(10n ** 85n), max: 10n ** 85n }),
      fc.integer({ min: 0, max: 90 }), fc.integer({ min: -200, max: 200 }),
    ).map(([value, point, power]) => {
      const digits = (value < 0n ? -value : value).toString().padStart(point + 1, '0');
      const mantissa = point ? digits.slice(0, -point) + '.' + digits.slice(-point) : digits;
      const raw = (value < 0n ? '-' : '') + mantissa + 'e' + power;
      return { raw, units: value * 10n ** BigInt(power - point + 290) };
    });
    fc.assert(fc.property(entry, entry, (a, b) => {
      const order = a.units < b.units ? -1 : a.units > b.units ? 1 : 0;
      expect(compare(a.raw, b.raw)).toBe(order);
      expect(compare(b.raw, a.raw)).toBe(order ? -order : 0);
      expect(decimalIdentity(a.raw) === decimalIdentity(b.raw)).toBe(order === 0);
    }), { numRuns: 2000 });
  });
});

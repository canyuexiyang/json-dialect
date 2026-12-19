export const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export interface DecimalOrder {
  sign: -1 | 0 | 1;
  /** 去掉前后零的小数有效位。 */
  digits: string;
  /** decimalOrder 以第一位有效数字为基准，decimalIdentity 以最后一位为基准。 */
  power: string;
}

/**
 * 标准 JSON 数字的精确十进制标识。输入已经过严格词法检查。
 * 用于数值等价比较及对象数组配对，不改变展示、序列化或 Python 的浮点键规则。
 */
export function decimalIdentity(raw: string): string {
  const parts = normalized(raw, false);
  return !parts.sign ? '0' : (parts.sign < 0 ? '-' : '') + parts.digits + 'e' + parts.power;
}

/** 用首位的幂比较数量级，不对齐小数点或按指数分配补零空间。 */
export function decimalOrder(raw: string): DecimalOrder {
  return normalized(raw, true);
}

function normalized(raw: string, leading: boolean): DecimalOrder {
  const negative = raw[0] === '-';
  const start = negative ? 1 : 0;
  const e = raw.search(/[eE]/);
  const end = e < 0 ? raw.length : e;
  const point = raw.indexOf('.');
  const digits = point < 0 ? raw.slice(start, end) : raw.slice(start, point) + raw.slice(point + 1, end);
  let first = 0;
  while (digits[first] === '0') first++;
  if (first === digits.length) return { sign: 0, digits: '', power: '0' };

  // 正向查找尾零的表达式会在大段零后接一位非零数字时重复回扫。
  let last = digits.length;
  while (digits[last - 1] === '0') last--;
  const fraction = point < 0 ? 0 : end - point - 1;
  const exponent = e < 0 ? '0' : raw.slice(e + 1);
  const power = shiftExponent(exponent, digits.length - (leading ? first + 1 : last) - fraction);
  return { sign: negative ? -1 : 1, digits: digits.slice(first, last), power };
}

function comparePowers(a: string, b: string): number {
  if (a === b) return 0;
  const negative = a[0] === '-';
  if (negative !== (b[0] === '-')) return negative ? -1 : 1;
  const less = a.length === b.length ? a < b : a.length < b.length;
  return negative === less ? 1 : -1;
}

export function compareDecimals(a: DecimalOrder, b: DecimalOrder): number {
  if (a.sign !== b.sign) return a.sign < b.sign ? -1 : 1;
  if (!a.sign) return 0;
  const cmp = comparePowers(a.power, b.power);
  if (cmp) return a.sign * cmp;
  // 有效位末尾没有零，若一方是另一方的前缀，则更长的一方绝对值更大。
  if (a.digits === b.digits) return 0;
  return a.digits < b.digits ? -a.sign : a.sign;
}

/** 带符号十进制整数加上小数点的位移。即使指数有几万位，也只操作已有数字。 */
function shiftExponent(raw: string, shift: number): string {
  const negative = raw[0] === '-';
  let start = negative || raw[0] === '+' ? 1 : 0;
  while (raw[start] === '0') start++;
  const magnitude = raw.slice(start);
  // 至多 14 位加上字符串长度范围内的偏移必在安全整数区间内。
  if (magnitude.length <= 14) return String((negative ? -1 : 1) * Number(magnitude) + shift);
  const sign = negative ? '-' : '';
  if (!shift) return sign + magnitude;

  // 指数大于 14 位时位移不可能使其变号。负指数先将位移取反，再对绝对值逐位进退位。
  let carry = negative ? -shift : shift;
  const digits = magnitude.split('');
  for (let i = digits.length - 1; carry && i >= 0; i--) {
    const sum = digits[i].charCodeAt(0) - 48 + carry;
    carry = Math.floor(sum / 10);
    digits[i] = String(sum - carry * 10);
  }
  if (carry) return sign + String(carry) + digits.join('');
  const result = digits.join('');
  return sign + (result[0] === '0' ? result.slice(1) : result);
}

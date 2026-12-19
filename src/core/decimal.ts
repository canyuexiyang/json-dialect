/**
 * 标准 JSON 数字的精确十进制标识。输入已经过严格词法检查。
 * 用于数值等价比较及对象数组配对，不改变展示、序列化或 Python 的浮点键规则。
 */
export function decimalIdentity(raw: string): string {
  const negative = raw[0] === '-';
  const start = negative ? 1 : 0;
  const e = raw.search(/[eE]/);
  const end = e < 0 ? raw.length : e;
  const point = raw.indexOf('.');
  const digits = point < 0 ? raw.slice(start, end) : raw.slice(start, point) + raw.slice(point + 1, end);
  let first = 0;
  while (digits[first] === '0') first++;
  if (first === digits.length) return '0';

  // 正向查找尾零的表达式会在大段零后接一位非零数字时重复回扫。
  let last = digits.length;
  while (digits[last - 1] === '0') last--;
  const fraction = point < 0 ? 0 : end - point - 1;
  const exponent = e < 0 ? '0' : raw.slice(e + 1);
  const scale = shiftExponent(exponent, digits.length - last - fraction);
  return (negative ? '-' : '') + digits.slice(first, last) + 'e' + scale;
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

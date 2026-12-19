import { Deadline, TimeoutError } from './errors.js';
import { str, type JVal } from './ir.js';
import { OutputBuilder, ProcessingLimitError } from './limits.js';
import { pathNodeChildren, rootPathNode, type PathNode } from './path.js';
import { queryDocument } from './query.js';
import { emptyShape, inspectJson, type RecordFormat } from './records.js';
import { toJson } from './serialize/toJson.js';

/**
 * 仅按键名和节点身份替换值。规则、原值及 IR 均不出现在结果元数据中。
 * 手工指定的规则逐条验证，零命中或任一规则失败时不提供可复制的文本。
 */
export const MASK = '[已脱敏]';
export const REDACTION_GROUPS = [
  {
    id: 'secret', title: '凭据', hint: '密码、令牌、Cookie',
    keys: [
      'password', 'passwd', 'pwd', 'passphrase', 'oldPassword', 'newPassword', 'confirmPassword', 'passwordHash',
      'token', 'accessToken', 'refreshToken', 'idToken', 'authToken', 'sessionToken', 'securityToken', 'bearerToken',
      'apiToken', 'apiKey', 'x-api-key', 'x-auth-token', 'csrfToken', 'x-csrf-token', 'xsrfToken', 'jwt',
      'authorization', 'proxyAuthorization', 'auth', 'secret', 'secretKey', 'privateKey', 'clientSecret',
      'appSecret', 'appKey', 'accessKey', 'accessKeyId', 'accessKeySecret', 'secretAccessKey', 'signingKey',
      'cookie', 'set-cookie', 'cookies', 'session', 'sessionId', 'jsessionid', 'credential', 'credentials',
      'otp', 'pin', 'verificationCode', 'smsCode', '密码', '口令', '令牌', '访问令牌', '密钥', '私钥', '验证码',
    ],
  },
  {
    id: 'contact', title: '联系方式', hint: '邮箱、电话、地址',
    keys: [
      'email', 'emailAddress', 'mail', 'phone', 'phoneNumber', 'mobile', 'mobilePhone', 'mobileNumber', 'tel',
      'telephone', 'contactNumber', 'address', 'streetAddress', 'billingAddress', 'shippingAddress',
      '邮箱', '电子邮箱', '邮件地址', '手机', '手机号', '手机号码', '电话', '电话号码', '联系电话', '地址', '收货地址',
    ],
  },
  {
    id: 'personal', title: '身份资料', hint: '姓名、证件、银行卡',
    keys: [
      'realName', 'fullName', 'firstName', 'lastName', 'idCard', 'idCardNo', 'idCardNumber', 'identityNumber',
      'idNumber', 'ssn', 'passport', 'passportNo', 'passportNumber', 'birthDate', 'dateOfBirth', 'dob',
      'bankCard', 'bankCardNo', 'bankAccount', 'cardNumber', 'creditCard', 'creditCardNumber', 'cvv', 'cvc',
      '姓名', '真实姓名', '身份证', '身份证号', '身份证号码', '证件号码', '护照号', '出生日期', '银行卡号',
    ],
  },
  {
    id: 'device', title: '设备信息', hint: 'IP、MAC、设备标识',
    keys: [
      'ip', 'ipAddress', 'remoteAddr', 'clientIp', 'x-forwarded-for', 'x-real-ip', 'mac', 'macAddress',
      'deviceId', 'imei', 'imsi', 'IP地址', '设备标识', '设备号',
    ],
  },
] as const;
export type RedactionGroup = typeof REDACTION_GROUPS[number]['id'];
export type RedactionReason = RedactionGroup | 'field' | 'path';
export const DEFAULT_GROUPS: readonly RedactionGroup[] = REDACTION_GROUPS.map(group => group.id);
export interface RedactionRules {
  groups: readonly RedactionGroup[];
  /** 每行一个精确字段，区分大小写，保留空格。空键名可用路径 / 或 $['']。 */
  fields?: string;
  /** 每行一条 JSONPath / JSON Pointer。 */
  paths?: string;
}
export type RedactionResult =
  | { ok: false; message: string; invalid?: 'fields' | 'paths' }
  | {
    ok: true;
    text: string;
    count: number;
    counts: Record<RedactionReason, number>;
    duplicates: number;
    tuples: number;
    compact: boolean;
  };

const MAX_PREVIEW_UNITS = 2 * 1024 * 1024;
const MAX_RULE_TEXT = 64 * 1024;
const MAX_PATHS = 32;
const MAX_FIELDS = 256;
const MAX_PATH_MATCHES = 500_000;

function normalized(name: string): string {
  return name.toLowerCase().replace(/[\s_.-]/gu, '');
}

const presetNames = new Map<string, RedactionGroup>();
for (const group of REDACTION_GROUPS) {
  for (const key of group.keys) presetNames.set(normalized(key), group.id);
}

function lines(text = '') {
  return text.split(/\r\n?|\n/).map((value, index) => ({ value, line: index + 1 })).filter(({ value }) => value !== '');
}

export function* redactDocument(
  ir: JVal,
  rules: RedactionRules,
  /** 提取模式下，根是本次选中的记录集合。每条保留独立下标，输出沿用提取格式。 */
  recordFormat?: RecordFormat,
): Generator<number, RedactionResult> {
  if (recordFormat && (ir.k !== 'arr' || !ir.items.length)) return { ok: false, message: '没有可脱敏的提取记录' };
  const deadline = new Deadline(Date.now() + 3000);
  const enabled = new Set(rules.groups);
  if ((rules.fields?.length ?? 0) + (rules.paths?.length ?? 0) > MAX_RULE_TEXT) {
    return { ok: false, message: '自定义规则过长，请缩短后再预览' };
  }
  const fields = lines(rules.fields);
  const paths = lines(rules.paths);
  if (fields.length > MAX_FIELDS) return { ok: false, invalid: 'fields', message: '最多支持 ' + MAX_FIELDS + ' 个自定义字段' };
  if (paths.length > MAX_PATHS) return { ok: false, invalid: 'paths', message: '最多支持 ' + MAX_PATHS + ' 条路径' };
  if (!enabled.size && !fields.length && !paths.length) return { ok: false, message: '请选择一组常用字段，或添加自定义规则' };
  const custom = new Set(fields.map(field => field.value));
  const missing = new Set(custom);
  // 递归查询可能同时提取父项和子项，同一个 JVal 可出现在不同记录里。
  // 按本次查询的真实路径区分这些位置。仅沿命中分支取 PathNode，普通键名规则不展开路径树。
  const targets = new Set<PathNode>();
  const branches = new Set<PathNode>();
  const counts: Record<RedactionReason, number> = { secret: 0, contact: 0, personal: 0, device: 0, path: 0, field: 0 };
  let count = 0;
  let scanned = 0;

  function ruleFor(key: string): RedactionReason | undefined {
    if (custom.has(key)) {
      missing.delete(key);
      return 'field';
    }
    const group = presetNames.get(normalized(key));
    return group && enabled.has(group) ? group : undefined;
  }

  /** 命中的父级只计一次。为核对尚未匹配的手工字段，必要时检查已遮盖的子树。 */
  function* visit(node: JVal, ref?: PathNode, field?: RedactionReason, covered = false): Generator<number, JVal> {
    deadline.check();
    if (++scanned % 1024 === 0) yield scanned;
    const reason = ref && targets.has(ref) ? 'path' : field;
    const mask = !covered && !!reason;
    if (mask) {
      counts[reason]++;
      count++;
    }
    const hidden = mask || covered;
    if (hidden && !missing.size) return mask ? str(MASK, node.span) : node;
    const children = ref && branches.has(ref) ? pathNodeChildren(ref) : undefined;
    if (node.k === 'obj') {
      let entries: typeof node.entries | undefined;
      for (let i = 0; i < node.entries.length; i++) {
        const { key, val } = node.entries[i];
        const group = key.k === 'str' ? ruleFor(key.value) : undefined;
        const result = yield* visit(val, children?.[i], group, hidden);
        if (hidden && !missing.size) break;
        if (result !== val) {
          entries ??= node.entries.slice();
          entries[i] = { key, val: result };
        }
      }
      if (entries) return { ...node, entries };
    } else if (node.k === 'arr') {
      let items: JVal[] | undefined;
      for (let i = 0; i < node.items.length; i++) {
        const value = node.items[i];
        const result = yield* visit(value, children?.[i], undefined, hidden);
        if (hidden && !missing.size) break;
        if (result !== value) {
          items ??= node.items.slice();
          items[i] = result;
        }
      }
      if (items) return { ...node, items };
    }
    return mask ? str(MASK, node.span) : node;
  }

  try {
    let totalMatches = 0;
    for (const { value, line } of paths) {
      try {
        const matches = queryDocument(ir, value);
        if (!matches.length) return { ok: false, invalid: 'paths', message: '路径第 ' + line + ' 行没有匹配项，请检查后再预览' };
        totalMatches += matches.length;
        if (totalMatches > MAX_PATH_MATCHES) return { ok: false, invalid: 'paths', message: '路径命中过多，请缩小范围或改用字段名' };
        for (const ref of matches) {
          if (recordFormat && !ref.parent) {
            return { ok: false, invalid: 'paths', message: '请保留记录集合。若需遮盖每条记录，请用 $[*]' };
          }
          targets.add(ref);
          for (let parent = ref.parent; parent && !branches.has(parent); parent = parent.parent) branches.add(parent);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { ok: false, invalid: 'paths', message: '路径第 ' + line + ' 行，' + error.message };
      }
      deadline.check(true);
      yield scanned;
    }
    const masked = yield* visit(ir, targets.size ? rootPathNode(ir) : undefined);
    if (missing.size) {
      const first = fields.find(field => missing.has(field.value))!;
      return { ok: false, invalid: 'fields', message: '字段第 ' + first.line + ' 行未匹配，请核对大小写和空格' };
    }
    if (!count) return { ok: false, message: '尚未匹配任何值。请添加字段名或路径，再检查预览。' };
    const shape = emptyShape();
    inspectJson(masked, shape, 0, deadline);
    if (shape.nonStringKeys) return {
      ok: false, message: '结果含非字符串键。请先转为 JSON 并检查键名冲突，或遮盖包含该键的对象。',
    };
    yield scanned;
    let text: string;
    let compact = false;
    if (recordFormat === 'ndjson' && masked.k === 'arr') {
      const output = new OutputBuilder(MAX_PREVIEW_UNITS);
      for (let index = 0; index < masked.items.length; index++) {
        output.push(toJson(masked.items[index], { minify: true, deadline, maxUnits: MAX_PREVIEW_UNITS }));
        output.push('\n');
        if ((index + 1) % 256 === 0) yield scanned;
      }
      text = output.finish();
    } else {
      try {
        text = toJson(masked, { deadline, maxUnits: MAX_PREVIEW_UNITS });
      } catch (error) {
        if (!(error instanceof ProcessingLimitError) || error.kind !== 'output_limit') throw error;
        text = toJson(masked, { minify: true, deadline, maxUnits: MAX_PREVIEW_UNITS });
        compact = true;
      }
    }
    deadline.check(true);
    return { ok: true, count, counts, text, compact, duplicates: shape.duplicateKeys, tuples: shape.tuples };
  } catch (error) {
    if (error instanceof TimeoutError) return { ok: false, message: '脱敏预览超时，请先从结构浏览提取需要的部分' };
    if (error instanceof ProcessingLimitError) return { ok: false, message: '结果过大，无法完整预览。请先从结构浏览提取需要的部分。' };
    throw error;
  }
}

import type { StructureGuide } from './explorer.js';
import type { BatchMode } from '../core/batch.js';
import type { EscapeDir, EscapeStyle } from '../core/escapeText.js';
import type { SourceFormat } from '../core/types.js';

export const quickExamples = {
  json: '{"tool":"JSON Dialect","tags":["json","python"],"ok":true}',
  python: "{'tool': 'JSON Dialect', 'tags': ('json', 'python'), 'ok': True}",
  java: JSON.stringify('{"name":"Alice","ok":true}'),
  map: '{id=00042, tags=[json, python], ok=true}',
};

export const STEP_EXAMPLE = 'IntcIm5hbWVcIjpcIuW8oOS4iVwiLFwiaWRcIjo5MDA3MTk5MjU0NzQwOTkzfSI%3D';

export type ExampleAction =
  | ({ kind: 'structure' } & StructureGuide)
  | { kind: 'batch'; mode: BatchMode }
  | { kind: 'compare'; right: string }
  | { kind: 'steps' | 'review' | 'typeBatch' | 'redact' };

export interface Example {
  id: string;
  title: string;
  group: string;
  input: string;
  hint: string;
  action?: ExampleAction;
  source?: SourceFormat;
  escape?: [EscapeStyle, EscapeDir];
}

const orders = '{"orders":[\n  {"id":101,"total":18.50,"status":"已付"},\n  {"id":102,"total":46.00,"status":"待付"}\n],"page":1}';
const rows = '[\n  {"id":101,"name":"小林","state":"已付","amount":18.50},\n' +
  '  {"id":102,"name":"小陈","state":"待付","amount":46.00},\n' +
  '  {"id":103,"name":"小林","state":"已付","amount":15.00}\n]';

export const DOCUMENT_EXAMPLES: readonly Example[] = [
  {
    id: 'orders', title: '分页接口与订单', group: 'JSONPath', input: orders,
    hint: '查询 $.orders[*].id，得到 101 和 102。点选结果可定位到原文。',
    action: { kind: 'structure', query: '$.orders[*].id' },
  },
  {
    id: 'table', title: '筛选订单与导出列', group: '表格', input: rows,
    hint: '搜索“已付”会保留两行。选择需要的列，再将筛选结果提取为 JSON 或 NDJSON。',
    action: { kind: 'structure', query: '$', tool: 'table' },
  },
  {
    id: 'payload', title: '字符串里的 JSON', group: '逐层查看',
    input: JSON.stringify({ requestId: 'req-17', payload: '{"uid":9007199254740993,"ok":true}' }),
    hint: '打开 payload 里的对象。选择 uid 并定位原文，检查 16 位整数有没有丢失精度。',
    action: { kind: 'structure', query: '$.payload', tool: 'inspect' },
  },
  {
    id: 'pointer', title: '键名里的斜杠与波浪号', group: 'JSON Pointer',
    input: '{"a/b":{"~prices":[18.50,46.00]}}',
    hint: '用 /a~1b/~0prices/1 定位第二个价格。~1 表示 /，~0 表示 ~。',
    action: { kind: 'structure', query: '/a~1b/~0prices/1' },
  },
  {
    id: 'extract', title: '提取数组生成 NDJSON', group: '导出', input: orders,
    hint: '用 $.orders[*] 提取两条完整订单。可检查数组预览或下载逐行 JSON，保留金额的小数位。',
    action: { kind: 'structure', query: '$.orders[*]', tool: 'extract' },
  },
  {
    id: 'redact', title: '分享前遮盖敏感字段', group: '脱敏',
    input: '{"requestId":"req-17","user":{"phone":"示例号码","token":"示例凭据","alias":"小林"}}',
    hint: '检查 phone 和 token 的替换结果。把 alias 加入自定义字段，核对预览中还剩哪些信息。',
    action: { kind: 'redact' },
  },
  {
    id: 'duplicates', title: '大整数与重复键', group: '检查',
    input: '{"id":900719925474099312345,"id":99}',
    hint: '两个 id 均保留。检查同名键的两处原文，注意其他工具可能只读取最后一个值。',
    action: { kind: 'review' },
  },
  {
    id: 'map', title: '保留 Map 编号前导零', group: '类型调整', source: 'map',
    input: '{orders=[{id=00042, paid=true}, {id=00073, paid=false}]}',
    hint: '按键名 id 筛选，目标选“字符串”。预览 2 处调整，应用后检查 00042 和 00073。',
    action: { kind: 'typeBatch' },
  },
  {
    id: 'python', title: 'Python 字典与元组', group: 'Python', source: 'python', input: quickExamples.python,
    hint: '格式化保留元组和 True，转换到 JSON 时得到数组和 true。',
  },
  {
    id: 'java', title: 'Java 转义字符串', group: 'Java', source: 'java', input: quickExamples.java,
    hint: '格式化保留外层引号。转换到 JSON 后可看到对象中的 name 和 ok。',
  },
  {
    id: 'comma', title: '多余的尾逗号', group: '语法', source: 'json', input: '{"name":"Alice",}',
    hint: '严格档会指出语法问题，改用容错档后可查看逗号修正记录。',
  },
  {
    id: 'log', title: '单条应用日志', group: '日志', input: 'INFO [main] {"requestId":"req-17","elapsed":24}',
    hint: '先确认剥离日志前缀，再检查主体。原始日志仍保留在输入区。',
  },
];

export const ESCAPE_EXAMPLES: readonly Example[] = [
  {
    id: 'steps', title: '从 URL 还原 JSON', group: '多步转义', input: STEP_EXAMPLE,
    hint: '按“执行步骤”依次完成 URL、Base64 和字符串解码，再逐步切换预览。', action: { kind: 'steps' },
  },
  {
    id: 'quotes', title: '引号与换行', group: '转义', input: '他说："Hello!"\n下一行', escape: ['json', 'encode'],
    hint: '双引号和换行会变成可嵌入 JSON 字符串的转义序列。',
  },
  {
    id: 'layer', title: '多层转义', group: '字符串', input: JSON.stringify('{"data":"{\\"ok\\":true}"}'),
    escape: ['json', 'decode'], hint: '勾选“去除外层引号”后还原外层 JSON。可将结果送到格式化工作区，再打开 data 查看内层对象。',
  },
  {
    id: 'url', title: 'URL 中文参数', group: 'URL', input: '%E4%B8%AD%E6%96%87%20JSON', escape: ['url', 'decode'],
    hint: '按 UTF-8 还原为“中文 JSON”。',
  },
  {
    id: 'form', title: '加号与空格', group: '表单值', input: 'C%2B%2B+%26+JSON', escape: ['form', 'decode'],
    hint: '表单值解码得到“C++ & JSON”。切到 URL 百分号解码，比较 + 的处理。',
  },
  {
    id: 'base64', title: 'Base64 中文', group: 'Base64', input: '5L2g5aW9', escape: ['base64', 'decode'],
    hint: '还原为“你好”。',
  },
  {
    id: 'base64url', title: '无填充的 Base64url', group: 'Base64url', input: '8J-YgA', escape: ['base64url', 'decode'],
    hint: 'URL 安全字符集里的 - 对应常规 Base64 中的 +。这个值还原为 😀。',
  },
];

/** 这些操作自带独立输入，可以从有内容的工作区直接试用。 */
export const TOOL_EXAMPLES: readonly Example[] = [
  {
    id: 'ndjson', title: '修订失败的第 2 行', group: 'NDJSON', input: '{"id":1}\n{"id":}\n{"id":3}',
    hint: '点击“开始处理”。在失败记录中把第 2 行修成 {"id":2}，应用后核对三条记录。',
    action: { kind: 'batch', mode: 'ndjson' },
  },
  {
    id: 'logs', title: '多行日志与前缀确认', group: '批量处理',
    input: 'INFO [main] {"id":1}\nWARN [job] {\n  "id":2,\n  "ok":false\n}',
    hint: '日志模式识别两条记录。检查待确认前缀后再选择要剥离的记录。', action: { kind: 'batch', mode: 'logs' },
  },
  {
    id: 'compare', title: '按 id 对比两组订单', group: '结构对比',
    input: '[{"id":101,"state":"待付"},{"id":102,"state":"已付"}]',
    hint: '结构对比选项中把数组配对字段设为 id，再开始对比。订单位置变化后只剩 101 的状态不同。',
    action: { kind: 'compare', right: '[{"id":102,"state":"已付"},{"id":101,"state":"已付"}]' },
  },
];

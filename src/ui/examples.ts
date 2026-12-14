import type { EscapeDir, EscapeStyle } from '../core/escapeText.js';
import type { SourceFormat } from '../core/types.js';
import type { TabId } from './controller.js';

interface Example {
  title: string;
  input: string;
  hint: string;
  source?: SourceFormat;
  escape?: [EscapeStyle, EscapeDir];
  batch?: boolean;
}

export const quickExamples = {
  json: '{"tool":"JSON Dialect","tags":["json","python"],"ok":true}',
  python: "{'tool': 'JSON Dialect', 'tags': ('json', 'python'), 'ok': True}",
  map: '{id=00042, tags=[json, python], ok=true}',
};

const structure: Example[] = [
  { title: '分页接口与订单', input: '{"orders":[{"id":101,"total":18.50},{"id":102,"total":46.00}],"page":1}',
    hint: '查看两条订单。在结构查询中输入 $.orders[*].id，得到 101 和 102。' },
  { title: 'Python 字典与元组', input: quickExamples.python, source: 'python',
    hint: '在格式化页保留元组和 True，转换到 JSON 时输出数组和 true。' },
  { title: 'Java 转义字符串', input: JSON.stringify('{"name":"Alice","ok":true}'), source: 'java',
    hint: '锁定 Java 来源。格式化后保留外层引号，转换到 JSON 时得到对象。' },
  { title: 'Map 编号保真', input: quickExamples.map, source: 'map',
    hint: '展开类型调整，将 id 设为字符串以保留 00042 的前导零。' },
  { title: '大整数与重复键', input: '{"id":900719925474099312345,"id":99}',
    hint: '保留两个 id 和完整整数。点击第二个 id，复制值应得到 99。' },
  { title: '多余的尾逗号', input: '{"name":"Alice",}', source: 'json',
    hint: '严格档会指出语法问题，改用容错档后可查看逗号修正记录。' },
  { title: '单条应用日志', input: 'INFO [main] {"requestId":"req-17","elapsed":24}',
    hint: '确认剥离日志前缀后可处理对象，原始日志保留在输入区。' },
  { title: 'NDJSON 部分失败', input: '{"id":1}\n{"id":}\n{"id":3}', batch: true,
    hint: '打开批量处理，逐行检查 2 条成功记录和第 2 行错误。' },
];
const escape: Example[] = [
  { title: '引号与换行', input: '他说："Hello!"\n下一行', escape: ['json', 'encode'],
    hint: '双引号和换行会变成可嵌入字符串的转义序列。' },
  { title: '多层转义', input: String.raw`{\"data\":\"{\\\"ok\\\":true}\"}`, escape: ['json', 'decode'],
    hint: '每次去掉一层转义。可以使用结果转输入继续处理。' },
  { title: 'URL 中文参数', input: '%E4%B8%AD%E6%96%87%20JSON', escape: ['url', 'decode'],
    hint: '按 UTF-8 还原为“中文 JSON”。' },
  { title: 'Base64 中文', input: '5L2g5aW9', escape: ['base64', 'decode'],
    hint: '还原为“你好”。' },
];

export function openExamples(tab: TabId, apply: (example: Example) => void): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'examples';
  dialog.setAttribute('aria-label', '示例库');
  dialog.innerHTML = `<header><strong>示例库</strong><button class="btn btn--ghost btn--xs">关闭</button></header>
    <select aria-label="选择场景"></select><pre></pre><p></p>
    <button class="btn btn--primary"></button>`;
  const select = dialog.querySelector('select')!;
  const submit = dialog.querySelector<HTMLButtonElement>('.btn--primary')!;
  const choices = tab === 'escape' ? escape : structure;
  for (const item of choices) select.add(new Option(item.title));
  function preview(): void {
    const item = choices[select.selectedIndex];
    dialog.querySelector('pre')!.textContent = item.input;
    dialog.querySelector('p')!.textContent = item.hint;
    submit.textContent = item.batch ? '打开批量处理' : '载入示例';
  }
  preview();
  select.onchange = preview;
  dialog.querySelector('button')!.onclick = () => dialog.close();
  submit.onclick = () => {
    dialog.close();
    apply(choices[select.selectedIndex]);
  };
  dialog.onclose = () => dialog.remove();
  dialog.onkeydown = e => { if (e.key === 'Escape') e.stopPropagation(); };
  document.body.append(dialog);
  dialog.showModal();
  select.focus();
}

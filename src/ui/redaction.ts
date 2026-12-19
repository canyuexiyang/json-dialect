import type { JVal } from '../core/ir.js';
import type { RecordFormat } from '../core/records.js';
import {
  MASK, REDACTION_GROUPS, redactDocument, type RedactionGroup, type RedactionResult,
} from '../core/redaction.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton, setPreviewText } from './dialogs.js';
import { downloadFile, timestamp } from './download.js';
import { SliceTask } from './sliceTask.js';
import './redaction.css';

export interface RedactionSource {
  label: string;
  ir: JVal;
  notice?: string;
  recordFormat?: RecordFormat;
  current(): boolean;
}

function openKeyList(trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog redact-keys', '常用字段词表', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>常用字段词表</h2></header>' +
    '<div class="redact-keys__list" tabindex="0"><p>仅匹配完整字段名。以下常用字段忽略大小写、空白、点、连字符和下划线。例如 api_key 和 API-Key 都会匹配 apiKey。</p>' +
    '<p>自定义字段按原样精确匹配。未在词表内的字段、字段名本身和自由文本中的信息，需要自行检查。</p></div>';
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  el.querySelector('header')!.append(close);
  const list = el.querySelector('div')!;
  for (const group of REDACTION_GROUPS) {
    const title = document.createElement('h3');
    title.textContent = group.title;
    const words = document.createElement('p');
    words.textContent = group.keys.join('、');
    list.append(title, words);
  }
  dialog.show(close);
}

export function showRedaction(
  sources: readonly RedactionSource[],
  initialSource: number,
  trigger?: HTMLElement,
  initialPath = '',
): void {
  if (!sources[initialSource]) return;
  const dialog = createDialog('tool-dialog redact', '脱敏预览', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>脱敏预览</h2>' +
    '<select class="tool-field" aria-label="脱敏来源"></select></header>' +
    '<div class="redact__body">' +
      '<section class="redact__rules" aria-label="脱敏规则">' +
        '<div class="redact__line"><h3>常用字段</h3></div>' +
        '<div class="redact__groups"></div>' +
        '<label class="redact__custom"><span>自定义字段 <b></b></span>' +
          '<textarea class="tool-field" data-fields rows="2" autocomplete="off" spellcheck="false" placeholder="userName&#10;orderId"></textarea></label>' +
        '<p>每行一个，区分大小写，保留空格。</p>' +
        '<label class="redact__custom"><span>指定路径 <b></b></span>' +
          '<textarea class="tool-field" data-paths aria-describedby="redactPathHint" rows="2" autocomplete="off" spellcheck="false" placeholder="$.items[*].name&#10;/user/id"></textarea></label>' +
        '<p id="redactPathHint"></p>' +
      '</section>' +
      '<section class="redact__result" aria-label="脱敏后的 JSON">' +
        '<div class="redact__line"><h3>JSON 预览</h3><span class="redact__counts"></span></div>' +
        '<textarea class="tool-field redact__preview" aria-label="脱敏结果" readonly autocomplete="off" spellcheck="false" placeholder="匹配到字段或路径后显示完整结果"></textarea>' +
        '<p class="redact__notice" hidden></p>' +
      '</section>' +
    '</div>' +
    '<div class="redact__bottom"><p class="redact__status" role="status"></p>' +
      '<p class="redact__explain"></p></div>' +
    '<footer class="tool-dialog__foot"></footer>';
  const close = makeButton('关闭');
  const sourceSelect = el.querySelector('select')!;
  sources.forEach(({ label }, index) => sourceSelect.add(new Option(label, String(index))));
  sourceSelect.selectedIndex = initialSource;
  el.querySelector('header')!.append(close);
  const help = makeButton('查看词表', 'btn btn--ghost btn--xs redact__keys');
  el.querySelector('.redact__rules .redact__line')!.append(help);
  const groups = new Map<RedactionGroup, { field: HTMLInputElement; count: HTMLElement }>();
  const checks = el.querySelector<HTMLElement>('.redact__groups')!;
  for (const group of REDACTION_GROUPS) {
    const line = document.createElement('label');
    const field = document.createElement('input');
    field.type = 'checkbox';
    field.value = group.id;
    field.checked = true;
    const title = document.createElement('strong');
    title.textContent = group.title;
    const hint = document.createElement('span');
    hint.textContent = group.hint;
    const count = document.createElement('b');
    line.append(field, title, hint, count);
    checks.append(line);
    groups.set(group.id, { field, count });
  }
  const fields = el.querySelector<HTMLTextAreaElement>('[data-fields]')!;
  const paths = el.querySelector<HTMLTextAreaElement>('[data-paths]')!;
  const fieldCount = fields.closest('label')!.querySelector('b')!;
  const pathCount = paths.closest('label')!.querySelector('b')!;
  paths.value = initialPath;
  const preview = el.querySelector<HTMLTextAreaElement>('.redact__preview')!;
  const counts = el.querySelector<HTMLElement>('.redact__counts')!;
  const notice = el.querySelector<HTMLElement>('.redact__notice')!;
  const status = el.querySelector<HTMLElement>('.redact__status')!;
  el.querySelector('.redact__explain')!.textContent =
    '匹配值统一替换为 "' + MASK + '"。字段名和自由文本可能仍含敏感信息，请核对后再分享。';
  const reset = makeButton('重置规则', 'btn btn--ghost redact__reset');
  const show = makeButton('查看预览', 'btn btn--primary redact__show');
  const back = makeButton('编辑规则', 'btn btn--ghost redact__back');
  const download = makeButton('下载 .json', 'btn redact__download');
  const copy = makeButton('复制结果', 'btn btn--primary redact__copy');
  el.querySelector('footer')!.append(reset, show, back, download, copy);

  let source = sources[initialSource];
  let result: Extract<RedactionResult, { ok: true }> | undefined;
  let timer: number | undefined;
  const task = new SliceTask();

  function showScope(): void {
    const lines = source.recordFormat === 'ndjson';
    const format = lines ? 'NDJSON' : 'JSON';
    el.querySelector('.redact__result h3')!.textContent = format + ' 预览';
    el.querySelector('.redact__result')!.setAttribute('aria-label', '脱敏后的 ' + format);
    el.querySelector('#redactPathHint')!.textContent = source.recordFormat
      ? '按本次提取的顺序从 0 编号。用 $[*].id 遮盖每项编号，用 /0/id 只遮盖第一项的编号。'
      : '每行一条 JSONPath 或 JSON Pointer。可使用 [*] 遮盖数组内的同名字段。';
    paths.placeholder = source.recordFormat ? '$[*].id\n/0/name' : '$.items[*].name\n/user/id';
    download.textContent = lines ? '下载 .ndjson' : '下载 .json';
  }

  function clear(): void {
    window.clearTimeout(timer);
    task.cancel();
    copy.disabled = download.disabled = show.disabled = true;
    result = undefined;
    preview.value = counts.textContent = fieldCount.textContent = pathCount.textContent = '';
    notice.textContent = '';
    notice.hidden = true;
    status.classList.remove('is-error');
    status.textContent = '';
    for (const { count } of groups.values()) count.textContent = '';
    for (const field of [fields, paths]) field.removeAttribute('aria-invalid');
    el.removeAttribute('aria-busy');
  }

  function ready(data: RedactionResult): void {
    el.removeAttribute('aria-busy');
    if (!data.ok) {
      el.classList.remove('is-preview');
      status.textContent = data.message;
      status.classList.toggle('is-error', !!data.invalid);
      if (data.invalid) (data.invalid === 'paths' ? paths : fields).setAttribute('aria-invalid', 'true');
      return;
    }
    result = data;
    const summary: string[] = [];
    for (const group of REDACTION_GROUPS) {
      const { field, count } = groups.get(group.id)!;
      const matched = data.counts[group.id];
      count.textContent = field.checked ? String(matched) : '';
      if (matched) summary.push(group.title + ' ' + matched);
    }
    if (data.counts.field) {
      fieldCount.textContent = String(data.counts.field);
      summary.push('自定义 ' + data.counts.field);
    }
    if (data.counts.path) {
      pathCount.textContent = String(data.counts.path);
      summary.push('路径 ' + data.counts.path);
    }
    counts.textContent = summary.join(' · ');
    const notes = source.notice ? [source.notice] : [];
    if (data.duplicates) notes.push('保留了 ' + data.duplicates + ' 个重复键，其他工具可能覆盖前值。');
    if (data.tuples) notes.push(data.tuples + ' 个元组已转为数组。');
    if (data.compact) notes.push('为完整展示，已使用最小化 JSON。');
    notice.textContent = notes.join(' ');
    notice.hidden = !notes.length;
    status.textContent = '已替换 ' + data.count + ' 处 · 原文未修改';
    setPreviewText(preview, data.text);
    copy.disabled = download.disabled = show.disabled = false;
  }

  function current(): boolean {
    if (el.open && source.current()) return true;
    clear();
    status.classList.add('is-error');
    status.textContent = '文档已变更，请重新打开脱敏预览';
    return false;
  }

  function update(wait: boolean, composing = false): void {
    clear();
    if (!current()) return;
    el.setAttribute('aria-busy', 'true');
    status.textContent = '正在核对规则…';
    if (composing) return;
    const run = () => {
      if (!current()) return;
      const enabled = [...groups].filter(([, group]) => group.field.checked).map(([id]) => id);
      const job = redactDocument(source.ir, { groups: enabled, fields: fields.value, paths: paths.value }, source.recordFormat);
      task.run(job, data => { if (current()) ready(data); }, count => {
        if (current() && count) status.textContent = '已检查 ' + count + ' 个节点…';
      });
    };
    if (wait) timer = window.setTimeout(run, 180);
    else run();
  }

  close.addEventListener('click', dialog.close);
  el.addEventListener('close', () => {
    clear();
    fields.value = paths.value = '';
  }, { once: true });
  sourceSelect.addEventListener('change', () => {
    source = sources[sourceSelect.selectedIndex];
    showScope();
    update(false);
  });
  help.addEventListener('click', () => openKeyList(help));
  checks.addEventListener('change', () => update(false));
  for (const area of [fields, paths]) {
    area.addEventListener('input', event => update(true, (event as InputEvent).isComposing));
    area.addEventListener('compositionend', () => update(true));
  }
  reset.addEventListener('click', () => {
    for (const { field } of groups.values()) field.checked = true;
    fields.value = '';
    paths.value = initialPath;
    update(false);
  });
  show.addEventListener('click', () => {
    if (!current() || !result) return;
    el.classList.add('is-preview');
    preview.focus();
  });
  back.addEventListener('click', () => {
    el.classList.remove('is-preview');
    help.focus();
  });
  copy.addEventListener('click', async () => {
    if (!current() || !result) return;
    const data = result;
    const copied = await copyText(data.text);
    if (!current() || result !== data) return;
    status.textContent = copied.ok ? '已复制脱敏结果 · 替换 ' + data.count + ' 处' : copied.message;
    if (!copied.ok && copied.method === 'manual') openStructureCopy(data.text, '手动复制脱敏结果', copy);
  });
  download.addEventListener('click', () => {
    if (!current() || !result) return;
    try {
      const format = source.recordFormat ?? 'json';
      downloadFile([result.text], 'json-dialect-redacted-' + timestamp() + '.' + format,
        format === 'ndjson' ? 'application/x-ndjson' : 'application/json', el);
      status.textContent = '已请求下载脱敏结果 · 替换 ' + result.count + ' 处';
    } catch {
      status.textContent = '下载失败，请使用「复制结果」';
    }
  });
  preview.addEventListener('copy', event => {
    if (!current() || !result) event.preventDefault();
  });
  showScope();
  dialog.show(initialPath ? paths : sourceSelect);
  update(false);
}

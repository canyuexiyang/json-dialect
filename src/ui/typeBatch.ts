import type { ConvertResult, ValueSlot } from '../core/index.js';
import type { ValueType } from '../core/ir.js';
import { overriddenValue } from '../core/overrides.js';
import { planTypes, type TypeFilter, type TypePlan, type FieldType } from '../core/typePlan.js';
import { createDialog, makeButton } from './dialogs.js';
import { previewText } from './nodeText.js';
import { SliceTask } from './sliceTask.js';
import './typeBatch.css';

const PAGE = 12;
const STALE = '文档或字段已变化，请关闭后重新选择';
const SCOPE_HELP: Record<TypeFilter['scope'], string> = {
  key: '匹配所有层级的同名字符串键，区分大小写。空键可用路径 / 选取。',
  path: '例如 $.orders[*].id、$..id 或 /orders/0/id。仅调整直接选中的值。',
  all: '包含整份文档的所有基础类型值，含数组元素。',
  overrides: '仅检查手动指定过类型的字段。选“恢复推断”可按范围取消覆盖。',
};

interface TypeBatchContext {
  result: ConvertResult;
  overrides: ReadonlyMap<string, FieldType>;
  displayPath(slot: ValueSlot): string;
  current(): boolean;
  apply(slots: ValueSlot[], target: ValueType): void;
}

function valuePreview(slot: ValueSlot, type: ValueType, lang: ConvertResult['outputLang']): string {
  const node = overriddenValue(slot, type, lang);
  if (!node) return '无法转换';
  if (node.k === 'str') return JSON.stringify(previewText(node.value, 70));
  if (node.k === 'num') return previewText(node.raw, 70);
  if (node.k === 'bool') return node.value ? 'true' : 'false';
  return 'null';
}

export function showTypeBatch(source: TypeBatchContext, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog type-batch', '批量调整类型', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>批量调整类型</h2></header>' +
    '<div class="type-batch__filters">' +
      '<label>选取范围<select class="tool-field type-batch__scope">' +
        '<option value="key">按键名</option><option value="path">按路径</option>' +
        '<option value="overrides">已覆盖的值</option><option value="all">全部值</option></select></label>' +
      '<label class="type-batch__filter"><span>键名</span>' +
        '<input class="tool-field" type="text" autocomplete="off" spellcheck="false"></label>' +
      '<label>原推断类型<select class="tool-field type-batch__inferred">' +
        '<option value="">全部类型</option></select></label>' +
      '<label>设为<select class="tool-field type-batch__target"></select></label>' +
    '</div>' +
    '<p class="type-batch__hint"></p>' +
    '<div class="type-batch__summary" role="status"></div>' +
    '<div class="type-batch__results" hidden>' +
      '<div class="type-batch__pager"></div>' +
      '<ol class="type-batch__list" tabindex="0" aria-label="类型调整预览"></ol>' +
    '</div>' +
    '<div class="type-batch__empty"></div>' +
    '<footer class="tool-dialog__foot"></footer>';
  const close = makeButton('关闭');
  el.querySelector('header')!.append(close);
  const scope = el.querySelector<HTMLSelectElement>('.type-batch__scope')!;
  const filter = el.querySelector<HTMLElement>('.type-batch__filter')!;
  const input = filter.querySelector('input')!;
  const inferred = el.querySelector<HTMLSelectElement>('.type-batch__inferred')!;
  const target = el.querySelector<HTMLSelectElement>('.type-batch__target')!;
  const hint = el.querySelector<HTMLElement>('.type-batch__hint')!;
  const summary = el.querySelector<HTMLElement>('.type-batch__summary')!;
  const results = el.querySelector<HTMLElement>('.type-batch__results')!;
  const list = el.querySelector('ol')!;
  const empty = el.querySelector<HTMLElement>('.type-batch__empty')!;
  const prev = makeButton('上一页', 'btn btn--ghost btn--xs');
  const next = makeButton('下一页', 'btn btn--ghost btn--xs');
  const info = document.createElement('span');
  el.querySelector('.type-batch__pager')!.append(prev, info, next);
  const apply = makeButton('应用调整', 'btn btn--primary type-batch__apply');
  const note = document.createElement('span');
  el.querySelector('footer')!.append(note, apply);
  for (const [key, label] of Object.entries({ string: '字符串', number: '数字', boolean: '布尔', null: 'null' })) {
    inferred.add(new Option(label, key));
    target.add(new Option(label, key));
  }
  target.add(new Option('恢复推断', 'infer'));

  const job = new SliceTask();
  let debounce: number | undefined;
  let plan: Extract<TypePlan, { ok: true }> | undefined;
  let selected: TypeFilter | undefined;
  let page = 0;
  function cancel(): void {
    job.cancel();
    window.clearTimeout(debounce);
  }

  function freeze(text = '', error = false): void {
    cancel();
    plan = undefined;
    selected = undefined;
    apply.disabled = true;
    apply.textContent = '应用调整';
    summary.textContent = text;
    summary.classList.toggle('is-error', error);
    results.hidden = true;
    empty.hidden = false;
    empty.textContent = '';
    list.replaceChildren();
    el.removeAttribute('aria-busy');
  }

  function showPage(): void {
    if (!plan || !selected) return;
    const invalid = plan.invalid.length > 0;
    const slots = invalid ? plan.invalid : plan.changes;
    empty.hidden = true;
    results.hidden = false;
    const pages = Math.ceil(slots.length / PAGE);
    page = Math.max(0, Math.min(page, pages - 1));
    prev.disabled = page === 0;
    next.disabled = page >= pages - 1;
    info.textContent = (invalid ? '不兼容' : '调整预览') + ' · ' + (page + 1) + ' / ' + pages;
    const start = page * PAGE;
    list.start = start + 1;
    list.replaceChildren();
    list.scrollTop = 0;
    for (const slot of slots.slice(start, start + PAGE)) {
      const row = document.createElement('li');
      const path = document.createElement('code');
      path.className = 'type-batch__path';
      path.textContent = previewText(source.displayPath(slot), 480);
      const before = document.createElement('code');
      before.textContent = valuePreview(slot, source.overrides.get(slot.path) ?? 'infer', source.result.outputLang);
      const after = document.createElement('code');
      after.className = invalid ? 'is-error' : 'type-batch__after';
      after.textContent = valuePreview(slot, selected.target, source.result.outputLang);
      const arrow = document.createElement('span');
      arrow.textContent = '→';
      row.append(path, before, arrow, after);
      list.append(row);
    }
  }

  function ready(result: TypePlan, criteria: TypeFilter): void {
    if (!el.open || !source.current()) { freeze(STALE, true); return; }
    if (!result.ok) { freeze(result.message, true); return; }
    el.removeAttribute('aria-busy');
    const { invalid, changes, unchanged, excluded, containers } = result;
    const details: string[] = [];
    if (invalid.length) details.push(invalid.length + ' 个值无法转换，未应用任何调整');
    else details.push('将调整 ' + changes.length + ' 个值');
    if (unchanged) details.push(unchanged + ' 个设置相同');
    if (excluded) details.push('已筛掉 ' + excluded + ' 个其他类型');
    if (containers) details.push('跳过 ' + containers + ' 个对象或数组');
    summary.textContent = details.join(' · ');
    summary.classList.toggle('is-error', !!invalid.length);
    if (!changes.length && !invalid.length) {
      empty.textContent = unchanged ? '选中项已使用此设置' : containers ? '请选择具体字段或数组元素' : '没有匹配的值';
      return;
    }
    plan = result;
    selected = criteria;
    page = 0;
    showPage();
    if (!invalid.length) {
      apply.disabled = false;
      apply.textContent = '应用 ' + changes.length + ' 项';
    }
  }

  function preview(defer = false): void {
    freeze();
    if (!source.current()) { freeze(STALE, true); return; }
    const criteria: TypeFilter = {
      scope: scope.value as TypeFilter['scope'], expression: input.value,
      inferred: (inferred.value || undefined) as FieldType | undefined, target: target.value as ValueType,
    };
    filter.hidden = criteria.scope === 'all' || criteria.scope === 'overrides';
    filter.querySelector('span')!.textContent = criteria.scope === 'key' ? '键名' : 'JSONPath / Pointer';
    input.placeholder = criteria.scope === 'key' ? '例如 id' : '$..id';
    hint.textContent = SCOPE_HELP[criteria.scope];
    note.textContent = criteria.target === 'null' ? '所选值将变为 null。可撤销本次操作。'
      : '用 JSON 记法预览值。仅改输出，可撤销。';
    if (!filter.hidden && !input.value) {
      empty.textContent = criteria.scope === 'key' ? '输入键名预览变化' : '输入路径预览变化';
      return;
    }
    el.setAttribute('aria-busy', 'true');
    summary.textContent = '正在检查…';
    const check = () => job.run(planTypes(source.result, source.overrides, criteria),
      result => ready(result, criteria), () => { summary.textContent = '正在逐项检查…'; });
    if (defer) debounce = window.setTimeout(check, 180);
    else check();
  }

  scope.addEventListener('change', () => {
    input.value = '';
    preview();
    if (!filter.hidden) input.focus();
  });
  for (const control of [inferred, target]) control.addEventListener('change', () => preview());
  input.addEventListener('input', () => preview(true));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); preview(); }
  });
  prev.addEventListener('click', () => { page--; showPage(); });
  next.addEventListener('click', () => { page++; showPage(); });
  close.addEventListener('click', () => dialog.dismiss());
  el.addEventListener('close', cancel, { once: true });
  dialog.dismiss = () => { cancel(); dialog.close(); };
  apply.addEventListener('click', () => {
    if (!plan?.changes.length || plan.invalid.length || !selected || !el.open) return;
    if (!source.current()) { freeze(STALE, true); return; }
    const slots = plan.changes;
    const type = selected.target;
    dialog.dismiss();
    source.apply(slots, type);
  });
  dialog.show(input);
  preview();
}

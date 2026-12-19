import type { ConvertResult } from '../core/index.js';
import { describeSpecial } from '../core/unicode.js';
import { clipSnippet } from '../core/fixLog.js';
import {
  fixDescription, reviewEntries, reviewMatches, type ReviewEntry, type ReviewPosition,
} from '../core/review.js';
import { createDialog, makeButton } from './dialogs.js';
import './review.css';

const PREVIEW_SIZE = 40;
const PAGE_SIZE = 30;
const FIX_ICON = '<svg class="ico fixbar__icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3"/><path d="M8 11.4h.01"/></svg>';

export function bindFixbar(host: HTMLElement, review: () => void): void {
  host.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    if (target.closest('.fixbar__review')) { review(); return; }
    if (target.closest('.fixbar__detail')) return;
    const expanded = host.classList.toggle('fixbar--open');
    host.querySelector('.fixbar__summary')?.setAttribute('aria-expanded', String(expanded));
  });
}

/** 保留轻量内联展开。大量修正按需分组分页，避免每次击键为隐藏区域拼接全部记录。 */
export function renderFixbar(host: HTMLElement, result: ConvertResult | null): void {
  host.classList.remove('fixbar--open');
  const parts: string[] = [];
  const fixes = result?.fixes ?? [];
  const collisionCount = result?.keyConflict ? fixes.filter(fix => fix.type === 'key_collision').length : 0;
  if (collisionCount) parts.push('转换后键名冲突 ' + collisionCount + ' 处');
  const duplicates = result?.duplicates;
  if (duplicates) {
    const context = duplicates.source === 'python' ? 'Python 源字面量' : '目标语言';
    parts.push('存在重复键 ' + duplicates.count + ' 个，' + context + '求值时后者将覆盖前者');
  }
  const repaired = fixes.length - collisionCount;
  if (repaired) parts.push('已自动修正 ' + repaired + ' 处');
  if (result?.valueIndexOmitted) parts.push('字段路径总长超限，本次不提供类型调整');
  host.hidden = !parts.length;
  if (host.hidden) { host.replaceChildren(); return; }
  host.classList.toggle('fixbar--warn', fixes.length > 5 || !!result?.keyConflict);
  const summary = makeButton('', 'fixbar__summary');
  summary.setAttribute('aria-expanded', 'false');
  summary.setAttribute('aria-controls', 'fixbar-detail');
  const label = document.createElement('span');
  label.textContent = label.title = parts.join(' · ');
  const caret = document.createElement('span');
  caret.className = 'fixbar__caret';
  caret.textContent = '▾';
  caret.setAttribute('aria-hidden', 'true');
  summary.append(label, caret);
  const review = makeButton('逐项检查', 'btn btn--ghost btn--xs fixbar__review');
  review.hidden = !fixes.length && !duplicates;
  const detail = document.createElement('pre');
  detail.id = 'fixbar-detail';
  detail.className = 'fixbar__detail';
  const lines: string[] = [];
  if (result?.valueIndexOmitted) lines.push('转换结果已完整保留，拆分文档后可调整类型。');
  if (duplicates) {
    const names = duplicates.keys.slice(0, PREVIEW_SIZE).map(name => describeSpecial(clipSnippet(name.slice(0, 32))));
    lines.push('重复键：' + names.join('、') + '（已全部保留，不去重）');
  }
  lines.push(...fixes.slice(0, PREVIEW_SIZE).map(fixDescription));
  if (fixes.length > PREVIEW_SIZE || (duplicates?.keys.length ?? 0) > PREVIEW_SIZE) {
    lines.push('当前仅预览前 ' + PREVIEW_SIZE + ' 项，点击「逐项检查」查看全部。');
  }
  detail.textContent = lines.join('\n');
  host.innerHTML = FIX_ICON;
  host.append(summary, review, detail);
}

const LABELS = { duplicate: '重复键', collision: '转换冲突', fix: '其他修正' };
type Category = ReviewEntry['kind'] | 'all';

function describePosition(position: ReviewPosition): string {
  return (position.decoded ? '解码后 ' : '') + '第 ' + position.line + ' 行第 ' + position.col + ' 列';
}

function keyText(source: string, position: ReviewPosition, fallback: string): string {
  const { range } = position;
  if (!range) return JSON.stringify(clipSnippet(fallback.slice(0, 32)));
  return clipSnippet(source.slice(range.start, Math.min(range.end, range.start + 32)));
}

export function showReview(
  result: ConvertResult,
  source: string,
  current: () => boolean,
  locate: (position: ReviewPosition, before?: string) => void,
  trigger?: HTMLElement,
): void {
  const dialog = createDialog('tool-dialog review', '逐项检查', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>逐项检查</h2></header>' +
    '<div class="review__tools"><div role="group" aria-label="问题类别" class="review__categories"></div>' +
    '<input type="search" class="tool-field review__search" aria-label="筛选记录" placeholder="搜索键名、行号或修正内容"></div>' +
    '<div class="review__help"></div><ol class="review__list" aria-label="检查记录"></ol>' +
    '<footer class="tool-dialog__foot"><span class="review__status" role="status"></span></footer>';
  const head = el.querySelector('header')!;
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  head.appendChild(close);
  const search = el.querySelector<HTMLInputElement>('.review__search')!;
  const categories = el.querySelector<HTMLElement>('.review__categories')!;
  const help = el.querySelector<HTMLElement>('.review__help')!;
  const list = el.querySelector<HTMLOListElement>('.review__list')!;
  const status = el.querySelector<HTMLElement>('.review__status')!;
  const prev = makeButton('上一页');
  const next = makeButton('下一页');
  el.querySelector('footer')!.append(prev, next);
  const entries = reviewEntries(result, source);
  let page = 0;
  let category: Category = 'all';
  let filtered = entries;
  const controls = new Map<Category, HTMLButtonElement>();
  const counts = { all: entries.length, duplicate: 0, collision: 0, fix: 0 };
  for (const entry of entries) counts[entry.kind]++;
  for (const key of ['all', 'duplicate', 'collision', 'fix'] as const) {
    if (!counts[key] || (key !== 'all' && counts[key] === entries.length)) continue;
    const label = key === 'all' ? '全部' : LABELS[key];
    const button = makeButton(label + ' ' + counts[key], 'btn btn--ghost btn--sm');
    button.dataset.category = key;
    button.addEventListener('click', () => { category = key; filter(); });
    categories.appendChild(button);
    controls.set(key, button);
  }

  function positionControl(position: ReviewPosition, prefix: string, before?: string): HTMLElement {
    const text = prefix + describePosition(position);
    if (position.decoded) {
      const note = document.createElement('span');
      note.textContent = text;
      return note;
    }
    const button = makeButton(text, 'btn btn--ghost btn--xs review__locate');
    button.setAttribute('aria-label', '定位' + text);
    button.title = '在输入区定位原文';
    button.addEventListener('click', () => {
      if (!current()) {
        status.textContent = '输入或选项已更新，请重新打开检查';
        return;
      }
      dialog.close();
      locate(position, before);
    });
    return button;
  }

  function record(entry: ReviewEntry): HTMLElement {
    const item = document.createElement('li');
    item.className = 'review__item';
    item.dataset.kind = entry.kind;
    const label = document.createElement('strong');
    const change = document.createElement('code');
    const locations = document.createElement('div');
    locations.className = 'review__locations';
    if (entry.kind === 'fix') {
      label.textContent = entry.fix.action;
      change.textContent = '「' + entry.fix.before + '」 → 「' + entry.fix.after + '」';
      locations.append(positionControl(entry.current, '定位 ', entry.fix.before));
    } else {
      label.textContent = LABELS[entry.kind];
      const first = keyText(source, entry.first, entry.name);
      const current = keyText(source, entry.current, entry.name);
      if (entry.current.decoded) {
        change.textContent = first;
      } else {
        const value = ({ span }: typeof entry.firstValue) => {
          const offset = result.sourceOffset ?? 0;
          return clipSnippet(source.slice(offset + span.start, offset + Math.min(span.end, span.start + 32)));
        };
        change.textContent = first + ': ' + value(entry.firstValue) + ' → ' + current + ': ' + value(entry.currentValue);
      }
      if (entry.kind === 'collision') label.textContent += ' · 目标键 ' + JSON.stringify(clipSnippet(entry.name.slice(0, 32)));
      locations.append(positionControl(entry.first, '首次 '), positionControl(entry.current, '本次 '));
    }
    change.textContent = describeSpecial(change.textContent);
    label.textContent = describeSpecial(label.textContent);
    item.append(label, change, locations);
    return item;
  }

  function render(): void {
    const start = page * PAGE_SIZE;
    list.replaceChildren(...filtered.slice(start, start + PAGE_SIZE).map(record));
    list.scrollTop = 0;
    prev.disabled = page === 0;
    next.disabled = start + PAGE_SIZE >= filtered.length;
    prev.hidden = next.hidden = filtered.length <= PAGE_SIZE;
    status.textContent = filtered.length > PAGE_SIZE
      ? (start + 1) + '–' + Math.min(filtered.length, start + PAGE_SIZE) + ' / ' + filtered.length + ' 项'
      : filtered.length ? '共 ' + filtered.length + ' 项' : '无匹配记录';
    if (!filtered.length) {
      const clear = makeButton('清空筛选');
      clear.addEventListener('click', () => { search.value = ''; category = 'all'; filter(); search.focus(); });
      const item = document.createElement('li');
      item.className = 'review__empty';
      item.append('没有找到匹配的记录。', clear);
      list.appendChild(item);
    }
  }

  function filter(): void {
    for (const [key, control] of controls) control.setAttribute('aria-pressed', String(category === key));
    page = 0;
    const query = search.value.trim().toLowerCase();
    filtered = !query && category === 'all' ? entries : entries.filter(entry =>
      (category === 'all' || category === entry.kind) && reviewMatches(entry, query));
    render();
  }

  help.textContent = result.source === 'java'
    ? 'Java 字符串内部按解码后的内容计行列，无法直接定位外层原文。'
    : (counts.duplicate || counts.collision ? '所有键均已保留，求值时可能覆盖。' : '') + '点击行列定位原文，列从 0 开始。';
  prev.addEventListener('click', () => { if (page) { page--; render(); } });
  next.addEventListener('click', () => { if (!next.disabled) { page++; render(); } });
  search.addEventListener('input', filter);
  filter();
  dialog.show(search);
}

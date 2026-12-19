import { inlineDifference, type InlineDifference } from '../core/diff.js';
import type { ArrayFallback, StructuralChange, StructuralOptions, StructuralValue } from '../core/structuralDiff.js';
import { filterChanges, type DiffKind, type StructureData } from '../core/structuralReport.js';
import type { CompareInput } from './compareInput.js';
import { button, createNavigation, element, navigate } from './compareView.js';
import { showInlineDifference } from './diffHighlight.js';
import { previewText, TYPE_LABEL } from './nodeText.js';

const LABEL: Record<DiffKind, string> = {
  all: '全部差异', added: '新增', removed: '删除', modified: '修改', typeChanged: '类型变化',
  objectOrder: '字段顺序', numberFormat: '数字写法',
};

interface ReviewActions {
  copy(text: string, description: string, trigger: HTMLButtonElement): void;
  filter(matches?: StructuralChange[]): void;
}

function pathLabel(change: StructuralChange): string {
  const before = change.before?.path;
  const after = change.after?.path;
  if (before && after && before !== after) return previewText(before, 210) + ' → ' + previewText(after, 210);
  return previewText(after ?? before ?? '$', 420);
}

function label(change: StructuralChange) {
  return LABEL[change.reason ?? change.kind] + ' · ' + pathLabel(change);
}

function renderValue(
  isLeft: boolean, input: CompareInput, value: StructuralValue | null,
  order: boolean, diff: InlineDifference | undefined, actions: ReviewActions,
): HTMLElement {
  const side = isLeft ? '左侧' : '右侧';
  const pane = element('div', 'cmp__value');
  const head = element('div', 'cmp__value-head');
  const content = element('pre', 'cmp__value-text');
  const name = order ? '字段顺序' : '值';
  const clipped = !!value && value.text.length > 2000;
  const title = value ? side + ' · ' + (order ? name : TYPE_LABEL[value.kind]) + (clipped ? '（节选）' : '') : side;
  head.append(element('span', 'cmp__field-label', title));
  if (value) {
    const tools = element('div', 'cmp__value-actions');
    const jump = button('定位第 ' + value.line + ' 行', undefined, '在' + side + '定位第 ' + value.line + ' 行');
    jump.addEventListener('click', () => input.jump(value));
    const path = button('复制路径', undefined, '复制' + side + '差异路径');
    path.addEventListener('click', () => actions.copy(value.path, side + '差异路径', path));
    const copy = button(order ? '复制顺序' : '复制值', undefined, '复制' + side + name);
    copy.addEventListener('click', () => actions.copy(value.text, side + name, copy));
    tools.append(jump, path, copy);
    head.append(tools);
    showInlineDifference(content, value.text, diff, isLeft, 2000);
  } else content.textContent = '此侧无值';
  pane.append(head, content);
  return pane;
}

function problemText(issue: ArrayFallback): string {
  switch (issue.reason) {
    case 'notObject': return '元素不是对象';
    case 'missingKey': return '缺少配对字段';
    case 'multipleKeys': return '配对字段在对象中重复出现';
    case 'invalidValue': return '配对值须为字符串、数字或布尔值';
    case 'duplicateId': return '配对值与下标 ' + issue.conflictIndex + ' 重复';
  }
}

function appendNotes(
  result: HTMLElement, data: StructureData, options: StructuralOptions, left: CompareInput, right: CompareInput,
): void {
  if (options.arrayKey !== undefined) {
    const rule = '按字段 ' + previewText(JSON.stringify(options.arrayKey), 100) + ' 配对 ' + data.pairedArrays + ' 处数组';
    const problem = data.firstArrayProblem;
    if (problem) {
      const where = (problem.side === 'left' ? '左侧 ' : '右侧 ') + previewText(problem.path, 250) + '[' + problem.index + ']';
      const notice = element('p', 'cmp__warning', rule + '，' + data.arrayFallbackCount +
        ' 处已按位置比较。首处在' + where + '，' + problemText(problem) + '。');
      const locate = button('定位配对问题', 'btn btn--ghost btn--xs cmp__locate-problem');
      locate.addEventListener('click', () => (problem.side === 'left' ? left : right).jump(problem));
      notice.append(locate);
      result.append(notice);
    } else result.append(element('p', 'cmp__note', rule + '。'));
  }
  for (const [title, unused] of [['字段名', data.unusedFields], ['路径', data.unusedPaths]] as const) {
    if (!unused.length) continue;
    const sample = unused.slice(0, 3).map(text => previewText(text, 60)).join('、');
    result.append(element('p', 'cmp__warning', unused.length + ' 条忽略' + title + '未用到，包括 ' + sample + (unused.length > 3 ? '…' : '')));
  }
  if (data.truncated) {
    result.append(element('p', 'cmp__warning', '统计覆盖全部差异，明细、筛选和导出仅覆盖前 ' + data.changes.length + ' 条。'));
  }
}

/** 在完整报告上筛选与导航，只有用户主动选择范围后才缩小导出内容。 */
export function createStructureCompare(
  data: StructureData, options: StructuralOptions, left: CompareInput, right: CompareInput, actions: ReviewActions,
): HTMLElement {
  const result = element('div', 'cmp__structure');
  const summary = element('p', 'cmp__summary');
  summary.textContent = (Object.keys(data.counts) as StructuralChange['kind'][])
    .map(kind => LABEL[kind] + ' ' + data.counts[kind]).join(' · ');
  result.append(summary);
  appendNotes(result, data, options, left, right);
  if (!data.changes.length) {
    if (!data.truncated) result.append(element('p', 'cmp__empty', '当前选项下无结构差异'));
    actions.filter();
    return result;
  }

  const tools = element('div', 'cmp__tools cmp__tools--paths');
  const kind = element('select', 'cmp__input cmp__kind');
  kind.setAttribute('aria-label', '按差异类型筛选');
  for (const key of Object.keys(LABEL) as DiffKind[]) {
    if (key !== 'all' && !data.changes.some(change => change.kind === key || change.reason === key)) continue;
    const option = element('option', '', LABEL[key]);
    option.value = key;
    kind.append(option);
  }
  const search = element('input', 'cmp__input cmp__path-search');
  search.type = 'search';
  search.placeholder = '筛选差异路径';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.setAttribute('aria-label', '筛选差异路径');
  const mode = element('label', 'cmp__search-mode');
  const values = element('input');
  values.type = 'checkbox';
  mode.append(values, '也搜值');
  const nav = element('div', 'cmp__nav');
  const { previous, next, count } = createNavigation();
  nav.append(previous, next, count);
  tools.append(kind, search, mode, nav);

  const paths = element('select', 'cmp__input cmp__paths');
  paths.size = Math.min(5, Math.max(2, data.changes.length));
  paths.setAttribute('aria-label', '差异路径');
  const description = element('p', 'cmp__selection');
  description.setAttribute('aria-live', 'polite');
  const details = element('div', 'cmp__values');
  result.append(tools, paths, description, details);
  let matches = data.changes;

  function selectPath(index: number): void {
    const change = matches[index];
    paths.selectedIndex = index;
    description.textContent = change ? label(change) : '';
    const order = change?.reason === 'objectOrder';
    const range = change?.before && change?.after ? inlineDifference(change.before.text, change.after.text) : undefined;
    details.replaceChildren(...(change ? [
      renderValue(true, left, change.before, order, range, actions),
      renderValue(false, right, change.after, order, range, actions),
    ] : []));
    count.textContent = matches.length ? (index + 1) + '/' + matches.length + ' 处差异' : '无匹配差异';
    previous.disabled = next.disabled = !matches.length;
  }

  function renderPaths(): void {
    matches = filterChanges(data.changes, kind.value as DiffKind, search.value, values.checked);
    const items = document.createDocumentFragment();
    for (const change of matches) items.append(element('option', '', label(change)));
    paths.replaceChildren(items);
    paths.hidden = !matches.length;
    selectPath(matches.length ? 0 : -1);
    actions.filter(matches === data.changes ? undefined : matches);
  }

  search.addEventListener('input', renderPaths);
  kind.addEventListener('change', renderPaths);
  values.addEventListener('change', () => { search.placeholder = values.checked ? '筛选路径或值' : '筛选差异路径'; renderPaths(); });
  paths.addEventListener('change', () => selectPath(paths.selectedIndex));
  previous.addEventListener('click', () => selectPath(navigate(paths.selectedIndex, -1, matches.length)));
  next.addEventListener('click', () => selectPath(navigate(paths.selectedIndex, 1, matches.length)));
  renderPaths();
  return result;
}

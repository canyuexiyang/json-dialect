import { alignLines, inlineDifference, MAX_COMPARE_LINES, type DiffOp } from '../core/diff.js';
import { button, createNavigation, element, navigate, splitLines } from './compareView.js';
import { showInlineDifference } from './diffHighlight.js';

export interface CompareText {
  text: string;
  label: string;
  language: string;
}

function keepRowVisible(scrollArea: HTMLElement, row: HTMLElement): void {
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  const visibleTop = scrollArea.scrollTop;
  const visibleBottom = visibleTop + scrollArea.clientHeight;
  if (top < visibleTop || bottom > visibleBottom) {
    scrollArea.scrollTop = top - (scrollArea.clientHeight - row.offsetHeight) / 2;
  }
}

function createColumn(name: string, unified = false): HTMLElement {
  const column = element('div', unified ? 'cmp__col cmp__col--unified' : 'cmp__col');
  column.tabIndex = 0;
  column.setAttribute('role', 'region');
  column.setAttribute('aria-label', name);
  return column;
}

function createColumnHeading(source: CompareText, lineCount: number): HTMLElement {
  const head = element('header', 'cmp__colhead');
  head.append(
    element('span', 'cmp__coltitle', source.label),
    element('span', 'cmp__collang', source.language),
    element('span', 'cmp__colcount', `${lineCount} 行`),
  );
  return head;
}

export function createTextCompare(left: CompareText, right: CompareText) {
  const leftLines = splitLines(left.text);
  const rightLines = splitLines(right.text);
  const diff = alignLines(leftLines, rightLines);
  const body = element('div', 'cmp__body');
  const tools = element('div', 'cmp__tools');
  const view = button('统一视图');
  const { previous, next, count } = createNavigation();
  const changes = element('label', 'cmp__changes-only');
  const only = element('input');
  only.type = 'checkbox';
  changes.append(only, '仅看差异');
  changes.hidden = !diff.diffCount || diff.diffCount === diff.rows.length;
  tools.append(view, changes, previous, next, count);
  const inline = diff.rows.map(row => row.op === 'changed' ? inlineDifference(row.left!, row.right!) : undefined);

  let unified = window.matchMedia?.('(max-width: 600px)').matches ?? window.innerWidth <= 600;
  let cursor = -1;
  let activeRows: Array<Array<{ column: HTMLElement; row: HTMLElement }>> = [];

  function rowElement(text: string | null, gutter: string, op: DiffOp, isUnified: boolean, index: number, left: boolean): HTMLElement {
    const className = isUnified ? 'cmp__urow' : 'cmp__row';
    const row = element('div', `${className} cmp__line--${op}${op === 'equal' ? '' : ' cmp__row--diff'}`);
    const marker = element('span', isUnified ? 'cmp__usign' : 'cmp__rowno', gutter);
    if (isUnified && op !== 'equal') {
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', op === 'added' ? '新增行' : '删除行');
    } else {
      marker.setAttribute('aria-hidden', 'true');
    }
    const content = element('span', 'cmp__rowtext');
    showInlineDifference(content, text ?? '', inline[index], left);
    row.append(marker, content);
    return row;
  }

  function setHighlight(selected: boolean): void {
    if (cursor < 0) return;
    for (const { column, row } of activeRows[diff.diffIndices[cursor]]) {
      row.classList.toggle('cmp__row--cursor', selected);
      if (selected) keepRowVisible(column, row);
    }
  }

  function renderBody(): void {
    activeRows = diff.rows.map(() => []);
    if (unified) {
      const column = createColumn('统一视图差异', true);
      for (const [index, row] of diff.rows.entries()) {
        if (only.checked && row.op === 'equal') continue;
        if (row.left !== null) {
          const op = row.op === 'changed' ? 'removed' : row.op;
          const before = rowElement(row.left, op === 'removed' ? '−' : ' ', op, true, index, true);
          before.title = left.label + '第 ' + row.leftNo + ' 行';
          column.append(before);
          activeRows[index].push({ column, row: before });
        }
        if (row.right !== null && (row.op === 'added' || row.op === 'changed')) {
          const after = rowElement(row.right, '+', 'added', true, index, false);
          after.title = right.label + '第 ' + row.rightNo + ' 行';
          column.append(after);
          activeRows[index].push({ column, row: after });
        }
      }
      body.replaceChildren(column);
    } else {
      const leftColumn = createColumn(`${left.label}内容`);
      const rightColumn = createColumn(`${right.label}内容`);
      const leftWrap = element('div', 'cmp__colwrap');
      const rightWrap = element('div', 'cmp__colwrap');
      leftWrap.append(createColumnHeading(left, leftLines.length), leftColumn);
      rightWrap.append(createColumnHeading(right, rightLines.length), rightColumn);
      for (const [index, row] of diff.rows.entries()) {
        if (only.checked && row.op === 'equal') continue;
        const before = rowElement(row.left, row.leftNo?.toString() ?? '·', row.op, false, index, true);
        const after = rowElement(row.right, row.rightNo?.toString() ?? '·', row.op, false, index, false);
        leftColumn.append(before);
        rightColumn.append(after);
        activeRows[index].push({ column: leftColumn, row: before }, { column: rightColumn, row: after });
      }
      linkScroll(leftColumn, rightColumn);
      body.replaceChildren(leftWrap, rightWrap);
    }
    setHighlight(true);
  }

  function syncTools(): void {
    view.textContent = unified ? '并排视图' : '统一视图';
    view.setAttribute('aria-pressed', String(unified));
    previous.disabled = next.disabled = diff.diffCount === 0;
    count.textContent = diff.diffCount === 0 ? '无差异' : `${cursor + 1}/${diff.diffCount} 处差异`;
  }

  function move(direction: -1 | 1): void {
    if (diff.diffCount === 0) return;
    setHighlight(false);
    cursor = navigate(cursor, direction, diff.diffCount);
    syncTools();
    setHighlight(true);
  }

  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  only.addEventListener('change', renderBody);
  view.addEventListener('click', () => {
    unified = !unified;
    syncTools();
    renderBody();
  });
  syncTools();
  renderBody();
  const limit = diff.truncated ? `（仅对比两侧前 ${MAX_COMPARE_LINES} 行）` : '';
  const subtitle = `${left.language} ${leftLines.length} 行 → ${right.language} ${rightLines.length} 行 · 对齐 ${diff.rows.length} 行${limit}`;
  return { body, tools, subtitle, diff };
}

function linkScroll(left: HTMLElement, right: HTMLElement): void {
  const expected = new Map<HTMLElement, number>();
  const sync = (source: HTMLElement, target: HTMLElement): void => {
    const top = source.scrollTop;
    const synced = expected.get(source);
    expected.delete(source);
    if (top === synced || top === target.scrollTop) return;
    const previous = target.scrollTop;
    target.scrollTop = top;
    if (target.scrollTop !== previous) expected.set(target, target.scrollTop);
  };
  left.addEventListener('scroll', () => sync(left, right));
  right.addEventListener('scroll', () => sync(right, left));
}

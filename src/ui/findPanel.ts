import { EditorSelection, type ChangeSet } from '@codemirror/state';
import { EditorView, getPanel, runScopeHandlers, showPanel } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import {
  MAX_MULTISELECTIONS, cachedHit, selectedPattern, type FindAction, type FindPattern, type FindResult, type FindHit,
} from '../core/find.js';
import {
  settings, matches, activeHit, currentMatch, configureFind, findSettings, markHits, originalInsertions, type FindPanel,
} from './findState.js';
import { runFindJob } from './findJob.js';
import './findPanel.css';

type Success = Extract<FindResult, { ok: true }>;
type Action = FindAction | 'select';
type Flag = Exclude<keyof FindPattern, 'search'>;

const SCROLL = { y: 'center' } as const;

function hitSelection(hit: FindHit, changes?: ChangeSet): EditorSelection {
  const selection = EditorSelection.single(hit.to, hit.from);
  return changes ? selection.map(changes) : selection;
}

function createFindPanel(view: EditorView): FindPanel {
  const readOnly = view.state.readOnly;
  const dom = document.createElement('div');
  dom.className = 'cm-search jd-find';
  dom.setAttribute('role', 'search');
  dom.setAttribute('aria-label', readOnly ? '查找输出' : '查找输入');
  const row = (cls: string) => {
    const target = document.createElement('div');
    target.className = 'jd-find__' + cls;
    dom.append(target);
    return target;
  };
  const main = row('main');
  const options = row('options');
  const edit = row('edit');
  const notice = row('notice');
  notice.setAttribute('role', 'status');
  notice.hidden = options.hidden = edit.hidden = true;
  function button(parent: HTMLElement, name: string, text: string, title: string, handler: () => void) {
    const button = document.createElement('button');
    button.className = 'cm-button';
    button.name = name;
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.textContent = text;
    button.addEventListener('click', handler);
    parent.append(button);
    return button;
  }
  function field(parent: HTMLElement, name: string, text: string) {
    const el = document.createElement('input');
    el.name = name;
    el.className = 'cm-textfield';
    el.autocomplete = 'off';
    el.spellcheck = false;
    el.placeholder = text;
    el.setAttribute('aria-label', text);
    parent.append(el);
    return el;
  }
  const input = field(main, 'search', '查找');
  input.setAttribute('main-field', 'true');
  const count = document.createElement('span');
  count.className = 'jd-find__count';
  count.setAttribute('role', 'status');
  main.append(count);
  button(main, 'prev', '↑', '上一处（Shift+Enter）', () => run('previous'));
  button(main, 'next', '↓', '下一处（Enter）', () => run('next'));
  const toggle = button(main, 'options', '选项', '查找选项', () => {
    options.hidden = !options.hidden;
    toggle.setAttribute('aria-expanded', String(!options.hidden));
  });
  toggle.setAttribute('aria-expanded', 'false');
  const expand = readOnly ? undefined : button(main, 'edit', '替换', '展开或收起替换', () => {
    if (!edit.hidden) {
      cancelPending();
      if (result) updateCount();
      else schedule();
    }
    change({ edit: edit.hidden });
    if (!edit.hidden) replacement?.focus();
  });
  button(main, 'close', '×', '关闭查找（Esc）', () => closeFind(view));
  const flags = new Map<Flag, HTMLButtonElement>();
  function flag(key: Flag, label: string, help: string) {
    flags.set(key, button(options, key, label, help, () => {
      const { pattern } = findSettings(view.state);
      change({ pattern: { ...pattern, [key]: !pattern[key] } });
    }));
  }
  flag('caseSensitive', '大小写', '区分大小写');
  flag('wholeWord', '全字', '全字匹配');
  flag('regexp', '正则', '正则表达式（Unicode、多行）');
  flag('escapes', '\\n', '将 \\n、\\t、\\r、\\\\ 解释为换行、制表符、回车和反斜杠。正则模式仅作用于替换内容');
  button(options, 'select', '全选', '选中全部匹配（至多 1000 处）', () => run('select'));
  const replacement = readOnly ? undefined : field(edit, 'replace', '替换为');
  if (!readOnly) {
    button(edit, 'replace', '替换', '替换当前匹配（未选中时先定位）', () => run('replace'));
    button(edit, 'replaceAll', '全部替换', '全部替换（可撤销）', () => run('replaceAll'));
  }

  let cancel: (() => void) | undefined;
  let timer: number | undefined;
  let result: Success | undefined;
  let active: FindHit | undefined;
  let destroyed = false;
  const focus = () => { input.focus(); input.select(); };

  function feedback(message: string, error = false): void {
    notice.hidden = !message;
    notice.textContent = message;
    notice.classList.toggle('is-error', error);
  }

  function updateCount(): void {
    if (!result) return;
    const { ranges, count: total } = result;
    const { from, to } = view.state.selection.main;
    const i = active && active.from === from && active.to === to ? active.index : cachedHit(ranges, { from, to }, 'count')?.index ?? 0;
    count.textContent = !total ? '未找到' : i ? i + '/' + total : total + ' 处';
    count.title = total > ranges.length / 2 ? count.textContent + '。仅高亮前 2 万处，可继续查找全部' : count.textContent;
  }

  function cancelPending(): void {
    window.clearTimeout(timer);
    cancel?.();
    cancel = undefined;
  }

  function schedule(): void {
    cancelPending();
    result = active = undefined;
    count.textContent = input.value ? '…' : '';
    count.title = '';
    if (input.value) timer = window.setTimeout(() => run('count'), 120);
  }

  function run(action: Action): void {
    cancelPending();
    const { pattern, replacement } = findSettings(view.state);
    if (!pattern.search) { focus(); return; }
    if (action !== 'count') feedback('');
    const { doc, selection } = view.state;
    const { from, to } = selection.main;
    const mutation = action === 'replaceAll' || action === 'replace';
    if (mutation && readOnly) return;
    if (result && result.count === result.ranges.length / 2 && (action === 'next' || action === 'previous')) {
      const hit = cachedHit(result.ranges, selection.main, action);
      if (hit) {
        active = hit;
        const next = hitSelection(hit);
        view.dispatch({
          selection: next, userEvent: 'select.search',
          effects: [activeHit.of(hit), EditorView.scrollIntoView(next.main, SCROLL)],
        });
      }
      updateCount();
      return;
    }
    count.textContent = '…';
    cancel = runFindJob({
      text: doc.toString(), selection: { from, to }, pattern,
      action: action === 'select' ? 'count' : action,
      replacement: mutation ? replacement : undefined,
    }, reply => {
      if (destroyed || doc !== view.state.doc || findSettings(view.state).pattern !== pattern) return;
      if (!reply.ok) {
        count.textContent = '';
        feedback(reply.message, true);
        return;
      }
      if (action !== 'count' && !selection.eq(view.state.selection)) {
        feedback('选区已变化，请重试');
        schedule();
        return;
      }
      const { changes, target, ranges } = reply;
      if (changes?.length) {
        const plan = view.state.changes(changes);
        const next = action === 'replace' && target ? hitSelection(target, plan) : undefined;
        view.dispatch({
          changes: plan, selection: next, userEvent: 'input.replace',
          annotations: [isolateHistory.of('full'), originalInsertions.of(changes)],
          effects: next ? EditorView.scrollIntoView(next.main, SCROLL) : [],
        });
        feedback('已替换 ' + changes.length + ' 处，可撤销');
        return;
      }
      result = reply;
      active = target;
      const marks = markHits.of(ranges);
      if (action === 'select' && reply.count && reply.count <= MAX_MULTISELECTIONS) {
        const selections = [];
        for (let i = 0; i < ranges.length; i += 2) selections.push(EditorSelection.range(ranges[i], ranges[i + 1]));
        view.dispatch({ selection: EditorSelection.create(selections), effects: marks, userEvent: 'select.search.matches' });
        feedback('已选中 ' + reply.count + ' 处');
        view.focus();
      } else if (action !== 'count' && action !== 'select' && target) {
        const next = hitSelection(target);
        view.dispatch({
          selection: next, userEvent: 'select.search',
          effects: [marks, activeHit.of(target), EditorView.scrollIntoView(next.main, SCROLL)],
        });
        if (action === 'replace') feedback('已定位，确认后再按替换');
      } else {
        const selected = view.state.selection.main;
        view.dispatch({ effects: [marks, activeHit.of(target && target.from === selected.from && target.to === selected.to
          ? target : undefined)] });
        if (action === 'select' && reply.count > MAX_MULTISELECTIONS) feedback('全选上限 1000 处，请缩小范围', true);
      }
      updateCount();
    });
  }

  function change(next: Partial<ReturnType<typeof findSettings>>): void {
    view.dispatch({ effects: configureFind.of({ ...findSettings(view.state), ...next }) });
  }

  function sync(initial = false): void {
    const { pattern, edit: expanded, replacement: text } = findSettings(view.state);
    if (input.value !== pattern.search) input.value = pattern.search;
    if (replacement && replacement.value !== text) replacement.value = text;
    edit.hidden = !expanded || readOnly;
    expand?.setAttribute('aria-expanded', String(!edit.hidden));
    for (const [key, button] of flags) button.setAttribute('aria-pressed', String(pattern[key]));
    const enabled = [...flags].filter(([key]) => pattern[key]).map(([, button]) => button.textContent).join('、');
    toggle.classList.toggle('has-options', !!enabled);
    toggle.title = enabled ? '已开启 ' + enabled : '查找选项';
    toggle.setAttribute('aria-label', '查找选项' + (enabled ? '，已开启 ' + enabled : ''));
    if (initial && enabled) {
      options.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
    }
  }

  input.addEventListener('input', () => {
    change({ pattern: { ...findSettings(view.state).pattern, search: input.value } });
  });
  replacement?.addEventListener('input', () => {
    cancelPending();
    change({ replacement: replacement.value });
    feedback('');
    if (result) updateCount();
    else schedule();
  });
  dom.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (runScopeHandlers(view, event, 'find-panel')) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === 'Enter' && (event.target === input || event.target === replacement)) {
      event.preventDefault();
      run(event.target === replacement ? 'replace' : event.shiftKey ? 'previous' : 'next');
    }
  });

  sync(true);
  return {
    dom, top: true, focus, navigate: run,
    mount: schedule,
    update(update) {
      const before = findSettings(update.startState);
      const after = findSettings(update.state);
      if (before !== after) sync();
      if (update.docChanged || before.pattern !== after.pattern) {
        feedback('');
        schedule();
      } else if (update.selectionSet) updateCount();
    },
    destroy() { destroyed = true; cancelPending(); },
  };
}

export const findExtension = [settings, matches, currentMatch, showPanel.from(settings, value => value.open ? createFindPanel : null)];

function panel(view: EditorView): FindPanel | null {
  return getPanel(view, createFindPanel) as FindPanel | null;
}

export function openFind(view: EditorView, reuse = false): boolean {
  const options = findSettings(view.state);
  const { from, to } = view.state.selection.main;
  const active = panel(view);
  const seed = !reuse && !active?.dom.contains(document.activeElement) && to - from <= 256
    ? view.state.sliceDoc(from, to) : '';
  const pattern = selectedPattern(seed, options.pattern);
  if (!options.open || pattern !== options.pattern) {
    view.dispatch({ effects: configureFind.of({ ...options, open: true, pattern }) });
  }
  panel(view)?.focus();
  return true;
}

export function closeFind(view: EditorView): boolean {
  const options = findSettings(view.state);
  if (!options.open) return false;
  if (panel(view)?.dom.contains(document.activeElement)) view.focus();
  view.dispatch({ effects: configureFind.of({ ...options, open: false }) });
  return true;
}

export function moveFind(view: EditorView, direction: 'next' | 'previous'): boolean {
  if (!panel(view)) openFind(view, !!findSettings(view.state).pattern.search);
  panel(view)?.navigate(direction);
  return true;
}

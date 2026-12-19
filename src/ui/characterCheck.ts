import { characterAt, inspectCharacters, type CharacterGroup, type CharacterPlace, type CharacterReport } from '../core/characters.js';
import { CHARACTER_CATEGORIES, characterName, codeLabel, describeSpecial, unicodeEscape } from '../core/unicode.js';
import { showCharacterExport } from './characterExport.js';
import { createCharacterList, matchesCharacters } from './characterList.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton } from './dialogs.js';
import { SliceTask } from './sliceTask.js';
import './characterCheck.css';

export interface CharacterSource {
  label: string;
  text: string;
  json: boolean;
  current(): boolean;
  reveal(place: CharacterPlace): void;
}

const ADVICE: Record<CharacterGroup['category'], string> = {
  bidi: '可改变邻近文本的显示顺序，请核对键名与实际内容。',
  format: '通常没有可见宽度，可能导致两个看似相同的键名不匹配。',
  control: '控制字符在 JSON 字符串中通常需要使用转义写法。',
  variant: '可能用于组合表情、文字连接或字形选择，请结合上下文判断。',
  space: '与普通空格不同，不能直接用作 JSON 的结构空白。',
  surrogate: '代理项未在同种写法中配对。直接保存为普通文本可能丢失信息。',
  replacement: '内容可能曾经解码失败，请核对原始文件与编码。',
};

/** 限制可见上下文宽度，避免一串控制字符展开后把目标推到屏幕外。 */
function surrounding(text: string, edge: number, side: -1 | 1): string {
  let offset = edge;
  let result = '';
  let cells = 0;
  while (offset > 0 && side < 0 || offset < text.length && side > 0) {
    let from = offset;
    if (side < 0) {
      from--;
      if (from > 0 && /[\udc00-\udfff]/.test(text[from]) && /[\ud800-\udbff]/.test(text[from - 1])) from--;
    }
    const raw = String.fromCodePoint(text.codePointAt(from)!);
    const value = describeSpecial(raw);
    cells += value.length === raw.length && raw.charCodeAt(0) > 127 ? 2 : value.length;
    if (cells > 24) return side < 0 ? '…' + result : result + '…';
    result = side < 0 ? value + result : result + value;
    offset += side * raw.length;
  }
  return result;
}

function showContext(element: HTMLElement, text: string, place: CharacterPlace, label: string): void {
  const before = document.createElement('bdi');
  before.textContent = surrounding(text, place.start, -1);
  const mark = document.createElement('mark');
  mark.textContent = label;
  const after = document.createElement('bdi');
  after.textContent = surrounding(text, place.end, 1);
  element.replaceChildren(before, mark, after);
}

export function showCharacterCheck(sources: CharacterSource[], preferred: number, trigger?: HTMLElement): void {
  const dialog = createDialog('tool-dialog chars', '字符检查', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>字符检查</h2>' +
      '<select aria-label="待检查文本" class="tool-field"></select></header>' +
    '<section class="chars__summary" aria-label="文本统计"><div></div><div></div></section>' +
    '<div class="chars__filter"><input class="tool-field" aria-label="按名称或码点查找字符" autocomplete="off" ' +
        'spellcheck="false" placeholder="零宽、U+200B 或 \\u200B">' +
      '<select aria-label="按字符类别筛选" class="tool-field">' +
        '<option value="">全部类别</option><option value="raw">实际字符</option>' +
        '<option value="escaped">转义写法</option></select></div>' +
    '<div class="chars__body">' +
      '<section class="chars__groups" aria-label="特殊字符">' +
        '<div class="chars__counts"></div>' +
        '<div class="chars__list" role="listbox" tabindex="0" aria-label="按码点和写法分组"></div>' +
        '<div class="chars__pages" hidden><span></span></div>' +
        '<p class="chars__empty"></p></section>' +
      '<section class="chars__detail" aria-label="出现位置" tabindex="0" hidden>' +
        '<h3></h3><p class="chars__spelling"></p>' +
        '<div class="chars__context"></div><p class="chars__coordinates" aria-live="polite"></p>' +
        '<div class="chars__nav"><label>第 <input class="tool-field" aria-label="跳到第几处" type="number" min="1" step="1"> 处</label>' +
          '<span></span></div><p class="chars__advice"></p>' +
      '</section></div>' +
    '<p class="chars__status" role="status"></p>' +
    '<footer class="tool-dialog__foot"></footer>';
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const sourceSelect = find<HTMLSelectElement>('header select');
  sources.forEach((source, index) => sourceSelect.add(new Option(source.label, String(index))));
  sourceSelect.selectedIndex = preferred;
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  find('header').append(close);
  const measure = find('.chars__summary div');
  const lines = find('.chars__summary div:last-child');
  const search = find<HTMLInputElement>('.chars__filter input');
  const filter = find<HTMLSelectElement>('.chars__filter select');
  for (const [value, label] of Object.entries(CHARACTER_CATEGORIES)) filter.add(new Option(label, value));
  const list = find('.chars__list');
  const counts = find('.chars__counts');
  const pages = find('.chars__pages');
  const empty = find('.chars__empty');
  const pageBack = makeButton('上一页', 'btn btn--xs');
  const pageNext = makeButton('下一页', 'btn btn--xs');
  pages.append(pageBack, pageNext);
  const detail = find('.chars__detail');
  const context = find('.chars__context');
  const location = find('.chars__coordinates');
  const nav = find('.chars__nav');
  const position = find<HTMLInputElement>('.chars__nav input');
  const prev = makeButton('上一处', 'btn btn--xs chars__prev');
  const next = makeButton('下一处', 'btn btn--xs chars__next');
  nav.append(prev, next);
  const status = find('.chars__status');
  const hint = '转义仅识别 \\uXXXX。列和偏移从 0 开始。';
  const copy = makeButton('复制转义', 'btn chars__copy');
  const jump = makeButton('定位原文', 'btn btn--primary chars__locate');
  const preview = makeButton('转义副本…', 'btn btn--ghost chars__export');
  preview.title = '预览整篇 JSON 的显式 Unicode 转义副本，包含未筛选的部分';
  find('footer').append(preview, copy, jump);

  const task = new SliceTask();
  let source: CharacterSource;
  let report: CharacterReport | undefined;
  let current: CharacterGroup | undefined;
  let place: CharacterPlace | undefined;
  let occurrence = 0;
  let revision = 0;

  function valid(): boolean {
    if (!el.open) return false;
    if (source.current()) return true;
    task.cancel();
    copy.disabled = jump.disabled = preview.disabled = true;
    status.textContent = '内容已更新，请关闭后重新检查';
    return false;
  }

  function reveal(): void {
    if (!valid() || !place) return;
    dialog.close();
    source.reveal(place);
  }

  function showOccurrence(index: number): void {
    if (!current || !valid()) return;
    revision++;
    const group = current;
    status.textContent = hint;
    occurrence = index;
    position.value = String(index + 1);
    prev.disabled = index === 0;
    next.disabled = index === group.count - 1;
    jump.disabled = true;
    place = undefined;
    context.replaceChildren();
    location.textContent = '';
    task.run(characterAt(source.text, group, index), found => {
      if (!valid()) return;
      place = found;
      const label = group.escaped ? source.text.slice(found.start, found.end) : codeLabel(group.cp);
      showContext(context, source.text, found, label);
      location.textContent = '第 ' + found.line + ' 行第 ' + found.col + ' 列 · 偏移 ' + found.start;
      detail.scrollTop = 0;
      jump.disabled = false;
    }, () => { if (valid()) location.textContent = '正在定位…'; });
  }

  function activate(group?: CharacterGroup): void {
    revision++;
    current = group;
    place = undefined;
    jump.disabled = copy.disabled = detail.hidden = !group;
    const { number, pages: total } = results.position;
    pages.hidden = total < 2;
    pageBack.disabled = number <= 1;
    pageNext.disabled = number === total;
    find('.chars__pages span').textContent = number + ' / ' + total;
    if (!group) {
      task.cancel();
      return;
    }
    const { cp, escaped, category, count } = group;
    find('h3').textContent = codeLabel(cp) + ' ' + characterName(cp);
    find('.chars__spelling').textContent = CHARACTER_CATEGORIES[category] + ' · ' + unicodeEscape(cp) +
      (escaped ? ' 转义写法' : ' 实际字符');
    find('.chars__advice').textContent = cp === 0xfeff && !escaped && group.checkpoints[0].start === 0
      ? '开头的 BOM 可作编码标记。出现在其他位置时请核对。' : ADVICE[category];
    nav.hidden = count <= 1;
    position.max = String(count);
    find('.chars__nav span').textContent = '共 ' + count + ' 处';
    showOccurrence(0);
  }

  const results = createCharacterList(list, activate, reveal);
  function filterList(): void {
    if (!report || !valid()) return;
    const query = search.value.trim().slice(0, 100);
    const matches = report.groups.filter(group => matchesCharacters(group, query, filter.value));
    counts.textContent = '实际 ' + report.raw + ' 处 · 转义 ' + report.escaped + ' 处 · 显示 ' + matches.length + ' 组';
    empty.hidden = !!matches.length;
    empty.textContent = !report.groups.length ? '未发现所检查的特殊字符。' : '没有匹配的字符，请更改筛选条件。';
    status.textContent = hint;
    results.update(matches);
  }

  function inspect(): void {
    source = sources[sourceSelect.selectedIndex];
    revision++;
    report = undefined;
    results.update([]);
    empty.hidden = preview.hidden = true;
    status.textContent = counts.textContent = measure.textContent = lines.textContent = '';
    lines.classList.remove('is-mixed');
    search.value = filter.value = '';
    search.disabled = filter.disabled = true;
    task.run(inspectCharacters(source.text), info => {
      if (!valid()) return;
      report = info;
      const size = info.bytes === null ? '含孤立代理项，无法无损编码为 UTF-8' : 'UTF-8 ' + info.bytes + ' 字节';
      measure.textContent = info.points + ' 码点 · UTF-16 ' + source.text.length + ' 单元 · ' + size;
      const mixed = [info.crlf, info.cr, info.lf].filter(Boolean).length > 1;
      lines.classList.toggle('is-mixed', mixed);
      lines.textContent = (mixed ? '混合换行 · ' : '') + 'CRLF ' + info.crlf + ' · LF ' + info.lf +
        ' · CR ' + info.cr + ' · Tab ' + info.tabs;
      search.disabled = filter.disabled = false;
      preview.hidden = !source.json || info.raw <= Number(source.text.startsWith('\ufeff'));
      preview.disabled = false;
      filterList();
    }, at => { if (valid()) status.textContent = '正在检查 ' + Math.floor(at * 100 / source.text.length) + '%'; });
  }

  sourceSelect.addEventListener('change', inspect);
  filter.addEventListener('change', filterList);
  search.addEventListener('input', event => { if (!(event as InputEvent).isComposing) filterList(); });
  search.addEventListener('compositionend', filterList);
  search.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'ArrowDown' || list.hidden) return;
    event.preventDefault();
    list.focus();
  });
  pageBack.addEventListener('click', () => results.page(-1));
  pageNext.addEventListener('click', () => results.page(1));
  prev.addEventListener('click', () => showOccurrence(occurrence - 1));
  next.addEventListener('click', () => showOccurrence(occurrence + 1));
  function go(): void {
    if (!current) return;
    const index = position.valueAsNumber - 1;
    if (Number.isInteger(index) && index >= 0 && index < current.count) showOccurrence(index);
    else position.value = String(occurrence + 1);
  }
  position.addEventListener('change', go);
  position.addEventListener('keydown', event => {
    if (!event.isComposing && event.key === 'Enter') { event.preventDefault(); go(); }
  });
  copy.addEventListener('click', async () => {
    if (!valid() || !current) return;
    const version = ++revision;
    const text = unicodeEscape(current.cp);
    const result = await copyText(text);
    if (revision !== version || !valid()) return;
    status.textContent = result.ok ? '已复制转义写法 ' + text : result.message;
    if (result.method === 'manual') openStructureCopy(text, '复制转义写法', copy);
  });
  jump.addEventListener('click', reveal);
  preview.addEventListener('click', () => {
    if (valid() && source.json) showCharacterExport(source.text, source.current, preview);
  });
  el.addEventListener('close', () => task.cancel(), { once: true });
  dialog.show(sourceSelect);
  inspect();
}

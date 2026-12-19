// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';

let app: AppController;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
const explorer = () => document.querySelector<HTMLDialogElement>('.structure-explorer[open]')!;
const table = () => document.querySelector<HTMLDialogElement>('.record-table[open]')!;
const selected = () => table().querySelector('.record-table__detail pre')!.textContent;
const entry = () => explorer().querySelector<HTMLButtonElement>('.structure-explorer__table')!;
const field = (which: string) => table().querySelector<HTMLSelectElement>('[data-' + which + ']')!;
const search = () => table().querySelector<HTMLInputElement>('input[type=search]')!;
const choice = () => document.querySelector<HTMLDialogElement>('dialog.columns[open]')!;
const preview = () => document.querySelector<HTMLTextAreaElement>('.records textarea')!.value;
const action = (which: string) => table().querySelector<HTMLButtonElement>('.record-table__' + which)!;
const cell = (r: number, c: number) => table().querySelector<HTMLButtonElement>('tbody tr:nth-child(' + r + ') td:nth-of-type(' + c + ') button')!;

function editorSelection(pane: 'In' | 'Out' = 'In') {
  const editor = EditorView.findFromDOM(document.getElementById('editor' + pane)!)!;
  const { from, to } = editor.state.selection.main;
  return editor.state.sliceDoc(from, to);
}

function setFilter(which: string, value: string) {
  field(which).value = value;
  field(which).dispatchEvent(new Event('change', { bubbles: true }));
}

function query(path: string): void {
  const search = explorer().querySelector<HTMLInputElement>('#structure-query')!;
  search.value = path;
  search.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function open(text: string, expression?: string): void {
  app.setInput(text);
  document.getElementById('btnExplorer')!.click();
  if (expression) query(expression);
  entry().click();
}

function check(which: string) {
  choice().querySelector<HTMLInputElement>('input[type=checkbox][value="' + which + '"]')!.click();
}

beforeEach(async () => {
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('tab'), { surface: 'tab' });
  await app.init('');
});

afterEach(() => {
  for (const dialog of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).reverse()) dialog.close();
  app.setInput('');
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('表格查看', () => {
  it('数组直接打开，双重同名字段可独立选择，复制与原文定位精确到具体节点', () => {
    open('[\r\n {"id":1, "id":9007199254740993},\n {"id":3, "id":4}]');
    expect(document.activeElement).toBe(search());
    expect(Array.from(table().querySelectorAll('.table-grid__field')).map(th => th.textContent)).toEqual(['id #1', 'id #2']);
    cell(1, 2).click();
    expect(table().querySelector('.record-table__detail code')!.textContent).toBe('$[0].id #2');
    expect(selected()).toBe('9007199254740993');
    action('copy').click();
    expect(writeText).toHaveBeenCalledWith('9007199254740993');
    action('locate').click();
    expect(table()).toBeNull();
    expect(explorer()).toBeNull();
    expect(editorSelection()).toBe('9007199254740993');
  });

  it('选择嵌套节点后回到结构树，仍可从子字段打开所属数组', () => {
    open('{"rows":[{"obj":{"name":"demo"}},{"obj":{"name":"foo"}}]}', '/rows');
    cell(2, 1).click();
    action('copy').click();
    expect(writeText).toHaveBeenCalledWith('{"name":"foo"}');
    action('inspect').click();
    expect(table()).toBeNull();
    expect(editorSelection()).toBe('{"name":"foo"}');
    expect(explorer().querySelector('[role=tree]')).toBe(document.activeElement);
    expect(explorer().querySelector('[aria-selected="true"]')?.textContent).toContain('obj');
    expect(entry().hidden).toBe(false);
    entry().click();
    expect(table().querySelector('.record-table__summary code')?.textContent).toContain('$.rows');
  });

  it('查询结果来自不同层级时仍能回到原文，输出区与输入区互相独立', () => {
    app.setInput('{"a":{"data":{"x":1}},"b":[{"data":{"x":9007199254740993}}]}');
    document.getElementById('btnExplorer')!.click();
    const source = explorer().querySelector('header select') as HTMLSelectElement;
    source.selectedIndex = 1;
    source.dispatchEvent(new Event('change', { bubbles: true }));
    query('$..data');
    entry().click();
    expect(table().querySelector('code')!.textContent).toContain('输出');
    cell(2, 1).click();
    action('locate').click();
    expect(editorSelection('Out')).toBe('9007199254740993');
    expect(editorSelection('In')).toBe('');
  });

  it('可按缺失、null 和空字符串独立筛选。缺失项只可定位整行', () => {
    open('[{"v":null},{"other":true},{"v":""},{"v":"null"}]');
    expect(cell(1, 1).textContent).toBe('null');
    expect(cell(2, 1).textContent).toBe('缺失');
    expect(cell(3, 1).textContent).toBe('""');
    expect(cell(4, 1).textContent).toBe('"null"');
    expect(field('kind').querySelector('[value=missing]')).toBeNull();
    table().querySelector<HTMLButtonElement>('.table-grid__field')!.click();
    expect(field('column').value).toBe('0');
    expect(field('kind').querySelector('[value=missing]')?.textContent).toContain('1');
    setFilter('kind', 'null');
    expect(selected()).toBe('null');
    setFilter('kind', 'empty');
    expect(selected()).toBe('""');
    setFilter('kind', 'missing');
    expect(selected()).toContain('该行没有字段 v');
    expect(action('copy').disabled).toBe(true);
    expect(action('locate').textContent).toBe('定位整行');
    action('locate').click();
    expect(editorSelection()).toBe('{"other":true}');
  });

  it('筛选防抖期间无旧结果操作，组合输入法结束后可按回车提交，支持大小写敏感的全值匹配', async () => {
    open('[{"x":"Alpha"},{"x":"alpha"},{"x":"ALPHA-1"},{"x":5}]');
    search().value = 'alpha';
    search().dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    expect(table().getAttribute('aria-busy')).toBe('true');
    expect(action('extract').disabled).toBe(true);
    action('copy').click();
    expect(writeText).not.toHaveBeenCalled();
    search().dispatchEvent(new Event('compositionend'));
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(action('extract').textContent).toContain('3 行');
    setFilter('match', 'equals');
    expect(action('extract').textContent).toContain('1 行');
    expect(selected()).toBe('"alpha"');
    search().value = 'al';
    search().dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(table().hasAttribute('aria-busy')).toBe(false));
    expect(table().textContent).toContain('没有匹配行');
    expect(action('extract').disabled).toBe(true);
    action('reset').click();
    expect(action('extract').textContent).toContain('4 行');
  });

  it('列选择支持按名称批量勾选，提取筛选后的全部页，隐藏的筛选字段不会泄入结果', () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({ id: i, x: i * 2, state: i % 2 === 1 }));
    open(JSON.stringify(rows));
    setFilter('column', '2');
    search().value = 'true';
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(table().querySelectorAll('tbody tr')).toHaveLength(40);
    table().querySelector<HTMLButtonElement>('footer nav button:last-child')!.click();
    expect(table().querySelectorAll('tbody tr')).toHaveLength(25);
    action('choose').click();
    const panel = choice();
    const buttons = panel.querySelectorAll<HTMLButtonElement>('.columns__tools button');
    buttons[1].click();
    expect(panel.querySelector<HTMLButtonElement>('.columns__apply')!.disabled).toBe(true);
    const name = panel.querySelector('input')!;
    name.value = 'ID';
    name.dispatchEvent(new Event('input'));
    buttons[0].click();
    expect(panel.querySelector('[role=status]')?.textContent).toContain('1 / 3');
    panel.querySelector<HTMLButtonElement>('.columns__apply')!.click();
    expect(table().querySelector('.record-table__hint')?.textContent).toContain('筛选隐藏列');
    expect(table().querySelectorAll('.table-grid__field')).toHaveLength(1);
    action('extract').click();
    expect(JSON.parse(preview())).toEqual(rows.filter(row => row.state).map(({ id }) => ({ id })));
    document.querySelector<HTMLButtonElement>('.records__reuse')!.click();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(app.input).not.toContain('state');
    expect(JSON.parse(app.input)).toHaveLength(65);
  });

  it('跨列分页和键盘移动只改变当前单元格，取消选列不会改变提取范围', () => {
    const row = Object.fromEntries(Array.from({ length: 15 }, (_, i) => ['v' + i, i]));
    open(JSON.stringify([row, row]));
    expect(table().querySelectorAll('.table-grid__field')).toHaveLength(12);
    table().querySelector<HTMLButtonElement>('.record-table__columns button:last-child')!.click();
    expect(table().querySelectorAll('.table-grid__field')).toHaveLength(3);
    cell(1, 1).focus();
    cell(1, 1).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(cell(2, 1));
    cell(2, 1).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(selected()).toBe('14');
    expect(table().querySelectorAll('tbody button[tabindex="0"]')).toHaveLength(1);
    action('choose').click();
    check('0');
    choice().querySelector('button')!.click();
    expect(action('choose').textContent).toBe('选列 15/15');
    action('extract').click();
    expect(JSON.parse(preview())).toEqual([row, row]);
  });

  it('用户输入仅作为文本渲染；切换原文后阻止定位、复制和提取', () => {
    open('[{"<svg onload=alert(1)>":"<img src=x>"}]');
    action('choose').click();
    expect(document.querySelector('.record-table svg, .record-table img, .columns svg')).toBeNull();
    choice().close();
    app.setInput('[{"changed":true}]');
    action('locate').click();
    action('copy').click();
    action('extract').click();
    expect(table().textContent).toContain('已变更');
    expect(document.querySelector('.records')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(app.input).toContain('changed');
  });

  it('混合数据提示具体行，标量匹配不显示入口，过期输出不允许从表格提取', () => {
    open('[{"a":1}, null]');
    expect(table().textContent).toContain('第 2 项');
    expect(table().querySelector('footer')?.hidden).toBe(true);
    table().close();
    query('$..a');
    expect(entry().hidden).toBe(true);
    explorer().close();
    open('{invalid', '$[0]');
    expect(entry().disabled).toBe(true);
    expect(table()).toBeNull();
  });
});

describe('字段分布与组合条件', () => {
  const pinned = () => Array.from(table().querySelectorAll<HTMLButtonElement>('.record-table__pinned button'));
  const profile = () => document.querySelector<HTMLDialogElement>('dialog.profile[open]')!;
  const options = () => Array.from(profile().querySelectorAll<HTMLElement>('.profile__list [role=option]'));
  const filterValue = (text: string) => {
    search().value = text;
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  const setProfile = (selector: string, value: string) => {
    const el = profile().querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    el.value = value;
    el.dispatchEvent(new Event(el instanceof HTMLInputElement ? 'input' : 'change', { bubbles: true }));
  };
  const clickProfile = (selector: string) => profile().querySelector<HTMLButtonElement>(selector)!.click();

  it('固定两个条件继续筛选，逐个移除并恢复焦点。无效条件既不能提取也不能分析旧值', () => {
    open('[{"id":9007199254740992,"state":"ok"},{"id":9007199254740993,"state":"ok"},' +
      '{"id":9007199254740994,"state":"no"},{"id":9007199254740995,"state":"ok"}]');
    expect(action('pin').disabled).toBe(true);
    setFilter('column', '1');
    filterValue('OK');
    action('pin').click();
    expect(pinned()).toHaveLength(1);
    expect(field('column').value).toBe('');
    expect(document.activeElement).toBe(field('column'));
    expect(search().value).toBe('');
    expect(action('extract').textContent).toContain('3 行');
    setFilter('column', '0');
    setFilter('match', 'gt');
    expect(field('kind').value).toBe('number');
    filterValue('1e-');
    expect(search().getAttribute('aria-invalid')).toBe('true');
    expect(action('extract').disabled).toBe(true);
    expect(action('profile').disabled).toBe(true);
    expect(action('pin').disabled).toBe(true);
    expect(table().querySelector('.table-grid__cell')).toBeNull();
    filterValue('9007199254740992');
    expect(action('extract').textContent).toContain('2 行');
    action('pin').click();
    expect(pinned()).toHaveLength(2);
    setFilter('column', '0');
    setFilter('match', 'lt');
    filterValue('9007199254740995');
    expect(selected()).toBe('9007199254740993');
    action('extract').click();
    expect(preview()).toBe('[\n  {"id":9007199254740993,"state":"ok"}\n]\n');
    document.querySelector<HTMLDialogElement>('.records')!.close();
    pinned()[0].click();
    expect(document.activeElement).toBe(pinned()[0]);
    expect(action('extract').textContent).toContain('2 行');
    pinned()[0].click();
    expect(document.activeElement).toBe(field('column'));
    expect(action('extract').textContent).toContain('3 行');
    action('reset').click();
    expect(action('extract').textContent).toContain('4 行');
    expect(search().hasAttribute('aria-invalid')).toBe(false);
    expect(field('match').value).toBe('contains');
  });

  it('分布基于当前行，数字范围按精确值比较，点类型只作用于所选的同名字段', () => {
    open('[{"x":0,"x":9007199254740993},{"x":0,"x":9007199254740992},{"x":0},' +
      '{"x":0,"x":null},{"x":0,"x":""},{"x":1,"x":9999999999999999}]');
    setFilter('column', '0');
    filterValue('0');
    action('profile').click();
    setProfile('.profile__head select', '1');
    expect(profile().querySelector('.profile__head span')!.textContent).toContain('当前 5 行');
    expect(profile().querySelector('.profile__range')!.textContent).toContain('最小 9007199254740992');
    expect(profile().querySelector('.profile__range')!.textContent).toContain('最大 9007199254740993');
    expect(profile().querySelector('[data-kind=missing]')!.textContent).toBe('缺失 1');
    expect(profile().querySelector('[data-kind=empty]')!.textContent).toBe('其中空串 1');
    expect(options()).toHaveLength(4);
    clickProfile('[data-kind=null]');
    expect(profile()).toBeNull();
    expect(pinned()[0].textContent).toContain('x #2');
    expect(search().value).toBe('0');
    expect(action('extract').textContent).toContain('1 行');
    expect(cell(1, 2).textContent).toBe('null');
    action('reset').click();
    expect(pinned()).toHaveLength(0);
    expect(action('extract').textContent).toContain('6 行');
  });

  it('取值按频次筛选，换行和超长文本从原始值反查，不依赖预览控件', () => {
    const text = 'a'.repeat(1500) + '\r\n<img src=x>\u202e';
    open(JSON.stringify([{ x: 'other' }, { x: text }, { x: text }, { x: 'OTHER' }, { x: text.replace('\r', '') }]));
    action('profile').click();
    expect(profile().querySelector('img')).toBeNull();
    expect(profile().textContent).not.toContain('\u202e');
    setProfile('.profile__filters select', 'single');
    expect(options()).toHaveLength(3);
    setProfile('.profile__filters input', 'OtHer');
    expect(options()).toHaveLength(2);
    setProfile('.profile__filters select', 'repeated');
    expect(profile().querySelector<HTMLButtonElement>('.profile__apply')!.disabled).toBe(true);
    setProfile('.profile__filters input', 'img');
    expect(options()).toHaveLength(1);
    expect(profile().querySelector('pre')!.textContent).toContain('截短');
    options()[0].textContent = '"other"';
    profile().querySelector('pre')!.textContent = '"other"';
    clickProfile('.profile__apply');
    expect(pinned()).toHaveLength(1);
    expect(action('extract').textContent).toContain('2 行');
    action('extract').click();
    expect(JSON.parse(preview())).toEqual([{ x: text }, { x: text }]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('值列表分页有界，键盘反查最后一项并可回到原始行', () => {
    open(JSON.stringify(Array.from({ length: 77 }, (_, key) => ({ key }))));
    action('profile').click();
    expect(options()).toHaveLength(32);
    const list = profile().querySelector<HTMLElement>('.profile__list')!;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(options()).toHaveLength(13);
    expect(profile().querySelector('nav span')!.textContent).toBe('3 / 3');
    expect(list.getAttribute('aria-activedescendant')).toBe('profile-value-76');
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(selected()).toBe('76');
    action('locate').click();
    expect(editorSelection()).toBe('76');
  });

  it('仅有容器时可以按类型查看。原文切换后不再向旧表格叠加条件', () => {
    open('[{"x":{"ok":true}},{"x":[]},{}]');
    action('profile').click();
    expect(options()).toHaveLength(0);
    expect(profile().querySelector('.profile__empty')!.textContent).toContain('容器');
    app.setInput('[{"x":1}]');
    clickProfile('[data-kind=object]');
    expect(pinned()).toHaveLength(0);
    expect(profile().querySelector('.profile__hint')!.textContent).toContain('变化');
    expect(action('extract').disabled).toBe(true);
  });
});

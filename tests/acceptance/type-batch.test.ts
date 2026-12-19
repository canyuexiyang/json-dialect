// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import '../setup/cm6-jsdom.js';
import '../setup/dialog-jsdom.js';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import type { EditorHandle } from '../../src/ui/editor.js';

let app: AppController;
let editors: { in: EditorHandle; out: EditorHandle };

beforeEach(async () => {
  document.body.innerHTML = '<main id="app"></main>';
  app = new AppController(mountShell('panel'), { surface: 'panel' });
  await app.init('', { compact: true });
  app.switchTab('convert');
  app.setTarget('json');
  editors = app as unknown as typeof editors;
});
afterEach(() => {
  editors.in.destroy();
  editors.out.destroy();
  document.body.innerHTML = '';
});

const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = (selector: string) => find(selector).click();
function change(selector: string, value: string): void {
  const el = find<HTMLSelectElement>(selector);
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function search(expression: string) {
  const input = find<HTMLInputElement>('.type-batch__filter input');
  input.value = expression;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}
const apply = () => find<HTMLButtonElement>('.type-batch__apply');
const rows = () => document.querySelectorAll('.type-batch__list li');

it('从折叠面板按指定路径整批调整，完整恢复前一次单独覆盖，仅改变输出', () => {
  const text = '{orders=[{id=0012},{id=0014}],id=0034}';
  app.setInput(text);
  change('[data-path="/orders/0/id"] .typedrop', 'null');
  const before = app.output;
  click('.typepanel__batch');
  change('.type-batch__scope', 'path');
  search('$.orders[*].id');
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain('null→"0012"');
  expect(app.output).toBe(before);
  apply().click();
  expect(app.input).toBe(text);
  expect(JSON.parse(app.output)).toEqual({ orders: [{ id: '0012' }, { id: '0014' }], id: 34 });
  expect(find('.typepanel__head').textContent).toContain('已覆盖 2/3');
  click('.typepanel__undo');
  expect(app.output).toBe(before);
  expect(find('.typepanel__undo').hidden).toBe(true);
});

it('错误项阻止整批，筛选原类型后只保留可应用范围', () => {
  app.setInput('[{"id":"A"},{"id":null},{"id":true}]');
  const before = app.output;
  click('.typepanel__batch');
  change('.type-batch__target', 'number');
  search('id');
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain('无法转换');
  expect(apply().disabled).toBe(true);
  apply().click();
  expect(app.output).toBe(before);
  change('.type-batch__inferred', 'boolean');
  expect(apply().disabled).toBe(false);
  expect(rows()).toHaveLength(1);
  expect(find('.type-batch__summary').textContent).toContain('已筛掉 2');
  apply().click();
  expect(JSON.parse(app.output)).toEqual([{ id: 'A' }, { id: null }, { id: 1 }]);
});

it('重复键序号逐级展示，按精确原值定位，批量预览及输入都不丢重复目标', () => {
  const text = '{"root":{"id":1,"id":2},\r\n"root":{"id":3,"id":4}}';
  app.setInput(text);
  const paths = Array.from(document.querySelectorAll('.typepanel__path')).map(p => p.textContent);
  expect(new Set(paths).size).toBe(4);
  expect(paths[2]).toContain('2/2 › 1/2');
  click('.typepanel__head');
  click('[data-path="/root#1/id"] .typepanel__field');
  expect(editors.in.getSelectedText()).toBe('3');
  click('.typepanel__batch');
  search('id');
  expect(rows()).toHaveLength(4);
  apply().click();
  expect(app.output.replace(/\s/g, '')).toBe('{"root":{"id":"1","id":"2"},"root":{"id":"3","id":"4"}}');
});

it('Java 字段从解码位置映射到正确原文，Alt+E 定位失败项，撤销后恢复', () => {
  const source = JSON.stringify('{"id":"a","id":"b"}');
  app.setInput(source);
  change('[data-path="/id#1"] .typedrop', 'number');
  expect(app.output).toBe('');
  expect(find('.typepanel__row.is-invalid')?.dataset.path).toBe('/id#1');
  expect(find('#statusMsg').textContent).toContain('Java 解码后');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', altKey: true, bubbles: true }));
  expect(editors.in.getSelectedText()).toBe('\\"b\\"');
  click('.typepanel__undo');
  expect(app.output).toContain('"id": "b"');
  expect(document.querySelector('.typepanel__row.is-invalid')).toBeNull();
});

it('原推断类型变化导致的错误即使位于筛选外也自动翻页，可就地恢复推断', () => {
  const values = Array.from({ length: 65 }, (_, i) => i);
  app.setInput(JSON.stringify(values));
  click('.typepanel__batch');
  change('.type-batch__scope', 'path');
  change('.type-batch__target', 'number');
  search('$[-1]');
  apply().click();
  const filter = find<HTMLInputElement>('.typepanel__search');
  filter.value = '$[1]';
  filter.dispatchEvent(new Event('input'));
  app.setInput(JSON.stringify([...values.slice(0, -1), 'no']));
  expect(filter.value).toBe('');
  expect(find('.typepanel__page').textContent).toBe('4/4');
  expect(find('.typepanel__row.is-invalid')?.dataset.path).toBe('/64');
  expect(find('.typepanel__undo').hidden).toBe(true);
  change('.is-invalid .typedrop', 'infer');
  expect(JSON.parse(app.output)[64]).toBe('no');
});

it('旧预览和输入中的待查条件不能提交，翻页与关闭不会泄漏到下一份文档', () => {
  app.setInput(JSON.stringify(Array.from({ length: 18 }, (_, id) => ({ id }))));
  click('.typepanel__batch');
  search('id');
  expect(rows()).toHaveLength(12);
  click('.type-batch__pager button:last-child');
  expect(rows()).toHaveLength(6);
  const query = find<HTMLInputElement>('.type-batch__filter input');
  query.value = 'missing';
  query.dispatchEvent(new Event('input'));
  expect(apply().disabled).toBe(true);
  expect(rows()).toHaveLength(0);
  search('id');
  expect(rows()).toHaveLength(12);
  app.setInput('{"id":55}');
  apply().click();
  expect(find('.type-batch__summary').textContent).toContain('已变化');
  expect(app.output).toBe('{"id": 55}');
  click('.type-batch header button');
  click('.typepanel__batch');
  expect(find<HTMLInputElement>('.type-batch__filter input').value).toBe('');
});

it('恢复推断和清除覆盖都能撤销。换工作区后保留覆盖，清除撤销记录', () => {
  app.setInput('{"a":1,"b":true}');
  click('.typepanel__batch');
  change('.type-batch__scope', 'all');
  apply().click();
  const manual = app.output;
  expect(manual).toBe('{"a": "1", "b": "true"}');
  click('.typepanel__batch');
  change('.type-batch__scope', 'overrides');
  change('.type-batch__target', 'infer');
  apply().click();
  expect(JSON.parse(app.output)).toEqual({ a: 1, b: true });
  click('.typepanel__undo');
  expect(app.output).toBe(manual);
  click('#typePanel > button:last-child');
  expect(JSON.parse(app.output)).toEqual({ a: 1, b: true });
  click('.typepanel__undo');
  expect(app.output).toBe(manual);
  app.switchTab('format');
  app.switchTab('convert');
  expect(app.output).toBe(manual);
  expect(find('.typepanel__undo').hidden).toBe(true);
});

import { ESCAPE_LABEL, VISIBLE_ESCAPE_STYLES, type EscapeStyle } from '../core/escapeText.js';
import { MAX_ESCAPE_STEPS, type EscapeStep } from '../core/escapeSteps.js';
import { makeButton } from './dialogs.js';

const decode = (style: EscapeStyle): EscapeStep => ({ style, dir: 'decode', options: { stripQuotes: true } });
const encode = (style: EscapeStyle): EscapeStep => ({ style, dir: 'encode', options: {} });

function selector(label: string, key: string): HTMLSelectElement {
  const control = document.createElement('select');
  control.className = 'tool-field step-editor__' + key;
  control.setAttribute('aria-label', label);
  return control;
}

function toggle(label: string, checked: boolean, onChange: (value: boolean) => void): HTMLLabelElement {
  const wrapper = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  wrapper.append(input, label);
  return wrapper;
}

export function createStepEditor(
  host: HTMLElement, initial: EscapeStep, demo: boolean, onEdit: (count: number) => void,
) {
  const presets = [
    { name: '当前转义设置', build: () => [{ ...initial, options: { ...initial.options } }] },
    { name: 'URL → Base64 → JSON 解码', build: () => [decode('url'), decode('base64'), decode('json')] },
    { name: '表单值 → Base64url 解码', build: () => [decode('form'), decode('base64url')] },
    { name: '去掉两层 JSON 转义', build: () => [decode('json'), decode('json')] },
    { name: 'JSON → Base64 → URL 编码', build: () => [
      { ...encode('json'), options: { wrapQuotes: true } }, encode('base64'), encode('url'),
    ] },
  ];
  const preset = selector('载入预设步骤', 'preset');
  preset.add(new Option('自定义步骤', '', false, false));
  preset.options[0].disabled = true;
  for (const [index, item] of presets.entries()) preset.add(new Option(item.name, String(index)));
  preset.value = demo ? '1' : '0';
  let steps = presets[Number(preset.value)].build();
  const list = document.createElement('ol');
  list.className = 'step-editor__list';
  list.setAttribute('aria-label', '执行顺序');
  const controls = document.createElement('div');
  controls.className = 'step-editor__controls';
  const add = makeButton('＋ 添加一步', 'btn btn--ghost step-editor__add');
  controls.append(preset, add);
  host.append(controls, list);

  function changed(custom = true): void {
    if (custom) preset.value = '';
    add.disabled = steps.length >= MAX_ESCAPE_STEPS;
    list.querySelector('.is-error')?.classList.remove('is-error');
    onEdit(steps.length);
  }

  function rebuild(focus?: number): void {
    list.replaceChildren();
    for (const [index, step] of steps.entries()) list.append(rowFor(index, step));
    if (focus !== undefined) list.children[focus]?.querySelector('select')?.focus();
  }

  function rowFor(index: number, step: EscapeStep): HTMLElement {
    const row = document.createElement('li');
    const id = '第 ' + (index + 1) + ' 步';
    const order = document.createElement('strong');
    order.textContent = String(index + 1);
    const style = selector(id + '风格', 'style');
    for (const name of VISIBLE_ESCAPE_STYLES) {
      const label = name === 'json' ? 'JSON / Java' : name === 'form' ? '表单值' : ESCAPE_LABEL[name];
      style.add(new Option(label, name));
    }
    style.value = step.style === 'java' ? 'json' : step.style;
    const dir = selector(id + '方向', 'dir');
    dir.add(new Option('解码', 'decode'));
    dir.add(new Option('编码', 'encode'));
    dir.value = step.dir;
    const up = makeButton('↑', 'btn btn--ghost step-editor__up');
    const down = makeButton('↓', 'btn btn--ghost step-editor__down');
    const remove = makeButton('×', 'btn btn--ghost step-editor__remove');
    for (const [control, verb] of [[up, '上移'], [down, '下移'], [remove, '删除']] as const) {
      control.title = verb + id;
      control.setAttribute('aria-label', control.title);
    }
    up.disabled = index === 0;
    down.disabled = index + 1 === steps.length;
    remove.disabled = steps.length === 1;
    function move(to: number): void {
      steps.splice(index, 1);
      steps.splice(to, 0, step);
      rebuild(to);
      changed();
    }
    up.addEventListener('click', () => move(index - 1));
    down.addEventListener('click', () => move(index + 1));
    remove.addEventListener('click', () => {
      steps.splice(index, 1);
      rebuild(Math.min(index, steps.length - 1));
      changed();
    });

    const flags = document.createElement('div');
    flags.className = 'step-editor__flags';
    const { options } = step;
    const wrap = toggle('包裹外层引号', !!options.wrapQuotes, value => { options.wrapQuotes = value; changed(); });
    const strip = toggle('去除外层引号', options.stripQuotes !== false, value => { options.stripQuotes = value; changed(); });
    const strict = toggle('严格 JSON', !!options.strictJson, value => { options.strictJson = value; changed(); });
    flags.append(wrap, strip, strict);
    function sync(): void {
      wrap.hidden = step.dir !== 'encode';
      strip.hidden = step.dir !== 'decode';
      strict.hidden = strip.hidden || (step.style !== 'json' && step.style !== 'java');
    }
    style.addEventListener('change', () => { step.style = style.value as EscapeStyle; sync(); changed(); });
    dir.addEventListener('change', () => { step.dir = dir.value === 'encode' ? 'encode' : 'decode'; sync(); changed(); });
    sync();
    row.append(order, style, dir, up, down, remove, flags);
    return row;
  }

  preset.addEventListener('change', () => {
    steps = presets[Number(preset.value)].build();
    rebuild();
    changed(false);
  });
  add.addEventListener('click', () => {
    if (steps.length >= MAX_ESCAPE_STEPS) return;
    steps.push(steps.at(-1)?.dir === 'encode' ? encode('url') : decode('json'));
    rebuild(steps.length - 1);
    changed();
  });
  rebuild();
  return {
    preset,
    steps: () => steps,
    markFailed(number: number) {
      const row = list.children[number - 1];
      if (!row) return;
      row.classList.add('is-error');
      row.scrollIntoView?.({ block: 'nearest' });
    },
    clearError() { list.querySelector('.is-error')?.classList.remove('is-error'); },
  };
}

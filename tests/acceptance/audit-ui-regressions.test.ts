// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../setup/cm6-jsdom.js';
import { highlightingFor, language } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { EditorState } from '@codemirror/state';
import { AppController } from '../../src/ui/controller.js';
import { mountShell } from '../../src/ui/shell.js';
import { createEditor } from '../../src/ui/editor.js';
import { writeSession } from '../../src/ui/sessionState.js';

async function setup() {
  document.body.innerHTML='<main id="app"></main>';
  const dom=mountShell('panel'); const app=new AppController(dom,{surface:'panel'});
  await app.init('',{compact:false});return {dom,app};
}
function changeType(dom:ReturnType<typeof mountShell>, type:string) {
  const sel=dom.typePanel.querySelector('select')!;sel.value=type;sel.dispatchEvent(new Event('change'));
}
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();document.body.innerHTML='';});

describe('审查回归：用户操作与状态',()=>{
  it('日志前缀剥离后按原输入位置定位键', async () => {
    const { app, dom } = await setup();
    const text = 'INFO service {"field":123}';
    app.setInput(text);
    document.querySelector<HTMLButtonElement>('#prefixHintBox button')!.click();
    const { in: input } = app as unknown as { in: ReturnType<typeof createEditor> };
    input.view.dispatch({ selection: { anchor: text.indexOf('field') } });
    expect(dom.pathText?.textContent).toBe('$.field');
  });

  it('Esc 保护其他 tab 的内容且按住不触发二次确认', async () => {
    const { app, dom } = await setup();
    const close = vi.fn(async () => {});
    vi.stubGlobal('chrome', { sidePanel: { close }, windows: { getCurrent: async () => ({ id: 1 }) } });
    app.setInput('{"field":123}');
    app.switchTab('escape');
    dom.tabEscape!.focus();
    const press = (repeat = false) => dom.tabEscape!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, repeat }),
    );
    press();
    expect(dom.statusMsg.textContent).toContain('再按一次');
    press(true);
    expect(close).not.toHaveBeenCalled();
    press();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
  });

  it('连续复制在最后一次反馈结束后恢复按钮文案', async () => {
    vi.useFakeTimers();
    const { app, dom } = await setup();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    try {
      app.setInput('{"field":123}');
      dom.btnCopy.click();
      await vi.advanceTimersByTimeAsync(1000);
      dom.btnCopy.click();
      await vi.advanceTimersByTimeAsync(1000);
      expect(dom.copyLabel?.textContent).toBe('已复制');
      await vi.advanceTimersByTimeAsync(1000);
      expect(dom.copyLabel?.textContent).toBe('复制');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('导入文件后保留格式化错误提示', async () => {
    const { dom } = await setup();
    const drop = new Event('drop');
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [
      { name: 'broken.json', size: 7, text: async () => '{"a":1,' },
    ] } });
    dom.editorIn.dispatchEvent(drop);
    await vi.waitFor(() => expect(dom.statusMsg.classList.contains('statusmsg--error')).toBe(true));
  });

  it('处理失败后输出统计与仍然显示的旧结果一致', async () => {
    const { app, dom } = await setup();
    app.setInput('{"field":123}');
    const formatStats = dom.statsOut.textContent;
    app.setInput('{"field":');
    expect(dom.statsOut.textContent).toBe(formatStats);
    expect(dom.staleBadge.hidden).toBe(false);
    expect(dom.btnCopy.disabled).toBe(true);

    app.switchTab('escape');
    app.setEscape('url', 'decode');
    app.setInput('a%20b');
    app.setInput('%xy');
    expect(dom.statsOut.textContent).toBe('行 1 · 字符 3');
    expect(dom.staleBadge.hidden).toBe(false);
  });

  it('从档位按钮打开更多操作时，关闭菜单还焦给该按钮', async () => {
    const { dom } = await setup();
    const chip = document.getElementById('modeChip')!;
    chip.click();
    expect(document.activeElement).toBe(dom.btnFormat);
    dom.btnFormat.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(chip);
    chip.click();
    dom.btnFormat.click();
    expect(document.activeElement).toBe(chip);
  });

  it('空白与报错时都能切换容错',async()=>{
    const {app,dom}=await setup();expect(dom.btnFormat.disabled).toBe(false);
    app.setInput('{"a":1,}');expect(dom.btnFormat.disabled).toBe(false);
    dom.btnFormat.click();expect(JSON.parse(app.output)).toEqual({a:1});
  });
  it('自动识别同步自绘来源文案',async()=>{
    const {app,dom}=await setup();app.setInput("{'a':True}");
    expect(dom.fmtSelect.parentElement?.querySelector('.sel__value')?.textContent).toBe('Python 字面量');
  });
  it('类型覆盖保留目标，并支持清除后再次调整',async()=>{
    const {app,dom}=await setup();app.switchTab('convert');app.setTarget('json');app.setInput('{a=1}');changeType(dom,'string');
    expect(JSON.parse(app.output)).toEqual({a:'1'});expect(dom.btnDownload.textContent).toContain('.json');
    Array.from(dom.typePanel.querySelectorAll('button')).find(b=>b.textContent==='清除覆盖')!.click();
    expect(JSON.parse(app.output)).toEqual({a:1});expect(dom.typePanel.querySelector('select')).not.toBeNull();
  });
  it('删除路径与清空输入都丢弃覆盖',async()=>{
    const {app,dom}=await setup();app.switchTab('convert');app.setTarget('json');app.setInput('{a=1}');changeType(dom,'string');
    app.setInput('{b=2}');app.setInput('{a=3}');expect(JSON.parse(app.output)).toEqual({a:3});
    changeType(dom,'string');app.setInput('');app.setInput('{a=4}');expect(JSON.parse(app.output)).toEqual({a:4});
  });
  it('tab 的输入、锁定和覆盖相互独立且可恢复',async()=>{
    const {app,dom}=await setup();app.setInput('{"x":1}');
    app.switchTab('convert');expect(app.input).toBe('');app.setInput('{a=1}');changeType(dom,'string');
    app.switchTab('escape');expect(app.input).toBe('');app.setInput('hello');
    app.switchTab('format');expect(app.input).toBe('{"x":1}');
    app.switchTab('convert');expect(app.input).toBe('{a=1}');expect(app.output).toContain("'1'");
  });
  it('大文本立即使旧输出不可导出，旧防抖不能覆盖当前内容',async()=>{
    vi.useFakeTimers();const {app,dom}=await setup();app.setInput('{"a":1}');
    const internal=app as unknown as {in:ReturnType<typeof createEditor>};
    // T2=1M（v1.5 / D19）：旧 500k 已低于闸门，测不到「大文本拦截」语义。
    internal.in.setDoc('{"a":2}');internal.in.setDoc('x'.repeat(1000001));
    expect(dom.btnCopy.disabled).toBe(true);expect(dom.btnDownload.disabled).toBe(true);expect(dom.staleBadge.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(400);expect(dom.btnCopy.disabled).toBe(true);
  });
  it('更换输入后日志前缀需重新确认',async()=>{
    const {app}=await setup();app.switchTab('convert');app.setInput('INFO {"a":1}');
    document.querySelector<HTMLButtonElement>('#prefixHintBox button')!.click();expect(app.output).toContain('1');
    app.setInput('INFO {"a":2}');expect(app.output).toBe('');expect(document.querySelector('#prefixHintBox')).not.toBeNull();
    app.setInput('');expect(document.querySelector('#prefixHintBox')).toBeNull();
  });
  it('分隔条小幅拖动不跳跃，键盘向下增大输入区',async()=>{
    const {dom}=await setup();Object.defineProperty(dom.splitter!.parentElement,'clientHeight',{value:1000});
    dom.splitter!.dispatchEvent(new MouseEvent('pointerdown',{clientY:500}));
    window.dispatchEvent(new MouseEvent('pointermove',{clientY:501}));window.dispatchEvent(new Event('pointerup'));
    expect(Number(dom.splitter!.getAttribute('aria-valuenow'))).toBeCloseTo(50.1,0);
    dom.splitter!.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
    expect(Number(dom.splitter!.getAttribute('aria-valuenow'))).toBeGreaterThan(50.1);
  });
  it('自绘下拉可用键盘选择并关闭',async()=>{
    const {dom}=await setup();const trigger=dom.fmtSelect.parentElement!.querySelector('button')!;
    trigger.click();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    expect(dom.fmtSelect.value).toBe('python');expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
  it('错误标记不移动输入光标',()=>{
    const host=document.createElement('div');document.body.appendChild(host);const editor=createEditor(host,{doc:'abc\nxyz'});
    editor.view.dispatch({selection:{anchor:6}});editor.highlightLine(1);expect(editor.view.state.selection.main.anchor).toBe(6);editor.destroy();
  });
  it('关闭语法着色后保留语言和光标', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = createEditor(host, { doc: '{"a":1}', lang: 'json' });
    const { view } = editor;
    expect(highlightingFor(view.state, [tags.number])).toBeTruthy();
    const parser = view.state.facet(language);
    view.dispatch({ selection: { anchor: 3 } });
    editor.setHighlight(false);
    expect(highlightingFor(view.state, [tags.number])).toBeNull();
    expect(view.state.facet(language)).toBe(parser);
    expect(view.state.selection.main.anchor).toBe(3);
    editor.destroy();
  });
  it('复制失败不解除只读',async()=>{
    const {app,dom}=await setup();app.setInput('{"a":1}');dom.btnCopy.click();await Promise.resolve();await Promise.resolve();
    const internal=app as unknown as {out:ReturnType<typeof createEditor>};expect(internal.out.view.state.facet(EditorState.readOnly)).toBe(true);
  });
  it('session 写入永不 settle 也会结束',async()=>{
    vi.useFakeTimers();vi.stubGlobal('chrome',{storage:{session:{set:()=>new Promise(()=>{})}}});
    const promise=writeSession({input:'secret'});await vi.advanceTimersByTimeAsync(1600);expect(await promise).toBe(false);
  });
});

it('类型覆盖失败仍可直接纠正',async()=>{
  const {app,dom}=await setup();app.switchTab('convert');app.setTarget('json');app.setInput('{a=hello}');changeType(dom,'number');
  expect(app.output).toBe('');expect(dom.btnCopy.disabled).toBe(true);expect(dom.typePanel.hidden).toBe(false);
  changeType(dom,'infer');expect(JSON.parse(app.output)).toEqual({a:'hello'});
});
it('迟到偏好不会覆盖当前操作',async()=>{
  let resolve!:(value:unknown)=>void;
  vi.stubGlobal('chrome',{storage:{local:{get:()=>new Promise(r=>{resolve=r;}),set:async()=>{}}}});
  document.body.innerHTML='<main id="app"></main>';const dom=mountShell('panel');const app=new AppController(dom);
  await app.init();app.switchTab('escape');app.setInput('current');
  resolve({'json-dialect-prefs':{tab:'format',escapeDir:'decode'}});await Promise.resolve();await Promise.resolve();await Promise.resolve();
  expect(app.currentTab).toBe('escape');expect(app.currentEscapeDir).toBe('encode');expect(app.input).toBe('current');
});
it('迁移保留非当前 tab 的工作区',async()=>{
  const {app,dom}=await setup();app.setInput('{"x":1}');app.switchTab('convert');app.setInput('{a=1}');
  let saved:Record<string,unknown>={};
  vi.stubGlobal('chrome',{runtime:{getURL:(p:string)=>p},storage:{session:{set:async(value:Record<string,unknown>)=>{saved=value;},remove:async()=>{}},local:{set:async()=>{}}}});
  vi.spyOn(window,'open').mockReturnValue(window);dom.enlarge!.click();
  await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();
  const session=Object.values(saved)[0] as {workspaces:{format:{input:string}}};
  expect(session.workspaces.format.input).toBe('{"x":1}');
});
it('不同会话交接互不覆盖且读后清除',async()=>{
  const {consumeSession}=await import('../../src/ui/sessionState.js');
  const data:Record<string,unknown>={};vi.stubGlobal('chrome',{storage:{session:{set:async(value:Record<string,unknown>)=>{Object.assign(data,value);},get:async(key:string)=>({[key]:data[key]}),remove:async(key:string)=>{delete data[key];}}}});
  await Promise.all([writeSession({input:'first'},'one'),writeSession({input:'second'},'two')]);
  expect((await consumeSession('one'))?.input).toBe('first');expect((await consumeSession('two'))?.input).toBe('second');expect(Object.keys(data)).toHaveLength(0);
});
it('标签页打开失败保留侧边栏与输入',async()=>{
  const {app,dom}=await setup();app.setInput('{"a":1}');const close=vi.fn();
  vi.stubGlobal('chrome',{runtime:{getURL:(p:string)=>p},sidePanel:{close},storage:{session:{set:async()=>{},remove:async()=>{}}}});
  vi.spyOn(window,'open').mockReturnValue(null);dom.enlarge!.click();
  for(let i=0;i<12;i++) await Promise.resolve();
  expect(close).not.toHaveBeenCalled();expect(app.input).toBe('{"a":1}');expect(dom.statusMsg.textContent).toContain('未能打开');
});

describe('审查回归：继承与刷新快照',()=>{
  it('继承到转义 tab 时输入区不残留高亮/折叠语言档',async()=>{
    document.body.innerHTML='<main id="app"></main>';
    const dom=mountShell('panel');const app=new AppController(dom,{surface:'tab'});
    await app.init("{'a': 1}",{tab:'escape'});
    const internal=app as unknown as {in:ReturnType<typeof createEditor>};
    expect(internal.in.view.state.facet(language)).toBeNull();
    expect(dom.tabEscape?.getAttribute('aria-selected')).toBe('true');
  });
  it('判定条更新文案但保留 LED 状态灯',async()=>{
    const {app,dom}=await setup();
    expect(dom.fmtLabel.querySelector('.detectbar__led')).not.toBeNull();
    app.setInput("{'a': 1}");
    expect(dom.fmtLabel.querySelector('.detectbar__led')).not.toBeNull();
    expect(dom.fmtLabel.textContent).toContain('Python 字面量');
    app.setInput('');
    expect(dom.fmtLabel.querySelector('.detectbar__led')).not.toBeNull();
    expect(dom.fmtLabel.textContent).toContain('待输入');
  });
  it('刷新快照导出当前 tab 与各工作区的最新输入',async()=>{
    const {app}=await setup();app.setInput('{"x":1}');
    app.switchTab('escape');app.setInput('hello');
    const snapshot=app.snapshotState();
    expect(snapshot.tab).toBe('escape');
    expect(app.input).toBe('hello');
    expect(snapshot.workspaces?.format?.input).toBe('{"x":1}');
    expect(snapshot.workspaces?.escape?.input).toBe('hello');
  });
});

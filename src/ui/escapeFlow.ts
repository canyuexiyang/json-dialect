import { escapeFrame, runEscapeSteps, type EscapeRun, type EscapeStep } from '../core/escapeSteps.js';
import { sourceCoordinates } from '../core/path.js';
import { ESCAPE_LABEL } from '../core/escapeText.js';
import { createDialog, makeButton } from './dialogs.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { downloadFile, timestamp } from './download.js';
import { startProcessJob } from './processJob.js';
import { createStepEditor } from './stepEditor.js';
import './escapeFlow.css';

const EXAMPLE = 'IntcIm5hbWVcIjpcIuW8oOS4iVwiLFwiaWRcIjo5MDA3MTk5MjU0NzQwOTkzfSI%3D';
const STALE = '转义区输入已改变，请关闭后重新打开';

interface FlowSource {
  text: string;
  initial: EscapeStep;
  current(): boolean;
  sendToFormat(text: string): void;
}

export function openEscapeFlow(source: FlowSource, trigger?: HTMLElement): void {
  const dialog = createDialog('tool-dialog escape-flow', '多步转义', trigger);
  const { el } = dialog;
  const demo = !source.text;
  const input = source.text || EXAMPLE;
  const initial = escapeFrame(input);
  el.innerHTML = '<header class="tool-dialog__head"><h2>多步转义</h2></header>' +
    '<div class="escape-flow__body">' +
      '<div class="escape-flow__plan"><p></p><div class="step-editor"></div>' +
        '<div class="escape-flow__run"></div></div>' +
      '<div class="escape-flow__result">' +
        '<div class="escape-flow__view"><select class="tool-field" aria-label="查看步骤结果"></select><span></span></div>' +
        '<p class="escape-flow__note"></p>' +
        '<textarea class="tool-field" aria-label="文本预览" readonly spellcheck="false"></textarea>' +
        '<div class="escape-flow__feedback"><p role="status"></p></div>' +
      '</div></div>' +
    '<footer class="tool-dialog__foot"></footer>';
  el.querySelector('.escape-flow__plan p')!.textContent = demo
    ? '示例输入 · 从 URL 和 Base64 还原 JSON。'
    : '按顺序处理转义区原文，最多 8 步。原文保持不变。';
  const close = makeButton('关闭');
  close.addEventListener('click', () => dialog.dismiss());
  el.querySelector('header')!.append(close);
  const run = makeButton('', 'btn btn--primary escape-flow__start');
  run.title = '执行所有步骤（Ctrl/Cmd+Enter）';
  const stop = makeButton('停止', 'btn btn--ghost escape-flow__stop');
  el.querySelector('.escape-flow__run')!.append(stop, run);
  const frame = el.querySelector<HTMLSelectElement>('.escape-flow__view select')!;
  const count = el.querySelector<HTMLElement>('.escape-flow__view span')!;
  const note = el.querySelector<HTMLElement>('.escape-flow__note')!;
  const preview = el.querySelector('textarea')!;
  const status = el.querySelector<HTMLElement>('[role=status]')!;
  const locate = makeButton('定位问题', 'btn btn--ghost btn--xs escape-flow__locate');
  el.querySelector('.escape-flow__feedback')!.append(locate);
  const send = makeButton('送到格式化', 'btn btn--ghost escape-flow__send');
  send.title = '替换格式化页的输入，可在该页撤销';
  const download = makeButton('下载', 'btn escape-flow__download');
  const copy = makeButton('复制结果', 'btn btn--primary escape-flow__copy');
  el.querySelector('footer')!.append(send, download, copy);

  let version = 0;
  let result: EscapeRun | undefined;
  let cancel: (() => void) | undefined;
  const editor = createStepEditor(el.querySelector('.step-editor')!, source.initial, demo, () => reset());

  function message(text: string, error = false): void {
    status.textContent = text;
    status.classList.toggle('is-error', error);
  }

  function setRunning(busy: boolean): void {
    const moveFocus = document.activeElement === (busy ? run : stop);
    run.disabled = busy;
    stop.hidden = !busy;
    if (moveFocus) (busy ? stop : run).focus({ preventScroll: true });
    el.setAttribute('aria-busy', String(busy));
  }

  function updateView(): void {
    const index = frame.selectedIndex;
    const item = result?.frames[index] ?? initial;
    const last = !!result && index === result.frames.length - 1;
    const ready = !!result?.ok && last;
    const clipped = item.excerpt.length < item.units;
    const excerpt = item.offset ? '仅预览问题附近' : '仅预览开头';
    preview.value = item.excerpt;
    preview.scrollTop = 0;
    count.textContent = item.chars + ' 字符';
    note.textContent = [item.note, clipped ? excerpt : ''].filter(Boolean).join(' · ');
    note.hidden = !note.textContent;
    copy.disabled = send.disabled = !ready || !result?.output;
    download.disabled = !ready;
    locate.hidden = !last || !result || result.ok || !result.range;
    if (result?.ok) {
      if (!last) message('当前为过程预览，选择最终结果后可导出。');
      else if (!result.output) message('最终结果为空字符串，可下载空文件。');
      else message(clipped ? '已完成，导出包含完整结果。' : '已完成全部 ' + index + ' 步。');
    } else if (result) {
      const pos = result.range;
      message('第 ' + result.failedAt + ' 步失败' + (pos ? ' · 第 ' + pos.line + ' 行第 ' + pos.col + ' 列' : '')
        + ' · ' + result.error, true);
    }
  }

  function refreshFrames(): void {
    frame.replaceChildren(new Option(demo ? '示例输入' : '转义区原文', '0'));
    const steps = editor.steps();
    if (result) {
      for (let i = 1; i < result.frames.length; i++) {
        const step = steps[i - 1];
        const label = ESCAPE_LABEL[step.style === 'java' ? 'json' : step.style];
        const last = i === result.frames.length - 1;
        const prefix = last ? result.ok ? '结果 · ' : '问题输入 · ' : '';
        const direction = step.dir === 'decode' ? '解码' : '编码';
        frame.add(new Option(prefix + i + '. ' + label + ' ' + direction, String(i)));
      }
    }
    frame.selectedIndex = frame.options.length - 1;
    frame.disabled = frame.options.length === 1;
    updateView();
  }

  function abort(): void {
    version++;
    cancel?.();
    cancel = undefined;
  }

  function reset(hint = '预览原文。编辑步骤后，点击执行。', error = false): void {
    abort();
    result = undefined;
    setRunning(false);
    editor.clearError();
    run.textContent = '执行 ' + editor.steps().length + ' 步';
    refreshFrames();
    message(hint, error);
  }

  function available(): boolean {
    if (!el.open) return false;
    if (!source.current()) { reset(STALE, true); run.disabled = true; return false; }
    return true;
  }

  function execute(): void {
    if (!available() || run.disabled) return;
    reset('正在处理…');
    setRunning(true);
    const seq = version;
    const steps = editor.steps();
    const fail = (reason: string) => {
      if (seq === version && el.open) reset(reason, true);
    };
    const done = (data: EscapeRun) => {
      if (seq !== version || !available()) return;
      if (!data?.frames?.length || data.frames.length > steps.length + 1 || typeof data.output !== 'string' ||
        (data.ok && data.frames.length !== steps.length + 1)) {
        fail('步骤结果不完整，请重试。');
        return;
      }
      cancel = undefined;
      result = data;
      setRunning(false);
      if (!data.ok) editor.markFailed(data.failedAt);
      refreshFrames();
    };
    // 连续编码可能令很小的输入膨胀多次。始终优先使用可停止的本地线程。
    cancel = startProcessJob({ kind: 'steps', text: input, steps }, response => {
      if (response.kind === 'steps') done(response.result);
      else fail('步骤结果不匹配，请重试。');
    }, fail);
    if (!cancel) done(runEscapeSteps(input, steps));
  }

  function finalOutput(): string | undefined {
    if (!available() || !result?.ok || frame.selectedIndex !== result.frames.length - 1) return;
    return result.output;
  }

  frame.addEventListener('change', updateView);
  preview.addEventListener('copy', event => {
    if (!event.clipboardData || preview.selectionStart === preview.selectionEnd) return;
    const text = (result?.frames[frame.selectedIndex] ?? initial).excerpt;
    const positions = sourceCoordinates(text);
    const from = positions.toSource(preview.selectionStart);
    const to = positions.toSource(preview.selectionEnd);
    event.clipboardData.setData('text/plain', text.slice(from, to));
    event.preventDefault();
  });
  run.addEventListener('click', execute);
  stop.addEventListener('click', () => { reset('已停止，原文与步骤均保留。'); run.focus(); });
  locate.addEventListener('click', () => {
    if (!available() || !result || result.ok || !result.range) return;
    const item = result.frames.at(-1)!;
    const coords = sourceCoordinates(item.excerpt);
    const { start, end } = result.range;
    preview.focus();
    preview.setSelectionRange(coords.toEditor(start - item.offset), coords.toEditor(end - item.offset));
  });
  copy.addEventListener('click', async () => {
    const output = finalOutput();
    if (!output) return;
    const seq = version;
    const copied = await copyText(output);
    if (seq !== version || finalOutput() !== output) return;
    if (copied.ok) message('已复制完整结果');
    else openStructureCopy(output, '复制最终结果', copy);
  });
  download.addEventListener('click', () => {
    const output = finalOutput();
    if (output !== undefined) downloadFile([output], 'json-dialect-steps-' + timestamp() + '.txt', 'text/plain', el);
  });
  send.addEventListener('click', () => {
    const output = finalOutput();
    if (!output) return;
    dialog.dismiss();
    source.sendToFormat(output);
  });
  dialog.dismiss = () => { abort(); dialog.close(); };
  el.addEventListener('close', abort, { once: true });
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      execute();
    }
  });
  reset();
  dialog.show(editor.preset);
}

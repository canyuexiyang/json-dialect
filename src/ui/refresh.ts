import type { AppController } from './controller.js';
import { makeButton } from './dialogs.js';
import { openInputFiles } from './inputFiles.js';
import { refreshJob } from './refreshJob.js';
import { MAX_REFRESH_UNITS, MAX_RESTORE_BYTES, sameInputs, sourceUnits, updateSettings } from './refreshCodec.js';
import { storeRefresh, type RefreshRead } from './refreshStorage.js';
import { safeSnapshot, type RefreshSnapshot } from './stateValidation.js';

function createNotice(root: HTMLElement, app: AppController) {
  const notice = document.createElement('div');
  notice.className = 'refresh-status';
  notice.id = 'refreshStatus';
  notice.hidden = true;
  const label = document.createElement('span');
  label.setAttribute('role', 'status');
  const save = makeButton('下载原文', 'btn btn--xs');
  save.addEventListener('click', () => openInputFiles(() => app.snapshotState(), save));
  const close = makeButton('×', 'btn btn--ghost btn--xs');
  close.setAttribute('aria-label', '关闭刷新提示');
  close.addEventListener('click', () => { notice.hidden = true; });
  notice.append(label, save, close);
  root.querySelector('.topbar')!.after(notice);
  return (state: string, message = '', canSave = false) => {
    const unchanged = notice.dataset.state === state && message === label.textContent;
    notice.dataset.state = state;
    save.hidden = !canSave;
    if (unchanged) return;
    label.textContent = message;
    notice.hidden = !message;
  };
}

/**
 * 仅在独立标签页启用。编辑期间所有准备工作只在内存中完成。
 * pagehide 只能做同步写入，因此预先处理可能超过配额的快照，写前再次逐字段核对。
 */
export function guardRefresh(root: HTMLElement, app: AppController, previous: RefreshRead) {
  const notice = createNotice(root, app);
  const unavailable = previous.type === 'unavailable';
  let baseline: RefreshSnapshot | undefined;
  let packed: string | undefined;
  let restoring = previous.type === 'packed' ? previous.payload : undefined;
  let timer: number | undefined;
  let cancel: (() => void) | undefined;
  let queued = false;
  let leaving = false;
  const warn = () => notice('risk', '输入较大，刷新可能无法恢复。建议先下载原文。', true);

  function stop(): void {
    window.clearTimeout(timer);
    cancel?.();
    cancel = undefined;
  }

  function update(): void {
    if (leaving || (restoring && app.canInherit())) return;
    const snapshot = app.snapshotState();
    if (baseline && sameInputs(snapshot, baseline)) return;
    const interrupted = !!restoring;
    restoring = undefined;
    stop();
    baseline = snapshot;
    packed = undefined;
    const size = sourceUnits(snapshot);
    if (size && unavailable) {
      notice('unavailable', '浏览器已禁用会话存储，刷新将丢失工作区输入。', true);
      return;
    }
    if (interrupted) notice('interrupted', '已保留新编辑，未载入先前的刷新快照。', size > 0);
    // 固定设置不到 1 KiB，每个 UTF-16 码元经 JSON 转义最多占 6 个码元。
    if (size * 6 + 1024 <= MAX_REFRESH_UNITS) {
      if (!interrupted) notice('plain');
      return;
    }
    if (size > MAX_RESTORE_BYTES) { warn(); return; }
    if (size >= MAX_REFRESH_UNITS * 0.8) {
      notice('pending', '正在准备大文档恢复数据，现在刷新可能丢失输入。', true);
    } else if (!interrupted) notice('checking');

    timer = window.setTimeout(() => {
      cancel = refreshJob({ type: 'prepare', snapshot }, result => {
        if (leaving || snapshot !== baseline) return;
        cancel = undefined;
        if (result.type === 'packed') {
          packed = result.payload;
          notice('packed');
        } else if (result.type === 'plain') notice('plain');
        else warn();
      });
    }, 450);
  }

  function changed(): void {
    if (queued || leaving) return;
    queued = true;
    queueMicrotask(() => { queued = false; update(); });
  }

  function hide(event: PageTransitionEvent): void {
    if (event.persisted) return;
    leaving = true;
    stop();
    const snapshot = app.snapshotState();
    const payload = restoring && app.canInherit() ? restoring
      : packed && baseline && sameInputs(snapshot, baseline) ? updateSettings(snapshot, packed) : undefined;
    storeRefresh(snapshot, payload);
  }

  window.addEventListener('pagehide', hide);
  if (restoring) {
    notice('restoring', '正在恢复大文档。编辑、切换工作区或更改设置将取消恢复。');
    cancel = refreshJob({ type: 'restore', payload: restoring }, result => {
      if (leaving || !restoring) return;
      cancel = undefined;
      const raw = restoring;
      restoring = undefined;
      const snapshot = result.type === 'restored' ? safeSnapshot(result.snapshot) : null;
      if (!snapshot) {
        notice('invalid', '上次刷新数据不完整或无法解压，未载入。');
        return;
      }
      const current = snapshot.workspaces[snapshot.tab];
      if (!app.inheritFromSession(current.input, { ...snapshot, ...current })) {
        notice('interrupted', '已保留新编辑，未载入先前的刷新快照。', true);
        return;
      }
      // 再次快速刷新时已有一份经过完整验证的快照可用。
      baseline = app.snapshotState();
      if (sameInputs(snapshot, baseline)) {
        packed = raw;
        notice('packed');
      } else {
        baseline = undefined;
        update();
      }
    });
  } else {
    update();
    if (previous.type === 'missed') notice('missed', '上次离页时无法保存完整输入，工作区未恢复。');
    if (previous.type === 'invalid') notice('invalid', '上次刷新数据不完整，未载入。');
  }
  return {
    changed,
    destroy() { leaving = true; stop(); window.removeEventListener('pagehide', hide); },
  };
}

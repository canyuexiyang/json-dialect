/**
 * 独立页同步挂载，交接只补充尚未编辑的工作区。
 * 刷新恢复限定于当前标签页的 sessionStorage，不持久化类型覆盖或编辑历史。
 */
import { AppController, type InheritedState } from './controller.js';
import { mountShell } from './shell.js';
import { acknowledgeSession, consumeSession } from './sessionState.js';

const REFRESH_KEY = 'json-dialect-refresh-snapshot';

function takeSnapshot(): InheritedState | undefined {
  try {
    const raw = sessionStorage.getItem(REFRESH_KEY);
    if (!raw) return;
    // 先消费，防止下次卸载超额后又恢复更早的输入。
    sessionStorage.removeItem(REFRESH_KEY);
    const snapshot = JSON.parse(raw) as InheritedState;
    if (!snapshot?.tab || !snapshot.workspaces) return;
    if (Object.values(snapshot.workspaces).some(w => typeof w?.input !== 'string')) return;
    return snapshot;
  } catch {
    return;
  }
}

async function main(): Promise<void> {
  const id = location.hash.slice(1);
  const saved = takeSnapshot();
  const current = saved?.workspaces?.[saved.tab!];
  const app = new AppController(mountShell('tab'), { surface: 'tab' });
  void app.init(current?.input ?? '', saved ? { ...saved, ...current } : undefined);

  window.addEventListener('pagehide', () => {
    try {
      sessionStorage.setItem(REFRESH_KEY, JSON.stringify(app.snapshotState()));
    } catch {
      // 页面会话存储不可用或超额时，不能让旧快照覆盖本次输入。
      try { sessionStorage.removeItem(REFRESH_KEY); } catch { /* 浏览器禁用存储 */ }
    }
  });

  if (!id) return;
  history.replaceState(null, '', location.pathname);
  const session = await consumeSession(id);
  if (session && app.inheritFromSession(session.input, session)) acknowledgeSession(id);
}

void main();

/**
 * 独立页同步挂载，交接只补充尚未编辑的工作区。
 * 刷新恢复限定于当前标签页的 sessionStorage，不持久化类型覆盖或编辑历史。
 */
import { AppController } from './controller.js';
import { mountShell } from './shell.js';
import { acknowledgeSession, consumeSession } from './sessionState.js';
import { takeRefresh } from './refreshStorage.js';
import { guardRefresh } from './refresh.js';

async function main(): Promise<void> {
  const id = location.hash.slice(1);
  const previous = takeRefresh();
  const saved = previous.type === 'plain' ? previous.snapshot : undefined;
  const current = saved?.workspaces[saved.tab];
  const dom = mountShell('tab');
  let refresh: ReturnType<typeof guardRefresh> | undefined;
  const app = new AppController(dom, { surface: 'tab', workspaceChanged: () => refresh?.changed() });
  void app.init(current?.input ?? '', saved ? { ...saved, ...current } : undefined);
  refresh = guardRefresh(dom.root!, app, previous);

  if (!id) return;
  history.replaceState(null, '', location.pathname);
  const session = await consumeSession(id);
  if (session && app.inheritFromSession(session.input, session)) acknowledgeSession(id);
}

void main();

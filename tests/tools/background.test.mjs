/** 在模拟扩展事件下运行本地构建的后台入口。仅验证注册和恢复行为。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifestUrl = new URL('../../dist/manifest.json', import.meta.url);
const { background } = JSON.parse(readFileSync(manifestUrl, 'utf8'));
const worker = new URL(background.service_worker, manifestUrl);
let instance = 0;

async function start(t, sidePanel) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'chrome', original);
    else delete globalThis.chrome;
  });
  const onInstalled = { addListener: t.mock.fn() };
  const onStartup = { addListener: t.mock.fn() };
  globalThis.chrome = { runtime: { onInstalled, onStartup }, sidePanel };
  // 不同启动互不共享 ESM 模块缓存。
  await import(worker.href + '?start=' + ++instance);
  assert.equal(onInstalled.addListener.mock.callCount(), 1);
  assert.equal(onStartup.addListener.mock.callCount(), 1);
  return {
    install: onInstalled.addListener.mock.calls[0].arguments[0],
    startup: onStartup.addListener.mock.calls[0].arguments[0],
  };
}

test('后台立即设置工具栏行为，安装、更新和浏览器启动时重复设置', async t => {
  const setPanelBehavior = t.mock.fn(async () => {});
  const { install, startup } = await start(t, { setPanelBehavior });
  assert.equal(setPanelBehavior.mock.callCount(), 1);
  await install({ reason: 'install' });
  await install({ reason: 'update' });
  await startup();
  assert.equal(setPanelBehavior.mock.callCount(), 4);
  for (const call of setPanelBehavior.mock.calls) {
    assert.deepEqual(call.arguments, [{ openPanelOnActionClick: true }]);
  }
});

for (const mode of ['同步异常', '异步拒绝', '方法暂缺', '侧栏暂缺']) {
  test('后台启动遇到' + mode + '仍能在后续事件恢复', async t => {
    const failing = () => {
      const error = new Error('暂时不可用');
      if (mode === '同步异常') throw error;
      return Promise.reject(error);
    };
    const panel = mode === '侧栏暂缺' ? undefined : mode === '方法暂缺' ? {} : { setPanelBehavior: failing };
    const { install, startup } = await start(t, panel);
    await install({ reason: 'update' });
    const setPanelBehavior = t.mock.fn(async () => {});
    globalThis.chrome.sidePanel = { setPanelBehavior };
    await startup();
    assert.equal(setPanelBehavior.mock.callCount(), 1);
    assert.deepEqual(setPanelBehavior.mock.calls[0].arguments, [{ openPanelOnActionClick: true }]);
  });
}

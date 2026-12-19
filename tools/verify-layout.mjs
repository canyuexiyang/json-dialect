/** 复验侧栏、小窗口和独立页的控件几何。使用本地 Chromium 和 Puppeteer，无需 axe-core。 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { withBrowser } from './ui-harness.mjs';
import { inspectGeometry } from './browser/geometry.mjs';
import { exercise } from './browser/states.mjs';

const sizes = [
  [320, 360], [320, 480], [320, 500], [320, 780], [360, 376], [364, 620], [380, 640], [396, 580], [500, 440],
  [501, 440], [540, 540], [640, 360], [660, 480], [661, 480], [720, 720], [768, 560], [840, 460],
  [899, 550], [900, 550], [960, 540], [1140, 500], [1280, 720], [1440, 900],
];

// 用故意损坏的布局验证判定器，再检查可滚动区域不会误报。
async function verifyProbe(browser) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html>
    <style>div { width:80px; height:40px; overflow:hidden } button { width:140px; height:90px }</style>
    <div><button>裁切</button></div>
    <button style="height:8px;width:8px;padding:0">小</button>
    <button style="position:fixed;left:-30px;top:-30px">移出视口</button>
    <p style="width:160vw">撑宽页面</p>`);
  const result = await page.evaluate(inspectGeometry);
  assert.equal(result.controls, 3);
  assert.deepEqual(result.issues.map(issue => issue.kind).sort(),
    ['clipX', 'clipY', 'document', 'overflow', 'tiny', 'viewportX', 'viewportY']);
  await page.setContent(`<!doctype html><div style="width:80px;height:40px;overflow:auto">
    <button style="width:140px;height:90px">滚动查看</button></div>`);
  assert.deepEqual(await page.evaluate(inspectGeometry), { controls: 1, issues: [] });
  await page.close();
}

const dir = '.tmp/verify-layout';
fs.mkdirSync(dir, { recursive: true });
const report = [];
let stateNames;
await withBrowser(async (browser, base) => {
  await verifyProbe(browser);
  for (const [index, [width, height]] of sizes.entries()) {
    const dark = index % 2 === 1;
    const names = [];
    const screen = width + 'x' + height;
    console.log('检查', screen, dark ? '深色' : '浅色');
    await exercise(browser, base, { width, height, dark }, async (page, id) => {
      const { controls, issues } = await page.evaluate(inspectGeometry);
      assert.ok(controls, screen + ' ' + id + ' 未检查到任何控件');
      names.push(id);
      report.push({ width, height, dark, id, controls, issues });
      if (issues.length) {
        console.error('✗', screen, id, issues);
        await page.screenshot({ path: dir + '/' + screen + '-' + id + '.png' });
        process.exitCode = 1;
      }
    });
    assert.ok(names.length && new Set(names).size === names.length, '状态名缺失或重复');
    stateNames ??= names;
    assert.deepEqual(names, stateNames, '不同视口检查的状态不一致');
    fs.writeFileSync(dir + '/results.json', JSON.stringify(report, null, 2) + '\n');
  }
});
console.log('布局检查通过', report.filter(r => !r.issues.length).length + '/' + report.length,
  '·', sizes.length, '个视口 ×', stateNames.length, '个状态，详见', dir + '/results.json');

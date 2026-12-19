/**
 * 隐私门禁（AC-34 / AC-35 / AC-36 / AC-49，评审 D-5 建议做成脚本）
 *
 * 断言：
 *  1. manifest 无 host_permissions、无 tabs/activeTab/scripting/cookies/webRequest
 *  2. 源码与产物无 fetch / XMLHttpRequest / sendBeacon / 上报 SDK
 *  3. 产物无外部 CDN 的 <script src> / <link href>
 *  4. 无 chrome.tabs.create（AC-49，必须用 window.open）
 */
import fs from 'node:fs';
import { manifestProblems, resourceProblems } from './extension-policy.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const notes = [];

function readIfExists(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function walk(dir, exts, skip) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (skip.some((s) => full.includes(s))) continue;
    if (entry.isDirectory()) out.push(...walk(full, exts, skip));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

// ---- 1. 源码和构建产物的 manifest 审查（AC-34） ----
function checkManifest(file) {
  const manifestRaw = readIfExists(path.join(root, file));
  if (!manifestRaw?.trim()) {
    failures.push(`${file} 不存在、为空或无法读取`);
    return;
  }
  let m;
  try {
    m = JSON.parse(manifestRaw);
  } catch {
    failures.push(`${file} 不是有效的 JSON`);
    return;
  }
  for (const problem of manifestProblems(m)) failures.push(file + ' ' + problem);
  notes.push(file + ' 权限 ' + JSON.stringify(m?.permissions));
  return manifestRaw;
}
const source = checkManifest('manifest.json');
const built = checkManifest('dist/manifest.json');
if (source !== built) failures.push('源码与产物清单不一致，请重新构建');

function checkResources(files, label) {
  for (const file of files) {
    const text = readIfExists(file);
    if (text === null) failures.push(path.relative(root, file) + ' 无法读取');
    else for (const problem of resourceProblems(text)) {
      failures.push(path.relative(root, file) + ' 含 ' + problem);
    }
  }
  notes.push('审查' + label + ' ' + files.length + ' 个文件');
}

const pages = ['app.html', 'panel.html'];
checkResources([
  ...walk(path.join(root, 'src'), ['.ts', '.js', '.css', '.html'], ['node_modules']),
  ...pages.map(page => path.join(root, page)),
], '源码');
for (const page of pages) {
  if (!readIfExists(path.join(root, 'dist', page))?.trim()) failures.push('缺少 dist/' + page);
}
checkResources(walk(path.join(root, 'dist'), ['.js', '.css', '.html'], []), '产物');

// ---- 输出 ----
console.log('=== 隐私门禁（AC-34/35/36/49） ===');
for (const n of notes) console.log('  · ' + n);
if (failures.length) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
console.log('\n全部通过 ✅');
process.exit(0);

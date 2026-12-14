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
  if (!m || typeof m !== 'object' || Array.isArray(m) || (m.permissions !== undefined && !Array.isArray(m.permissions))) {
    failures.push(`${file} 的 manifest 结构或权限字段无效`);
    return;
  }
  // sidePanel 是**非 host 权限**：Chrome 官方明示侧边栏无需 host 权限即可展示 UI，
  // 因此它不落在forbiddenPerms 里，但必须在白名单中显式列出（v1.3 起）。
  const forbiddenPerms = [
    'tabs',
    'activeTab',
    'scripting',
    'cookies',
    'webRequest',
    'downloads',
    'webNavigation',
    'history',
    'bookmarks',
  ];
  const perms = m.permissions ?? [];
  for (const p of forbiddenPerms) {
    if (perms.includes(p)) failures.push(`${file} 声明了被禁权限: ${p}`);
  }
  if (m.host_permissions && m.host_permissions.length > 0) {
    failures.push(`${file} 存在 host_permissions: ${JSON.stringify(m.host_permissions)}`);
  }
  if (m.manifest_version !== 3) failures.push(`${file} 的 manifest_version 必须为 3`);
  // 白名单是「对外可见的权限承诺」单一事实源：README / 商店描述必须与之一致。
  // 改动这里等于改动隐私承诺，需同步 v1.3-9 文档。
  const allowed = ['storage', 'sidePanel'];
  const extra = perms.filter((p) => !allowed.includes(p));
  if (extra.length) failures.push(`${file} 含非白名单权限: ${extra.join(', ')}`);
  notes.push(`${file} 权限: ${JSON.stringify(perms)}（白名单：${allowed.join(' + ')}）`);
}
checkManifest('manifest.json');
checkManifest('dist/manifest.json');

// ---- 2. 源码网络 API 审查（AC-35） ----
const srcFiles = walk(path.join(root, 'src'), ['.ts', '.js', '.css', '.html'], ['node_modules']);
const netPatterns = [
  [/\bfetch\s*\(/g, 'fetch('],
  [/XMLHttpRequest/g, 'XMLHttpRequest'],
  [/sendBeacon/g, 'sendBeacon'],
  [/\bWebSocket\b/g, 'WebSocket'],
  [/importScripts/g, 'importScripts'],
];
for (const f of srcFiles) {
  const s = readIfExists(f);
  if (!s) continue;
  for (const [re, label] of netPatterns) {
    const hits = s.match(re);
    if (hits) failures.push(`${path.relative(root, f)}: 含网络 API ${label}`);
  }
}
notes.push(`审查源码 ${srcFiles.length} 个文件`);

// ---- 3/4. 构建产物审查（AC-36 / AC-49） ----
for (const file of ['dist/app.html', 'dist/panel.html']) {
  if (!readIfExists(path.join(root, file))?.trim()) failures.push(`${file} 不存在、为空或无法读取，请先运行 npm run build`);
}
const distFiles = walk(path.join(root, 'dist'), ['.js', '.css', '.html'], []);
for (const f of distFiles) {
  const s = readIfExists(f);
  if (s === null) {
    failures.push(`${path.relative(root, f)}: 产物无法读取`);
    continue;
  }
  for (const [re, label] of netPatterns) {
    if (s.match(re)) failures.push(`${path.relative(root, f)}: 产物含网络 API ${label}`);
  }
  const cdnScript = s.match(/<script[^>]+src=["']https?:\/\/[^"']+/g);
  if (cdnScript) failures.push(`${path.relative(root, f)}: 含外部 CDN script`);
  const cdnLink = s.match(/<link[^>]+href=["']https?:\/\/[^"']+/g);
  if (cdnLink) failures.push(`${path.relative(root, f)}: 含外部 CDN link`);
  const tabsCreate = s.match(/chrome\.tabs\.create/g);
  if (tabsCreate) failures.push(`${path.relative(root, f)}: 含 chrome.tabs.create（违反 AC-49）`);
}
notes.push(`审查产物 ${distFiles.length} 个文件`);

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

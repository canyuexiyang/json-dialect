/** 构建和离线检查共用的扩展边界。与清单独立声明，避免仅改清单就扩大授权。 */
const REQUIRED = ['sidePanel', 'storage'];
const PROHIBITED = [
  'host_permissions', 'optional_host_permissions', 'optional_permissions',
  'content_scripts', 'web_accessible_resources', 'externally_connectable',
  'declarative_net_request', 'sandbox',
];
const CSP = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'worker-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"], // CM6 与动态布局使用本地样式
  'font-src': ["'self'"],
  'img-src': ["'self'", 'data:'],
  'connect-src': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
};

function sameTokens(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && expected.every(item => actual.includes(item));
}

export function manifestProblems(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return ['清单必须为对象'];
  if (manifest.manifest_version !== 3) problems.push('需要 Manifest V3');
  if (!sameTokens(manifest.permissions, REQUIRED)) problems.push('只允许且须具备 storage、sidePanel 两项权限');
  for (const key of PROHIBITED) if (Object.hasOwn(manifest, key)) problems.push('不允许声明 ' + key);
  if (manifest.side_panel?.default_path !== 'panel.html') problems.push('侧栏入口应为 panel.html');
  if (manifest.background?.service_worker !== 'background.js' || manifest.background?.type !== 'module') {
    problems.push('后台入口应为模块 background.js');
  }
  if (manifest.action?.default_popup !== undefined) problems.push('工具栏必须打开侧栏');
  const policy = manifest.content_security_policy;
  if (typeof policy?.extension_pages !== 'string' || Object.keys(policy).length !== 1) {
    return [...problems, '须明确扩展页内容安全策略'];
  }
  const seen = new Set();
  for (const rule of policy.extension_pages.split(';')) {
    if (!rule.trim()) continue;
    const [name, ...values] = rule.trim().split(/\s+/);
    if (!Object.hasOwn(CSP, name) || seen.has(name) || !sameTokens(values, CSP[name])) {
      problems.push('内容安全策略有未知、重复或不符合约定的指令 ' + name);
    }
    seen.add(name);
  }
  for (const name of Object.keys(CSP)) if (!seen.has(name)) problems.push('缺少策略 ' + name);
  return problems;
}

// 只检查可执行入口和加载资源的语法。示例数据、错误提示及许可证中的普通链接不会触发。
const RULES = [
  [/\bfetch\s*\(/, 'fetch('], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bsendBeacon\b/, 'sendBeacon'],
  [/\bWebSocket\b/, 'WebSocket'], [/\bEventSource\b/, 'EventSource'], [/\bWebTransport\b/, 'WebTransport'],
  [/\bimportScripts\s*\(/, 'importScripts'], [/\bchrome\s*\.\s*tabs\s*\.\s*create\s*\(/, 'chrome.tabs.create'],
  [/<(?:script|img|iframe|audio|video|source|link)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i, '远程 HTML 资源'],
  [/(?:\burl\(\s*|@import\s+)["']?\s*(?:https?:)?\/\//i, '远程 CSS 资源'],
  [/\bimport\s*\(\s*["'](?:https?:)?\/\//i, '远程模块'],
];

export function resourceProblems(text) {
  return RULES.filter(([pattern]) => pattern.test(text)).map(([, title]) => title);
}

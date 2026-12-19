import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifestProblems, resourceProblems } from '../../tools/extension-policy.mjs';

const manifest = JSON.parse(fs.readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'));
const rule = manifest.content_security_policy.extension_pages;
const verify = changes => manifestProblems({ ...manifest, ...changes });
const policy = text => verify({ content_security_policy: { extension_pages: text } });

test('扩展仅有约定权限，顺序无关，清单的三个入口保持一致', () => {
  assert.deepEqual(manifestProblems(manifest), []);
  assert.deepEqual(verify({ permissions: ['sidePanel', 'storage'] }), []);
  for (const permissions of [[], ['storage'], ['sidePanel', 'tabs'], ['storage', 'storage'], [...manifest.permissions, 'downloads']]) {
    assert.ok(verify({ permissions }).length > 0);
  }
  for (const field of ['content_scripts', 'host_permissions', 'optional_permissions', 'optional_host_permissions',
    'web_accessible_resources', 'externally_connectable', 'sandbox']) {
    assert.ok(verify({ [field]: ['https://example.invalid/*'] }).length > 0);
  }
  assert.ok(verify({ side_panel: {} }).length > 0);
  assert.ok(verify({ background: { type: 'module', service_worker: 'unexpected.js' } }).length > 0);
  assert.ok(verify({ action: { default_popup: 'popup.html' } }).length > 0);
});

test('内容安全策略拒绝放宽、缺失、重复或额外指令', () => {
  assert.deepEqual(policy(rule.split(';').reverse().join('; ')), []);
  for (const changed of [
    rule.replace("connect-src 'none'", "connect-src 'self'"),
    rule.replace("worker-src 'self'", 'worker-src *'),
    rule.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
    rule.replace("object-src 'none';", ''), rule + "; script-src 'self'",
    rule + '; report-uri /report', '',
  ]) assert.ok(policy(changed).length > 0);
  assert.ok(verify({ content_security_policy: undefined }).length > 0);
});

test('审查 HTML、CSS、模块和联网调用，同时允许纯数据链接和内置字体', () => {
  for (const sample of [
    'fetch("/app")', 'navigator.sendBeacon(url)', 'new EventSource(url)', 'new WebTransport(url)',
    'new WebSocket(path)', 'new XMLHttpRequest()', 'importScripts(url)', 'chrome.tabs.create({})',
    '<script SRC = "//example.invalid/code.js">', '<link href="https://example.invalid/style.css">',
    '<img src=//example.invalid/pixel>', 'url( "https://example.invalid/font" )',
    "@import '//example.invalid/style.css'", 'import("https://example.invalid/entry.js")',
  ]) assert.ok(resourceProblems(sample).length > 0, sample);
  for (const sample of [
    '{"url":"https://example.invalid"}', 'url(./fonts/f.woff2)', '<link rel="icon" href="data:,">',
    'new Worker(new URL("./worker.js", import.meta.url))', "import('./local.js')",
  ]) assert.deepEqual(resourceProblems(sample), []);
});

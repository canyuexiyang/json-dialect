/**
 * 用当前引擎为 samples/*.in.txt 生成期望输出，供 Python 交叉校验与黄金样本回归使用。
 * 只刷新报告：npx vite-node tools/emit_outputs.mjs --report-only
 * 默认模式只更新历史清单的输出；samples/golden/ 的人工预期值仅用于校验和报告。
 *
 * v1.5 / D14：条目可带 `target`（'json'|'python'|'java'），生成对应后缀的黄金输出
 * （.out.json / .out.py / .out.java）—— Java 转义串从此有了外部可校验的目标矩阵样本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { convert } from '../src/core/index.ts';

const dir = path.resolve('samples');
const args = process.argv.slice(2);
const reportOnly = args.length === 1 && args[0] === '--report-only';
if (args.length && !reportOnly) {
  console.error('用法：vite-node tools/emit_outputs.mjs [--report-only]');
  process.exit(1);
}
const EXT_FOR = { json: 'json', python: 'py', java: 'java' };
const SUCCESS = new Set(['ok', 'fixed', 'fallback']);

function readSamples(directory, preserveExpected = false) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  return manifest.map(sample => ({ sample, directory, preserveExpected }));
}

const goldenDir = path.join(dir, 'golden');
const entries = readSamples(dir);
if (fs.existsSync(path.join(goldenDir, 'manifest.json'))) entries.push(...readSamples(goldenDir, true));

let passed = 0;
const report = [];
const outputs = [];

for (const { sample, directory, preserveExpected } of entries) {
  if (!sample.file.endsWith('.in.txt')) {
    report.push(`${sample.name}: FAIL(file) 输入文件必须以 .in.txt 结尾`);
    continue;
  }
  const text = fs.readFileSync(path.join(directory, sample.file), 'utf8');
  const result = convert(text, {
    target: sample.target,
    strictOnly: sample.strictOnly,
    strippedPrefix: sample.strippedPrefix,
  });
  if (!SUCCESS.has(result.status)) {
    report.push(`${sample.name}: FAIL(${result.status}) ${result.error?.message ?? ''}`);
    continue;
  }
  if (sample.target && result.outputLang !== sample.target) {
    report.push(`${sample.name}: FAIL(target) 预期 ${sample.target}，实际 ${result.outputLang}`);
    continue;
  }
  if (preserveExpected && sample.format !== result.source) {
    report.push(`${sample.name}: FAIL(source) 预期 ${sample.format}，实际 ${result.source}`);
    continue;
  }
  passed++;
  report.push(`${sample.name}: ok  source=${result.source} lang=${result.outputLang} fixes=${result.fixes.length}`);
  if (!reportOnly && !preserveExpected) {
    const file = sample.file.replace(/\.in\.txt$/, `.out.${EXT_FOR[result.outputLang]}`);
    outputs.push({ file: path.join(directory, file), text: result.output });
  }
}

console.log(report.join('\n'));
console.log(`\n通过 ${passed} / ${entries.length}`);
if (passed === 0 || passed !== entries.length) process.exit(1);

for (const { file, text } of outputs) fs.writeFileSync(file, text, 'utf8');
fs.writeFileSync(path.join(dir, 'report.txt'), report.join('\n') + '\n', 'utf8');

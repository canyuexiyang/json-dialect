/**
 * 发布门禁读取当前引擎的产物；不改写黄金样本。
 *
 * v1.5 / D13：转义链路（samples/escape/）也一并输出 —— 4 风格 × 2 方向
 * 从此进入交叉校验门禁，不再只有单元测试自证。
 */
import fs from 'node:fs';
import path from 'node:path';
import { convert } from '../src/core/index.ts';
import { escapeText } from '../src/core/escapeText.ts';

const dir = path.resolve('samples');
const EXT_FOR = { json: 'json', python: 'py', java: 'java' };

function readConversionSamples(directory, verifySource = false) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  return manifest.map((sample) => {
    const input = fs.readFileSync(path.join(directory, sample.file), 'utf8');
    const opts = { target: sample.target, strictOnly: sample.strictOnly };
    const confirmed = sample.strippedPrefix;
    const before = confirmed ? convert(input, opts) : null;
    const result = convert(input, { ...opts, strippedPrefix: before?.prefixHint?.prefix });
    const extension = EXT_FOR[sample.target ?? result.outputLang];
    return {
      kind: 'convert',
      name: sample.name,
      status: result.status,
      source: result.source,
      expectedSource: verifySource ? sample.format : undefined,
      language: result.outputLang,
      expectedLanguage: sample.target,
      exactNumbers: sample.exactNumbers,
      output: result.output,
      expected: fs.readFileSync(path.join(directory, sample.file.replace('.in.txt', `.out.${extension}`)), 'utf8'),
      prefixCheck: confirmed ? {
        requiresConfirmation: before?.status === 'error' && before?.output === '',
        exact: before?.prefixHint?.prefix === confirmed && before?.prefixHint?.body === input.slice(confirmed.length),
        recorded: result.sourceOffset === confirmed.length && result.fixes.some(fix => fix.action === '剥离日志前缀'),
      } : undefined,
    };
  });
}

const results = [...readConversionSamples(dir), ...readConversionSamples(path.join(dir, 'golden'), true)];

// v1.5 / D13：转义黄金样本
const escapeDir = path.join(dir, 'escape');
const escapeManifest = path.join(escapeDir, 'manifest.json');
if (fs.existsSync(escapeManifest)) {
  const cases = JSON.parse(fs.readFileSync(escapeManifest, 'utf8'));
  for (const c of cases) {
    const r = escapeText(c.input, c.style, c.dir, { wrapQuotes: !!c.wrapQuotes });
    results.push({
      kind: 'escape',
      name: c.id,
      style: c.style,
      dir: c.dir,
      wrapQuotes: !!c.wrapQuotes,
      status: r.ok ? 'ok' : 'error',
      output: r.output,
      expected: c.expected,
      input: c.input,
    });
  }
}

process.stdout.write(JSON.stringify(results));

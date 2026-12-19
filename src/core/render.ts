/**
 * 解析与输出分离。类型调整、折行与最小化只依赖已经验证的结构。
 * 不修改原 IR，不重新分词，错误和修正仍以原文为准。
 */
import type { ConvertOptions, ConvertResult, FixEntry, JVal, SourceFormat, OutputLang } from './index.js';
import type { Mark } from './lexer.js';
import { Deadline, ParseError, TimeoutError } from './errors.js';
import { marksToFixes } from './fixLog.js';
import { ProcessingLimitError } from './limits.js';
import { applyOverrides, OverrideError } from './overrides.js';
import { toJson } from './serialize/toJson.js';
import { toJavaEsc } from './serialize/toJavaEsc.js';
import { toPython } from './serialize/toPython.js';

export type RenderOptions = Pick<ConvertOptions, 'overrides' | 'mapOverridesOnly' | 'compact' | 'minify' | 'timeoutMs'>;
export type RenderSource = Pick<ConvertResult, 'source' | 'outputLang' | 'ir' | 'values' | 'valueIndexOmitted'>;
export interface Rendered {
  output: string;
  fixes: FixEntry[];
  error?: ConvertResult['error'];
}

/** 处理剥离了日志前缀的主体时，坐标应换算回原文。 */
export function originalPosition(prefix: string) {
  let lines = 0;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === '\n' || (prefix[i] === '\r' && prefix[i + 1] !== '\n')) lines++;
  }
  const column = prefix.length - Math.max(prefix.lastIndexOf('\r'), prefix.lastIndexOf('\n')) - 1;
  return <T extends { line: number; col: number }>(item: T): T => ({
    ...item, line: item.line + lines, col: item.col + (item.line === 1 ? column : 0),
  });
}

export function renderDocument(
  document: RenderSource, options: RenderOptions, deadline = new Deadline(Date.now() + (options.timeoutMs ?? 3000)),
): Rendered {
  const { ir, values, source, outputLang, valueIndexOmitted } = document;
  if (!ir) throw new Error('没有可复用的文档结构');
  const overrides = !options.mapOverridesOnly || source === 'map' ? options.overrides : undefined;
  if (valueIndexOmitted && overrides?.size) {
    return {
      output: '', fixes: [],
      error: { kind: 'value_index_limit', line: 1, col: 0, message: '字段路径总长超限，无法应用类型调整。请拆分文档或清除覆盖后重试' },
    };
  }
  try {
    deadline.check(true);
    const outputMarks: Mark[] = [];
    const adjusted = applyOverrides(ir, values, overrides, deadline, outputLang);
    const output = serialize(adjusted, outputLang, source, options, deadline, outputMarks);
    deadline.check(true);
    return { output, fixes: marksToFixes(outputMarks) };
  } catch (e) {
    if (e instanceof TimeoutError) {
      return { output: '', fixes: [], error: { kind: 'timeout', line: 1, col: 0, message: '生成结果超时，请拆分文档后重试' } };
    }
    if (!(e instanceof ParseError || e instanceof ProcessingLimitError)) throw e;
    const path = e instanceof OverrideError ? { overridePath: e.path } : {};
    return { output: '', fixes: [], error: { ...path, kind: e.kind, line: e.line, col: e.col, message: e.message } };
  }
}

/** 保留解析诊断和路径对象，只更新当前输出引入的修正和错误。 */
export function withRendering(base: ConvertResult, rendered: Rendered, prefix = ''): ConvertResult {
  const { error: _previous, formatScores: _scores, ...source } = base;
  let fixes = base.fixes;
  if (fixes.some(item => item.type === 'python_long_integer')) fixes = fixes.filter(item => item.type !== 'python_long_integer');
  const translated = base.sourceOffset && prefix.length === base.sourceOffset ? originalPosition(prefix) : null;
  const error = rendered.error;
  if (error) {
    const current = translated ? translated(error) : error;
    if (translated) current.message = current.message.replace(/^第 \d+ 行第 \d+ 列/, '第 ' + current.line + ' 行第 ' + current.col + ' 列');
    return {
      ...source, fixes, output: '', error: current, status: error.kind === 'timeout' ? 'timeout' : 'error',
    };
  }
  if (rendered.fixes.length) fixes = fixes.concat(translated ? rendered.fixes.map(translated) : rendered.fixes);
  return {
    ...source, fixes, output: rendered.output, status: base.fallbackFrom ? 'fallback' : fixes.length ? 'fixed' : 'ok',
  };
}

/** 按目标语言选择序列化器（FR-A13 修订 / FR-A17 / FR-A18 / FR-A19） */
function serialize(ir: JVal, lang: OutputLang, source: SourceFormat, opts: RenderOptions, deadline: Deadline, marks: Mark[]): string {
  switch (lang) {
    case 'json':
      return toJson(ir, { compact: opts.compact, minify: opts.minify, deadline });
    case 'java':
      return toJavaEsc(ir, { compact: opts.compact, deadline });
    case 'python':
      return toPython(ir, {
        compact: opts.compact, deadline, preserveTypes: source === 'python',
        onLongInteger(node, written) {
          marks.push({
            type: 'python_long_integer', line: node.span.line, col: node.span.col, before: node.raw, after: written,
          });
        },
      });
  }
}

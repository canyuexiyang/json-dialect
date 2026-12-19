/**
 * 文件大小、解析成本和格式化后输出的大小互不等价。
 * 同一个 20 MiB 文本，可能是一段字符串，也可能含千万个独立词元。
 */
export const MAX_DOCUMENT_DEPTH = 200;
export const MAX_DOCUMENT_TOKENS = 1_000_000;
export const MAX_DOCUMENT_FIXES = 100_000;
export const MAX_BATCH_LINES = 100_000;
export const MAX_OUTPUT_UNITS = 32 * 1024 * 1024;

export class ProcessingLimitError extends Error {
  constructor(
    readonly kind: 'token_limit' | 'output_limit' | 'fix_limit',
    readonly line = 1,
    readonly col = 0,
  ) {
    super(kind === 'token_limit'
      ? '文档结构过多，已超过 100 万个词元。请拆分文档，逐行记录可用批量处理'
      : kind === 'fix_limit' ? '修正项超过 10 万处。请检查输入格式或拆分文档后重试'
      : '结果过大，已停止输出。请缩短内容或拆分文档');
    this.name = 'ProcessingLimitError';
  }
}

/** 单个字符串中也可能有几百万处错误转义，词元上限无法限制修正列表。 */
export function checkFixBudget(count: number): void {
  if (count > MAX_DOCUMENT_FIXES) throw new ProcessingLimitError('fix_limit');
}

export function checkOutputSize(units: number): void {
  if (units > MAX_OUTPUT_UNITS) throw new ProcessingLimitError('output_limit');
}

/** 在拼接前核算长度。深层大数组的缩进会把结果放大上百倍。 */
export class OutputBuilder {
  private readonly parts: string[] = [];
  private units = 0;

  constructor(private readonly limit = MAX_OUTPUT_UNITS) {}

  push(text: string): void {
    this.units += text.length;
    checkOutputSize(this.units);
    if (this.units > this.limit) throw new ProcessingLimitError('output_limit');
    this.parts.push(text);
  }

  finish(): string {
    return this.parts.join('');
  }
}

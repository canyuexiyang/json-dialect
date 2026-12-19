/**
 * 短任务直接完成，长任务在生成器检查点让出主线程。
 * 每次重新执行会取消上一轮，过期的进度和结果均不再回传。
 */
export class SliceTask {
  private timer?: number;
  private version = 0;

  cancel(): void {
    window.clearTimeout(this.timer);
    this.version++;
  }

  run<T>(
    job: Generator<number, T>,
    ready: (result: T) => void,
    progress: (value: number) => void,
  ): void {
    this.cancel();
    const version = this.version;
    const step = () => {
      if (this.version !== version) return;
      const until = performance.now() + 10;
      for (;;) {
        const next = job.next();
        if (next.done) { ready(next.value); return; }
        if (performance.now() >= until) {
          this.timer = window.setTimeout(step, 0);
          progress(next.value);
          return;
        }
      }
    };
    step();
  }
}

import type { TabId } from './controller.js';

interface Snippet {
  name: string;
  text: string;
  tab: TabId;
}

export class Snippets {
  private items: Snippet[] = [];
  private seq = 0;
  private bar?: HTMLDetailsElement;

  constructor(
    private labels: Record<TabId, string>,
    private mount: (bar: HTMLElement) => void,
    private load: (item: Snippet, insert: boolean) => void,
    private notify: (message: string) => void,
  ) {}

  save(text: string, tab: TabId): void {
    if (!text) return this.notify('输入为空，没有可存的片段');
    if (this.items[0]?.text === text && this.items[0]?.tab === tab) return this.notify('最新片段就是它（不重复保存）');
    this.items.unshift({ text, tab, name: '片段 ' + ++this.seq });
    const oldest = this.items.length > 8 ? this.items.pop() : null;
    this.render();
    this.notify(oldest ? '已保存，已移出最早的' + oldest.name : '已存为片段（仅本次会话，刷新即失）');
  }

  private render(): void {
    const open = this.bar?.open ?? false;
    this.bar?.remove();
    if (!this.items.length) return;
    const bar = document.createElement('details');
    this.bar = bar;
    bar.id = 'snippetBar';
    bar.className = 'snippetbar';
    bar.open = open;
    const summary = document.createElement('summary');
    summary.textContent = '会话片段 · ' + this.items.length + ' / 8';
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.className = 'snippetbar__filter';
    filter.placeholder = '过滤片段';
    filter.setAttribute('aria-label', '过滤片段');
    const list = document.createElement('div');
    const button = (text: string, handle: () => void) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--ghost btn--xs';
      btn.textContent = text;
      btn.onclick = handle;
      return btn;
    };
    const rows = this.items.map(item => {
      const row = document.createElement('div');
      row.className = 'snippetbar__row';
      const chip = document.createElement('button');
      chip.className = 'snippetbar__chip';
      chip.dataset.fromTab = item.tab;
      const rename = document.createElement('input');
      rename.hidden = true;
      rename.setAttribute('aria-label', '片段名称');
      rename.maxLength = 48;
      const describe = () => {
        chip.title = item.name + ' · ' + this.labels[item.tab] + ' · 点击替换输入，可撤销';
        chip.textContent = item.name + ' · ' + this.labels[item.tab];
      };
      describe();
      const startRename = () => {
        rename.value = item.name;
        chip.hidden = true;
        rename.hidden = false;
        rename.select();
        rename.focus();
      };
      const finishRename = (commit: boolean) => {
        if (commit && rename.value.trim()) item.name = rename.value.trim();
        describe();
        rename.hidden = true;
        chip.hidden = false;
      };
      rename.onblur = () => finishRename(true);
      rename.onkeydown = e => {
        if (e.isComposing || !['Escape', 'Enter'].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.key === 'Escape') rename.value = item.name;
        finishRename(e.key === 'Enter');
        chip.focus();
      };
      const remove = () => {
        this.items.splice(this.items.indexOf(item), 1);
        this.render();
        this.notify('已删除片段 ' + item.name);
        this.bar?.querySelector('summary')?.focus();
      };
      chip.onclick = e => e.altKey ? remove() : this.load(item, false);
      chip.onkeydown = e => {
        if (e.key === 'F2') { e.preventDefault(); startRename(); }
        if (e.key === 'Delete') { e.preventDefault(); remove(); }
      };
      const preview = document.createElement('pre');
      preview.hidden = true;
      const show = button('预览', () => {
        preview.hidden = !preview.hidden;
        preview.textContent = preview.hidden ? '' : item.text;
        show.textContent = preview.hidden ? '预览' : '收起';
      });
      row.append(chip, rename, show, button('插入', () => this.load(item, true)),
        button('改名', startRename), button('删除', remove), preview);
      list.append(row);
      let normalized: string | undefined;
      return (q: string) => {
        row.hidden = !!q && !item.name.toLowerCase().includes(q) && !(normalized ??= item.text.toLowerCase()).includes(q);
      };
    });
    let timer: number | undefined;
    filter.oninput = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const q = filter.value.trim().toLowerCase();
        rows.forEach(update => update(q));
      }, 90);
    };
    const clear = button('清空片段', () => { this.items = []; this.render(); });
    clear.classList.add('snippetbar__clear');
    bar.append(summary, filter, clear, list);
    this.mount(bar);
  }
}

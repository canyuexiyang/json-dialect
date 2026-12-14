/**
 * 统一动作注册表（v1.9.0 / FR-X3～X4）
 *
 * 键盘快捷键、底栏按钮、更多菜单和命令浮层共用同一份动作定义。
 * 这么做的目的不是「少写几行」，而是让「哪个区域响应什么键」有唯一来源：
 * 竞品 Harlequin 的区域键位帮助正是基于同一份绑定表生成的。
 *
 * 约束：
 *  - 纯 UI 层，不引用 chrome.* / DOM API（渲染交给 commandHelp.ts）；
 *  - 键位按 e.code 判定，帮助文案另给可读形式（macOS 的 Option 会改写 e.key）；
 *  - 已确认被浏览器/系统占用的组合直接标注，不承诺可达。
 */

export type ActionRegion = 'global' | 'input' | 'output';

export interface ActionDef {
  /** 稳定 id，命令浮层与测试按它查找 */
  id: string;
  /** 用户可见名称 */
  label: string;
  /** 可读键位（帮助面板展示）；空串表示无快捷键 */
  keys: string;
  /** 当前焦点在哪个区域时可用 */
  region: ActionRegion;
  /** 执行体 */
  run: () => void;
  /** 是否可用（不可用时帮助面板标灰） */
  enabled?: () => boolean;
}

/** 已知被浏览器/系统占用、网页无法可靠接收的组合（帮助面板提示用） */
export const RESERVED_KEYS = ['Mod+Shift+C', 'Mod+Shift+A', 'Cmd+F（macOS）'];

export class ActionRegistry {
  private defs = new Map<string, ActionDef>();

  register(def: ActionDef): void {
    this.defs.set(def.id, def);
  }

  get(id: string): ActionDef | undefined {
    return this.defs.get(id);
  }

  run(id: string): boolean {
    const def = this.defs.get(id);
    if (!def || (def.enabled && !def.enabled())) return false;
    def.run();
    return true;
  }

  /** 按区域过滤；global 始终可用，其余按 region 精确匹配 */
  list(region: ActionRegion): ActionDef[] {
    return [...this.defs.values()].filter((d) => d.region === 'global' || d.region === region);
  }

  match(e: KeyboardEvent): ActionDef | undefined {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.code.match(/^(?:Key|Digit)([A-Z0-9])$/)?.[1] ??
      (e.key === '†' ? 'T' : e.key.toUpperCase());
    const shortcut = e.altKey && !mod && !e.shiftKey ? 'Alt+' + key
      : mod && !e.altKey && !e.shiftKey && e.key === 'Enter' ? 'Ctrl/Cmd+Enter'
      : mod && !e.altKey && e.shiftKey && /^[CSA]$/.test(key) ? 'Alt+' + key
      : '';
    return shortcut ? this.all().find(def => def.keys === shortcut) : undefined;
  }

  all(): ActionDef[] {
    return [...this.defs.values()];
  }
}

/** 由焦点元素推断当前区域（输出编辑器 > 输入编辑器 > 全局） */
export function regionOf(active: Element | null): ActionRegion {
  const pane = active?.closest?.('.pane--out, #paneOut') ? 'output'
    : active?.closest?.('.pane--in, #paneIn') ? 'input'
      : null;
  return pane ?? 'global';
}

import {
  Annotation, StateField, StateEffect, RangeSetBuilder, type EditorState,
} from '@codemirror/state';
import { Decoration, EditorView, type Panel } from '@codemirror/view';
import { DEFAULT_FIND, type FindPattern, type FindChange } from '../core/find.js';

export interface FindSettings {
  open: boolean;
  edit: boolean;
  pattern: FindPattern;
  replacement: string;
}

export interface FindPanel extends Panel {
  focus(): void;
  navigate(direction: 'next' | 'previous'): void;
}

export const configureFind = StateEffect.define<FindSettings>();
export const markHits = StateEffect.define<Uint32Array>();
/** 事务里的 insert 已被 CM6 规范化。原始计划只供换行字段使用，不写入持久化状态。 */
export const originalInsertions = Annotation.define<FindChange[]>();

export const settings = StateField.define<FindSettings>({
  create: () => ({ open: false, edit: false, pattern: DEFAULT_FIND, replacement: '' }),
  update(previous, transaction) {
    for (const effect of transaction.effects) if (effect.is(configureFind)) return effect.value;
    return previous;
  },
});

const mark = Decoration.mark({ class: 'cm-searchMatch' });
export const matches = StateField.define({
  create: () => Decoration.none,
  update(previous, transaction) {
    if (transaction.docChanged) return Decoration.none;
    for (const effect of transaction.effects) {
      if (effect.is(configureFind) && (!effect.value.open ||
          effect.value.pattern !== transaction.startState.field(settings).pattern)) return Decoration.none;
      if (effect.is(markHits)) {
        const ranges = new RangeSetBuilder<Decoration>();
        const pairs = effect.value;
        for (let i = 0; i < pairs.length; i += 2) {
          if (pairs[i] !== pairs[i + 1]) ranges.add(pairs[i], pairs[i + 1], mark);
        }
        return ranges.finish();
      }
    }
    return previous;
  },
  provide: field => EditorView.decorations.from(field),
});

export function findSettings(state: EditorState): FindSettings {
  return state.field(settings);
}

const selected = Decoration.mark({ class: 'cm-searchMatch-selected' });
export const activeHit = StateEffect.define<{ from: number; to: number } | undefined>();

/** 当前项单独着色。移动到下一处时只更新一条装饰，避免重建全篇高亮。 */
export const currentMatch = StateField.define({
  create: () => Decoration.none,
  update(previous, transaction) {
    if (transaction.docChanged) return Decoration.none;
    for (const effect of transaction.effects) {
      if (effect.is(activeHit)) {
        const selectedHit = effect.value;
        if (!selectedHit || selectedHit.from >= selectedHit.to) return Decoration.none;
        return Decoration.set(selected.range(selectedHit.from, selectedHit.to));
      }
      if (effect.is(configureFind) && (!effect.value.open ||
          effect.value.pattern !== transaction.startState.field(settings).pattern)) return Decoration.none;
    }
    return transaction.selection ? Decoration.none : previous;
  },
  provide: field => EditorView.decorations.from(field),
});

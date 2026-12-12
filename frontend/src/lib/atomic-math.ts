import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, Direction, EditorView, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { readOnlyFacet } from '@atomic-editor/editor';
import katex from 'katex';

class MathWidget extends WidgetType {
  constructor(
    readonly value: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(other: MathWidget) {
    return other.value === this.value && other.display === this.display;
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'bdi');
    el.className = this.display ? 'atomic-display-math' : 'atomic-inline-math';
    el.dir = 'ltr';
    el.innerHTML = katex.renderToString(this.value, {
      displayMode: this.display,
      output: 'html',
      throwOnError: false,
      trust: false,
    });
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

const rebuildMathEffect = StateEffect.define<null>();
let pointerDragging = false;

const mathPointerGuard = EditorView.domEventHandlers({
  pointerdown() {
    pointerDragging = true;
    return false;
  },
  pointerup(_event, view) {
    if (!pointerDragging) return false;
    pointerDragging = false;
    queueMicrotask(() => {
      try {
        view.dispatch({ effects: rebuildMathEffect.of(null) });
      } catch {}
    });
    return false;
  },
  pointercancel() {
    pointerDragging = false;
    return false;
  },
});

/**
 * LaTeX BiDi isolation + inline/display KaTeX rendering extension.
 * When `sourceOnly` is true ("متن خام"), all `$...$` and `$$...$$` spans remain visible
 * as monospace source with `dir="ltr"` BiDi isolation instead of rendering KaTeX widgets.
 */
export function atomicMathExtension(sourceOnly = false) {
  const mathField = StateField.define<{ decorations: any; isolates: any }>({
    create: (state) => build(state, sourceOnly),
    update(value, tr) {
      if (
        pointerDragging &&
        !tr.docChanged &&
        !tr.reconfigured &&
        !tr.effects.some((e) => e.is(rebuildMathEffect))
      ) {
        return value;
      }
      if (
        tr.docChanged ||
        tr.selection ||
        tr.reconfigured ||
        tr.effects.some((e) => e.is(rebuildMathEffect))
      ) {
        return build(tr.state, sourceOnly);
      }
      return value;
    },
    provide: (field) => [
      EditorView.decorations.from(field, (v) => v.decorations),
      EditorView.bidiIsolatedRanges.from(field, (v) => v.isolates),
    ],
  });

  return sourceOnly ? [mathField] : [mathField, mathPointerGuard];
}

export const atomicMath = atomicMathExtension(false);

function build(state: any, sourceOnly: boolean) {
  const raw = state.doc.toString();
  const ranges: any[] = [];
  const isolates: any[] = [];
  const readOnly = state.facet(readOnlyFacet);
  const selection = state.selection.main;
  const re = /(?<![\\$])\$\$([\s\S]+?)\$\$|(?<![\\$])\$([^$\n]+?)\$(?!\$)/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(raw))) {
    const from = match.index;
    const to = from + match[0].length;
    let code = false;
    let node: import('@lezer/common').SyntaxNode | null = syntaxTree(state).resolveInner(from, 1);
    for (; node; node = node.parent) {
      if (/Code|Fenced/.test(node.name)) {
        code = true;
        break;
      }
    }
    if (code) continue;

    const display = match[1] !== undefined;
    const first = state.doc.lineAt(from);
    const last = state.doc.lineAt(to);

    isolates.push(Decoration.mark({ bidiIsolate: Direction.LTR }).range(from, to));

    const active = sourceOnly || (!readOnly && selection.from <= to && selection.to >= from);
    if (active) {
      ranges.push(
        Decoration.mark({
          class: display ? 'cm-math-source cm-math-source-display' : 'cm-math-source',
          attributes: { dir: 'ltr' },
        }).range(from, to),
      );
      continue;
    }

    ranges.push(
      Decoration.replace({
        widget: new MathWidget(match[1] ?? match[2], display),
        block: display && from === first.from && to === last.to,
      }).range(from, to),
    );
  }
  return {
    decorations: Decoration.set(ranges, true),
    isolates: Decoration.set(isolates, true),
  };
}

import { EditorSelection, type EditorState, StateField, Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, Direction, EditorView, keymap } from '@codemirror/view';
import {
  addTableColumn,
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  detectMarkdownLineDir,
  formatMarkdownTable,
  locateTableAtOffset,
  moveTableCell,
} from './editor-table-helpers.mjs';

export type TableAction = 'row-add' | 'col-add' | 'row-del' | 'col-del' | 'format';

const DIRECTIVE_PREFIX_RE = /^\s*(:{3,}[a-zA-Z0-9_-]*)/;
const DIRECTIVE_CLOSE_RE = /^\s*(:{3,})\s*$/;

function buildLineAndDirectiveDecorations(state: EditorState): {
  decorations: DecorationSet;
  isolates: DecorationSet;
} {
  const ranges: ReturnType<Decoration['range']>[] = [];
  const isolates: ReturnType<Decoration['range']>[] = [];
  let inFencedCode = false;

  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i);
    const trimmed = line.text.trim();
    const isFenceToggle = /^(?:```|~~~)/.test(trimmed);
    const dir = detectMarkdownLineDir(line.text, inFencedCode);
    const isTableRow = !inFencedCode && trimmed.startsWith('|') && trimmed.endsWith('|');
    const prefixMatch = !inFencedCode ? DIRECTIVE_PREFIX_RE.exec(line.text) : null;
    const isDirectiveLine = Boolean(prefixMatch || (!inFencedCode && DIRECTIVE_CLOSE_RE.test(line.text)));

    const classes: string[] = [];
    if (isTableRow) classes.push('cm-table-line');
    if (isDirectiveLine) classes.push('cm-directive-line');

    ranges.push(
      Decoration.line({
        attributes: { dir },
        ...(classes.length ? { class: classes.join(' ') } : {}),
      }).range(line.from),
    );

    if (prefixMatch && prefixMatch[1]) {
      const markerStart = line.from + line.text.indexOf(prefixMatch[1]);
      const markerEnd = markerStart + prefixMatch[1].length;
      isolates.push(Decoration.mark({ bidiIsolate: Direction.LTR }).range(markerStart, markerEnd));
      ranges.push(
        Decoration.mark({
          class: 'cm-directive-marker',
          attributes: { dir: 'ltr' },
        }).range(markerStart, markerEnd),
      );
    }

    if (isFenceToggle) {
      inFencedCode = !inFencedCode;
    }
  }

  return {
    decorations: Decoration.set(ranges, true),
    isolates: Decoration.set(isolates, true),
  };
}

/**
 * Markdown-aware BiDi line direction, directive marker isolation, & table row styling extension.
 * Keeps Persian sentences RTL even when lines start with `$x$`, `**bold**`, `>`, `#`, or `[[wikilinks]]`.
 */
export const rtlLineDirectionExtension = StateField.define<{
  decorations: DecorationSet;
  isolates: DecorationSet;
}>({
  create: buildLineAndDirectiveDecorations,
  update(value, tr) {
    return tr.docChanged ? buildLineAndDirectiveDecorations(tr.state) : value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.decorations),
    EditorView.bidiIsolatedRanges.from(field, (v) => v.isolates),
  ],
});

export function isCursorInTable(state: EditorState): boolean {
  const pos = state.selection.main.from;
  return Boolean(locateTableAtOffset(state.doc.toString(), pos));
}

export function executeTableEdit(view: EditorView, action: TableAction): boolean {
  if (view.state.readOnly) return false;
  const doc = view.state.doc.toString();
  const anchor = view.state.selection.main.from;
  let res: ReturnType<typeof addTableRow> = null;
  if (action === 'row-add') res = addTableRow(doc, anchor);
  else if (action === 'col-add') res = addTableColumn(doc, anchor);
  else if (action === 'row-del') res = deleteTableRow(doc, anchor);
  else if (action === 'col-del') res = deleteTableColumn(doc, anchor);
  else if (action === 'format') res = formatMarkdownTable(doc, anchor);
  if (!res) return false;

  view.dispatch({
    changes: res.changes,
    selection: EditorSelection.cursor(res.selection.anchor),
    scrollIntoView: true,
    annotations: Transaction.userEvent.of('input.table'),
  });
  view.focus();
  return true;
}

export const tableKeymap = keymap.of([
  {
    key: 'Tab',
    run(view) {
      if (view.state.readOnly) return false;
      const res = moveTableCell(view.state.doc.toString(), view.state.selection.main.from, 1);
      if (!res) return false;
      if ('changes' in res && res.changes) {
        view.dispatch({
          changes: res.changes,
          selection: EditorSelection.cursor(res.selection.anchor),
          scrollIntoView: true,
        });
      } else {
        view.dispatch({
          selection: EditorSelection.cursor(res.selection.anchor),
          scrollIntoView: true,
        });
      }
      return true;
    },
  },
  {
    key: 'Shift-Tab',
    run(view) {
      if (view.state.readOnly) return false;
      const res = moveTableCell(view.state.doc.toString(), view.state.selection.main.from, -1);
      if (!res) return false;
      view.dispatch({
        selection: EditorSelection.cursor(res.selection.anchor),
        scrollIntoView: true,
      });
      return true;
    },
  },
  {
    key: 'Mod-Enter',
    run(view) {
      return executeTableEdit(view, 'row-add');
    },
  },
]);

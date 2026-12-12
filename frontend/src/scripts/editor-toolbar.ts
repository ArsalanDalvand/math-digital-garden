import type { EditorView } from '@codemirror/view';
import type { MathfieldElement } from 'mathlive';
import { syntaxTree } from '@codemirror/language';
import { undo, redo } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import { commandChanges } from '../lib/editor-commands.mjs';
import { bindInlineMathLive } from '../lib/inline-mathlive';
import { executeTableEdit, isCursorInTable, type TableAction } from '../lib/editor-rtl-and-tables';
import { locateTableAtOffset, serializeTable } from '../lib/editor-table-helpers.mjs';

/** Bind a single editor; call returned cleanup before destroying its view. */
export function bindEditorToolbar(
  host: HTMLElement,
  view: EditorView,
  math: MathfieldElement,
): () => void {
  const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
  const tableBar = host.querySelector<HTMLElement>('[data-toolbar-table-bar]');
  const tableDialog = host.querySelector<HTMLDialogElement>('[data-toolbar-table-dialog]');
  const tableGrid = host.querySelector<HTMLElement>('[data-visual-table-grid]');
  const visualOpenBtn = host.querySelector<HTMLButtonElement>('[data-table-visual-open]');
  const visualRowAddBtn = host.querySelector<HTMLButtonElement>('[data-visual-row-add]');
  const visualColAddBtn = host.querySelector<HTMLButtonElement>('[data-visual-col-add]');
  const visualApplyBtn = host.querySelector<HTMLButtonElement>('[data-visual-apply]');
  const visualCancelBtn = host.querySelector<HTMLButtonElement>('[data-visual-cancel]');
  const dialog = host.querySelector<HTMLDialogElement>('[data-toolbar-link]')!;
  const form = host.querySelector<HTMLFormElement>('[data-toolbar-link-form]')!;
  const input = form.elements.namedItem('url') as HTMLInputElement;
  const error = host.querySelector<HTMLElement>('[data-link-error]')!;
  const status = host.querySelector<HTMLElement>('[data-toolbar-status]')!;
  const block = host.querySelector<HTMLSelectElement>('[data-toolbar-block]')!;
  const controls = Array.from(
    toolbar.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select'),
  );
  const events = new AbortController();
  const { signal } = events;
  const disposeMath = bindInlineMathLive(host, view, math);
  let linkSelection: { from: number; to: number; doc: string } | undefined;
  let visualTableState:
    | { from: number; to: number; rows: string[][]; sepCells: string[]; relRow: number; curCol: number }
    | undefined;

  function updateActiveStates() {
    if (!view.state || !view.state.selection) return;
    const sel = view.state.selection.main;
    if (tableBar) {
      tableBar.hidden = view.state.readOnly || !isCursorInTable(view.state);
    }
    try {
      const tree = syntaxTree(view.state);
      if (!tree) return;
      let isBold = false;
      let isItalic = false;
      let isStrike = false;
      let isCode = false;
      let blockVal = 'paragraph';
      const line = view.state.doc.lineAt(sel.from).text;
      if (/^# /.test(line)) blockVal = 'h1';
      else if (/^## /.test(line)) blockVal = 'h2';
      else if (/^### /.test(line)) blockVal = 'h3';
      else if (/^> /.test(line)) blockVal = 'quote';
      else if (/^```/.test(line)) blockVal = 'codeblock';

      let node: import('@lezer/common').SyntaxNode | null = tree.resolveInner(sel.from, 1);
      while (node) {
        if (node.name === 'StrongEmphasis') isBold = true;
        if (node.name === 'Emphasis') isItalic = true;
        if (node.name === 'Strikethrough') isStrike = true;
        if (node.name === 'InlineCode') isCode = true;
        node = node.parent;
      }
      toolbar
        .querySelector('[data-toolbar-action="bold"]')
        ?.setAttribute('aria-pressed', String(isBold));
      toolbar
        .querySelector('[data-toolbar-action="italic"]')
        ?.setAttribute('aria-pressed', String(isItalic));
      toolbar
        .querySelector('[data-toolbar-action="strike"]')
        ?.setAttribute('aria-pressed', String(isStrike));
      toolbar
        .querySelector('[data-toolbar-action="inlinecode"]')
        ?.setAttribute('aria-pressed', String(isCode));
      if (block && document.activeElement !== block) block.value = blockVal;
    } catch {}
  }

  function openLinkDialog() {
    if (view.state.readOnly) return;
    const { from, to } = view.state.selection.main;
    linkSelection = { from, to, doc: view.state.doc.toString() };
    input.value = '';
    error.textContent = '';
    dialog.showModal();
    input.focus();
  }

  function sepToAlign(sep: string): 'default' | 'right' | 'center' | 'left' {
    const s = (sep || '').trim();
    const starts = s.startsWith(':');
    const ends = s.endsWith(':');
    if (starts && ends) return 'center';
    if (ends) return 'right';
    if (starts) return 'left';
    return 'default';
  }

  function alignToSep(align: string): string {
    if (align === 'right') return '---:';
    if (align === 'center') return ':---:';
    if (align === 'left') return ':---';
    return '---';
  }

  function syncVisualGridInputs() {
    if (!visualTableState || !tableGrid) return;
    for (const inp of tableGrid.querySelectorAll<HTMLInputElement>('input[data-row][data-col]')) {
      const r = Number(inp.dataset.row);
      const c = Number(inp.dataset.col);
      if (visualTableState.rows[r]) {
        visualTableState.rows[r][c] = inp.value;
      }
    }
  }

  function renderVisualTableGrid() {
    if (!visualTableState || !tableGrid) return;
    const state = visualTableState;
    const colCount = Math.max(
      1,
      ...state.rows.map((r) => r.length),
      state.sepCells.length,
    );
    while (state.sepCells.length < colCount) state.sepCells.push('---');
    for (const row of state.rows) {
      while (row.length < colCount) row.push('');
    }

    const tbl = document.createElement('table');
    tbl.className = 'visual-table-grid';
    const thead = document.createElement('thead');

    // Column alignment & deletion controls row
    const ctrlRow = document.createElement('tr');
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      th.className = 'visual-table-col-ctrl';
      const wrap = document.createElement('div');
      wrap.className = 'visual-table-col-head';

      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `چینش ستون ${(c + 1).toLocaleString('fa')}`);
      const options: Array<{ value: string; label: string }> = [
        { value: 'default', label: 'پیش‌فرض' },
        { value: 'right', label: 'راست‌چین' },
        { value: 'center', label: 'وسط‌چین' },
        { value: 'left', label: 'چپ‌چین' },
      ];
      for (const optDef of options) {
        const opt = document.createElement('option');
        opt.value = optDef.value;
        opt.textContent = optDef.label;
        sel.append(opt);
      }
      sel.value = sepToAlign(state.sepCells[c]);
      sel.addEventListener('change', () => {
        state.sepCells[c] = alignToSep(sel.value);
      });

      const delCol = document.createElement('button');
      delCol.type = 'button';
      delCol.className = 'visual-table-del-btn';
      delCol.textContent = '×';
      delCol.title = 'حذف ستون';
      delCol.setAttribute('aria-label', `حذف ستون ${(c + 1).toLocaleString('fa')}`);
      delCol.disabled = colCount <= 1;
      delCol.addEventListener('click', () => {
        if (colCount <= 1) return;
        syncVisualGridInputs();
        for (const row of state.rows) row.splice(c, 1);
        state.sepCells.splice(c, 1);
        renderVisualTableGrid();
      });

      wrap.append(sel, delCol);
      th.append(wrap);
      ctrlRow.append(th);
    }
    const cornerTh = document.createElement('th');
    cornerTh.className = 'visual-table-row-action';
    cornerTh.setAttribute('aria-label', 'عملیات سطر');
    ctrlRow.append(cornerTh);
    thead.append(ctrlRow);

    // Header row (rows[0])
    const headTr = document.createElement('tr');
    headTr.className = 'visual-table-header-row';
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.dir = 'auto';
      inp.value = state.rows[0]?.[c] ?? '';
      inp.dataset.row = '0';
      inp.dataset.col = String(c);
      inp.setAttribute('aria-label', `سرستون ${(c + 1).toLocaleString('fa')}`);
      inp.addEventListener('input', () => {
        if (state.rows[0]) state.rows[0][c] = inp.value;
      });
      th.append(inp);
      headTr.append(th);
    }
    const headSpacer = document.createElement('th');
    headSpacer.className = 'visual-table-row-action';
    headTr.append(headSpacer);
    thead.append(headTr);
    tbl.append(thead);

    // Body rows (rows[1..])
    const tbody = document.createElement('tbody');
    for (let r = 1; r < state.rows.length; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.dir = 'auto';
        inp.value = state.rows[r]?.[c] ?? '';
        inp.dataset.row = String(r);
        inp.dataset.col = String(c);
        inp.setAttribute('aria-label', `سطر ${r.toLocaleString('fa')}، ستون ${(c + 1).toLocaleString('fa')}`);
        inp.addEventListener('input', () => {
          if (state.rows[r]) state.rows[r][c] = inp.value;
        });
        td.append(inp);
        tr.append(td);
      }
      const actionTd = document.createElement('td');
      actionTd.className = 'visual-table-row-action';
      const delRow = document.createElement('button');
      delRow.type = 'button';
      delRow.className = 'visual-table-del-btn';
      delRow.textContent = '×';
      delRow.title = 'حذف سطر';
      delRow.setAttribute('aria-label', `حذف سطر ${r.toLocaleString('fa')}`);
      delRow.disabled = state.rows.length <= 2;
      delRow.addEventListener('click', () => {
        if (state.rows.length <= 2) return;
        syncVisualGridInputs();
        state.rows.splice(r, 1);
        renderVisualTableGrid();
      });
      actionTd.append(delRow);
      tr.append(actionTd);
      tbody.append(tr);
    }
    tbl.append(tbody);

    tableGrid.replaceChildren(tbl);
  }

  function openVisualTableDialog() {
    if (!tableDialog || !tableGrid || view.state.readOnly) return;
    const ctx = locateTableAtOffset(view.state.doc.toString(), view.state.selection.main.head);
    if (!ctx) {
      status.textContent = 'نشانگر داخل یک جدول معتبر Markdown نیست.';
      return;
    }
    status.textContent = '';
    visualTableState = {
      from: ctx.from,
      to: ctx.to,
      rows: ctx.rows.map((r) => [...r]),
      sepCells: [...ctx.sepCells],
      relRow: ctx.relRow,
      curCol: ctx.curCol,
    };
    renderVisualTableGrid();
    tableDialog.showModal();
    const targetInput =
      tableGrid.querySelector<HTMLInputElement>(
        `input[data-row="${Math.max(0, ctx.relRow === 1 ? 0 : ctx.relRow > 1 ? ctx.relRow - 1 : 0)}"][data-col="${ctx.curCol}"]`,
      ) ?? tableGrid.querySelector<HTMLInputElement>('input');
    targetInput?.focus();
  }

  function execute(action: string, url?: string) {
    status.textContent = '';
    if (view.state.readOnly || host.closest('[hidden]')) return;
    if (view.state.selection.ranges.length !== 1) {
      status.textContent = 'برای قالب‌بندی یک بخش از متن را انتخاب کنید.';
      return;
    }
    if (action === 'undo' || action === 'redo') {
      (action === 'undo' ? undo : redo)(view);
      view.focus();
      return;
    }
    const selection = action === 'link' && linkSelection ? linkSelection : view.state.selection.main;
    const doc = view.state.doc.toString();
    if (action === 'link' && linkSelection?.doc !== doc) {
      error.textContent = 'متن تغییر کرده است؛ پنجره را ببندید و دوباره بخش موردنظر را انتخاب کنید.';
      return;
    }
    let inCode = false;
    syntaxTree(view.state).iterate({
      from: selection.from,
      to: selection.to,
      enter(node) {
        if (['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name)) {
          inCode = true;
          return false;
        }
      },
    });
    const edit = commandChanges(doc, selection.from, selection.to, action, { url, inCode });
    if (!edit) {
      if (action === 'link' && !inCode) {
        error.textContent = 'نشانی معتبر با http یا https وارد کنید.';
        return;
      }
      status.textContent = inCode
        ? 'قالب‌بندی داخل کد انجام نمی‌شود.'
        : 'این قالب‌بندی قابل انجام نیست.';
      if (dialog.open) dialog.close();
      view.focus();
      return;
    }
    view.dispatch({
      ...edit,
      scrollIntoView: true,
      annotations: Transaction.userEvent.of('input.toolbar'),
    });
    updateActiveStates();
    if (dialog.open) dialog.close();
    view.focus();
  }

  toolbar.addEventListener(
    'pointerdown',
    (event) => {
      if ((event.target as HTMLElement).closest('button')) event.preventDefault();
    },
    { signal },
  );
  toolbar.addEventListener(
    'click',
    (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
        '[data-toolbar-action]',
      );
      if (!button) return;
      if (button.dataset.toolbarAction === 'link') {
        openLinkDialog();
      } else {
        execute(button.dataset.toolbarAction!);
      }
    },
    { signal },
  );

  tableBar?.addEventListener(
    'pointerdown',
    (event) => {
      if ((event.target as HTMLElement).closest('button')) event.preventDefault();
    },
    { signal },
  );
  tableBar?.addEventListener(
    'click',
    (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-table-cmd]');
      const cmd = button?.dataset.tableCmd as TableAction | undefined;
      if (!cmd) return;
      executeTableEdit(view, cmd);
      updateActiveStates();
    },
    { signal },
  );

  visualOpenBtn?.addEventListener('click', () => openVisualTableDialog(), { signal });
  visualRowAddBtn?.addEventListener(
    'click',
    () => {
      if (!visualTableState) return;
      syncVisualGridInputs();
      const colCount = Math.max(1, visualTableState.sepCells.length, visualTableState.rows[0]?.length ?? 1);
      visualTableState.rows.push(Array.from({ length: colCount }, () => ''));
      renderVisualTableGrid();
    },
    { signal },
  );
  visualColAddBtn?.addEventListener(
    'click',
    () => {
      if (!visualTableState) return;
      syncVisualGridInputs();
      for (const row of visualTableState.rows) row.push('');
      visualTableState.sepCells.push('---');
      renderVisualTableGrid();
    },
    { signal },
  );
  visualApplyBtn?.addEventListener(
    'click',
    () => {
      if (!visualTableState || !tableDialog) return;
      syncVisualGridInputs();
      const insert = serializeTable(visualTableState.rows, visualTableState.sepCells, false);
      const anchor = Math.min(visualTableState.from + insert.length, visualTableState.from + 2);
      view.dispatch({
        changes: { from: visualTableState.from, to: visualTableState.to, insert },
        selection: { anchor },
        scrollIntoView: true,
        annotations: Transaction.userEvent.of('input.table'),
      });
      tableDialog.close();
      updateActiveStates();
      view.focus();
    },
    { signal },
  );
  visualCancelBtn?.addEventListener('click', () => tableDialog?.close(), { signal });
  tableDialog?.addEventListener(
    'close',
    () => {
      visualTableState = undefined;
      tableGrid?.replaceChildren();
      view.focus();
    },
    { signal },
  );

  block.addEventListener('change', () => execute(block.value), { signal });
  toolbar.addEventListener(
    'keydown',
    (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const index = controls.indexOf(event.target as HTMLButtonElement | HTMLSelectElement);
      if (index < 0) return;
      event.preventDefault();
      const rtl = getComputedStyle(toolbar).direction === 'rtl';
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? controls.length - 1
            : (index + ((event.key === 'ArrowRight') !== rtl ? 1 : -1) + controls.length) %
              controls.length;
      controls[next].focus();
    },
    { signal },
  );

  // Formatting keyboard shortcuts (layout-independent via event.code for Persian & Latin keyboards)
  view.dom?.addEventListener(
    'keydown',
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (view.state.readOnly || host.closest('[hidden]')) return;
      const code = event.code;
      const key = event.key.toLowerCase();
      if (code === 'KeyB' || key === 'b') {
        event.preventDefault();
        execute('bold');
      } else if (code === 'KeyI' || key === 'i') {
        event.preventDefault();
        execute('italic');
      } else if (code === 'KeyK' || key === 'k') {
        event.preventDefault();
        openLinkDialog();
      }
    },
    { signal },
  );

  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault();
      if (form.reportValidity()) execute('link', input.value);
    },
    { signal },
  );
  host.querySelector('[data-toolbar-link-cancel]')!.addEventListener('click', () => dialog.close(), {
    signal,
  });
  dialog.addEventListener(
    'close',
    () => {
      linkSelection = undefined;
      view.focus();
    },
    { signal },
  );

  host.ownerDocument?.addEventListener(
    'selectionchange',
    () => {
      if (!host.hidden) updateActiveStates();
    },
    { signal },
  );
  view.dom?.addEventListener('keyup', updateActiveStates, { signal });
  view.dom?.addEventListener('pointerup', updateActiveStates, { signal });
  updateActiveStates();

  return () => {
    events.abort();
    if (dialog.open) dialog.close();
    if (tableDialog?.open) tableDialog.close();
    disposeMath();
  };
}

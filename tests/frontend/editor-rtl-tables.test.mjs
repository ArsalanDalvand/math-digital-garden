import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTableColumn,
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  detectMarkdownLineDir,
  formatMarkdownTable,
  moveTableCell,
  splitTableRowCells,
} from '../../frontend/src/lib/editor-table-helpers.mjs';

test('detectMarkdownLineDir keeps Persian prose RTL even when starting with LaTeX or Markdown markers', () => {
  assert.equal(detectMarkdownLineDir('$x \\in \\mathbb{R}$ یک عدد حقیقی است.'), 'rtl');
  assert.equal(detectMarkdownLineDir('**Theorem:** قضیهٔ هاینه–بورل در فضای اقلیدسی'), 'rtl');
  assert.equal(detectMarkdownLineDir('> [!note] نکتهٔ کلیدی دربارهٔ فشردگی'), 'rtl');
  assert.equal(detectMarkdownLineDir('- [[compact-sets|مجموعه‌های فشرده]] در رودین'), 'rtl');
  assert.equal(detectMarkdownLineDir('### $k$-cell و فشردگی'), 'rtl');

  assert.equal(detectMarkdownLineDir('Every k-cell is compact in Euclidean space.'), 'ltr');
  assert.equal(detectMarkdownLineDir('const x = 42;', true), 'ltr');
  assert.equal(detectMarkdownLineDir('```python'), 'ltr');
  assert.equal(detectMarkdownLineDir('$$\\sum_{n=1}^{\\infty} a_n$$'), 'ltr');
});

test('splitTableRowCells preserves escaped pipes and inline LaTeX $|x|$', () => {
  const row = '| نماد | $A \\cup B$ و $|x| < \\varepsilon$ و $\\{a \\mid a \\in X\\}$ | کاربرد \\| مهم |';
  const cells = splitTableRowCells(row);
  assert.deepEqual(cells, [
    'نماد',
    '$A \\cup B$ و $|x| < \\varepsilon$ و $\\{a \\mid a \\in X\\}$',
    'کاربرد \\| مهم',
  ]);
});

test('table row, column, and format helpers preserve alignments, spaces, and LaTeX backslashes', () => {
  const doc = [
    '| مفهوم | فرمول | وضعیت |',
    '|:---|:---:|---:|',
    '| قدر مطلق | $|x| = \\{x, -x\\}$ | آماده |',
  ].join('\n');

  const firstBodyCellOffset = doc.indexOf('قدر مطلق');
  const addedRow = addTableRow(doc, firstBodyCellOffset);
  assert.ok(addedRow);
  assert.match(addedRow.changes.insert, /\|\s*:---\s*\|\s*:---:\s*\|\s*---:\s*\|/);
  assert.match(addedRow.changes.insert, /\$\|x\| = \\\{x, -x\\\}\$/);
  assert.equal(addedRow.changes.insert.split('\n').length, 4);

  const formatted = formatMarkdownTable(doc, firstBodyCellOffset);
  assert.ok(formatted);
  assert.match(formatted.changes.insert, /\| :--- \| :---: \| ---: \|/);
  assert.doesNotMatch(formatted.changes.insert, / {4,}/);
  assert.match(formatted.changes.insert, /\$\|x\| = \\\{x, -x\\\}\$/);

  const addedCol = addTableColumn(doc, firstBodyCellOffset);
  assert.ok(addedCol);
  assert.equal(splitTableRowCells(addedCol.changes.insert.split('\n')[0]).length, 4);

  const deletedCol = deleteTableColumn(addedCol.changes.insert, addedCol.selection.anchor);
  assert.ok(deletedCol);
  assert.equal(splitTableRowCells(deletedCol.changes.insert.split('\n')[0]).length, 3);

  const delRow = deleteTableRow(addedRow.changes.insert, addedRow.selection.anchor);
  assert.ok(delRow);
  assert.equal(delRow.changes.insert.split('\n').length, 3);
});

test('moveTableCell skips separator row and inserts a new row on Tab at final cell', () => {
  const doc = ['| الف | ب |', '|---|---|', '| ۱ | ۲ |'].join('\n');
  const firstHeaderOffset = doc.indexOf('الف');
  const step1 = moveTableCell(doc, firstHeaderOffset, 1);
  assert.ok(step1 && !('changes' in step1));
  const step2 = moveTableCell(doc, step1.selection.anchor, 1);
  assert.ok(step2);
  // Skips separator row and lands in body row cell "۱"
  assert.ok(step2.selection.anchor >= doc.indexOf('| ۱'));

  const lastCellOffset = doc.indexOf('۲');
  const tabAtEnd = moveTableCell(doc, lastCellOffset, 1);
  assert.ok(tabAtEnd && 'changes' in tabAtEnd && tabAtEnd.changes);
  assert.equal(tabAtEnd.changes.insert.split('\n').length, 4);
});

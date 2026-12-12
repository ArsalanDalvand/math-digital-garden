// @ts-check

const PERSIAN_ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_LETTER_RE = /[A-Za-z]/;

/**
 * Determine BiDi paragraph direction for a single Markdown source line without
 * letting leading Markdown/LaTeX ASCII markers flip Persian prose lines to LTR.
 *
 * @param {string} line
 * @param {boolean} [inFencedCode]
 * @returns {'rtl' | 'ltr'}
 */
export function detectMarkdownLineDir(line, inFencedCode = false) {
  if (inFencedCode || /^\s*(?:```|~~~)/.test(line)) {
    return 'ltr';
  }

  let sample = String(line || '').trim();
  if (!sample) return 'rtl';

  // Pure display-math delimiters stay LTR
  if (/^\$\$[\s\S]*\$\$$/.test(sample) || sample === '$$') {
    return 'ltr';
  }

  // Strip Markdown structural prefixes (headings, blockquotes, lists, callouts, directives)
  sample = sample
    .replace(/^(?:\s*>\s*)+/, '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^\s*:{2,4}[a-zA-Z_-]+(?:\[([^\]]*)\])?.*$/, '$1')
    .replace(/^\s*\[!(?:note|abstract|info|tip|success|question|warning|failure|danger|bug|example|quote|proof|theorem|definition|lemma|corollary|axiom|property|algorithm|pitfall|remark|solution|answer)[+-]?\s*(.*)$/i, '$1')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => alias || target)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/(?<!\\)\$[^$\n]*?\$/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/[*_~|]/g, ' ');

  if (PERSIAN_ARABIC_RE.test(sample)) {
    return 'rtl';
  }
  if (LATIN_LETTER_RE.test(sample)) {
    return 'ltr';
  }
  return 'rtl';
}

/**
 * Split a Markdown pipe-table row into cell strings while respecting escaped `\|`,
 * inline LaTeX `$|x|$`, and inline code `` `a|b` ``.
 *
 * @param {string} line
 * @returns {string[]}
 */
export function splitTableRowCells(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return [];

  const inner = trimmed.replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells = [];
  let current = '';
  let inMath = false;
  let inCode = false;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    const prev = i > 0 ? inner[i - 1] : '';

    if (ch === '\\' && i + 1 < inner.length) {
      current += ch + inner[i + 1];
      i++;
      continue;
    }
    if (ch === '`' && !inMath) {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '$' && !inCode) {
      inMath = !inMath;
      current += ch;
      continue;
    }
    if (ch === '|' && !inMath && !inCode && prev !== '\\') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * @param {string} line
 * @returns {boolean}
 */
export function isTableSeparatorLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRowCells(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function looksLikeTableLine(line) {
  const trimmed = String(line || '').trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length >= 2;
}

/**
 * Locate the Markdown table block containing `cursorOffset`, returning line indices and parsed cells.
 *
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function locateTableAtOffset(doc, cursorOffset) {
  const lines = doc.split('\n');
  const lineStarts = [];
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStarts.push(pos);
    pos += lines[i].length + 1;
  }

  let curLine = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (cursorOffset >= lineStarts[i]) {
      curLine = i;
      break;
    }
  }

  if (!looksLikeTableLine(lines[curLine])) return null;

  let startLine = curLine;
  while (startLine > 0 && looksLikeTableLine(lines[startLine - 1])) {
    startLine--;
  }
  let endLine = curLine;
  while (endLine + 1 < lines.length && looksLikeTableLine(lines[endLine + 1])) {
    endLine++;
  }

  if (endLine - startLine < 1 || !isTableSeparatorLine(lines[startLine + 1])) {
    return null;
  }

  const rows = [];
  for (let i = startLine; i <= endLine; i++) {
    rows.push(splitTableRowCells(lines[i]));
  }
  const colCount = Math.max(...rows.map((r) => r.length));
  const sepCells = splitTableRowCells(lines[startLine + 1]);

  // Determine active column at cursorOffset
  const lineText = lines[curLine];
  const colInLine = Math.max(0, cursorOffset - lineStarts[curLine]);
  let curCol = 0;
  let seenFirstPipe = false;
  let inMath = false;
  let inCode = false;
  for (let i = 0; i < Math.min(colInLine, lineText.length); i++) {
    const ch = lineText[i];
    if (ch === '\\' && i + 1 < lineText.length) {
      i++;
      continue;
    }
    if (ch === '`' && !inMath) inCode = !inCode;
    else if (ch === '$' && !inCode) inMath = !inMath;
    else if (ch === '|' && !inMath && !inCode) {
      if (!seenFirstPipe) seenFirstPipe = true;
      else curCol++;
    }
  }
  curCol = Math.min(curCol, Math.max(0, colCount - 1));

  const from = lineStarts[startLine];
  const to = lineStarts[endLine] + lines[endLine].length;

  return {
    lines,
    lineStarts,
    startLine,
    endLine,
    curLine,
    relRow: curLine - startLine,
    curCol,
    colCount,
    rows,
    sepCells,
    from,
    to,
  };
}

/**
 * Serialize table rows preserving original separator alignments and untouched cell content.
 *
 * @param {string[][]} rows
 * @param {string[]} sepCells
 * @param {boolean} [padColumns]
 * @returns {string}
 */
export function serializeTable(rows, sepCells, padColumns = false) {
  const colCount = Math.max(...rows.map((r) => r.length), sepCells.length);
  const widths = new Array(colCount).fill(3);

  if (padColumns) {
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < colCount; c++) {
        const val = r === 1 ? sepCells[c] || '---' : (rows[r][c] ?? '');
        widths[c] = Math.max(widths[c], val.length);
      }
    }
  }

  return rows
    .map((row, r) => {
      const cells = [];
      for (let c = 0; c < colCount; c++) {
        if (r === 1) {
          const rawSep = sepCells[c] || '---';
          if (!padColumns) {
            cells.push(` ${rawSep} `);
          } else {
            const leftColon = rawSep.startsWith(':');
            const rightColon = rawSep.endsWith(':');
            const dashCount = Math.max(2, widths[c] - (leftColon ? 1 : 0) - (rightColon ? 1 : 0));
            cells.push(` ${leftColon ? ':' : ''}${'-'.repeat(dashCount)}${rightColon ? ':' : ''} `);
          }
        } else {
          const val = row[c] ?? '';
          const padded = padColumns ? val.padEnd(widths[c], ' ') : val;
          cells.push(` ${padded} `);
        }
      }
      return `|${cells.join('|')}|`;
    })
    .join('\n');
}

/**
 * Compute offset of the start of `(relRow, colIdx)` within serialized table text.
 *
 * @param {string} tableText
 * @param {number} relRow
 * @param {number} colIdx
 * @returns {number}
 */
function cellCursorOffset(tableText, relRow, colIdx) {
  const rows = tableText.split('\n');
  let offset = 0;
  for (let r = 0; r < relRow && r < rows.length; r++) {
    offset += rows[r].length + 1;
  }
  const line = rows[Math.min(relRow, rows.length - 1)] || '';
  let pipes = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && (i === 0 || line[i - 1] !== '\\')) {
      if (pipes === colIdx) {
        return offset + Math.min(line.length, i + 2);
      }
      pipes++;
    }
  }
  return offset;
}

/**
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function addTableRow(doc, cursorOffset) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx) return null;
  const insertAt = ctx.relRow < 2 ? 2 : ctx.relRow + 1;
  const newRow = new Array(ctx.colCount).fill('');
  const nextRows = ctx.rows.map((r) => [...r]);
  nextRows.splice(insertAt, 0, newRow);
  const insert = serializeTable(nextRows, ctx.sepCells, false);
  return {
    changes: { from: ctx.from, to: ctx.to, insert },
    selection: { anchor: ctx.from + cellCursorOffset(insert, insertAt, 0) },
  };
}

/**
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function addTableColumn(doc, cursorOffset) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx) return null;
  const insertCol = ctx.curCol + 1;
  const nextRows = ctx.rows.map((row, idx) => {
    const copy = [...row];
    while (copy.length < ctx.colCount) copy.push('');
    copy.splice(insertCol, 0, idx === 0 ? 'ستون جدید' : '');
    return copy;
  });
  const nextSep = [...ctx.sepCells];
  while (nextSep.length < ctx.colCount) nextSep.push('---');
  nextSep.splice(insertCol, 0, '---');
  const insert = serializeTable(nextRows, nextSep, false);
  return {
    changes: { from: ctx.from, to: ctx.to, insert },
    selection: { anchor: ctx.from + cellCursorOffset(insert, ctx.relRow, insertCol) },
  };
}

/**
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function deleteTableRow(doc, cursorOffset) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx || ctx.relRow < 2) return null;
  const nextRows = ctx.rows.map((r) => [...r]);
  if (nextRows.length <= 3) {
    // Keep at least 1 body row so table structure stays valid
    nextRows[2] = new Array(ctx.colCount).fill('');
  } else {
    nextRows.splice(ctx.relRow, 1);
  }
  const insert = serializeTable(nextRows, ctx.sepCells, false);
  const targetRow = Math.min(ctx.relRow, nextRows.length - 1);
  return {
    changes: { from: ctx.from, to: ctx.to, insert },
    selection: { anchor: ctx.from + cellCursorOffset(insert, targetRow, ctx.curCol) },
  };
}

/**
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function deleteTableColumn(doc, cursorOffset) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx || ctx.colCount <= 1) return null;
  const nextRows = ctx.rows.map((row) => {
    const copy = [...row];
    while (copy.length < ctx.colCount) copy.push('');
    copy.splice(ctx.curCol, 1);
    return copy;
  });
  const nextSep = [...ctx.sepCells];
  while (nextSep.length < ctx.colCount) nextSep.push('---');
  nextSep.splice(ctx.curCol, 1);
  const insert = serializeTable(nextRows, nextSep, false);
  const targetCol = Math.min(ctx.curCol, ctx.colCount - 2);
  return {
    changes: { from: ctx.from, to: ctx.to, insert },
    selection: { anchor: ctx.from + cellCursorOffset(insert, ctx.relRow, targetCol) },
  };
}

/**
 * @param {string} doc
 * @param {number} cursorOffset
 */
export function formatMarkdownTable(doc, cursorOffset) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx) return null;
  const insert = serializeTable(ctx.rows, ctx.sepCells, false);
  return {
    changes: { from: ctx.from, to: ctx.to, insert },
    selection: { anchor: ctx.from + cellCursorOffset(insert, ctx.relRow, ctx.curCol) },
  };
}

/**
 * Move to next or previous table cell (skipping separator row); adds a row when pressing Tab on last cell.
 *
 * @param {string} doc
 * @param {number} cursorOffset
 * @param {1 | -1} dir
 */
export function moveTableCell(doc, cursorOffset, dir) {
  const ctx = locateTableAtOffset(doc, cursorOffset);
  if (!ctx) return null;

  let nextRow = ctx.relRow;
  let nextCol = ctx.curCol + dir;

  if (nextCol >= ctx.colCount) {
    nextCol = 0;
    nextRow = nextRow === 0 ? 2 : nextRow + 1;
    if (nextRow >= ctx.rows.length) {
      return addTableRow(doc, cursorOffset);
    }
  } else if (nextCol < 0) {
    nextCol = ctx.colCount - 1;
    nextRow = nextRow === 2 ? 0 : nextRow - 1;
    if (nextRow < 0) return null;
  }
  if (nextRow === 1) {
    nextRow = dir > 0 ? 2 : 0;
  }

  const lineStart = ctx.lineStarts[ctx.startLine + nextRow];
  const line = ctx.lines[ctx.startLine + nextRow] || '';
  let pipes = 0;
  let anchor = lineStart;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && (i === 0 || line[i - 1] !== '\\')) {
      if (pipes === nextCol) {
        anchor = lineStart + Math.min(line.length, i + 2);
        break;
      }
      pipes++;
    }
  }
  return { selection: { anchor } };
}

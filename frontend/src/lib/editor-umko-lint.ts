/**
 * Real-time lightweight UMKO v2.0, LaTeX & GeoGebra syntax linter for CodeMirror Write Mode.
 * Pure string analysis (zero DOM/Node fs dependencies).
 */

import { lintGeoGebraBlocks } from './geogebra/geogebra-lint.mjs';

export interface UmkoLintDiagnostic {
  line: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

const VALID_CONTAINERS = new Set([
  'abstract',
  'definition',
  'axiom',
  'property',
  'theorem',
  'lemma',
  'proposition',
  'corollary',
  'pitfall',
  'warning',
  'caution',
  'danger',
  'failure',
  'counterexample',
  'remark',
  'quote',
  'convention-note',
  'example',
  'algorithm',
  'solution',
  'answer',
  'success',
  'note',
  'info',
  'tip',
  'hint',
  'important',
  'question',
  'proof',
  'step',
  'warrant',
  'split',
  'pane',
  'tabs',
  'tab',
  'quick-check',
]);

const CODE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CONTAINER_OPEN_RE = /^ {0,3}(:{3,})([a-zA-Z][a-zA-Z0-9_-]*)(?:\[[^\r\n]*\])?(?:\{[^\r\n]*\})?[ \t]*$/;
const CONTAINER_CLOSE_RE = /^ {0,3}(:{3,})[ \t]*$/;

export function lintUmkoMarkdown(markdownText: string): UmkoLintDiagnostic[] {
  const diagnostics: UmkoLintDiagnostic[] = [];
  const lines = String(markdownText || '').split(/\r?\n/);
  const stack: Array<{ colons: number; name: string; line: number }> = [];
  let inCodeFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let displayMathOpenLine: number | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const line = lines[i];

    const fenceMatch = CODE_FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && line.trim().length >= fenceLen) {
        inCodeFence = false;
      }
      continue;
    }
    if (inCodeFence) continue;

    // 1. Display math $$ balance
    if (line.trim() === '$$') {
      if (displayMathOpenLine === null) {
        displayMathOpenLine = lineNum;
      } else {
        displayMathOpenLine = null;
      }
      continue;
    }
    if (displayMathOpenLine !== null) continue;

    // 2. Empty wikilinks `[[]]`
    if (/\[\[\s*\]\]/.test(line)) {
      diagnostics.push({
        line: lineNum,
        severity: 'warning',
        code: 'LNK-EMPTY',
        message: `خط ${lineNum}: پیوند ویکی خالی [[]].`,
      });
    }

    // 3. `:sidenote[...]` nested `[` or `]` inside single line
    let searchFrom = 0;
    while (true) {
      const snIdx = line.indexOf(':sidenote[', searchFrom);
      if (snIdx === -1) break;
      const openBracket = snIdx + ':sidenote'.length;
      const closeIdx = line.indexOf(']', openBracket + 1);
      if (closeIdx === -1) {
        diagnostics.push({
          line: lineNum,
          severity: 'error',
          code: 'SIDE-001',
          message: `خط ${lineNum}: دایرکتیو :sidenote[...] بسته نشده است.`,
        });
        break;
      }
      const inner = line.slice(openBracket + 1, closeIdx);
      if (inner.includes('[')) {
        diagnostics.push({
          line: lineNum,
          severity: 'warning',
          code: 'SIDE-001',
          message: `خط ${lineNum}: کروشهٔ تودرتو داخل :sidenote[...] رندر را می‌شکند.`,
        });
      }
      searchFrom = closeIdx + 1;
    }

    // 4. Inline `$` parity on non-code parts (ignoring `\$` and `$$...$$`)
    const strippedLine = line.replace(/`[^`]*`/g, '').replace(/\\\$/g, '').replace(/\$\$/g, '');
    const dollarCount = (strippedLine.match(/\$/g) || []).length;
    if (dollarCount % 2 === 1) {
      diagnostics.push({
        line: lineNum,
        severity: 'error',
        code: 'MATH-BAL',
        message: `خط ${lineNum}: علامت $ جفت نشده است.`,
      });
    }

    // 5. UMKO container balance & known container names
    const openMatch = CONTAINER_OPEN_RE.exec(line);
    if (openMatch) {
      const colons = openMatch[1].length;
      const name = openMatch[2];
      if (!VALID_CONTAINERS.has(name.toLowerCase())) {
        diagnostics.push({
          line: lineNum,
          severity: 'warning',
          code: 'DIR-NAME',
          message: `خط ${lineNum}: نام کانتینر «${name}» استاندارد UMKO نیست.`,
        });
      }
      stack.push({ colons, name, line: lineNum });
      continue;
    }

    const closeMatch = CONTAINER_CLOSE_RE.exec(line);
    if (closeMatch) {
      if (stack.length === 0) {
        diagnostics.push({
          line: lineNum,
          severity: 'error',
          code: 'DIR-BAL',
          message: `خط ${lineNum}: علامت پایانی ::: اضافی (بدون کانتینر باز).`,
        });
      } else {
        stack.pop();
      }
    }
  }

  if (displayMathOpenLine !== null) {
    diagnostics.push({
      line: displayMathOpenLine,
      severity: 'error',
      code: 'MATH-BAL',
      message: `خط ${displayMathOpenLine}: بلوک فرمول $$ بسته نشده است.`,
    });
  }

  for (const unclosed of stack) {
    diagnostics.push({
      line: unclosed.line,
      severity: 'error',
      code: 'DIR-BAL',
      message: `خط ${unclosed.line}: کانتینر :::${unclosed.name} بسته نشده است.`,
    });
  }

  for (const ggbIssue of lintGeoGebraBlocks(markdownText)) {
    diagnostics.push(ggbIssue);
  }

  return diagnostics;
}

/**
 * Shared pure GeoGebra & MathPlot static linter (zero Node builtins).
 * Reused identically by `tools/garden/doc_linter.mjs` (CLI) and `editor-umko-lint.ts` (CodeMirror).
 */

import { parseGeoGebra, parseMathPlot, parseMicrolab } from '../obsidian-plugins.mjs';
import { validateExpression } from './expression-eval.mjs';

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([a-zA-Z0-9_-]*)/;
const ASSIGN_VAR_RE = /^\s*([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*(?:=|\([^)]*\)\s*=)/;
const RESERVED_AXIS_ASSIGN_RE = /^\s*(x|y|z)\s*=\s*(?:Slider\s*\(|[-+]?\d)/;
const LOWERCASE_POINT_TUPLE_RE =
  /^\s*([a-z][a-zA-Z0-9_]{0,63})\s*=\s*\(\s*[^,()]+\s*,\s*[^,()]+\s*\)\s*$/;
const INTENTIONAL_VECTOR_PREFIX_RE = /^(?:vec|v_)/;
const LOWERCASE_GGB_FUNC_RE =
  /\b(max|min|sequence|segment|circle|polygon|curve|element|slider|setvalue|setcolor|setlinethickness|setlinestyle|setpointsize|setfilling|setconditiontoshowobject|zoomin|showaxes|showgrid)\s*\(/;
const CAP_MAP = {
  max: 'Max',
  min: 'Min',
  sequence: 'Sequence',
  segment: 'Segment',
  circle: 'Circle',
  polygon: 'Polygon',
  curve: 'Curve',
  element: 'Element',
  slider: 'Slider',
  setvalue: 'SetValue',
  setcolor: 'SetColor',
  setlinethickness: 'SetLineThickness',
  setlinestyle: 'SetLineStyle',
  setpointsize: 'SetPointSize',
  setfilling: 'SetFilling',
  setconditiontoshowobject: 'SetConditionToShowObject',
  zoomin: 'ZoomIn',
  showaxes: 'ShowAxes',
  showgrid: 'ShowGrid',
};
const RAW_CARET_RE = /[A-Za-z0-9)\]]\^(?:\([^)]+\)|[A-Za-z0-9]+)/;
const RAW_EQ_OP_RE =
  /(?<![A-Za-z0-9_])[a-zA-Z][0-9]?\s*=\s*[-+0-9a-zA-Z(]+\s*[-+*/]\s*[0-9a-zA-Z(]+/;
const RAW_QUANT_RE = /\b(?:forall|exists)\s+[a-zA-Z]\b|[∀∃]/;
const RAW_MATH_FUNC_RE = /\b(?:gcd|floor)\s*\(/;

/**
 * Strip inline `$...$`, `$$...$$`, and `` `...` `` spans before scanning for unescaped math prose.
 * @param {string} raw
 * @returns {string}
 */
function stripProtectedMathAndCode(raw) {
  return String(raw || '')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/(?<!\\)\$(?:\\.|[^$\n\\])+?(?<!\\)\$/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
}

/**
 * Check a prose field (caption / explain) for raw ASCII/BiDi-unsafe math outside `$...$`.
 * @param {string} raw
 * @returns {string | null}
 */
function findRawAsciiMathPattern(raw) {
  const plain = stripProtectedMathAndCode(raw);
  const m =
    RAW_CARET_RE.exec(plain) ||
    RAW_EQ_OP_RE.exec(plain) ||
    RAW_QUANT_RE.exec(plain) ||
    RAW_MATH_FUNC_RE.exec(plain);
  return m ? m[0].trim() : null;
}

/**
 * Bracket-balanced extraction of `:param[...]{...}` directives on a markdown line,
 * supporting nested `[0, 1]` intervals and `$...$` math inside `[...]`.
 * @param {string} line
 * @returns {Array<{ attrs: string }>}
 */
function extractParamDirectives(line) {
  /** @type {Array<{ attrs: string }>} */
  const out = [];
  let idx = 0;
  while (idx < line.length) {
    const pos = line.indexOf(':param[', idx);
    if (pos === -1) break;
    const prev = pos > 0 ? line[pos - 1] : '';
    if (prev && /[a-zA-Z0-9_:]/.test(prev)) {
      idx = pos + 7;
      continue;
    }
    let depth = 1;
    let cur = pos + 7;
    let inDollar = false;
    while (cur < line.length && depth > 0) {
      const ch = line[cur];
      if (ch === '\\') {
        cur += 2;
        continue;
      }
      if (ch === '$') inDollar = !inDollar;
      if (!inDollar) {
        if (ch === '[') depth += 1;
        else if (ch === ']') depth -= 1;
      }
      cur += 1;
    }
    if (depth === 0 && line[cur] === '{') {
      const braceClose = line.indexOf('}', cur + 1);
      if (braceClose !== -1) {
        out.push({ attrs: line.slice(cur + 1, braceClose) });
        idx = braceClose + 1;
        continue;
      }
    }
    idx = pos + 7;
  }
  return out;
}

/** @param {string} cmd */
function isDelimiterBalanced(cmd) {
  let round = 0;
  let square = 0;
  let curly = 0;
  let inQuote = false;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (ch === '"' && cmd[i - 1] !== '\\') {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === '(') round += 1;
    else if (ch === ')') {
      round -= 1;
      if (round < 0) return false;
    } else if (ch === '[') square += 1;
    else if (ch === ']') {
      square -= 1;
      if (square < 0) return false;
    } else if (ch === '{') curly += 1;
    else if (ch === '}') {
      curly -= 1;
      if (curly < 0) return false;
    }
  }
  return !inQuote && round === 0 && square === 0 && curly === 0;
}

/** @param {string} attrs @param {string} key */
function parseAttrValue(attrs, key) {
  const m = new RegExp(`\\b${key}=(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? (m[1] ?? m[2] ?? '').trim() : '';
}

/** @param {Record<string, any>} cfg */
function collectDeclaredVars(cfg) {
  /** @type {Set<string>} */
  const vars = new Set();
  for (const cmd of Array.isArray(cfg.commands) ? cfg.commands : []) {
    const m = ASSIGN_VAR_RE.exec(String(cmd));
    if (m) vars.add(m[1]);
  }
  for (const ctrl of Array.isArray(cfg.controls) ? cfg.controls : []) {
    if (ctrl?.name) vars.add(String(ctrl.name));
  }
  return vars;
}

/**
 * Lint GeoGebra/MathPlot fenced blocks and `:param{lab="..." set="..."}` bindings.
 * @param {string} markdownText
 * @param {{ baseLine?: number, checkParamRefs?: boolean }} [opts]
 * @returns {Array<{ line: number, severity: 'error'|'warning', code: string, message: string }>}
 */
export function lintGeoGebraBlocks(markdownText, opts = {}) {
  const baseLine = opts.baseLine ?? 1;
  const checkParamRefs = opts.checkParamRefs !== false;
  const lines = String(markdownText || '').split(/\r?\n/);

  /** @type {Array<{ line: number, severity: 'error'|'warning', code: string, message: string }>} */
  const issues = [];
  /** @type {Map<string, Set<string>>} */
  const labsVars = new Map();
  /** @type {Array<{ line: number, lab: string, set: string }>} */
  const paramUsages = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let activeLabLang = '';
  let activeStartLine = 0;
  /** @type {string[]} */
  let buf = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = baseLine + i;
    const line = lines[i];

    const openM = FENCE_OPEN_RE.exec(line);
    if (!inFence && openM) {
      inFence = true;
      fenceChar = openM[1][0];
      fenceLen = openM[1].length;
      const lang = (openM[2] || '').toLowerCase();
      activeLabLang =
        lang === 'geogebra' || lang === 'ggb' || lang === 'mathplot' || lang === 'microlab'
          ? lang
          : '';
      activeStartLine = lineNum;
      buf = [];
      continue;
    }

    if (inFence) {
      if (new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line)) {
        inFence = false;
        if (activeLabLang) {
          const rawYaml = buf.join('\n');
          try {
            const cfg =
              activeLabLang === 'mathplot'
                ? parseMathPlot(rawYaml)
                : activeLabLang === 'microlab'
                  ? parseMicrolab(rawYaml)
                  : parseGeoGebra(rawYaml);
            const labId = cfg.id ? String(cfg.id) : '';
            if (labId) {
              if (labsVars.has(labId)) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-004',
                  message: `شناسهٔ آزمایشگاه «${labId}» تکراری است.`,
                });
              } else {
                labsVars.set(labId, collectDeclaredVars(cfg));
              }
            }

            // Check command delimiters (GGB-003) and reserved/lowercase command traps (GGB-007)
            for (const cmd of Array.isArray(cfg.commands) ? cfg.commands : []) {
              const trimmed = String(cmd).trim();
              if (!trimmed || !isDelimiterBalanced(trimmed)) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-003',
                  message: `عدم توازن پرانتز/کروشه/گیومه در دستور GeoGebra: ${trimmed.slice(0, 60)}`,
                });
              }
              const resMatch = RESERVED_AXIS_ASSIGN_RE.exec(trimmed);
              if (resMatch) {
                const axis = resMatch[1];
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-007',
                  message: `متغیر «${axis}» در GeoGebra نام مختصات محور رزروشده است و با خطا/تغییرنام خاموش روبه‌رو می‌شود؛ از «${axis}0» استفاده کنید.`,
                });
              }
              const withoutStrings = trimmed.replace(/"(?:\\.|[^"\\])*"/g, '""');
              const lcMatch = LOWERCASE_GGB_FUNC_RE.exec(withoutStrings);
              if (lcMatch) {
                const fn = lcMatch[1];
                const fixed = CAP_MAP[/** @type {keyof typeof CAP_MAP} */ (fn)] || fn;
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-007',
                  message: `دستور GeoGebra باید با حرف بزرگ نوشته شود: «${fn}(...)» ← «${fixed}(...)».`,
                });
              }
              const ptMatch = LOWERCASE_POINT_TUPLE_RE.exec(trimmed);
              if (ptMatch && !INTENTIONAL_VECTOR_PREFIX_RE.test(ptMatch[1])) {
                const vname = ptMatch[1];
                const suggested = vname[0].toUpperCase() + vname.slice(1);
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-009',
                  message: `نام «${vname} = (x, y)» با حرف کوچک در GeoGebra به‌جای نقطه به‌صورت بردار از مبدأ رسم می‌شود؛ از «${suggested}» استفاده کنید.`,
                });
              }
            }

            // Check expressions in visibleWhen / missions / readouts / explain (GGB-006)
            for (const ctrl of Array.isArray(cfg.controls) ? cfg.controls : []) {
              if (ctrl?.visibleWhen && !validateExpression(ctrl.visibleWhen).ok) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-006',
                  message: `عبارت visibleWhen نامعتبر در کنترل «${ctrl.name}».`,
                });
              }
            }
            for (const m of Array.isArray(cfg.missions) ? cfg.missions : []) {
              if (m?.check && !validateExpression(m.check).ok) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-006',
                  message: `عبارت شرط مأموریت «${m.id}» نامعتبر است.`,
                });
              }
            }
            for (const r of Array.isArray(cfg.readouts) ? cfg.readouts : []) {
              if (r?.visibleWhen && !validateExpression(r.visibleWhen).ok) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-006',
                  message: `عبارت visibleWhen در readout «${r.label || ''}» نامعتبر است.`,
                });
              }
              for (const cs of Array.isArray(r?.cases) ? r.cases : []) {
                if (cs?.when && !validateExpression(cs.when).ok) {
                  issues.push({
                    line: activeStartLine,
                    severity: 'error',
                    code: 'GGB-006',
                    message: `عبارت when در حالت readout «${r.label || ''}» نامعتبر است.`,
                  });
                }
              }
              if (typeof r?.formula === 'string') {
                const slotRe = /\{([^{}]+?)(?::(?:\.\d+f|d))?\}/g;
                let sm;
                while ((sm = slotRe.exec(r.formula)) !== null) {
                  const inner = sm[1].trim();
                  const isFormattedSlot = r.formula.slice(sm.index, sm.index + sm[0].length).includes(':');
                  const usedDeclared = (r.vars || []).some(/** @param {string} v */ (v) =>
                    new RegExp(`\\b${v}\\b`).test(inner),
                  );
                  if ((isFormattedSlot || usedDeclared) && !validateExpression(inner).ok) {
                    issues.push({
                      line: activeStartLine,
                      severity: 'warning',
                      code: 'GGB-006',
                      message: `عبارت readout نامعتبر: {${inner}}`,
                    });
                  }
                }
              }
            }

            for (const entry of Array.isArray(cfg.explain) ? cfg.explain : []) {
              if (entry && typeof entry === 'object' && entry.when && !validateExpression(entry.when).ok) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-006',
                  message: `عبارت when نامعتبر در راهنمای توضیح.`,
                });
              }
              const txt = typeof entry === 'string' ? entry : entry?.text;
              const rawMatch = findRawAsciiMathPattern(txt || '');
              if (rawMatch) {
                issues.push({
                  line: activeStartLine,
                  severity: 'warning',
                  code: 'GGB-008',
                  message: `فرمول ریاضی درون explain بدون $...$ نوشته شده است («${rawMatch}»)؛ در نمایش RTL وارونه می‌شود.`,
                });
              }
            }

            // Validate MathPlot v2 primitive expressions (plots, regions, labels, repeat, draggable)
            const checkExpr = (/** @type {unknown} */ expr, /** @type {string} */ label) => {
              if (typeof expr === 'string' && expr.trim() && !validateExpression(expr).ok) {
                issues.push({
                  line: activeStartLine,
                  severity: 'error',
                  code: 'GGB-006',
                  message: `عبارت ریاضی نامعتبر در ${label}: «${expr}»`,
                });
              }
            };
            const checkPrimitiveList = (/** @type {Record<string, any>} */ src, /** @type {string} */ prefix) => {
              for (const pl of Array.isArray(src.plots) ? src.plots : []) {
                checkExpr(pl?.expr, `${prefix}plots.expr`);
                checkExpr(pl?.xExpr, `${prefix}plots.xExpr`);
                checkExpr(pl?.yExpr, `${prefix}plots.yExpr`);
                checkExpr(pl?.visibleWhen, `${prefix}plots.visibleWhen`);
              }
              for (const rg of Array.isArray(src.regions) ? src.regions : []) {
                for (const k of ['x1', 'x2', 'y1', 'y2', 'visibleWhen']) {
                  checkExpr(rg?.[k], `${prefix}regions.${k}`);
                }
              }
              for (const lb of Array.isArray(src.labels) ? src.labels : []) {
                checkExpr(lb?.x, `${prefix}labels.x`);
                checkExpr(lb?.y, `${prefix}labels.y`);
                checkExpr(lb?.visibleWhen, `${prefix}labels.visibleWhen`);
              }
              for (const iv of Array.isArray(src.intervals) ? src.intervals : []) {
                for (const k of ['from', 'to', 'y', 'visibleWhen']) {
                  checkExpr(iv?.[k], `${prefix}intervals.${k}`);
                }
              }
              for (const sg of Array.isArray(src.segments) ? src.segments : []) {
                for (const k of ['x1', 'y1', 'x2', 'y2', 'visibleWhen']) {
                  checkExpr(sg?.[k], `${prefix}segments.${k}`);
                }
              }
              for (const pt of Array.isArray(src.points) ? src.points : []) {
                for (const k of ['x', 'y', 'visibleWhen']) {
                  checkExpr(pt?.[k], `${prefix}points.${k}`);
                }
              }
            };
            checkPrimitiveList(cfg, '');
            for (const rep of Array.isArray(cfg.repeat) ? cfg.repeat : []) {
              checkExpr(rep?.from, 'repeat.from');
              checkExpr(rep?.to, 'repeat.to');
              checkExpr(rep?.step, 'repeat.step');
              checkExpr(rep?.visibleWhen, 'repeat.visibleWhen');
              checkPrimitiveList(rep || {}, 'repeat.');
            }

            if (typeof cfg.caption === 'string') {
              const rawCap = findRawAsciiMathPattern(cfg.caption);
              if (rawCap) {
                issues.push({
                  line: activeStartLine,
                  severity: 'warning',
                  code: 'GGB-008',
                  message: `فرمول ریاضی درون caption بدون $...$ نوشته شده است («${rawCap}»).`,
                });
              }
            }
          } catch (err) {
            issues.push({
              line: activeStartLine,
              severity: 'error',
              code: 'GGB-001',
              message: `خطا در بلوک آزمایشگاه (${activeLabLang}): ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        activeLabLang = '';
        buf = [];
        continue;
      }
      if (activeLabLang) buf.push(line);
      continue;
    }

    if (checkParamRefs && line.includes(':param[')) {
      for (const { attrs } of extractParamDirectives(line)) {
        paramUsages.push({
          line: lineNum,
          lab: parseAttrValue(attrs, 'lab'),
          set: parseAttrValue(attrs, 'set'),
        });
      }
    }
  }

  if (checkParamRefs) {
    for (const usage of paramUsages) {
      if (!usage.lab || !labsVars.has(usage.lab)) {
        issues.push({
          line: usage.line,
          severity: 'warning',
          code: 'GGB-005',
          message: `:param به آزمایشگاه ناموجود «${usage.lab || '(خالی)'}» اشاره می‌کند.`,
        });
        continue;
      }
      const allowedVars = labsVars.get(usage.lab);
      if (allowedVars && allowedVars.size > 0 && usage.set) {
        for (const seg of usage.set.split(',')) {
          const eq = seg.indexOf('=');
          if (eq <= 0) continue;
          const varName = seg.slice(0, eq).trim();
          if (varName && !allowedVars.has(varName)) {
            issues.push({
              line: usage.line,
              severity: 'warning',
              code: 'GGB-005',
              message: `:param مقدار متغیر تعریف‌نشدهٔ «${varName}» را در «${usage.lab}» تغییر می‌دهد.`,
            });
          }
        }
      }
    }
  }

  return issues;
}

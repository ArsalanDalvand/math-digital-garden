/**
 * Pure zero-DOM geometry & SVG renderer for MathPlot v2.
 * Shared identically by:
 *   - `math-plot.ts` (interactive 60fps browser canvas with KaTeX overlay + dragging)
 *   - `compile_labs.mjs` / `generate-lab-posters.mjs` (300-DPI posters)
 *   - `tests/frontend/math-plot.test.mjs` (Node unit tests)
 */

import { evaluateExpression, formatReadoutFormula } from './expression-eval.mjs';

const MAX_REPEAT_ITERS = 64;

/**
 * @param {string | number | undefined} exprOrNum
 * @param {Record<string, number>} vars
 * @returns {number}
 */
export function evalNum(exprOrNum, vars) {
  if (exprOrNum === undefined || exprOrNum === null) return Number.NaN;
  if (typeof exprOrNum === 'number') return exprOrNum;
  const trimmed = String(exprOrNum).trim();
  if (!trimmed) return Number.NaN;
  const direct = Number(trimmed);
  if (Number.isFinite(direct)) return direct;
  try {
    const val = Number(evaluateExpression(trimmed, vars));
    return Number.isFinite(val) ? val : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/**
 * @param {string | undefined} cond
 * @param {Record<string, number>} vars
 * @returns {boolean}
 */
export function isItemVisible(cond, vars) {
  if (!cond) return true;
  try {
    return Boolean(evaluateExpression(cond, vars));
  } catch {
    return true;
  }
}

/**
 * Expand bounds to match viewport aspect ratio when `equalAxes` is enabled.
 * @param {[number, number, number, number]} bounds
 * @param {number} width
 * @param {number} height
 * @param {boolean} [equalAxes]
 * @returns {[number, number, number, number]}
 */
export function normalizeAspectBounds(bounds, width, height, equalAxes = false) {
  let [x0, x1, y0, y1] = bounds;
  if (!equalAxes || !(width > 0) || !(height > 0)) return [x0, x1, y0, y1];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const targetRatio = width / height;
  if (!(dx > 0) || !(dy > 0)) return [x0, x1, y0, y1];
  const curRatio = dx / dy;
  if (curRatio < targetRatio) {
    const cx = (x0 + x1) / 2;
    const half = (dy * targetRatio) / 2;
    x0 = cx - half;
    x1 = cx + half;
  } else if (curRatio > targetRatio) {
    const cy = (y0 + y1) / 2;
    const half = dx / targetRatio / 2;
    y0 = cy - half;
    y1 = cy + half;
  }
  return [x0, x1, y0, y1];
}

/**
 * Interpolate `{expr}`, `{expr:d}`, and `{expr:.2f}` inside a label string.
 * @param {string} template
 * @param {Record<string, number>} vars
 * @returns {string}
 */
export function interpolateLabelText(template, vars) {
  if (!template || typeof template !== 'string') return '';
  if (!template.includes('{')) return template;
  return formatReadoutFormula(template, vars);
}

/** @param {number} span */
export function niceTickStep(span) {
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const raw = span / 8;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const frac = raw / pow;
  if (frac <= 1.5) return pow;
  if (frac <= 3) return 2 * pow;
  if (frac <= 7) return 5 * pow;
  return 10 * pow;
}

/** @param {string} raw */
function escapeXml(raw) {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** @param {string} raw */
function stripTexForSvg(raw) {
  return String(raw || '')
    .replace(/\$/g, '')
    .replace(/\\(?:left|right|displaystyle|textstyle)\b/g, '')
    .replace(/\\mathbb\{R\}/g, 'ℝ')
    .replace(/\\mathbb\{N\}/g, 'ℕ')
    .replace(/\\mathbb\{Z\}/g, 'ℤ')
    .replace(/\\mathbb\{Q\}/g, 'ℚ')
    .replace(/\\varepsilon/g, 'ε')
    .replace(/\\epsilon/g, 'ε')
    .replace(/\\delta/g, 'δ')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\gamma/g, 'γ')
    .replace(/\\lambda/g, 'λ')
    .replace(/\\infty/g, '∞')
    .replace(/\\sup/g, 'sup')
    .replace(/\\inf/g, 'inf')
    .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
    .replace(/\\in\b/g, '∈')
    .replace(/\\notin\b/g, '∉')
    .replace(/\\subset\b/g, '⊂')
    .replace(/\\supset\b/g, '⊃')
    .replace(/\\subseteq\b/g, '⊆')
    .replace(/\\supseteq\b/g, '⊇')
    .replace(/\\cup\b/g, '∪')
    .replace(/\\bigcup\b/g, '⋃')
    .replace(/\\cap\b/g, '∩')
    .replace(/\\le\b/g, '≤')
    .replace(/\\ge\b/g, '≥')
    .replace(/\\neq\b/g, '≠')
    .replace(/\\forall\b/g, '∀')
    .replace(/\\exists\b/g, '∃')
    .replace(/\\cdot\b/g, '·')
    .replace(/\\times\b/g, '×')
    .replace(/\\to\b/g, '→')
    .replace(/\\\|/g, '‖')
    .replace(/[{}]/g, '')
    .trim();
}

/**
 * Expand a MathPlot config's `repeat` blocks into flat primitive arrays paired with their loop scopes.
 * @param {Record<string, any>} config
 * @param {Record<string, number>} vars
 */
function expandPrimitives(config, vars) {
  /** @type {Array<{ item: any, scope: Record<string, number> }>} */
  const regions = (config.regions ?? []).map((/** @type {any} */ item) => ({ item, scope: vars }));
  /** @type {Array<{ item: any, scope: Record<string, number> }>} */
  const plots = (config.plots ?? []).map((/** @type {any} */ item) => ({ item, scope: vars }));
  /** @type {Array<{ item: any, scope: Record<string, number> }>} */
  const intervals = (config.intervals ?? []).map((/** @type {any} */ item) => ({ item, scope: vars }));
  /** @type {Array<{ item: any, scope: Record<string, number> }>} */
  const segments = (config.segments ?? []).map((/** @type {any} */ item) => ({ item, scope: vars }));
  /** @type {Array<{ item: any, scope: Record<string, number>, pointIdx: number }>} */
  const points = (config.points ?? []).map((/** @type {any} */ item, /** @type {number} */ idx) => ({
    item,
    scope: vars,
    pointIdx: idx,
  }));
  /** @type {Array<{ item: any, scope: Record<string, number> }>} */
  const labels = (config.labels ?? []).map((/** @type {any} */ item) => ({ item, scope: vars }));

  for (const rep of config.repeat ?? []) {
    if (!rep || typeof rep !== 'object' || !rep.var) continue;
    if (!isItemVisible(rep.visibleWhen, vars)) continue;
    const fromVal = evalNum(rep.from, vars);
    const toVal = evalNum(rep.to, vars);
    const stepVal = rep.step !== undefined ? Math.abs(evalNum(rep.step, vars)) : 1;
    const maxCount = Math.min(
      MAX_REPEAT_ITERS,
      Number.isInteger(rep.maxCount) && rep.maxCount > 0 ? rep.maxCount : MAX_REPEAT_ITERS,
    );
    if (!Number.isFinite(fromVal) || !Number.isFinite(toVal) || !(stepVal > 0)) continue;
    let count = 0;
    for (let k = fromVal; k <= toVal + 1e-9 && count < maxCount; k += stepVal) {
      count += 1;
      const scope = { ...vars, [rep.var]: k };
      for (const item of rep.regions ?? []) regions.push({ item, scope });
      for (const item of rep.plots ?? []) plots.push({ item, scope });
      for (const item of rep.intervals ?? []) intervals.push({ item, scope });
      for (const item of rep.segments ?? []) segments.push({ item, scope });
      for (const item of rep.points ?? []) points.push({ item, scope, pointIdx: -1 });
      for (const item of rep.labels ?? []) labels.push({ item, scope });
    }
  }

  return { regions, plots, intervals, segments, points, labels };
}

/**
 * Adapt dark hex label colors for legible contrast on dark surfaces (`#0f172a`).
 * Neutral dark grays snap to `#e2e8f0`; saturated dark hues blend 45% toward white.
 * @param {string} color
 * @returns {string}
 */
export function adaptColorForDarkTheme(color) {
  if (typeof color !== 'string') return '#e2e8f0';
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const num = Number.parseInt(m[1], 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= 0.42) return color;
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread < 42) return '#e2e8f0';
  const blend = (/** @type {number} */ c) => Math.min(255, Math.round(c + (255 - c) * 0.45));
  const toHex = (/** @type {number} */ c) => c.toString(16).padStart(2, '0');
  return `#${toHex(blend(r))}${toHex(blend(g))}${toHex(blend(b))}`;
}

/**
 * Compute full 2D geometry in SVG pixel coordinates for MathPlot v2.
 * @param {Record<string, any>} config
 * @param {Record<string, number>} vars
 * @param {[number, number, number, number]} rawBounds
 * @param {number} width
 * @param {number} height
 */
export function computeMathPlotGeometry(config, vars, rawBounds, width, height) {
  const bounds = normalizeAspectBounds(rawBounds, width, height, Boolean(config.equalAxes));
  const [xmin, xmax, ymin, ymax] = bounds;
  const toX = (/** @type {number} */ x) => ((x - xmin) / (xmax - xmin)) * width;
  const toY = (/** @type {number} */ y) => height - ((y - ymin) / (ymax - ymin)) * height;

  const expanded = expandPrimitives(config, vars);

  /** @type {Array<{ kind: 'rect', x: number, y: number, w: number, h: number, color: string, opacity: number, stroke?: string, strokeWidth: number, dashed: boolean } | { kind: 'poly', points: string, color: string, opacity: number, stroke?: string, strokeWidth: number, dashed: boolean }>} */
  const regions = [];
  for (const { item: reg, scope } of expanded.regions) {
    if (!isItemVisible(reg.visibleWhen, scope)) continue;
    const color = reg.color || '#3b82f6';
    const opacity = typeof reg.opacity === 'number' && Number.isFinite(reg.opacity) ? reg.opacity : 0.14;
    const strokeWidth = typeof reg.strokeWidth === 'number' ? reg.strokeWidth : 1;
    const dashed = Boolean(reg.dashed);
    if (Array.isArray(reg.polygon) && reg.polygon.length >= 3) {
      const pts = [];
      let valid = true;
      for (const pair of reg.polygon) {
        if (!Array.isArray(pair) || pair.length < 2) {
          valid = false;
          break;
        }
        const px = evalNum(pair[0], scope);
        const py = evalNum(pair[1], scope);
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          valid = false;
          break;
        }
        pts.push(`${toX(px).toFixed(2)},${toY(py).toFixed(2)}`);
      }
      if (valid) {
        regions.push({
          kind: 'poly',
          points: pts.join(' '),
          color,
          opacity,
          stroke: reg.stroke,
          strokeWidth,
          dashed,
        });
      }
    } else {
      const rx1 = evalNum(reg.x1, scope);
      const rx2 = evalNum(reg.x2, scope);
      const ry1 = evalNum(reg.y1, scope);
      const ry2 = evalNum(reg.y2, scope);
      if (![rx1, rx2, ry1, ry2].every(Number.isFinite)) continue;
      const px1 = toX(Math.min(rx1, rx2));
      const px2 = toX(Math.max(rx1, rx2));
      const pyTop = toY(Math.max(ry1, ry2));
      const pyBot = toY(Math.min(ry1, ry2));
      regions.push({
        kind: 'rect',
        x: px1,
        y: pyTop,
        w: Math.max(0, px2 - px1),
        h: Math.max(0, pyBot - pyTop),
        color,
        opacity,
        stroke: reg.stroke,
        strokeWidth,
        dashed,
      });
    }
  }

  /** @type {Array<{ path: string, color: string, strokeWidth: number, dashed: boolean, fill?: string, fillOpacity: number, label?: string }>} */
  const curves = [];
  for (const { item: curve, scope } of expanded.plots) {
    if (!isItemVisible(curve.visibleWhen, scope)) continue;
    let path = '';
    if (curve.xExpr && curve.yExpr) {
      const t0 = evalNum(curve.tMin ?? 0, scope);
      const t1 = evalNum(curve.tMax ?? Math.PI * 2, scope);
      const steps = Math.min(480, Math.max(24, Number(curve.steps) || 200));
      if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 >= t1) continue;
      let drawing = false;
      for (let i = 0; i <= steps; i += 1) {
        const t = t0 + ((t1 - t0) * i) / steps;
        let x = Number.NaN;
        let y = Number.NaN;
        try {
          const pScope = { ...scope, t };
          x = Number(evaluateExpression(curve.xExpr, pScope));
          y = Number(evaluateExpression(curve.yExpr, pScope));
        } catch {}
        if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) {
          drawing = false;
          continue;
        }
        const px = toX(x).toFixed(2);
        const py = toY(y).toFixed(2);
        path += drawing ? ` L ${px} ${py}` : `${path ? ' ' : ''}M ${px} ${py}`;
        drawing = true;
      }
      if (path && curve.closed) path += ' Z';
    } else if (curve.expr) {
      const d0Raw = Array.isArray(curve.domain) ? evalNum(curve.domain[0], scope) : xmin;
      const d1Raw = Array.isArray(curve.domain) ? evalNum(curve.domain[1], scope) : xmax;
      const d0 = Number.isFinite(d0Raw) ? Math.max(xmin, d0Raw) : xmin;
      const d1 = Number.isFinite(d1Raw) ? Math.min(xmax, d1Raw) : xmax;
      if (d0 > d1) continue;
      const steps = Math.min(360, Math.max(40, Number(curve.steps) || 200));
      let drawing = false;
      for (let i = 0; i <= steps; i += 1) {
        const x = d0 + ((d1 - d0) * i) / steps;
        let y = Number.NaN;
        try {
          y = Number(evaluateExpression(curve.expr, { ...scope, x }));
        } catch {}
        if (!Number.isFinite(y) || Math.abs(y) > 1e6) {
          drawing = false;
          continue;
        }
        const px = toX(x).toFixed(2);
        const py = toY(y).toFixed(2);
        path += drawing ? ` L ${px} ${py}` : `${path ? ' ' : ''}M ${px} ${py}`;
        drawing = true;
      }
    }
    if (path) {
      curves.push({
        path,
        color: curve.color || '#2563eb',
        strokeWidth: typeof curve.strokeWidth === 'number' ? curve.strokeWidth : 2.5,
        dashed: Boolean(curve.dashed),
        fill: curve.fill,
        fillOpacity: typeof curve.fillOpacity === 'number' ? curve.fillOpacity : 0.14,
        label: curve.label,
      });
    }
  }

  /** @type {Array<{ x1: number, x2: number, y: number, color: string, openLeft: boolean, openRight: boolean, band: boolean, strokeWidth: number }>} */
  const ivs = [];
  for (const { item: iv, scope } of expanded.intervals) {
    if (!isItemVisible(iv.visibleWhen, scope)) continue;
    const a = evalNum(iv.from, scope);
    const b = evalNum(iv.to, scope);
    const y = evalNum(iv.y ?? 0, scope);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(y)) continue;
    ivs.push({
      x1: toX(Math.min(a, b)),
      x2: toX(Math.max(a, b)),
      y: toY(y),
      color: iv.color || '#d97706',
      openLeft: Boolean(iv.openLeft),
      openRight: Boolean(iv.openRight),
      band: Boolean(iv.band),
      strokeWidth: typeof iv.strokeWidth === 'number' ? iv.strokeWidth : 5,
    });
  }

  /** @type {Array<{ x1: number, y1: number, x2: number, y2: number, color: string, dashed: boolean, strokeWidth: number, arrowEnd: boolean }>} */
  const segs = [];
  for (const { item: seg, scope } of expanded.segments) {
    if (!isItemVisible(seg.visibleWhen, scope)) continue;
    const x1 = evalNum(seg.x1, scope);
    const y1 = evalNum(seg.y1, scope);
    const x2 = evalNum(seg.x2, scope);
    const y2 = evalNum(seg.y2, scope);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    segs.push({
      x1: toX(x1),
      y1: toY(y1),
      x2: toX(x2),
      y2: toY(y2),
      color: seg.color || '#dc2626',
      dashed: Boolean(seg.dashed),
      strokeWidth: typeof seg.strokeWidth === 'number' ? seg.strokeWidth : 2,
      arrowEnd: Boolean(seg.arrowEnd),
    });
  }

  /** @type {Array<{ cx: number, cy: number, r: number, color: string, hollow: boolean, label?: string, pointIdx: number, draggable?: any }>} */
  const pts = [];
  for (const { item: pt, scope, pointIdx } of expanded.points) {
    if (!isItemVisible(pt.visibleWhen, scope)) continue;
    const x = evalNum(pt.x, scope);
    const y = evalNum(pt.y, scope);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const label = pt.label ? interpolateLabelText(String(pt.label), scope) : undefined;
    pts.push({
      cx: toX(x),
      cy: toY(y),
      r: typeof pt.r === 'number' ? pt.r : 5.5,
      color: pt.color || '#16a34a',
      hollow: Boolean(pt.hollow),
      label,
      pointIdx,
      draggable: pt.draggable,
    });
  }

  /** @type {Array<{ x: number, y: number, text: string, color: string, align: string, valign: string, bg: boolean, fontSize: number }>} */
  const labels = [];
  for (const { item: lbl, scope } of expanded.labels) {
    if (!isItemVisible(lbl.visibleWhen, scope)) continue;
    const lx = evalNum(lbl.x, scope);
    const ly = evalNum(lbl.y, scope);
    if (!Number.isFinite(lx) || !Number.isFinite(ly)) continue;
    const rawText = typeof lbl.text === 'string' ? lbl.text : String(lbl.text ?? '');
    if (!rawText.trim()) continue;
    const dx = typeof lbl.dx === 'number' ? lbl.dx : 0;
    const dy = typeof lbl.dy === 'number' ? lbl.dy : 0;
    labels.push({
      x: toX(lx) + dx,
      y: toY(ly) + dy,
      text: interpolateLabelText(rawText, scope),
      color: lbl.color || '',
      align: lbl.align || 'center',
      valign: lbl.valign || 'middle',
      bg: Boolean(lbl.bg),
      fontSize: typeof lbl.fontSize === 'number' ? lbl.fontSize : 13,
    });
  }

  return {
    bounds,
    regions,
    curves,
    pts,
    segs,
    ivs,
    labels,
    origin: { x: toX(0), y: toY(0) },
  };
}

/**
 * Render a complete standalone SVG markup string for MathPlot v2.
 * @param {Record<string, any>} config
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, bounds?: [number, number, number, number], theme?: 'light'|'dark'|'sepia', includeLabels?: boolean }} [opts]
 * @returns {string}
 */
export function renderMathPlotSvgString(config, vars, opts = {}) {
  const width = Math.max(320, opts.width || config.width || 800);
  const height = Math.max(180, opts.height || config.height || 480);
  const rawBounds = opts.bounds ?? config.bounds ?? [-4, 4, -3, 3];
  const theme = opts.theme || 'light';
  const includeLabels = opts.includeLabels !== false;

  const palette =
    theme === 'dark'
      ? { bg: '#0f172a', fg: '#e2e8f0', grid: 'rgba(226,232,240,0.11)', axis: 'rgba(226,232,240,0.52)', tick: 'rgba(226,232,240,0.72)', hole: '#0f172a', pill: 'rgba(15,23,42,0.86)' }
      : theme === 'sepia'
        ? { bg: '#f8f2e4', fg: '#292524', grid: 'rgba(41,37,36,0.11)', axis: 'rgba(41,37,36,0.48)', tick: 'rgba(41,37,36,0.70)', hole: '#f8f2e4', pill: 'rgba(248,242,228,0.9)' }
        : { bg: '#ffffff', fg: '#0f172a', grid: 'rgba(15,23,42,0.09)', axis: 'rgba(15,23,42,0.45)', tick: 'rgba(15,23,42,0.68)', hole: '#ffffff', pill: 'rgba(255,255,255,0.9)' };

  const geom = computeMathPlotGeometry(config, vars, rawBounds, width, height);
  const adaptColor = (/** @type {string} */ c) => (theme === 'dark' ? adaptColorForDarkTheme(c) : c);
  const [xmin, xmax, ymin, ymax] = geom.bounds;
  const toX = (/** @type {number} */ x) => ((x - xmin) / (xmax - xmin)) * width;
  const toY = (/** @type {number} */ y) => height - ((y - ymin) / (ymax - ymin)) * height;
  const showAxes = config.showAxes !== false;
  const showGrid = config.showGrid !== false;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="${palette.bg}"/>`,
  ];

  // Arrow marker defs
  const arrowColors = new Set(geom.segs.filter((s) => s.arrowEnd).map((s) => adaptColor(s.color)));
  if (arrowColors.size > 0) {
    parts.push('<defs>');
    for (const c of arrowColors) {
      const id = `mp-arr-${c.replace(/[^a-zA-Z0-9]/g, '')}`;
      parts.push(
        `<marker id="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${escapeXml(c)}"/></marker>`,
      );
    }
    parts.push('</defs>');
  }

  // Grid & ticks
  const emitXTicks = () => {
    if (Array.isArray(config.xTicks)) {
      return config.xTicks.map((/** @type {any} */ tk) =>
        typeof tk === 'number' ? { value: tk, label: String(Number(tk.toFixed(3))) } : tk,
      );
    }
    const step = niceTickStep(xmax - xmin);
    const arr = [];
    for (let x = Math.ceil(xmin / step) * step; x <= xmax + 1e-9; x += step) {
      arr.push({ value: x, label: String(Number(x.toFixed(2))) });
    }
    return arr;
  };
  const emitYTicks = () => {
    if (Array.isArray(config.yTicks)) {
      return config.yTicks.map((/** @type {any} */ tk) =>
        typeof tk === 'number' ? { value: tk, label: String(Number(tk.toFixed(3))) } : tk,
      );
    }
    const step = niceTickStep(ymax - ymin);
    const arr = [];
    for (let y = Math.ceil(ymin / step) * step; y <= ymax + 1e-9; y += step) {
      arr.push({ value: y, label: String(Number(y.toFixed(2))) });
    }
    return arr;
  };

  const xTicks = emitXTicks();
  const yTicks = emitYTicks();

  if (showGrid) {
    for (const tk of xTicks) {
      const px = toX(tk.value).toFixed(1);
      parts.push(`<line x1="${px}" y1="0" x2="${px}" y2="${height}" stroke="${palette.grid}" stroke-width="1"/>`);
    }
    for (const tk of yTicks) {
      const py = toY(tk.value).toFixed(1);
      parts.push(`<line x1="0" y1="${py}" x2="${width}" y2="${py}" stroke="${palette.grid}" stroke-width="1"/>`);
    }
  }

  // Regions (behind axes/curves)
  for (const r of geom.regions) {
    const dash = r.dashed ? ' stroke-dasharray="5 4"' : '';
    const fillCol = adaptColor(r.color);
    const strokeCol = r.stroke ? adaptColor(r.stroke) : '';
    const strokeAttr = strokeCol ? ` stroke="${escapeXml(strokeCol)}" stroke-width="${r.strokeWidth}"${dash}` : '';
    if (r.kind === 'rect') {
      parts.push(
        `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" fill="${escapeXml(fillCol)}" fill-opacity="${r.opacity}"${strokeAttr}/>`,
      );
    } else {
      parts.push(
        `<polygon points="${r.points}" fill="${escapeXml(fillCol)}" fill-opacity="${r.opacity}"${strokeAttr}/>`,
      );
    }
  }

  // Axes & tick labels
  if (showAxes) {
    if (geom.origin.y >= 0 && geom.origin.y <= height) {
      parts.push(`<line x1="0" y1="${geom.origin.y.toFixed(1)}" x2="${width}" y2="${geom.origin.y.toFixed(1)}" stroke="${palette.axis}" stroke-width="1.5"/>`);
    }
    if (geom.origin.x >= 0 && geom.origin.x <= width) {
      parts.push(`<line x1="${geom.origin.x.toFixed(1)}" y1="0" x2="${geom.origin.x.toFixed(1)}" y2="${height}" stroke="${palette.axis}" stroke-width="1.5"/>`);
    }
    for (const tk of xTicks) {
      if (Math.abs(tk.value) < 1e-9 && !Array.isArray(config.xTicks)) continue;
      const px = toX(tk.value).toFixed(1);
      if (Number(px) < 12 || Number(px) > width - 12) continue;
      const ly = Math.min(height - 8, Math.max(16, geom.origin.y + 16)).toFixed(1);
      parts.push(
        `<text x="${px}" y="${ly}" text-anchor="middle" fill="${palette.tick}" font-size="11.5" font-family="ui-monospace, SFMono-Regular, monospace">${escapeXml(stripTexForSvg(tk.label))}</text>`,
      );
    }
    for (const tk of yTicks) {
      if (Math.abs(tk.value) < 1e-9 && !Array.isArray(config.yTicks)) continue;
      const py = toY(tk.value).toFixed(1);
      if (Number(py) < 12 || Number(py) > height - 12) continue;
      const lx = Math.min(width - 18, Math.max(22, geom.origin.x - 8)).toFixed(1);
      parts.push(
        `<text x="${lx}" y="${py}" text-anchor="end" dominant-baseline="middle" fill="${palette.tick}" font-size="11.5" font-family="ui-monospace, SFMono-Regular, monospace">${escapeXml(stripTexForSvg(tk.label))}</text>`,
      );
    }
  }

  // Intervals
  for (const iv of geom.ivs) {
    const color = adaptColor(iv.color);
    const w = Math.max(0, iv.x2 - iv.x1);
    if (iv.band) {
      parts.push(`<rect x="${iv.x1.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${height}" fill="${escapeXml(color)}" fill-opacity="0.11"/>`);
    }
    parts.push(`<line x1="${iv.x1.toFixed(1)}" y1="${iv.y.toFixed(1)}" x2="${iv.x2.toFixed(1)}" y2="${iv.y.toFixed(1)}" stroke="${escapeXml(color)}" stroke-width="${iv.strokeWidth}" stroke-linecap="round"/>`);
    const endR = Math.max(3.8, iv.strokeWidth * 0.88);
    parts.push(`<circle cx="${iv.x1.toFixed(1)}" cy="${iv.y.toFixed(1)}" r="${endR.toFixed(1)}" fill="${iv.openLeft ? palette.hole : escapeXml(color)}" stroke="${escapeXml(color)}" stroke-width="2"/>`);
    parts.push(`<circle cx="${iv.x2.toFixed(1)}" cy="${iv.y.toFixed(1)}" r="${endR.toFixed(1)}" fill="${iv.openRight ? palette.hole : escapeXml(color)}" stroke="${escapeXml(color)}" stroke-width="2"/>`);
  }

  // Curves (cartesian & parametric)
  for (const c of geom.curves) {
    const color = adaptColor(c.color);
    const dash = c.dashed ? ' stroke-dasharray="6 4"' : '';
    const fillAttr = c.fill ? ` fill="${escapeXml(adaptColor(c.fill))}" fill-opacity="${c.fillOpacity}"` : ' fill="none"';
    parts.push(
      `<path d="${c.path}"${fillAttr} stroke="${escapeXml(color)}" stroke-width="${c.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`,
    );
  }

  // Segments
  for (const s of geom.segs) {
    const color = adaptColor(s.color);
    const dash = s.dashed ? ' stroke-dasharray="6 4"' : '';
    const marker = s.arrowEnd ? ` marker-end="url(#mp-arr-${color.replace(/[^a-zA-Z0-9]/g, '')})"` : '';
    parts.push(
      `<line x1="${s.x1.toFixed(1)}" y1="${s.y1.toFixed(1)}" x2="${s.x2.toFixed(1)}" y2="${s.y2.toFixed(1)}" stroke="${escapeXml(color)}" stroke-width="${s.strokeWidth}"${dash}${marker}/>`,
    );
  }

  // Points
  for (const p of geom.pts) {
    const color = adaptColor(p.color);
    parts.push(
      `<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${p.r}" fill="${p.hollow ? palette.hole : escapeXml(color)}" stroke="${p.hollow ? escapeXml(color) : palette.hole}" stroke-width="${p.hollow ? 2.2 : 1.6}"/>`,
    );
    if (includeLabels && p.label) {
      parts.push(
        `<text x="${(p.cx + 8).toFixed(1)}" y="${(p.cy - 8).toFixed(1)}" fill="${escapeXml(color)}" font-size="12" font-weight="700">${escapeXml(stripTexForSvg(p.label))}</text>`,
      );
    }
  }

  // Labels (standalone SVG fallback)
  if (includeLabels) {
    for (const lbl of geom.labels) {
      const anchor = lbl.align === 'left' ? 'start' : lbl.align === 'right' ? 'end' : 'middle';
      const baseline = lbl.valign === 'top' ? 'hanging' : lbl.valign === 'bottom' ? 'auto' : 'middle';
      const baseColor = lbl.color || palette.fg;
      const color = adaptColor(baseColor);
      const text = stripTexForSvg(lbl.text);
      if (lbl.bg) {
        const w = Math.max(24, text.length * lbl.fontSize * 0.6 + 10);
        const rx = anchor === 'start' ? lbl.x - 4 : anchor === 'end' ? lbl.x - w + 4 : lbl.x - w / 2;
        parts.push(
          `<rect x="${rx.toFixed(1)}" y="${(lbl.y - lbl.fontSize * 0.72).toFixed(1)}" width="${w.toFixed(1)}" height="${(lbl.fontSize * 1.44).toFixed(1)}" rx="5" fill="${palette.pill}"/>`,
        );
      }
      parts.push(
        `<text x="${lbl.x.toFixed(1)}" y="${lbl.y.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="${baseline}" fill="${escapeXml(color)}" font-size="${lbl.fontSize}" font-weight="600">${escapeXml(text)}</text>`,
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

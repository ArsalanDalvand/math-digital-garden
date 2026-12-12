/**
 * Lightweight zero-dependency 60fps 1D/2D analytical SVG plotter (#21).
 * Implements the shared LabHandle interface with 0ms cold boot, OKLCH theme integration,
 * Pan/Zoom, function plots, sequences, intervals, points, segments, and SVG/PNG export.
 */

import { evaluateExpression } from './expression-eval.mjs';
import type { CanvasThemeMode, LabHandle } from './rpc-client.ts';
import type { LabControlSpec } from './control-deck.ts';

export interface MathPlotCurve {
  expr: string;
  label?: string;
  color?: string;
  strokeWidth?: number;
  domain?: [number, number];
  visibleWhen?: string;
}

export interface MathPlotPoint {
  x: string | number;
  y: string | number;
  label?: string;
  color?: string;
  r?: number;
  visibleWhen?: string;
}

export interface MathPlotSegment {
  x1: string | number;
  y1: string | number;
  x2: string | number;
  y2: string | number;
  color?: string;
  dashed?: boolean;
  strokeWidth?: number;
  visibleWhen?: string;
}

export interface MathPlotInterval {
  from: string | number;
  to: string | number;
  y?: string | number;
  color?: string;
  openLeft?: boolean;
  openRight?: boolean;
  band?: boolean;
  visibleWhen?: string;
}

export interface MathPlotConfig {
  id?: string;
  width?: number;
  height?: number;
  bounds?: [number, number, number, number];
  controls?: LabControlSpec[];
  plots?: MathPlotCurve[];
  points?: MathPlotPoint[];
  segments?: MathPlotSegment[];
  intervals?: MathPlotInterval[];
}

function evalNum(exprOrNum: string | number, vars: Record<string, number>): number {
  if (typeof exprOrNum === 'number') return exprOrNum;
  const trimmed = String(exprOrNum).trim();
  const direct = Number(trimmed);
  if (Number.isFinite(direct)) return direct;
  const val = Number(evaluateExpression(trimmed, vars));
  return Number.isFinite(val) ? val : Number.NaN;
}

function isVisible(cond: string | undefined, vars: Record<string, number>): boolean {
  if (!cond) return true;
  try {
    return Boolean(evaluateExpression(cond, vars));
  } catch {
    return true;
  }
}

export function computeMathPlotGeometry(
  config: MathPlotConfig,
  vars: Record<string, number>,
  bounds: [number, number, number, number],
  width: number,
  height: number,
): {
  curves: Array<{ path: string; color: string; strokeWidth: number; label?: string }>;
  pts: Array<{ cx: number; cy: number; r: number; color: string; label?: string }>;
  segs: Array<{ x1: number; y1: number; x2: number; y2: number; color: string; dashed: boolean; strokeWidth: number }>;
  ivs: Array<{ x1: number; x2: number; y: number; color: string; openLeft: boolean; openRight: boolean; band: boolean }>;
  origin: { x: number; y: number };
} {
  const [xmin, xmax, ymin, ymax] = bounds;
  const toX = (x: number) => ((x - xmin) / (xmax - xmin)) * width;
  const toY = (y: number) => height - ((y - ymin) / (ymax - ymin)) * height;

  const curves: Array<{ path: string; color: string; strokeWidth: number; label?: string }> = [];
  for (const curve of config.plots ?? []) {
    if (!isVisible(curve.visibleWhen, vars)) continue;
    const d0 = curve.domain ? Math.max(xmin, curve.domain[0]) : xmin;
    const d1 = curve.domain ? Math.min(xmax, curve.domain[1]) : xmax;
    if (d0 > d1) continue;
    const steps = 180;
    let path = '';
    let drawing = false;
    for (let i = 0; i <= steps; i += 1) {
      const x = d0 + ((d1 - d0) * i) / steps;
      let y = Number.NaN;
      try {
        y = Number(evaluateExpression(curve.expr, { ...vars, x }));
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
    if (path) {
      curves.push({
        path,
        color: curve.color || '#2563eb',
        strokeWidth: curve.strokeWidth || 2.4,
        label: curve.label,
      });
    }
  }

  const ivs: Array<{ x1: number; x2: number; y: number; color: string; openLeft: boolean; openRight: boolean; band: boolean }> = [];
  for (const iv of config.intervals ?? []) {
    if (!isVisible(iv.visibleWhen, vars)) continue;
    const a = evalNum(iv.from, vars);
    const b = evalNum(iv.to, vars);
    const y = evalNum(iv.y ?? 0, vars);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(y)) continue;
    ivs.push({
      x1: toX(Math.min(a, b)),
      x2: toX(Math.max(a, b)),
      y: toY(y),
      color: iv.color || '#d97706',
      openLeft: Boolean(iv.openLeft),
      openRight: Boolean(iv.openRight),
      band: Boolean(iv.band),
    });
  }

  const segs: Array<{ x1: number; y1: number; x2: number; y2: number; color: string; dashed: boolean; strokeWidth: number }> = [];
  for (const seg of config.segments ?? []) {
    if (!isVisible(seg.visibleWhen, vars)) continue;
    const x1 = evalNum(seg.x1, vars);
    const y1 = evalNum(seg.y1, vars);
    const x2 = evalNum(seg.x2, vars);
    const y2 = evalNum(seg.y2, vars);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    segs.push({
      x1: toX(x1),
      y1: toY(y1),
      x2: toX(x2),
      y2: toY(y2),
      color: seg.color || '#dc2626',
      dashed: Boolean(seg.dashed),
      strokeWidth: seg.strokeWidth || 2,
    });
  }

  const pts: Array<{ cx: number; cy: number; r: number; color: string; label?: string }> = [];
  for (const pt of config.points ?? []) {
    if (!isVisible(pt.visibleWhen, vars)) continue;
    const x = evalNum(pt.x, vars);
    const y = evalNum(pt.y, vars);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push({
      cx: toX(x),
      cy: toY(y),
      r: pt.r || 5.5,
      color: pt.color || '#16a34a',
      label: pt.label,
    });
  }

  return {
    curves,
    pts,
    segs,
    ivs,
    origin: { x: toX(0), y: toY(0) },
  };
}

export function mountMathPlot(opts: {
  host: HTMLElement;
  labId: string;
  config: MathPlotConfig;
  initialState?: Record<string, number>;
  themeMode?: CanvasThemeMode;
  onStateChange: (values: Record<string, number>) => void;
}): { handle: LabHandle; dispose: () => void } {
  const defaultBounds: [number, number, number, number] = opts.config.bounds ?? [-4, 4, -3, 3];
  let bounds: [number, number, number, number] = [...defaultBounds];
  const width = Math.max(320, opts.config.width || 700);
  const height = Math.max(180, opts.config.height || 360);

  const defaultVars: Record<string, number> = {};
  for (const ctrl of opts.config.controls ?? []) {
    if (typeof ctrl.default === 'number') defaultVars[ctrl.name] = ctrl.default;
    else if (typeof ctrl.default === 'boolean') defaultVars[ctrl.name] = ctrl.default ? 1 : 0;
    else if (typeof ctrl.min === 'number') defaultVars[ctrl.name] = ctrl.min;
  }
  const vars: Record<string, number> = { ...defaultVars, ...(opts.initialState ?? {}) };

  const wrapper = document.createElement('div');
  wrapper.className = 'mathplot-surface';
  wrapper.dir = 'ltr';
  wrapper.dataset.canvasTheme = opts.themeMode || 'light';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'mathplot-svg');
  svg.style.width = '100%';
  svg.style.height = 'auto';
  svg.style.maxHeight = '100%';
  wrapper.append(svg);
  opts.host.replaceChildren(wrapper);

  let tweenRaf = 0;

  const niceStep = (span: number) => {
    const raw = span / 8;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const frac = raw / pow;
    if (frac <= 1.5) return pow;
    if (frac <= 3) return 2 * pow;
    if (frac <= 7) return 5 * pow;
    return 10 * pow;
  };

  const render = () => {
    const geom = computeMathPlotGeometry(opts.config, vars, bounds, width, height);
    const [xmin, xmax, ymin, ymax] = bounds;
    const toX = (x: number) => ((x - xmin) / (xmax - xmin)) * width;
    const toY = (y: number) => height - ((y - ymin) / (ymax - ymin)) * height;

    const gridLines: string[] = [];
    const xStep = niceStep(xmax - xmin);
    const yStep = niceStep(ymax - ymin);
    for (let x = Math.ceil(xmin / xStep) * xStep; x <= xmax; x += xStep) {
      const px = toX(x).toFixed(1);
      gridLines.push(`<line x1="${px}" y1="0" x2="${px}" y2="${height}" class="mp-grid"/>`);
      if (Math.abs(x) > 1e-6) {
        const ly = Math.min(height - 6, Math.max(14, geom.origin.y + 14)).toFixed(1);
        gridLines.push(`<text x="${px}" y="${ly}" text-anchor="middle" class="mp-tick">${Number(x.toFixed(2))}</text>`);
      }
    }
    for (let y = Math.ceil(ymin / yStep) * yStep; y <= ymax; y += yStep) {
      const py = toY(y).toFixed(1);
      gridLines.push(`<line x1="0" y1="${py}" x2="${width}" y2="${py}" class="mp-grid"/>`);
      if (Math.abs(y) > 1e-6) {
        const lx = Math.min(width - 18, Math.max(16, geom.origin.x - 6)).toFixed(1);
        gridLines.push(`<text x="${lx}" y="${py}" text-anchor="end" dominant-baseline="middle" class="mp-tick">${Number(y.toFixed(2))}</text>`);
      }
    }

    const parts: string[] = [...gridLines];
    // Axes
    if (geom.origin.y >= 0 && geom.origin.y <= height) {
      parts.push(`<line x1="0" y1="${geom.origin.y.toFixed(1)}" x2="${width}" y2="${geom.origin.y.toFixed(1)}" class="mp-axis"/>`);
    }
    if (geom.origin.x >= 0 && geom.origin.x <= width) {
      parts.push(`<line x1="${geom.origin.x.toFixed(1)}" y1="0" x2="${geom.origin.x.toFixed(1)}" y2="${height}" class="mp-axis"/>`);
    }

    // Intervals (bands / segments on number line)
    for (const iv of geom.ivs) {
      const w = Math.max(0, iv.x2 - iv.x1);
      if (iv.band) {
        parts.push(`<rect x="${iv.x1.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${height}" fill="${iv.color}" fill-opacity="0.13"/>`);
      }
      parts.push(`<line x1="${iv.x1.toFixed(1)}" y1="${iv.y.toFixed(1)}" x2="${iv.x2.toFixed(1)}" y2="${iv.y.toFixed(1)}" stroke="${iv.color}" stroke-width="5" stroke-linecap="round"/>`);
      parts.push(`<circle cx="${iv.x1.toFixed(1)}" cy="${iv.y.toFixed(1)}" r="4.5" fill="${iv.openLeft ? '#ffffff' : iv.color}" stroke="${iv.color}" stroke-width="2"/>`);
      parts.push(`<circle cx="${iv.x2.toFixed(1)}" cy="${iv.y.toFixed(1)}" r="4.5" fill="${iv.openRight ? '#ffffff' : iv.color}" stroke="${iv.color}" stroke-width="2"/>`);
    }

    for (const c of geom.curves) {
      parts.push(`<path d="${c.path}" fill="none" stroke="${c.color}" stroke-width="${c.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`);
    }

    for (const s of geom.segs) {
      const dashAttr = s.dashed ? ' stroke-dasharray="6 4"' : '';
      parts.push(`<line x1="${s.x1.toFixed(1)}" y1="${s.y1.toFixed(1)}" x2="${s.x2.toFixed(1)}" y2="${s.y2.toFixed(1)}" stroke="${s.color}" stroke-width="${s.strokeWidth}"${dashAttr}/>`);
    }

    for (const p of geom.pts) {
      parts.push(`<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${p.r}" fill="${p.color}" stroke="#ffffff" stroke-width="1.5"/>`);
      if (p.label) {
        const esc = p.label.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        parts.push(`<text x="${(p.cx + 8).toFixed(1)}" y="${(p.cy - 8).toFixed(1)}" class="mp-pt-label">${esc}</text>`);
      }
    }

    svg.innerHTML = parts.join('');
  };

  // Pan & Wheel Zoom
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragBounds: [number, number, number, number] = [...bounds];

  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragBounds = [...bounds];
    svg.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = ((e.clientX - dragStartX) / rect.width) * (dragBounds[1] - dragBounds[0]);
    const dy = ((e.clientY - dragStartY) / rect.height) * (dragBounds[3] - dragBounds[2]);
    bounds = [dragBounds[0] - dx, dragBounds[1] - dx, dragBounds[2] + dy, dragBounds[3] + dy];
    render();
  };
  const onPointerUp = () => {
    dragging = false;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    const cx = (bounds[0] + bounds[1]) / 2;
    const cy = (bounds[2] + bounds[3]) / 2;
    const hw = ((bounds[1] - bounds[0]) / 2) * factor;
    const hh = ((bounds[3] - bounds[2]) / 2) * factor;
    bounds = [cx - hw, cx + hw, cy - hh, cy + hh];
    render();
  };

  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerUp);
  svg.addEventListener('pointercancel', onPointerUp);
  svg.addEventListener('wheel', onWheel, { passive: false });

  render();
  opts.onStateChange({ ...vars });

  const applyVarsImmediate = (incoming: Record<string, number | boolean | string>) => {
    for (const [k, v] of Object.entries(incoming)) {
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) vars[k] = n;
    }
    render();
    opts.onStateChange({ ...vars });
  };

  const handle: LabHandle = {
    labId: opts.labId,
    engine: 'mathplot',
    isReady: () => true,
    setValues: async (values) => applyVarsImmediate(values),
    tweenValues: async (values, durationMs = 300) => {
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
      const entries: Array<[string, number, number]> = [];
      for (const [k, v] of Object.entries(values)) {
        const to = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        const from = vars[k];
        if (Number.isFinite(to) && Number.isFinite(from) && Math.abs(to - from) > 1e-9 && durationMs > 16) {
          entries.push([k, from, to]);
        } else {
          const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
          if (Number.isFinite(n)) vars[k] = n;
        }
      }
      if (entries.length === 0) {
        render();
        opts.onStateChange({ ...vars });
        return;
      }
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const tick = (now: number) => {
          const t = Math.min(1, (now - start) / durationMs);
          const ease = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
          for (const [k, from, to] of entries) {
            vars[k] = from + (to - from) * ease;
          }
          render();
          opts.onStateChange({ ...vars });
          if (t < 1) tweenRaf = requestAnimationFrame(tick);
          else {
            tweenRaf = 0;
            resolve();
          }
        };
        tweenRaf = requestAnimationFrame(tick);
      });
    },
    reset: async () => {
      bounds = [...defaultBounds];
      for (const k of Object.keys(vars)) delete vars[k];
      Object.assign(vars, defaultVars);
      render();
      opts.onStateChange({ ...vars });
    },
    setBounds: async (b) => {
      bounds = [...b];
      render();
    },
    setAlgebraVisible: async () => {},
    setTheme: async (mode) => {
      wrapper.dataset.canvasTheme = mode;
    },
    exportSvg: async () => new XMLSerializer().serializeToString(svg),
    exportPng: async () => {
      const svgText = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = rej;
          img.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = width * 2;
        canvas.height = height * 2;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = wrapper.dataset.canvasTheme === 'dark' ? '#0f172a' : '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    readState: async () => ({ ...vars }),
    getXml: async () => JSON.stringify({ vars, bounds }),
    setXml: async (raw) => {
      try {
        const parsed = JSON.parse(raw) as { vars?: Record<string, number>; bounds?: [number, number, number, number] };
        if (parsed.bounds?.length === 4) bounds = parsed.bounds;
        if (parsed.vars) Object.assign(vars, parsed.vars);
        render();
        opts.onStateChange({ ...vars });
      } catch {}
    },
    evalPatch: async () => ({ failedCommands: [] }),
  };

  return {
    handle,
    dispose: () => {
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
      svg.removeEventListener('pointerdown', onPointerDown);
      svg.removeEventListener('pointermove', onPointerMove);
      svg.removeEventListener('pointerup', onPointerUp);
      svg.removeEventListener('pointercancel', onPointerUp);
      svg.removeEventListener('wheel', onWheel);
    },
  };
}

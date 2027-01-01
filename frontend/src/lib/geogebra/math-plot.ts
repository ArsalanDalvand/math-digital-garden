/**
 * Lightweight zero-dependency 60fps 1D/2D analytical SVG + KaTeX plotter (MathPlot v2).
 * Implements the shared LabHandle interface with:
 *  - 0ms cold boot & native OKLCH light/dark/sepia themes
 *  - Pan/Zoom + `equalAxes` + custom ticks + declarative `repeat` loops
 *  - Cartesian & parametric curves (with fills), shaded `regions`, `intervals`, `segments`
 *  - Direct canvas pointer & keyboard dragging on `points[].draggable` synced with Control Deck
 *  - Crisp KaTeX HTML overlay labels + self-contained SVG/PNG export
 */

import {
  adaptColorForDarkTheme,
  computeMathPlotGeometry,
  normalizeAspectBounds,
  renderMathPlotSvgString,
} from './math-plot-geometry.mjs';
import type { CanvasThemeMode, LabHandle } from './rpc-client.ts';
import type { LabControlSpec } from './control-deck.ts';

export { computeMathPlotGeometry, renderMathPlotSvgString };

export interface MathPlotCurve {
  expr?: string;
  xExpr?: string;
  yExpr?: string;
  tMin?: number | string;
  tMax?: number | string;
  steps?: number;
  closed?: boolean;
  fill?: string;
  fillOpacity?: number;
  dashed?: boolean;
  label?: string;
  color?: string;
  strokeWidth?: number;
  domain?: [number | string, number | string];
  visibleWhen?: string;
}

export interface MathPlotDraggableSpec {
  xVar?: string;
  yVar?: string;
  clampX?: [number, number];
  clampY?: [number, number];
  snap?: number;
}

export interface MathPlotPoint {
  x: string | number;
  y: string | number;
  label?: string;
  color?: string;
  r?: number;
  hollow?: boolean;
  draggable?: MathPlotDraggableSpec;
  visibleWhen?: string;
}

export interface MathPlotSegment {
  x1: string | number;
  y1: string | number;
  x2: string | number;
  y2: string | number;
  color?: string;
  dashed?: boolean;
  arrowEnd?: boolean;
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
  strokeWidth?: number;
  visibleWhen?: string;
}

export interface MathPlotRegion {
  x1?: string | number;
  x2?: string | number;
  y1?: string | number;
  y2?: string | number;
  polygon?: Array<[string | number, string | number]>;
  color?: string;
  opacity?: number;
  stroke?: string;
  strokeWidth?: number;
  dashed?: boolean;
  visibleWhen?: string;
}

export interface MathPlotLabel {
  x: string | number;
  y: string | number;
  text: string;
  color?: string;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  dx?: number;
  dy?: number;
  bg?: boolean;
  fontSize?: number;
  visibleWhen?: string;
}

export interface MathPlotRepeatBlock {
  var: string;
  from: string | number;
  to: string | number;
  step?: string | number;
  maxCount?: number;
  visibleWhen?: string;
  regions?: MathPlotRegion[];
  plots?: MathPlotCurve[];
  intervals?: MathPlotInterval[];
  segments?: MathPlotSegment[];
  points?: MathPlotPoint[];
  labels?: MathPlotLabel[];
}

export interface MathPlotConfig {
  id?: string;
  width?: number;
  height?: number;
  bounds?: [number, number, number, number];
  equalAxes?: boolean;
  showAxes?: boolean;
  showGrid?: boolean;
  xTicks?: Array<number | { value: number; label: string }>;
  yTicks?: Array<number | { value: number; label: string }>;
  controls?: LabControlSpec[];
  plots?: MathPlotCurve[];
  points?: MathPlotPoint[];
  segments?: MathPlotSegment[];
  intervals?: MathPlotInterval[];
  regions?: MathPlotRegion[];
  labels?: MathPlotLabel[];
  repeat?: MathPlotRepeatBlock[];
}

type KatexLike = {
  renderToString: (tex: string, opts?: Record<string, unknown>) => string;
};

let katexLoader: Promise<KatexLike | null> | null = null;
function loadKatex(): Promise<KatexLike | null> {
  if (!katexLoader) {
    katexLoader = import('katex')
      .then((m) => (m.default ?? m) as KatexLike)
      .catch(() => null);
  }
  return katexLoader;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderRichMathText(raw: string, katex: KatexLike | null): string {
  const parts = String(raw || '').split(/(\$[^$\n]+\$)/g);
  return parts
    .map((part) => {
      if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
        const tex = part.slice(1, -1);
        if (katex) {
          try {
            return `<span dir="ltr" class="mp-katex-inline">${katex.renderToString(tex, { throwOnError: false, trust: false })}</span>`;
          } catch {}
        }
        return `<code dir="ltr">${escapeHtml(tex)}</code>`;
      }
      return escapeHtml(part);
    })
    .join('');
}

function snapAndClamp(value: number, clamp?: [number, number], snap?: number): number {
  let out = value;
  if (typeof snap === 'number' && snap > 0) {
    out = Math.round(out / snap) * snap;
    const dec = Math.min(6, Math.max(0, (String(snap).split('.')[1] || '').length));
    out = Number(out.toFixed(dec));
  }
  if (Array.isArray(clamp) && clamp.length === 2) {
    out = Math.min(Math.max(clamp[0], clamp[1]), Math.max(Math.min(clamp[0], clamp[1]), out));
  }
  return out;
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
  const width = Math.max(320, opts.config.width || 800);
  const height = Math.max(180, opts.config.height || 480);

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

  const stage = document.createElement('div');
  stage.className = 'mathplot-stage';
  stage.style.aspectRatio = `${width} / ${height}`;

  const svgHost = document.createElement('div');
  svgHost.className = 'mathplot-svg-host';

  const labelLayer = document.createElement('div');
  labelLayer.className = 'mathplot-katex-layer';
  labelLayer.setAttribute('aria-hidden', 'true');

  const dragLayer = document.createElement('div');
  dragLayer.className = 'mathplot-drag-layer';

  stage.append(svgHost, labelLayer, dragLayer);
  wrapper.append(stage);
  opts.host.replaceChildren(wrapper);

  let katexRef: KatexLike | null = null;
  let disposed = false;
  let tweenRaf = 0;
  let activeDrag: {
    ptSpec: MathPlotDraggableSpec;
    pointerId: number;
    handleEl: HTMLElement;
  } | null = null;

  const getEffectiveBounds = () =>
    normalizeAspectBounds(bounds, width, height, Boolean(opts.config.equalAxes));

  const getCurrentTheme = (): CanvasThemeMode => {
    const t = wrapper.dataset.canvasTheme;
    return t === 'dark' || t === 'sepia' ? t : 'light';
  };

  const renderOverlays = () => {
    const geom = computeMathPlotGeometry(opts.config, vars, bounds, width, height);

    // 1. Render crisp KaTeX HTML labels overlay
    const labelFrag = document.createDocumentFragment();
    for (const lbl of geom.labels) {
      const el = document.createElement('div');
      el.className = `mp-katex-label${lbl.bg ? ' has-bg' : ''}`;
      el.style.left = `${((lbl.x / width) * 100).toFixed(2)}%`;
      el.style.top = `${((lbl.y / height) * 100).toFixed(2)}%`;
      el.style.fontSize = `${lbl.fontSize}px`;
      if (lbl.color) {
        el.style.color =
          getCurrentTheme() === 'dark' ? adaptColorForDarkTheme(lbl.color) : lbl.color;
      }
      const tx = lbl.align === 'left' ? '0%' : lbl.align === 'right' ? '-100%' : '-50%';
      const ty = lbl.valign === 'top' ? '0%' : lbl.valign === 'bottom' ? '-100%' : '-50%';
      el.style.transform = `translate(${tx}, ${ty})`;
      const hasPersian = /[\u0600-\u06FF]/.test(lbl.text);
      el.dir = hasPersian ? 'rtl' : 'ltr';
      el.innerHTML = renderRichMathText(lbl.text, katexRef);
      labelFrag.append(el);
    }
    labelLayer.replaceChildren(labelFrag);

    // 2. Render interactive drag handles for draggable points
    const dragFrag = document.createDocumentFragment();
    for (const pt of geom.pts) {
      if (!pt.draggable || pt.pointIdx < 0) continue;
      const dragSpec = pt.draggable as MathPlotDraggableSpec;
      if (!dragSpec.xVar && !dragSpec.yVar) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mp-drag-handle';
      btn.style.left = `${((pt.cx / width) * 100).toFixed(2)}%`;
      btn.style.top = `${((pt.cy / height) * 100).toFixed(2)}%`;
      const handleColor = getCurrentTheme() === 'dark' ? adaptColorForDarkTheme(pt.color) : pt.color;
      btn.style.setProperty('--mp-handle-color', handleColor);
      btn.setAttribute('aria-label', pt.label ? `Drag ${pt.label}` : 'Drag point');
      btn.title = pt.label ? pt.label.replace(/\$/g, '') : 'Drag';

      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        activeDrag = { ptSpec: dragSpec, pointerId: e.pointerId, handleEl: btn };
        btn.classList.add('is-dragging');
        btn.setPointerCapture?.(e.pointerId);
      });

      btn.addEventListener('keydown', (e) => {
        const step = dragSpec.snap && dragSpec.snap > 0 ? dragSpec.snap : 0.1;
        let changed = false;
        if (dragSpec.xVar && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          vars[dragSpec.xVar] = snapAndClamp(
            (vars[dragSpec.xVar] ?? 0) + dir * step,
            dragSpec.clampX,
            dragSpec.snap,
          );
          changed = true;
        }
        if (dragSpec.yVar && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const dir = e.key === 'ArrowUp' ? 1 : -1;
          vars[dragSpec.yVar] = snapAndClamp(
            (vars[dragSpec.yVar] ?? 0) + dir * step,
            dragSpec.clampY,
            dragSpec.snap,
          );
          changed = true;
        }
        if (changed) {
          e.preventDefault();
          render();
          opts.onStateChange({ ...vars });
        }
      });

      dragFrag.append(btn);
    }
    dragLayer.replaceChildren(dragFrag);
  };

  const render = () => {
    svgHost.innerHTML = renderMathPlotSvgString(opts.config, vars, {
      width,
      height,
      bounds,
      theme: getCurrentTheme(),
      includeLabels: false,
    });
    const svgEl = svgHost.querySelector('svg');
    if (svgEl) {
      svgEl.setAttribute('class', 'mathplot-svg');
      svgEl.removeAttribute('width');
      svgEl.removeAttribute('height');
    }
    renderOverlays();
  };

  // Lazy-load KaTeX for crisp math overlays
  if ((opts.config.labels ?? []).some((l) => l.text?.includes('$')) || (opts.config.repeat ?? []).some((r) => (r.labels ?? []).some((l) => l.text?.includes('$')))) {
    void loadKatex().then((k) => {
      if (disposed || !k) return;
      katexRef = k;
      renderOverlays();
    });
  }

  // Handle pointer dragging of draggable points globally on stage
  const onStagePointerMove = (e: PointerEvent) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const [xmin, xmax, ymin, ymax] = getEffectiveBounds();
    const wx = xmin + ((e.clientX - rect.left) / rect.width) * (xmax - xmin);
    const wy = ymax - ((e.clientY - rect.top) / rect.height) * (ymax - ymin);
    const { xVar, yVar, clampX, clampY, snap } = activeDrag.ptSpec;
    if (xVar) vars[xVar] = snapAndClamp(wx, clampX, snap);
    if (yVar) vars[yVar] = snapAndClamp(wy, clampY, snap);
    render();
    opts.onStateChange({ ...vars });
  };
  const onStagePointerUp = (e: PointerEvent) => {
    if (activeDrag && e.pointerId === activeDrag.pointerId) {
      activeDrag.handleEl.classList.remove('is-dragging');
      activeDrag = null;
    }
  };
  window.addEventListener('pointermove', onStagePointerMove);
  window.addEventListener('pointerup', onStagePointerUp);
  window.addEventListener('pointercancel', onStagePointerUp);

  // Pan & Wheel Zoom (disabled while dragging a point handle)
  let panning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panBounds: [number, number, number, number] = [...bounds];

  const onPointerDown = (e: PointerEvent) => {
    if (activeDrag || (e.target as HTMLElement)?.closest?.('.mp-drag-handle')) return;
    panning = true;
    panStartX = e.clientX;
    panStartY = e.clientY;
    panBounds = [...bounds];
    stage.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!panning || activeDrag) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const eff = normalizeAspectBounds(panBounds, width, height, Boolean(opts.config.equalAxes));
    const dx = ((e.clientX - panStartX) / rect.width) * (eff[1] - eff[0]);
    const dy = ((e.clientY - panStartY) / rect.height) * (eff[3] - eff[2]);
    bounds = [panBounds[0] - dx, panBounds[1] - dx, panBounds[2] + dy, panBounds[3] + dy];
    render();
  };
  const onPointerUp = () => {
    panning = false;
  };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.shiftKey) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    const cx = (bounds[0] + bounds[1]) / 2;
    const cy = (bounds[2] + bounds[3]) / 2;
    const hw = ((bounds[1] - bounds[0]) / 2) * factor;
    const hh = ((bounds[3] - bounds[2]) / 2) * factor;
    bounds = [cx - hw, cx + hw, cy - hh, cy + hh];
    render();
  };

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('wheel', onWheel, { passive: false });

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
      const discrete = new Set(
        (opts.config.controls ?? [])
          .filter((x) => x.type === 'segmented' || x.type === 'toggle' || (typeof x.step === 'number' && x.step >= 1))
          .map((x) => x.name),
      );
      const entries: Array<[string, number, number]> = [];
      for (const [k, v] of Object.entries(values)) {
        if (discrete.has(k)) {
          const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
          if (Number.isFinite(n)) vars[k] = n;
          continue;
        }
        const to = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        const from = vars[k];
        if (Number.isFinite(to) && Number.isFinite(from) && Math.abs(to - from) > 1e-9 && durationMs > 16) {
          entries.push([k, from, to]);
        } else if (Number.isFinite(to)) {
          vars[k] = to;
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
          if (disposed) {
            resolve();
            return;
          }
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
      render();
    },
    exportSvg: async () =>
      renderMathPlotSvgString(opts.config, vars, {
        width,
        height,
        bounds,
        theme: getCurrentTheme(),
        includeLabels: true,
      }),
    exportPng: async () => {
      const svgText = renderMathPlotSvgString(opts.config, vars, {
        width,
        height,
        bounds,
        theme: getCurrentTheme(),
        includeLabels: true,
      });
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
        ctx.fillStyle = getCurrentTheme() === 'dark' ? '#0f172a' : '#ffffff';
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
      disposed = true;
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
      window.removeEventListener('pointermove', onStagePointerMove);
      window.removeEventListener('pointerup', onStagePointerUp);
      window.removeEventListener('pointercancel', onStagePointerUp);
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerup', onPointerUp);
      stage.removeEventListener('pointercancel', onPointerUp);
      stage.removeEventListener('wheel', onWheel);
    },
  };
}

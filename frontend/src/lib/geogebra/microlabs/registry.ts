/**
 * Lazy-loaded Microlab runtime dispatcher implementing the shared LabHandle interface.
 * Zero extra npm dependencies; pure TypeScript + SVG with direct mouse/touch interaction
 * on all 5 bespoke discrete/analysis widgets (`venn`, `cantor`, `tromino`, `cantor-zigzag`, `compactness`).
 */

import type { LabControlSpec } from '../control-deck.ts';
import type { CanvasThemeMode, LabHandle } from '../rpc-client.ts';
import { deriveMicrolabState } from './math-core.mjs';
import { renderMicrolabSvgString } from './svg-render.mjs';

export interface MicrolabMountConfig {
  id?: string;
  widget?: string;
  width?: number;
  height?: number;
  controls?: LabControlSpec[];
}

export function mountMicrolab(opts: {
  host: HTMLElement;
  labId: string;
  config: MicrolabMountConfig;
  lang?: 'fa' | 'en';
  initialState?: Record<string, number>;
  themeMode?: CanvasThemeMode;
  onStateChange: (values: Record<string, number>) => void;
}): { handle: LabHandle; dispose: () => void } {
  const widget = opts.config.widget || 'venn';
  const lang: 'fa' | 'en' = opts.lang === 'en' ? 'en' : 'fa';
  const width = Math.max(320, opts.config.width || 800);
  const height = Math.max(220, opts.config.height || 480);

  const defaultVars: Record<string, number> = {};
  for (const ctrl of opts.config.controls ?? []) {
    if (typeof ctrl.default === 'number') defaultVars[ctrl.name] = ctrl.default;
    else if (typeof ctrl.default === 'boolean') defaultVars[ctrl.name] = ctrl.default ? 1 : 0;
    else if (typeof ctrl.min === 'number') defaultVars[ctrl.name] = ctrl.min;
  }
  const vars: Record<string, number> = { ...defaultVars, ...(opts.initialState ?? {}) };
  const extra: Record<string, string> = {};

  const wrapper = document.createElement('div');
  wrapper.className = 'microlab-surface';
  wrapper.dir = 'ltr';
  wrapper.dataset.canvasTheme = opts.themeMode || 'light';
  wrapper.dataset.microlabWidget = widget;
  opts.host.replaceChildren(wrapper);

  let disposed = false;
  let tweenRaf = 0;

  const getTheme = (): CanvasThemeMode => {
    const t = wrapper.dataset.canvasTheme;
    return t === 'dark' || t === 'sepia' ? t : 'light';
  };

  const render = () => {
    wrapper.innerHTML = renderMicrolabSvgString(widget, vars, {
      width,
      height,
      theme: getTheme(),
      lang,
      extra,
    });
    const svgEl = wrapper.querySelector('svg');
    if (svgEl) {
      svgEl.setAttribute('class', 'microlab-svg');
      svgEl.removeAttribute('width');
      svgEl.removeAttribute('height');
    }
  };

  const onClick = (ev: MouseEvent) => {
    const target = ev.target as Element | null;
    if (!target) return;

    const vennEl = target.closest('[data-venn-region]');
    if (vennEl && widget === 'venn') {
      const region = vennEl.getAttribute('data-venn-region');
      if (region) {
        extra.probeRegion = region;
        render();
        opts.onStateChange(deriveMicrolabState(widget, vars, extra));
      }
      return;
    }

    const tromEl = target.closest('[data-tromino-cell]');
    if (tromEl && widget === 'tromino') {
      const cellStr = tromEl.getAttribute('data-tromino-cell') || '';
      const [rStr, cStr] = cellStr.split(',');
      const r = Number(rStr);
      const c = Number(cStr);
      if (Number.isInteger(r) && Number.isInteger(c)) {
        vars.holeR = r;
        vars.holeC = c;
        render();
        opts.onStateChange(deriveMicrolabState(widget, vars, extra));
      }
      return;
    }

    const zzEl = target.closest('[data-zigzag-cell]');
    if (zzEl && widget === 'cantor-zigzag') {
      const key = zzEl.getAttribute('data-zigzag-cell') || '';
      if (key) {
        extra.selectedKey = extra.selectedKey === key ? '' : key;
        render();
      }
      return;
    }

    const bisectTrack = target.closest('[data-bisect-track]');
    if (bisectTrack && widget === 'compactness') {
      const svgEl = wrapper.querySelector('svg');
      if (svgEl) {
        const rect = svgEl.getBoundingClientRect();
        if (rect.width > 0) {
          const svgX = ((ev.clientX - rect.left) / rect.width) * width;
          const bx0 = Number(bisectTrack.getAttribute('data-bx0') || 76);
          const bx1 = Number(bisectTrack.getAttribute('data-bx1') || 708);
          if (bx1 > bx0) {
            const rawP = (svgX - bx0) / (bx1 - bx0);
            const snapped = Math.round(rawP * 100) / 100;
            vars.p = Math.max(0.06, Math.min(0.94, snapped));
            render();
            opts.onStateChange(deriveMicrolabState(widget, vars, extra));
          }
        }
      }
    }
  };

  const onPointerOver = (ev: PointerEvent) => {
    if (widget !== 'cantor') return;
    const target = ev.target as Element | null;
    const bar = target?.closest('[data-cantor-info]');
    const info = bar?.getAttribute('data-cantor-info') || '';
    if (info !== (extra.hoverInfo || '')) {
      extra.hoverInfo = info;
      render();
    }
  };

  wrapper.addEventListener('click', onClick);
  wrapper.addEventListener('pointerover', onPointerOver);
  wrapper.addEventListener('pointerleave', () => {
    if (widget === 'cantor' && extra.hoverInfo) {
      extra.hoverInfo = '';
      render();
    }
  });

  render();
  opts.onStateChange(deriveMicrolabState(widget, vars, extra));

  const applyVarsImmediate = (incoming: Record<string, number | boolean | string>) => {
    const prevN = vars.n;
    for (const [k, v] of Object.entries(incoming)) {
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) vars[k] = n;
    }
    // Reset custom hole coords when board size `n` changes so hole stays in-bounds
    if (widget === 'tromino' && vars.n !== prevN && incoming.holeR === undefined) {
      delete vars.holeR;
      delete vars.holeC;
    }
    render();
    opts.onStateChange(deriveMicrolabState(widget, vars, extra));
  };

  const handle: LabHandle = {
    labId: opts.labId,
    engine: 'microlab',
    isReady: () => true,
    setValues: async (values) => applyVarsImmediate(values),
    tweenValues: async (values, durationMs = 260) => {
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
      const discrete = new Set(
        (opts.config.controls ?? [])
          .filter((x) => x.type === 'segmented' || x.type === 'toggle' || (typeof x.step === 'number' && x.step >= 1))
          .map((x) => x.name),
      );
      if (widget === 'tromino') {
        discrete.add('n');
        discrete.add('depth');
        discrete.add('holeR');
        discrete.add('holeC');
      }
      if (widget === 'cantor') discrete.add('n');
      if (widget === 'venn') discrete.add('mode');
      if (widget === 'compactness') {
        discrete.add('mode');
        discrete.add('m');
        discrete.add('coverZero');
        discrete.add('k');
        discrete.add('showCover');
      }

      const stepByVar = new Map<string, number>();
      for (const ctrl of opts.config.controls ?? []) {
        if (typeof ctrl.step === 'number' && ctrl.step > 0) stepByVar.set(ctrl.name, ctrl.step);
      }

      const entries: Array<[string, number, number]> = [];
      for (const [k, v] of Object.entries(values)) {
        const to = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        if (!Number.isFinite(to)) continue;
        if (discrete.has(k) || !Number.isFinite(vars[k]) || Math.abs(to - vars[k]) < 1e-9 || durationMs <= 16) {
          if (widget === 'tromino' && k === 'n' && to !== vars.n && values.holeR === undefined) {
            delete vars.holeR;
            delete vars.holeC;
          }
          vars[k] = to;
        } else {
          entries.push([k, vars[k], to]);
        }
      }
      if (entries.length === 0) {
        render();
        opts.onStateChange(deriveMicrolabState(widget, vars, extra));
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
          for (const [k, from, to] of entries) {
            const ctrlStep = stepByVar.get(k);
            const raw = from + (to - from) * t;
            vars[k] = ctrlStep !== undefined && ctrlStep < 1 ? Number(raw.toFixed(4)) : Math.round(raw);
          }
          render();
          opts.onStateChange(deriveMicrolabState(widget, vars, extra));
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
      for (const k of Object.keys(vars)) delete vars[k];
      for (const k of Object.keys(extra)) delete extra[k];
      Object.assign(vars, defaultVars);
      render();
      opts.onStateChange(deriveMicrolabState(widget, vars, extra));
    },
    setBounds: async () => {},
    setAlgebraVisible: async () => {},
    setTheme: async (mode) => {
      wrapper.dataset.canvasTheme = mode;
      render();
    },
    exportSvg: async () =>
      renderMicrolabSvgString(widget, vars, {
        width,
        height,
        theme: getTheme(),
        lang,
        extra,
      }),
    exportPng: async () => {
      const svgText = renderMicrolabSvgString(widget, vars, {
        width,
        height,
        theme: getTheme(),
        lang,
        extra,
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
        ctx.fillStyle = getTheme() === 'dark' ? '#0f172a' : '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    readState: async () => deriveMicrolabState(widget, vars, extra),
    getXml: async () => JSON.stringify({ vars, extra }),
    setXml: async (raw) => {
      try {
        const parsed = JSON.parse(raw) as { vars?: Record<string, number>; extra?: Record<string, string> };
        if (parsed.vars) Object.assign(vars, parsed.vars);
        if (parsed.extra) Object.assign(extra, parsed.extra);
        render();
        opts.onStateChange(deriveMicrolabState(widget, vars, extra));
      } catch {}
    },
    evalPatch: async () => ({ failedCommands: [] }),
  };

  return {
    handle,
    dispose: () => {
      disposed = true;
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
      wrapper.removeEventListener('click', onClick);
      wrapper.removeEventListener('pointerover', onPointerOver);
    },
  };
}

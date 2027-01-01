/**
 * Unified GeoGebra + MathPlot client orchestrator:
 *  - Bidirectional postMessage RPC + :param bridge (queueing + auto-load + smooth tween)
 *  - Hybrid Control Deck, Live KaTeX Readouts, POE Soft-Lock, Discovery Missions, Ghost Snapshot
 *  - Toolbar (Reset, Theme sync, Fit, Algebra View, Export PNG/SVG, Copy Link, Copy :param, PiP, Fullscreen)
 *  - Mobile Touch-Guard, Resize Handle, Adaptive MAX_ACTIVE with XML/state preservation
 *  - Write Mode live evalPatch & anonymous aggregate telemetry
 */

import { $theme, type ThemeMode } from '../../stores/garden.ts';
import { showToast } from '../../scripts/toast.ts';
import { GEOGEBRA_FRAME_VERSION, resolveViewerPolicy } from '../geogebra.mjs';
import { createControlDeck, type ControlDeckController, type LabControlSpec, type LabPresetSpec, type LabReadoutSpec } from './control-deck.ts';
import { evaluateExpression } from './expression-eval.mjs';
import { mountMathPlot, type MathPlotConfig } from './math-plot.ts';
import { createMissionsPanel, createSnapshotCompareLayer, mountPoeSoftLock, type LabMissionSpec, type LabPoeSpec } from './pedagogy-ui.ts';
import { createIframeLabHandle, ensureLabBridge, registerLabHandle, type CanvasThemeMode, type LabHandle } from './rpc-client.ts';
import { decodeLabShareParams, encodeLabShareHash, formatAuthorParamSnippet, getLabState, updateLabState } from './state-store.ts';

export interface LabExplainItem {
  text: string;
  textHtml?: string;
  color?: string;
  style?: 'dot' | 'line' | 'dashed' | 'square';
  tag?: string;
  tagHtml?: string;
  when?: string;
  set?: Record<string, number | boolean | string>;
}

export interface ParsedLabConfig extends MathPlotConfig {
  id?: string;
  widget?: string;
  appName?: string;
  engine?: 'geogebra' | 'websimple' | 'mathplot' | 'microlab' | 'auto';
  clickToLoad?: boolean | 'auto';
  themeMode?: 'auto' | 'light' | 'dark';
  playButton?: boolean;
  lang?: 'fa' | 'en';
  caption?: string;
  summary?: string;
  poster?: string;
  commands?: string[];
  explain?: Array<string | LabExplainItem>;
  explainItems?: LabExplainItem[];
  controls?: LabControlSpec[];
  readouts?: LabReadoutSpec[];
  presets?: LabPresetSpec[];
  poe?: LabPoeSpec;
  missions?: LabMissionSpec[];
  watch?: string[];
  filename?: string;
  materialId?: string;
  ggbBase64?: string;
  enable3d?: boolean;
  enableCAS?: boolean;
  showAlgebraInput?: boolean;
  equalAxes?: boolean;
  showCanvasSliders?: boolean;
  posterState?: Record<string, number | boolean>;
}

interface LabInstanceRecord {
  figure: HTMLElement;
  labId: string;
  config: ParsedLabConfig;
  getHandle: () => LabHandle | null;
  triggerLoad: (andRun?: () => void) => Promise<void>;
  applyExternalParams: (params: Record<string, number | boolean | string>, tween?: boolean) => Promise<void>;
  dispose: () => void;
}

const instances = new Map<HTMLElement, LabInstanceRecord>();
const instancesById = new Map<string, LabInstanceRecord>();
const activeFigures: HTMLElement[] = [];
const savedXmlCache = new Map<HTMLElement, string>();

let globalBound = false;
let observer: IntersectionObserver | null = null;
let vendorFlags = { web3d: false, webSimple: false };

function maxActiveCount(): number {
  return typeof window !== 'undefined' && window.innerWidth < 640 ? 2 : 4;
}

function sendLabTelemetry(payload: {
  lab_id: string;
  event: 'load_ok' | 'load_failed' | 'poe_answer' | 'mission_complete';
  load_ms?: number;
  correct?: boolean;
}): void {
  if (typeof window === 'undefined' || !payload.lab_id) return;
  try {
    void fetch('/api/study/lab-events', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Origin: window.location.origin,
        'X-Requested-With': 'MathGarden',
      },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

function computeFrameHeight(configHeight: number, configWidth = 800, containerWidth = 0): number {
  const baseW = configWidth > 0 ? configWidth : 800;
  const aspect = Math.min(0.85, Math.max(0.45, configHeight / baseW));
  if (containerWidth > 180) {
    return Math.min(configHeight, Math.max(300, Math.round(containerWidth * aspect)));
  }
  if (typeof window !== 'undefined' && window.innerWidth < 540) {
    return Math.min(configHeight, Math.max(280, Math.round(window.innerWidth * 0.82)));
  }
  return configHeight;
}

function parseParamSetString(raw: string): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  for (const seg of raw.split(',')) {
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim();
    const rawV = seg.slice(eq + 1).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k)) continue;
    if (rawV === 'true') out[k] = 1;
    else if (rawV === 'false') out[k] = 0;
    else {
      const n = Number(rawV);
      out[k] = Number.isFinite(n) ? n : rawV;
    }
  }
  return out;
}

function triggerDownload(dataUrlOrSvg: string, filename: string, isSvg: boolean): void {
  const href = isSvg
    ? URL.createObjectURL(new Blob([dataUrlOrSvg], { type: 'image/svg+xml;charset=utf-8' }))
    : dataUrlOrSvg.startsWith('data:')
      ? dataUrlOrSvg
      : `data:image/png;base64,${dataUrlOrSvg}`;
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  if (isSvg) setTimeout(() => URL.revokeObjectURL(href), 1500);
}

async function copyClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return false;
}

function shouldDeferAutoLoad(config: ParsedLabConfig): boolean {
  if (config.clickToLoad === true) return true;
  if (config.clickToLoad === false) return false;
  if (config.engine === 'mathplot' || config.engine === 'microlab') return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return true;
  return Boolean(config.poster && typeof window !== 'undefined' && window.innerWidth < 640);
}

function registerActive(figure: HTMLElement): void {
  const idx = activeFigures.indexOf(figure);
  if (idx !== -1) activeFigures.splice(idx, 1);
  activeFigures.push(figure);
  const limit = maxActiveCount();
  if (activeFigures.length > limit) {
    const oldest = activeFigures.shift();
    if (oldest && oldest !== figure) {
      void deactivateFigure(oldest);
    }
  }
}

async function deactivateFigure(figure: HTMLElement): Promise<void> {
  const idx = activeFigures.indexOf(figure);
  if (idx !== -1) activeFigures.splice(idx, 1);
  const rec = instances.get(figure);
  const handle = rec?.getHandle();
  if (handle && handle.isReady()) {
    try {
      const [xml, vals] = await Promise.all([handle.getXml(), handle.readState()]);
      if (xml) savedXmlCache.set(figure, xml);
      if (vals && Object.keys(vals).length > 0 && rec) {
        updateLabState(rec.labId, { values: vals });
      }
    } catch {}
  }

  const host = figure.querySelector<HTMLElement>('[data-geogebra-host]');
  if (host) host.replaceChildren();
  figure.dataset.geogebraLoaded = 'idle';
  figure.setAttribute('aria-busy', 'false');

  const isEn = figure.dataset.geogebraLang === 'en';
  const loadButton = figure.querySelector<HTMLButtonElement>(':scope > button');
  if (loadButton) {
    loadButton.hidden = false;
    loadButton.disabled = false;
    loadButton.textContent = isEn ? 'Reload interactive figure' : 'نمایش دوباره رسم';
  }
  const posterImg = figure.querySelector<HTMLImageElement>('img.geogebra-poster');
  if (posterImg) posterImg.hidden = false;

  const resetBtn = figure.querySelector<HTMLButtonElement>('[data-geogebra-reset]');
  if (resetBtn) resetBtn.disabled = true;
}

function setupFigure(figure: HTMLElement, idxFallback: number): void {
  if (instances.has(figure)) return;
  const rawGgb = figure.getAttribute('data-geogebra');
  const rawMp = figure.getAttribute('data-mathplot');
  const rawMl = figure.getAttribute('data-microlab');
  const rawJson = rawMl || rawMp || rawGgb;
  if (!rawJson) return;

  let config: ParsedLabConfig;
  try {
    config = JSON.parse(rawJson) as ParsedLabConfig;
  } catch {
    return;
  }

  const isMicrolab = Boolean(rawMl || config.engine === 'microlab');
  const isMathPlot = !isMicrolab && Boolean(rawMp || config.engine === 'mathplot');
  const isSvgNative = isMathPlot || isMicrolab;
  const lang: 'fa' | 'en' =
    config.lang === 'en' || figure.dataset.geogebraLang === 'en' ? 'en' : 'fa';
  const isEn = lang === 'en';
  const labId = config.id || figure.dataset.geogebraId || `lab-${idxFallback}`;
  figure.dataset.geogebraId = labId;
  figure.dataset.geogebraLang = lang;
  figure.dataset.geogebraLoaded = 'idle';

  const loadButton = figure.querySelector<HTMLButtonElement>(':scope > button');
  const host = figure.querySelector<HTMLElement>('[data-geogebra-host]');
  if (!host || !loadButton) return;

  // Check shared URL state `#ggb:<labId>:...`
  const shared = typeof window !== 'undefined' ? decodeLabShareParams(window.location.href) : null;
  const persisted = getLabState(labId);
  const initialValues: Record<string, number> = {
    ...(persisted?.values ?? {}),
    ...(shared && shared.labId === labId ? shared.values : {}),
  };

  let handle: LabHandle | null = null;
  let disposeHandleReg: (() => void) | null = null;
  let disposeEngine: (() => void) | null = null;
  let controller: AbortController | null = null;
  let algebraOpen = Boolean(config.showAlgebraInput);
  let themeOverride: CanvasThemeMode | null =
    config.themeMode && config.themeMode !== 'auto' ? config.themeMode : null;
  let lockedTouch = typeof window !== 'undefined' && window.innerWidth < 640;
  let isCustomHeight = false;
  const cfgWidth = Number(config.width) || 800;
  const cfgHeight = Number(config.height) || (isSvgNative ? 480 : 440);
  let customHeightPx = computeFrameHeight(cfgHeight, cfgWidth, figure.clientWidth || host.clientWidth || 0);
  let lastObservedWidth = 0;
  const resizeObs =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          if (isCustomHeight) return;
          const w = Math.round(entries[0]?.contentRect?.width ?? 0);
          if (w <= 180 || Math.abs(w - lastObservedWidth) < 24) return;
          lastObservedWidth = w;
          const nextH = computeFrameHeight(cfgHeight, cfgWidth, w);
          customHeightPx = nextH;
          const frame = host.querySelector('iframe');
          if (frame) frame.style.height = `${nextH}px`;
          const skeleton = host.querySelector<HTMLElement>('.geogebra-skeleton');
          if (skeleton) skeleton.style.height = `${nextH}px`;
        })
      : null;
  resizeObs?.observe(host);
  const pendingParamCalls: Array<{ params: Record<string, number | boolean | string>; tween: boolean }> = [];

  const getEffectiveTheme = (appTheme?: ThemeMode): CanvasThemeMode => {
    if (themeOverride) return themeOverride;
    const t = appTheme ?? $theme.get();
    if (t === 'dark') return 'dark';
    if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'sepia') {
      return 'sepia';
    }
    return 'light';
  };

  const linkedParamBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>(`.umko-param-btn[data-lab="${labId}"]`),
  );
  const inSplitCompact = Boolean(figure.closest('.umko-split')) && linkedParamBtns.length >= 2;
  figure.dataset.canvasTheme = getEffectiveTheme();

  // Build Live Announcements (A11y #18)
  const srStatus = document.createElement('span');
  srStatus.className = 'sr-only';
  srStatus.setAttribute('aria-live', 'polite');

  // Snapshot Overlay (#14)
  const snapshotCtrl = createSnapshotCompareLayer(lang);
  host.before(snapshotCtrl.element);

  // Build Pedagogy Modules (#11, #12)
  const missionsCtrl = createMissionsPanel({
    labId,
    lang,
    missions: config.missions,
    onMissionComplete: () => sendLabTelemetry({ lab_id: labId, event: 'mission_complete' }),
  });

  // Control Deck (#6, #13)
  let deckCtrl: ControlDeckController | null = null;
  if (config.controls?.length || config.readouts?.length || config.presets?.length) {
    deckCtrl = createControlDeck({
      labId,
      lang,
      controls: config.controls,
      readouts: config.readouts,
      presets: config.presets,
      initialValues,
      inSplitCompact,
      autoPlaySlider: Boolean(config.playButton),
      onChangeValues: (vals, tween) => {
        void rec.applyExternalParams(vals, Boolean(tween));
      },
      onStatusAnnouncement: (text) => {
        srStatus.textContent = text;
      },
    });
  }

  // Toolbar UI (#2, #8, #9, #10, #14, #27)
  const toolbar = document.createElement('div');
  toolbar.className = 'geogebra-toolbar';
  toolbar.dir = isEn ? 'ltr' : 'rtl';

  const figcaption = figure.querySelector<HTMLElement>(':scope > figcaption');
  const titleEl = document.createElement('span');
  titleEl.className = 'geogebra-caption-label';
  if (figcaption && figcaption.innerHTML.trim()) {
    titleEl.innerHTML = figcaption.innerHTML;
    figcaption.hidden = true;
  } else {
    titleEl.textContent = config.caption || (isEn ? 'Interactive Figure' : 'رسم تعاملی');
  }

  const actions = document.createElement('div');
  actions.className = 'geogebra-toolbar-actions';

  const makeBtn = (label: string, attr?: string, title?: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'geogebra-tool-btn';
    b.textContent = label;
    if (attr) b.setAttribute(attr, '');
    if (title) b.title = title;
    return b;
  };

  const resetBtn = makeBtn(isEn ? 'Reset' : 'بازنشانی', 'data-geogebra-reset');
  resetBtn.disabled = true;
  resetBtn.addEventListener('click', async () => {
    snapshotCtrl.clear();
    if (handle?.isReady()) {
      await handle.reset();
      const defaults: Record<string, number> = {};
      for (const c of config.controls ?? []) {
        if (typeof c.default === 'number') defaults[c.name] = c.default;
        else if (typeof c.default === 'boolean') defaults[c.name] = c.default ? 1 : 0;
        else if (typeof c.min === 'number') defaults[c.name] = c.min;
      }
      if (deckCtrl) {
        deckCtrl.syncValues(defaults);
      }
      syncExplainState(defaults);
      updateLabState(labId, { values: defaults });
      if (config.bounds) {
        await handle.setBounds(config.bounds);
      }
      return;
    }
    void rec.triggerLoad();
  });

  const themeBtn = makeBtn(
    isEn ? 'Canvas' : 'تم بوم',
    'data-geogebra-theme',
    isEn ? 'Toggle canvas light/dark' : 'تغییر روشنایی بوم رسم',
  );
  themeBtn.addEventListener('click', () => {
    const cur = getEffectiveTheme();
    themeOverride = cur === 'dark' ? 'light' : 'dark';
    figure.dataset.canvasTheme = themeOverride;
    themeBtn.textContent =
      themeOverride === 'dark'
        ? isEn
          ? 'Light canvas'
          : 'بوم روشن'
        : isEn
          ? 'Dark canvas'
          : 'بوم تیره';
    void handle?.setTheme(themeOverride);
  });

  const fitBtn = makeBtn(isEn ? 'Fit' : 'تنظیم دید', 'data-geogebra-fit');
  fitBtn.hidden = isMicrolab || !config.bounds;
  fitBtn.addEventListener('click', () => {
    if (config.bounds) void handle?.setBounds(config.bounds);
  });

  const algebraBtn = makeBtn(isEn ? 'Algebra' : 'پنل جبر', 'data-geogebra-algebra');
  algebraBtn.hidden = isSvgNative;
  algebraBtn.addEventListener('click', () => {
    algebraOpen = !algebraOpen;
    algebraBtn.setAttribute('aria-pressed', algebraOpen ? 'true' : 'false');
    void handle?.setAlgebraVisible(algebraOpen);
  });

  const snapBtn = makeBtn(isEn ? 'Compare' : 'مقایسه', 'data-geogebra-snapshot');
  snapBtn.disabled = true;
  snapBtn.addEventListener('click', async () => {
    if (!handle?.isReady()) return;
    const png = await handle.exportPng();
    if (png) {
      snapshotCtrl.setSnapshot(
        png,
        isEn ? 'Ghost snapshot (overlay)' : 'عکس مقایسهٔ لحظه‌ای (Ghost)',
      );
      showToast(isEn ? 'Snapshot captured for comparison.' : 'عکس لحظه‌ای برای مقایسه ثبت شد.', {
        variant: 'info',
        durationMs: 2200,
      });
    }
  });

  const exportWrap = document.createElement('details');
  exportWrap.className = 'geogebra-export-menu';
  const exportSum = document.createElement('summary');
  exportSum.className = 'geogebra-tool-btn';
  exportSum.textContent = isEn ? 'Share / Export' : 'خروجی / اشتراک';
  const exportMenu = document.createElement('div');
  exportMenu.className = 'geogebra-export-popover';

  const dlPngBtn = makeBtn(isEn ? 'Download PNG' : 'دانلود PNG');
  dlPngBtn.addEventListener('click', async () => {
    exportWrap.open = false;
    const png = await handle?.exportPng();
    if (png) triggerDownload(png, `${labId}.png`, false);
  });

  const dlSvgBtn = makeBtn(isEn ? 'Download SVG' : 'دانلود SVG');
  dlSvgBtn.addEventListener('click', async () => {
    exportWrap.open = false;
    const svg = await handle?.exportSvg();
    if (svg) triggerDownload(svg, `${labId}.svg`, true);
  });

  const copyLinkBtn = makeBtn(isEn ? 'Copy state link' : 'کپی لینک وضعیت', 'data-geogebra-share');
  copyLinkBtn.addEventListener('click', async () => {
    exportWrap.open = false;
    const vals = (await handle?.readState()) ?? deckCtrl?.getValues() ?? {};
    const url = `${location.origin}${location.pathname}${encodeLabShareHash(labId, vals)}`;
    const ok = await copyClipboard(url);
    showToast(
      ok
        ? isEn
          ? 'Lab state link copied.'
          : 'لینک وضعیت فعلی آزمایشگاه کپی شد.'
        : url,
      { variant: 'success', durationMs: 2500 },
    );
  });

  const copyParamBtn = makeBtn(isEn ? 'Copy :param' : 'درج / کپی :param', 'data-geogebra-copy-param');
  copyParamBtn.addEventListener('click', async () => {
    exportWrap.open = false;
    const vals = (await handle?.readState()) ?? deckCtrl?.getValues() ?? {};
    const snippet = formatAuthorParamSnippet(labId, vals, isEn ? 'Preset' : 'حالت برگزیده');
    window.dispatchEvent(new CustomEvent('garden:editor-insert-snippet', { detail: { snippet } }));
    await copyClipboard(snippet);
    showToast(isEn ? 'Copied :param snippet.' : 'تگ :param آمادهٔ استفاده کپی/درج شد.', {
      variant: 'success',
      durationMs: 2400,
    });
  });

  exportMenu.append(dlPngBtn, dlSvgBtn, copyLinkBtn, copyParamBtn);
  exportWrap.append(exportSum, exportMenu);

  const pinBtn = makeBtn(isEn ? 'Pin' : 'سنجاق', 'data-geogebra-pin');
  pinBtn.addEventListener('click', () => {
    const pinned = figure.classList.toggle('is-pinned');
    pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    pinBtn.textContent = pinned ? (isEn ? 'Unpin' : 'برداشتن سنجاق') : isEn ? 'Pin' : 'سنجاق';
  });

  const fsBtn = makeBtn(isEn ? 'Fullscreen' : 'تمام‌صفحه', 'data-geogebra-fullscreen');
  fsBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      void figure.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  });

  actions.append(resetBtn, themeBtn, fitBtn, algebraBtn, snapBtn, exportWrap, pinBtn, fsBtn);
  toolbar.append(titleEl, actions);

  // Command error badge (#5)
  const warnBadge = document.createElement('div');
  warnBadge.className = 'geogebra-cmd-warn';
  warnBadge.hidden = true;

  // Touch guard (#16)
  const touchGuard = document.createElement('div');
  touchGuard.className = 'geogebra-touch-guard';
  touchGuard.hidden = isSvgNative || !lockedTouch;
  const touchBtn = document.createElement('button');
  touchBtn.type = 'button';
  touchBtn.className = 'geogebra-touch-btn';
  const syncTouchGuard = () => {
    figure.classList.toggle('is-touch-locked', !isSvgNative && lockedTouch);
    touchBtn.textContent = lockedTouch
      ? isEn
        ? 'Tap to interact with canvas'
        : 'برای جابه‌جایی نمودار لمس کنید'
      : isEn
        ? 'Lock canvas scroll'
        : 'قفل لمس (بازگشت به اسکرول)';
  };
  touchBtn.addEventListener('click', () => {
    lockedTouch = !lockedTouch;
    syncTouchGuard();
  });
  syncTouchGuard();
  touchGuard.append(touchBtn);

  // Resize handle (#9)
  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'geogebra-resize-handle';
  resizeHandle.title = isEn ? 'Drag to resize height' : 'کشیدن برای تغییر ارتفاع';
  resizeHandle.setAttribute('aria-hidden', 'true');
  resizeHandle.addEventListener('pointerdown', (startEv) => {
    startEv.preventDefault();
    const startY = startEv.clientY;
    const startH = host.getBoundingClientRect().height || customHeightPx;
    const onMove = (mv: PointerEvent) => {
      const next = Math.min(920, Math.max(220, Math.round(startH + (mv.clientY - startY))));
      customHeightPx = next;
      isCustomHeight = true;
      const frame = host.querySelector('iframe');
      if (frame) frame.style.height = `${next}px`;
      host.style.minHeight = `${next}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // Mobile sticky :param chip bar (#17)
  const mobileChipBar = document.createElement('div');
  mobileChipBar.className = 'geogebra-mobile-presets';
  mobileChipBar.dir = isEn ? 'ltr' : 'rtl';
  if (linkedParamBtns.length > 0) {
    for (const origBtn of linkedParamBtns) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'geogebra-preset-chip';
      chip.innerHTML = origBtn.innerHTML;
      chip.addEventListener('click', () => origBtn.click());
      mobileChipBar.append(chip);
    }
  } else {
    mobileChipBar.hidden = true;
  }

  // POE Gate (#12)
  const poeCtrl = mountPoeSoftLock({
    figure,
    labId,
    lang,
    poe: config.poe,
    onTelemetry: (kind, correct) => sendLabTelemetry({ lab_id: labId, event: kind, correct }),
    onUnlock: () => {
      // Defer auto-load until setupFigure finishes wiring `rec` and toolbar DOM.
      queueMicrotask(() => {
        if (figure.dataset.geogebraLoaded === 'idle') {
          void rec.triggerLoad();
        }
      });
    },
  });

  // Tabbed / Collapsible Footer: State-Aware Interactive Legend, Missions, & Source Code
  const ssrExplainUl = figure.querySelector<HTMLUListElement>(':scope > ul');
  const ssrSourceDetails = figure.querySelector<HTMLDetailsElement>(':scope > details');

  const explainItems: LabExplainItem[] =
    Array.isArray(config.explainItems) && config.explainItems.length > 0
      ? config.explainItems
      : ssrExplainUl
        ? Array.from(ssrExplainUl.querySelectorAll('li')).map((li) => ({
            text: li.textContent || '',
            textHtml: li.innerHTML,
          }))
        : [];

  let syncExplainState: (vals: Record<string, number>) => void = () => {};
  let updateMissionTabCount: () => void = () => {};

  const footer = document.createElement('div');
  footer.className = 'geogebra-footer';
  footer.dir = isEn ? 'ltr' : 'rtl';

  const footerTabs = document.createElement('div');
  footerTabs.className = 'geogebra-footer-tabs';
  footerTabs.setAttribute('role', 'tablist');

  const tabEntries: Array<{
    key: 'notes' | 'missions' | 'source';
    btn: HTMLButtonElement;
    pane: HTMLElement;
  }> = [];
  let activeTab: 'notes' | 'missions' | 'source' | null = null;

  const setActiveTab = (next: 'notes' | 'missions' | 'source' | null) => {
    activeTab = activeTab === next ? null : next;
    for (const t of tabEntries) {
      const active = t.key === activeTab;
      t.btn.classList.toggle('is-active', active);
      t.btn.setAttribute('aria-selected', active ? 'true' : 'false');
      t.pane.hidden = !active;
    }
  };

  if (explainItems.length > 0) {
    ssrExplainUl?.remove();
    const notesBtn = document.createElement('button');
    notesBtn.type = 'button';
    notesBtn.className = 'geogebra-footer-tab';
    notesBtn.setAttribute('role', 'tab');
    notesBtn.dataset.footerTab = 'notes';
    notesBtn.innerHTML = `<span>${isEn ? 'Key notes' : 'راهنمای خوانش'}</span><span class="geogebra-tab-count">${explainItems.length}</span>`;

    const notesPane = document.createElement('div');
    notesPane.className = 'geogebra-footer-pane';
    notesPane.setAttribute('role', 'tabpanel');
    notesPane.dataset.pane = 'notes';

    const listEl = document.createElement('div');
    listEl.className = 'geogebra-explain-list';

    const conditionalItems: Array<{ el: HTMLElement; when: string }> = [];
    for (const item of explainItems) {
      const hasSet = Boolean(item.set && Object.keys(item.set).length > 0);
      const row = hasSet ? document.createElement('button') : document.createElement('div');
      if (row instanceof HTMLButtonElement) row.type = 'button';
      row.className = 'geogebra-explain-item';
      if (hasSet) row.classList.add('is-clickable');
      if (item.when) {
        row.classList.add('is-conditional');
        conditionalItems.push({ el: row, when: item.when });
      }

      const lead = document.createElement('span');
      lead.className = 'geogebra-explain-lead';
      if (item.color) {
        const swatch = document.createElement('span');
        swatch.className = `geogebra-swatch is-${item.style || 'dot'}`;
        swatch.style.setProperty('--swatch-color', item.color);
        swatch.setAttribute('aria-hidden', 'true');
        lead.append(swatch);
      } else {
        const dot = document.createElement('span');
        dot.className = 'geogebra-explain-bullet';
        dot.setAttribute('aria-hidden', 'true');
        lead.append(dot);
      }
      if (item.tagHtml || item.tag) {
        const tag = document.createElement('span');
        tag.className = 'geogebra-explain-tag';
        if (item.tagHtml) tag.innerHTML = item.tagHtml;
        else tag.textContent = item.tag || '';
        lead.append(tag);
      }

      const textEl = document.createElement('span');
      textEl.className = 'geogebra-explain-text';
      if (item.textHtml) textEl.innerHTML = item.textHtml;
      else textEl.textContent = item.text;

      row.append(lead, textEl);
      if (hasSet) {
        const cue = document.createElement('span');
        cue.className = 'geogebra-explain-jump';
        cue.setAttribute('aria-hidden', 'true');
        cue.textContent = isEn ? '↗' : '↙';
        row.append(cue);
        row.addEventListener('click', () => {
          if (item.set) void rec.applyExternalParams(item.set, true);
        });
      }
      listEl.append(row);
    }

    syncExplainState = (vals: Record<string, number>) => {
      let anyActive = false;
      for (const { el, when } of conditionalItems) {
        let matched = false;
        try {
          matched = Boolean(evaluateExpression(when, vals));
        } catch {}
        el.classList.toggle('is-active', matched);
        if (matched) anyActive = true;
      }
      listEl.classList.toggle('has-active-explain', anyActive);
    };

    notesPane.append(listEl);
    notesBtn.addEventListener('click', () => setActiveTab('notes'));
    tabEntries.push({ key: 'notes', btn: notesBtn, pane: notesPane });
  }

  if (missionsCtrl.element) {
    const missionsEl = missionsCtrl.element;
    const mBtn = document.createElement('button');
    mBtn.type = 'button';
    mBtn.className = 'geogebra-footer-tab';
    mBtn.setAttribute('role', 'tab');
    mBtn.dataset.footerTab = 'missions';

    const mLabel = document.createElement('span');
    mLabel.textContent = isEn ? 'Missions' : 'مأموریت‌ها';
    const mCount = document.createElement('span');
    mCount.className = 'geogebra-tab-count';
    mBtn.append(mLabel, mCount);

    updateMissionTabCount = () => {
      const total = missionsEl.querySelectorAll('.geogebra-mission-card').length;
      const done = missionsEl.querySelectorAll('.geogebra-mission-card.is-completed').length;
      mCount.textContent = `${done}/${total}`;
    };
    updateMissionTabCount();

    const mPane = document.createElement('div');
    mPane.className = 'geogebra-footer-pane';
    mPane.setAttribute('role', 'tabpanel');
    mPane.dataset.pane = 'missions';
    mPane.append(missionsEl);

    mBtn.addEventListener('click', () => setActiveTab('missions'));
    tabEntries.push({ key: 'missions', btn: mBtn, pane: mPane });
  }

  if (ssrSourceDetails) {
    const pre = ssrSourceDetails.querySelector('pre');
    ssrSourceDetails.remove();
    if (pre) {
      pre.dir = 'ltr';
      const srcBtn = document.createElement('button');
      srcBtn.type = 'button';
      srcBtn.className = 'geogebra-footer-tab';
      srcBtn.setAttribute('role', 'tab');
      srcBtn.dataset.footerTab = 'source';

      const cmdCount = Array.isArray(config.commands) ? config.commands.length : 0;
      srcBtn.innerHTML = cmdCount > 0
        ? `<span>${isEn ? 'Source code' : 'کد اصلی رسم'}</span><span class="geogebra-tab-count">${cmdCount}</span>`
        : `<span>${isEn ? 'Source code' : 'کد اصلی رسم'}</span>`;

      const srcPane = document.createElement('div');
      srcPane.className = 'geogebra-footer-pane geogebra-source-pane';
      srcPane.setAttribute('role', 'tabpanel');
      srcPane.dataset.pane = 'source';

      const srcHead = document.createElement('div');
      srcHead.className = 'geogebra-source-head';
      const copySrcBtn = document.createElement('button');
      copySrcBtn.type = 'button';
      copySrcBtn.className = 'geogebra-tool-btn';
      copySrcBtn.dataset.geogebraCopySource = '';
      copySrcBtn.textContent = isEn ? 'Copy code' : 'کپی کد';
      copySrcBtn.addEventListener('click', async () => {
        const ok = await copyClipboard(pre.textContent || '');
        showToast(
          ok
            ? isEn
              ? 'Lab source code copied.'
              : 'کد اصلی آزمایشگاه کپی شد.'
            : isEn
              ? 'Copy unavailable.'
              : 'کپی خودکار ممکن نشد.',
          { variant: 'success', durationMs: 2000 },
        );
      });
      srcHead.append(copySrcBtn);
      srcPane.append(srcHead, pre);

      srcBtn.addEventListener('click', () => setActiveTab('source'));
      tabEntries.push({ key: 'source', btn: srcBtn, pane: srcPane });
    }
  }

  // Assemble clean DOM inside figure
  figure.prepend(toolbar, warnBadge, srStatus);
  host.after(touchGuard, resizeHandle);
  const deckAnchor = deckCtrl?.element ?? resizeHandle;
  if (deckCtrl) resizeHandle.after(deckCtrl.element);
  if (!mobileChipBar.hidden) deckAnchor.after(mobileChipBar);

  if (tabEntries.length > 0) {
    for (const t of tabEntries) footerTabs.append(t.btn);
    footer.append(footerTabs);
    for (const t of tabEntries) footer.append(t.pane);

    const defaultTab: 'notes' | 'missions' | 'source' | null = tabEntries.some(
      (t) => t.key === 'missions',
    )
      ? 'missions'
      : tabEntries.some((t) => t.key === 'notes')
        ? 'notes'
        : null;
    setActiveTab(defaultTab);
    (mobileChipBar.hidden ? deckAnchor : mobileChipBar).after(footer);
  }
  if (poeCtrl.element) host.before(poeCtrl.element);

  // Sync initial legend conditional highlights before iframe boot
  syncExplainState(deckCtrl?.getValues() ?? initialValues);

  // Theme subscription (#8)
  const unsubTheme = $theme.subscribe((t) => {
    const effective = getEffectiveTheme(t);
    figure.dataset.canvasTheme = effective;
    void handle?.setTheme(effective);
  });

  const handleStateUpdate = (values: Record<string, number>) => {
    if (Object.keys(values).length === 0) return;
    deckCtrl?.syncValues(values);
    missionsCtrl.evaluateState(values);
    syncExplainState(values);
    updateMissionTabCount();
    updateLabState(labId, { values });
  };

  const triggerLoad = async (andRun?: () => void) => {
    if (andRun && figure.dataset.geogebraLoaded === 'ready' && handle?.isReady()) {
      andRun();
      return;
    }
    const existingXml = savedXmlCache.get(figure);
    const savedState = getLabState(labId)?.values;
    const initVals = { ...initialValues, ...(savedState ?? {}) };

    if (isMicrolab) {
      loadButton.hidden = true;
      loadButton.disabled = true;
      const posterImg = figure.querySelector<HTMLImageElement>('img.geogebra-poster');
      if (posterImg) posterImg.hidden = true;
      disposeEngine?.();
      disposeHandleReg?.();
      const { mountMicrolab } = await import('./microlabs/registry.ts');
      if (!figure.isConnected) return;
      const mounted = mountMicrolab({
        host,
        labId,
        config,
        lang,
        initialState: initVals,
        themeMode: getEffectiveTheme(),
        onStateChange: handleStateUpdate,
      });
      handle = mounted.handle;
      disposeEngine = mounted.dispose;
      disposeHandleReg = registerLabHandle(handle);
      figure.dataset.geogebraLoaded = 'ready';
      figure.setAttribute('aria-busy', 'false');
      resetBtn.disabled = false;
      snapBtn.disabled = false;
      if (existingXml) await handle.setXml(existingXml);
      while (pendingParamCalls.length > 0) {
        const next = pendingParamCalls.shift()!;
        await (next.tween ? handle.tweenValues(next.params, 260) : handle.setValues(next.params));
      }
      andRun?.();
      return;
    }

    if (isMathPlot) {
      loadButton.hidden = true;
      loadButton.disabled = true;
      const posterImg = figure.querySelector<HTMLImageElement>('img.geogebra-poster');
      if (posterImg) posterImg.hidden = true;
      disposeEngine?.();
      disposeHandleReg?.();
      const mounted = mountMathPlot({
        host,
        labId,
        config,
        initialState: initVals,
        themeMode: getEffectiveTheme(),
        onStateChange: handleStateUpdate,
      });
      handle = mounted.handle;
      disposeEngine = mounted.dispose;
      disposeHandleReg = registerLabHandle(handle);
      figure.dataset.geogebraLoaded = 'ready';
      figure.setAttribute('aria-busy', 'false');
      resetBtn.disabled = false;
      snapBtn.disabled = false;
      if (existingXml) await handle.setXml(existingXml);
      while (pendingParamCalls.length > 0) {
        const next = pendingParamCalls.shift()!;
        await (next.tween ? handle.tweenValues(next.params, 320) : handle.setValues(next.params));
      }
      andRun?.();
      return;
    }

    controller?.abort();
    disposeEngine?.();
    disposeHandleReg?.();
    controller = new AbortController();
    const signal = controller.signal;
    const loadStart = performance.now();

    loadButton.disabled = true;
    loadButton.hidden = true;
    const posterImg = figure.querySelector<HTMLImageElement>('img.geogebra-poster');
    if (posterImg) posterImg.hidden = true;

    const containerW = host.clientWidth || figure.clientWidth || 0;
    if (containerW > 180) lastObservedWidth = Math.round(containerW);
    const frameHeight = isCustomHeight
      ? customHeightPx
      : computeFrameHeight(cfgHeight, cfgWidth, containerW);
    customHeightPx = frameHeight;

    const skeleton = document.createElement('div');
    skeleton.className = 'geogebra-skeleton';
    skeleton.style.height = `${frameHeight}px`;
    host.replaceChildren(skeleton);

    try {
      const runtimeConfig: Record<string, unknown> = {
        ...config,
        height: frameHeight,
        themeMode: getEffectiveTheme(),
        ...(Object.keys(initVals).length > 0 ? { initialState: initVals } : {}),
      };

      const needsFullWeb3d =
        config.engine === 'geogebra' ||
        config.appName === '3d' ||
        config.appName === 'classic' ||
        config.appName === 'suite' ||
        config.enable3d ||
        config.enableCAS ||
        Boolean(config.filename) ||
        Boolean(config.ggbBase64);

      if (config.engine !== 'auto' && config.engine === 'websimple' && vendorFlags.webSimple) {
        runtimeConfig.codebase = '/vendor/geogebra/webSimple/';
      } else if (!needsFullWeb3d && vendorFlags.webSimple) {
        runtimeConfig.codebase = '/vendor/geogebra/webSimple/';
      } else if (vendorFlags.web3d) {
        runtimeConfig.codebase = '/vendor/geogebra/web3d/';
      }

      if (config.filename) {
        const response = await fetch(config.filename, { credentials: 'omit', signal });
        if (!response.ok) throw new Error('File unavailable');
        const blob = await response.blob();
        if (blob.size > 5_000_000) throw new Error('File too large');
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        runtimeConfig.ggbBase64 = data.split(',')[1];
        delete runtimeConfig.filename;
      }
      if (signal.aborted || !figure.isConnected) return;

      const policy = resolveViewerPolicy(location.origin, import.meta.env.PUBLIC_GEOGEBRA_VIEWER_ORIGIN);
      const frame = document.createElement('iframe');
      frame.title = config.caption || (isEn ? 'Interactive GeoGebra' : 'رسم تعاملی GeoGebra');
      for (const tok of policy.sandboxTokens) frame.sandbox.add(tok);
      frame.style.width = '100%';
      frame.style.height = `${frameHeight}px`;
      frame.style.border = '0';

      const token = crypto.randomUUID();
      let status = figure.querySelector<HTMLElement>('[data-geogebra-status]');
      if (!status) {
        status = document.createElement('p');
        status.dataset.geogebraStatus = '';
        status.setAttribute('role', 'status');
        figure.append(status);
      }
      status.textContent = isEn ? 'Loading interactive figure…' : 'در حال بارگذاری رسم…';
      figure.dataset.geogebraLoaded = 'loading';
      figure.setAttribute('aria-busy', 'true');

      const rpcClient = createIframeLabHandle({
        labId,
        frame,
        origin: policy.origin,
        token,
      });
      handle = rpcClient.handle;
      disposeHandleReg = registerLabHandle(handle);

      const receive = (event: MessageEvent) => {
        if (
          event.source !== frame.contentWindow ||
          event.origin !== policy.origin ||
          event.data?.token !== token
        ) {
          return;
        }
        if (event.data?.type === 'garden:geogebra:rpc:res') {
          rpcClient.handleRpcMessage(event.data);
          return;
        }
        if (event.data?.type === 'garden:geogebra:state' && event.data.values) {
          handleStateUpdate(event.data.values as Record<string, number>);
          return;
        }
        if (event.data?.type !== 'garden:geogebra') return;
        if (!['ready', 'failed'].includes(event.data.status)) return;
        if (signal.aborted || !figure.isConnected) return;

        figure.dataset.geogebraLoaded = event.data.status;
        figure.setAttribute('aria-busy', 'false');

        if (event.data.status === 'ready') {
          registerActive(figure);
          skeleton.remove();
          resetBtn.disabled = false;
          snapBtn.disabled = false;
          rpcClient.markReady();

          const failed = Array.isArray(event.data.failedCommands)
            ? (event.data.failedCommands as string[])
            : [];
          if (failed.length > 0) {
            warnBadge.hidden = false;
            warnBadge.textContent = isEn
              ? `GeoGebra command warning (${failed.length}): ${failed[0]}`
              : `هشدار دستور GeoGebra (${failed.length} مورد): ${failed[0]}`;
          }

          if (event.data.values && typeof event.data.values === 'object') {
            handleStateUpdate(event.data.values as Record<string, number>);
          }
          if (existingXml) void handle?.setXml(existingXml);
          while (pendingParamCalls.length > 0) {
            const next = pendingParamCalls.shift()!;
            void (next.tween
              ? handle?.tweenValues(next.params, 320)
              : handle?.setValues(next.params));
          }
          andRun?.();
          sendLabTelemetry({
            lab_id: labId,
            event: 'load_ok',
            load_ms: Math.round(performance.now() - loadStart),
          });
        } else {
          sendLabTelemetry({ lab_id: labId, event: 'load_failed' });
        }

        loadButton.hidden = event.data.status === 'ready';
        loadButton.disabled = false;
        status!.textContent =
          event.data.status === 'ready'
            ? ''
            : isEn
              ? 'Figure failed to load; text and source code remain available.'
              : 'بارگذاری رسم ناموفق بود؛ کد اصلی و متن جزوه در دسترس است.';
      };

      window.addEventListener('message', receive);
      disposeEngine = () => {
        window.removeEventListener('message', receive);
        rpcClient.dispose();
        const idx = activeFigures.indexOf(figure);
        if (idx !== -1) activeFigures.splice(idx, 1);
      };

      frame.src = `${policy.origin}/drawings/geogebra?v=${GEOGEBRA_FRAME_VERSION}`;
      frame.addEventListener(
        'load',
        () => {
          frame.contentWindow?.postMessage(
            { type: 'garden:geogebra:init', config: runtimeConfig, token },
            policy.origin,
          );
        },
        { once: true },
      );
      host.append(frame);
      loadButton.textContent = isEn ? 'Reload figure' : 'بارگذاری دوباره';
    } catch {
      if (signal.aborted) return;
      figure.dataset.geogebraLoaded = 'failed';
      figure.setAttribute('aria-busy', 'false');
      loadButton.disabled = false;
      loadButton.hidden = false;
      loadButton.textContent = isEn ? 'Retry' : 'تلاش دوباره';
      host.replaceChildren();
      sendLabTelemetry({ lab_id: labId, event: 'load_failed' });
    }
  };

  const rec: LabInstanceRecord = {
    figure,
    labId,
    config,
    getHandle: () => handle,
    triggerLoad,
    applyExternalParams: async (params, tween = true) => {
      const numericMap: Record<string, number> = {};
      for (const [k, v] of Object.entries(params)) {
        const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        if (Number.isFinite(n)) numericMap[k] = n;
      }
      if (Object.keys(numericMap).length > 0) {
        deckCtrl?.syncValues(numericMap);
        const mergedVals = deckCtrl ? deckCtrl.getValues() : numericMap;
        missionsCtrl.evaluateState(mergedVals);
        syncExplainState(mergedVals);
        updateMissionTabCount();
        updateLabState(labId, { values: mergedVals });
      }
      if (figure.dataset.geogebraLoaded === 'idle') {
        pendingParamCalls.push({ params, tween });
        await triggerLoad();
        return;
      }
      if (figure.dataset.geogebraLoaded === 'loading' || !handle?.isReady()) {
        pendingParamCalls.push({ params, tween });
        return;
      }
      if (tween) await handle.tweenValues(params, 340);
      else await handle.setValues(params);
    },
    dispose: () => {
      controller?.abort();
      resizeObs?.disconnect();
      unsubTheme();
      deckCtrl?.dispose();
      missionsCtrl.dispose();
      poeCtrl.dispose();
      disposeEngine?.();
      disposeHandleReg?.();
    },
  };

  instances.set(figure, rec);
  instancesById.set(labId, rec);

  loadButton.addEventListener('click', () => void triggerLoad());

  // Auto-open immediately if MathPlot/Microlab or if shared URL targets this lab
  if (isSvgNative || (shared && shared.labId === labId)) {
    void triggerLoad();
  } else if (!shouldDeferAutoLoad(config)) {
    observer?.observe(figure);
  }
}

/**
 * Live diff-patch helper for Split Preview in Write Mode (#27):
 * Returns true if an active ready lab was patched cleanly without tearing down its iframe.
 */
export async function patchExistingLabPreview(
  figure: HTMLElement,
  nextRawConfig: string,
): Promise<boolean> {
  const rec = instances.get(figure);
  const handle = rec?.getHandle();
  if (!rec || !handle || !handle.isReady()) return false;
  try {
    const nextCfg = JSON.parse(nextRawConfig) as ParsedLabConfig;
    if (
      (nextCfg.appName || 'graphing') !== (rec.config.appName || 'graphing') ||
      (nextCfg.materialId || '') !== (rec.config.materialId || '') ||
      (nextCfg.filename || '') !== (rec.config.filename || '') ||
      (nextCfg.engine || 'geogebra') !== (rec.config.engine || 'geogebra')
    ) {
      return false;
    }
    const prevSet = new Set(rec.config.commands || []);
    const diff = (nextCfg.commands || []).filter((cmd) => !prevSet.has(cmd));
    if (diff.length > 0) {
      await handle.evalPatch(diff);
    }
    if (nextCfg.bounds && Array.isArray(nextCfg.bounds) && nextCfg.bounds.length === 4) {
      await handle.setBounds(nextCfg.bounds);
    }
    rec.config = nextCfg;
    figure.setAttribute('data-geogebra', nextRawConfig);
    return true;
  } catch {
    return false;
  }
}

export function initGeoGebraLabs(flags?: { web3d?: boolean; webSimple?: boolean }): void {
  if (flags) vendorFlags = { web3d: Boolean(flags.web3d), webSimple: Boolean(flags.webSimple) };
  ensureLabBridge();

  if (!observer && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target as HTMLElement;
          if (
            target.dataset?.geogebraLoaded !== 'ready' &&
            target.dataset?.geogebraLoaded !== 'loading'
          ) {
            target.querySelector<HTMLButtonElement>(':scope > button')?.click();
          }
        }
      },
      { rootMargin: '300px' },
    );
  }

  // Register Service Worker when local vendor bundle exists
  if (
    (vendorFlags.web3d || vendorFlags.webSimple) &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator
  ) {
    navigator.serviceWorker.register('/ggb-sw.js', { scope: '/vendor/geogebra/' }).catch(() => {});
  }

  if (!globalBound && typeof window !== 'undefined') {
    globalBound = true;
    window.addEventListener('garden:geogebra-param', (ev) => {
      const detail = (ev as CustomEvent<{ lab?: string; set?: string; params?: Array<{ key: string; value: string }> }>).detail;
      const lab = detail?.lab?.trim();
      if (!lab) return;
      const rec = instancesById.get(lab);
      if (!rec) return;

      const parsed: Record<string, number | boolean | string> = detail?.params
        ? Object.fromEntries(
            detail.params.map(({ key, value }) => {
              const num = Number(value);
              return [key, Number.isFinite(num) ? num : value === 'true' ? 1 : value === 'false' ? 0 : value];
            }),
          )
        : parseParamSetString(detail?.set || '');

      void rec.applyExternalParams(parsed, true);
      const rect = rec.figure.getBoundingClientRect();
      if (rect.bottom < 120 || rect.top > window.innerHeight - 80) {
        rec.figure.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  const scan = () => {
    for (const [fig, rec] of instances) {
      if (!fig.isConnected) {
        rec.dispose();
        observer?.unobserve(fig);
        instances.delete(fig);
        if (instancesById.get(rec.labId) === rec) instancesById.delete(rec.labId);
      }
    }
    let idx = 0;
    for (const fig of document.querySelectorAll<HTMLElement>('[data-geogebra], [data-mathplot], [data-microlab]')) {
      setupFigure(fig, idx++);
    }
  };

  scan();
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  }
}

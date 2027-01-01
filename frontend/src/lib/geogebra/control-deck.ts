/**
 * Hybrid OKLCH Control Deck, Live KaTeX Readouts, Guided Presets Stepper,
 * Opt-in Scrollytelling, and Accessible Screen Reader Status for GeoGebra & MathPlot labs.
 */

import { evaluateExpression, formatReadoutFormula } from './expression-eval.mjs';

export interface ControlOption {
  value: number | string | boolean;
  label: string;
  labelHtml?: string;
}

export interface LabControlSpec {
  name: string;
  type: 'slider' | 'segmented' | 'toggle' | 'number';
  label: string;
  labelHtml?: string;
  min?: number;
  max?: number;
  step?: number;
  default?: number | boolean;
  options?: ControlOption[];
  visibleWhen?: string;
  ticks?: boolean | number[];
  play?: boolean;
  playIntervalMs?: number;
}

export interface LabReadoutCase {
  when?: string;
  value?: number | string | boolean;
  text: string;
  textHtml?: string;
}

export interface LabReadoutSpec {
  label: string;
  labelHtml?: string;
  vars?: string[];
  formula?: string;
  unit?: string;
  visibleWhen?: string;
  cases?: LabReadoutCase[];
  accent?: string;
}

export interface LabPresetSpec {
  id: string;
  label: string;
  labelHtml?: string;
  set: Record<string, number | boolean | string>;
  note?: string;
  noteHtml?: string;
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

export interface ControlDeckController {
  element: HTMLElement;
  syncValues: (values: Record<string, number | boolean | string>) => void;
  getValues: () => Record<string, number>;
  setActivePreset: (idx: number, emit?: boolean) => void;
  dispose: () => void;
}

export function createControlDeck(opts: {
  labId: string;
  lang: 'fa' | 'en';
  controls?: LabControlSpec[];
  readouts?: LabReadoutSpec[];
  presets?: LabPresetSpec[];
  initialValues?: Record<string, number>;
  inSplitCompact?: boolean;
  autoPlaySlider?: boolean;
  onChangeValues: (values: Record<string, number | boolean | string>, tween?: boolean) => void;
  onStatusAnnouncement?: (text: string) => void;
}): ControlDeckController {
  const isEn = opts.lang === 'en';
  const controls = opts.controls ?? [];
  const readouts = opts.readouts ?? [];
  const presets = opts.presets ?? [];

  const values: Record<string, number> = {};
  for (const ctrl of controls) {
    if (typeof ctrl.default === 'number' && Number.isFinite(ctrl.default)) {
      values[ctrl.name] = ctrl.default;
    } else if (typeof ctrl.default === 'boolean') {
      values[ctrl.name] = ctrl.default ? 1 : 0;
    } else if (typeof ctrl.min === 'number') {
      values[ctrl.name] = ctrl.min;
    } else if (ctrl.options?.[0] && typeof ctrl.options[0].value === 'number') {
      values[ctrl.name] = ctrl.options[0].value;
    }
  }
  if (opts.initialValues) {
    for (const [k, v] of Object.entries(opts.initialValues)) {
      if (typeof v === 'number' && Number.isFinite(v)) values[k] = v;
    }
  }

  const root = document.createElement('div');
  root.className = 'geogebra-deck';
  root.dir = isEn ? 'ltr' : 'rtl';
  root.lang = isEn ? 'en' : 'fa';

  // 1. Live KaTeX Metric Tiles Bar
  const readoutBar = document.createElement('div');
  readoutBar.className = 'geogebra-readouts';
  readoutBar.setAttribute('aria-live', 'polite');
  readoutBar.hidden = readouts.length === 0;
  const readoutItems = readouts.map((spec, idx) => {
    const tile = document.createElement('div');
    tile.className = 'geogebra-readout-tile geogebra-readout-item';
    tile.dataset.readoutIdx = String(idx);

    const head = document.createElement('div');
    head.className = 'geogebra-readout-head';
    if (spec.accent) {
      const swatch = document.createElement('span');
      swatch.className = 'geogebra-swatch is-dot';
      swatch.style.setProperty('--swatch-color', spec.accent);
      swatch.setAttribute('aria-hidden', 'true');
      head.append(swatch);
    }
    if (spec.labelHtml || spec.label) {
      const lbl = document.createElement('span');
      lbl.className = 'geogebra-readout-label';
      if (spec.labelHtml) lbl.innerHTML = spec.labelHtml;
      else lbl.textContent = spec.label;
      head.append(lbl);
    }
    if (head.childElementCount > 0) tile.append(head);

    const body = document.createElement('div');
    body.className = 'geogebra-readout-body';

    let caseEl: HTMLElement | null = null;
    if (Array.isArray(spec.cases) && spec.cases.length > 0) {
      caseEl = document.createElement('span');
      caseEl.className = 'geogebra-readout-case';
      body.append(caseEl);
    }

    let mathEl: HTMLElement | null = null;
    if (spec.formula) {
      mathEl = document.createElement('span');
      mathEl.className = 'geogebra-readout-math';
      mathEl.dir = 'ltr';
      body.append(mathEl);
    }

    if (spec.unit) {
      const unitEl = document.createElement('span');
      unitEl.className = 'geogebra-readout-unit';
      unitEl.textContent = spec.unit;
      body.append(unitEl);
    }

    tile.append(body);
    readoutBar.append(tile);
    return { spec, tile, caseEl, mathEl };
  });
  if (readouts.length > 0) root.append(readoutBar);

  let katexRef: KatexLike | null = null;
  const renderReadouts = () => {
    let anyVisible = false;
    for (const { spec, tile, caseEl, mathEl } of readoutItems) {
      if (spec.visibleWhen) {
        let vis = true;
        try {
          vis = Boolean(evaluateExpression(spec.visibleWhen, values));
        } catch {}
        tile.hidden = !vis;
      }
      if (!tile.hidden) anyVisible = true;

      if (caseEl && Array.isArray(spec.cases)) {
        const primaryVar = spec.vars?.[0] || '';
        const matched = spec.cases.find((c) => {
          if (c.when) {
            try {
              return Boolean(evaluateExpression(c.when, values));
            } catch {
              return false;
            }
          }
          if (c.value !== undefined && primaryVar) {
            const target = typeof c.value === 'boolean' ? (c.value ? 1 : 0) : Number(c.value);
            return Number.isFinite(target) && Math.abs((values[primaryVar] ?? NaN) - target) < 1e-6;
          }
          return false;
        });
        if (matched) {
          caseEl.hidden = false;
          if (matched.textHtml) caseEl.innerHTML = matched.textHtml;
          else caseEl.textContent = matched.text;
        } else {
          caseEl.hidden = true;
        }
      }

      if (mathEl && spec.formula) {
        const tex = formatReadoutFormula(spec.formula, values);
        if (katexRef) {
          try {
            mathEl.innerHTML = katexRef.renderToString(tex, {
              throwOnError: false,
              strict: 'ignore',
              displayMode: false,
            });
            continue;
          } catch {}
        }
        mathEl.textContent = tex;
      }
    }
    readoutBar.hidden = !anyVisible;
  };
  if (readouts.length > 0) {
    renderReadouts();
    void loadKatex().then((k) => {
      if (!k) return;
      katexRef = k;
      renderReadouts();
    });
  }

  const stopCallbacks: Array<() => void> = [];
  const stopAllPlay = () => {
    for (const fn of stopCallbacks) fn();
  };
  let playAssigned = false;

  // 2. Native OKLCH Controls Grid
  const controlEls = new Map<
    string,
    {
      spec: LabControlSpec;
      wrap: HTMLElement;
      sync: (val: number) => void;
    }
  >();

  if (controls.length > 0) {
    const grid = document.createElement('div');
    grid.className = 'geogebra-controls-grid';

    for (const spec of controls) {
      const wrap = document.createElement('div');
      wrap.className = `geogebra-control is-${spec.type}`;
      wrap.dataset.controlName = spec.name;

      const header = document.createElement('div');
      header.className = 'geogebra-control-head';
      const labelEl = document.createElement('span');
      labelEl.className = 'geogebra-control-label';
      if (spec.labelHtml) labelEl.innerHTML = spec.labelHtml;
      else labelEl.textContent = spec.label;

      const valBadge = document.createElement('span');
      valBadge.className = 'geogebra-control-value';
      valBadge.dir = 'ltr';
      header.append(labelEl, valBadge);
      wrap.append(header);

      const emitVal = (num: number, tween = false) => {
        values[spec.name] = num;
        updateUi();
        opts.onChangeValues({ [spec.name]: num }, tween);
        opts.onStatusAnnouncement?.(`${spec.name} = ${num}`);
      };

      if (spec.type === 'segmented' && Array.isArray(spec.options)) {
        valBadge.hidden = true;
        const seg = document.createElement('div');
        seg.className = 'geogebra-segmented';
        seg.setAttribute('role', 'group');
        const buttons: Array<{ btn: HTMLButtonElement; val: number }> = [];
        for (const opt of spec.options) {
          const numVal = typeof opt.value === 'boolean' ? (opt.value ? 1 : 0) : Number(opt.value);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'geogebra-seg-btn';
          if (opt.labelHtml) btn.innerHTML = opt.labelHtml;
          else btn.textContent = opt.label;
          btn.addEventListener('click', () => {
            stopAllPlay();
            emitVal(numVal, false);
          });
          buttons.push({ btn, val: numVal });
          seg.append(btn);
        }
        wrap.append(seg);
        controlEls.set(spec.name, {
          spec,
          wrap,
          sync: (cur) => {
            for (const { btn, val } of buttons) {
              const active = Math.abs(cur - val) < 1e-9;
              btn.classList.toggle('is-active', active);
              btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            }
          },
        });
      } else if (spec.type === 'toggle') {
        valBadge.hidden = true;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'geogebra-toggle-btn';
        btn.setAttribute('aria-pressed', 'false');
        btn.addEventListener('click', () => {
          stopAllPlay();
          emitVal(values[spec.name] ? 0 : 1, false);
        });
        wrap.append(btn);
        controlEls.set(spec.name, {
          spec,
          wrap,
          sync: (cur) => {
            const on = Boolean(cur);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.textContent = on ? (isEn ? 'On' : 'روشن') : isEn ? 'Off' : 'خاموش';
            valBadge.textContent = on ? '1' : '0';
          },
        });
      } else {
        const min = typeof spec.min === 'number' ? spec.min : 0;
        const max = typeof spec.max === 'number' ? spec.max : 10;
        const step = typeof spec.step === 'number' && spec.step > 0 ? spec.step : (max - min) / 40;

        const clampRound = (raw: number) => {
          const clamped = Math.min(max, Math.max(min, raw));
          const decPlaces = (String(step).split('.')[1] || '').length;
          return Number(clamped.toFixed(Math.min(6, Math.max(2, decPlaces))));
        };

        // Determine discrete tick marks if applicable
        let tickVals: number[] = [];
        if (Array.isArray(spec.ticks) && spec.ticks.length > 0) {
          tickVals = spec.ticks;
        } else if (spec.type === 'slider' && spec.ticks !== false) {
          const stepsCount = Math.round((max - min) / step);
          if (stepsCount >= 1 && stepsCount <= 10 && Math.abs(min + stepsCount * step - max) < 1e-6) {
            tickVals = Array.from({ length: stepsCount + 1 }, (_, i) => clampRound(min + i * step));
          }
        }

        const wantPlay =
          spec.type === 'slider' &&
          (spec.play === true || (Boolean(opts.autoPlaySlider) && tickVals.length >= 2 && !playAssigned));
        if (wantPlay) playAssigned = true;

        const row = document.createElement('div');
        row.className = 'geogebra-slider-row';
        row.dir = 'ltr';

        let playTimer: number | null = null;
        let playBtn: HTMLButtonElement | null = null;
        const stopThisPlay = () => {
          if (playTimer !== null) {
            window.clearInterval(playTimer);
            playTimer = null;
          }
          if (playBtn) {
            playBtn.setAttribute('aria-pressed', 'false');
            playBtn.textContent = '▶';
            playBtn.title = isEn ? 'Play animation' : 'پخش خودکار گام‌ها';
          }
        };
        stopCallbacks.push(stopThisPlay);

        if (wantPlay) {
          playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'geogebra-play-btn';
          playBtn.setAttribute('aria-pressed', 'false');
          playBtn.setAttribute('aria-label', isEn ? `Play ${spec.label}` : `پخش خودکار ${spec.label}`);
          playBtn.title = isEn ? 'Play animation' : 'پخش خودکار گام‌ها';
          playBtn.textContent = '▶';
          playBtn.addEventListener('click', () => {
            if (playTimer !== null) {
              stopThisPlay();
              return;
            }
            stopAllPlay();
            playBtn!.setAttribute('aria-pressed', 'true');
            playBtn!.textContent = '❚❚';
            playBtn!.title = isEn ? 'Pause' : 'توقف';
            const ms = spec.playIntervalMs ?? 950;
            playTimer = window.setInterval(() => {
              const cur = values[spec.name] ?? min;
              let nextVal: number;
              if (tickVals.length >= 2) {
                const curIdx = tickVals.findIndex((t) => Math.abs(t - cur) < 1e-6);
                nextVal = tickVals[(curIdx + 1) % tickVals.length];
              } else {
                const cand = clampRound(cur + step);
                nextVal = cur >= max - 1e-6 ? min : cand;
              }
              emitVal(nextVal, false);
            }, ms);
          });
          row.append(playBtn);
        }

        const decBtn = document.createElement('button');
        decBtn.type = 'button';
        decBtn.className = 'geogebra-step-btn';
        decBtn.setAttribute('aria-label', `${spec.label} -`);
        decBtn.textContent = '−';

        const input = document.createElement('input');
        input.type = spec.type === 'number' ? 'number' : 'range';
        input.className = spec.type === 'number' ? 'geogebra-number-input' : 'geogebra-range-input';
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.value = String(values[spec.name] ?? min);
        input.setAttribute('aria-label', spec.label);

        const incBtn = document.createElement('button');
        incBtn.type = 'button';
        incBtn.className = 'geogebra-step-btn';
        incBtn.setAttribute('aria-label', `${spec.label} +`);
        incBtn.textContent = '+';

        input.addEventListener('input', () => {
          stopAllPlay();
          const v = Number(input.value);
          if (Number.isFinite(v)) emitVal(v, false);
        });
        decBtn.addEventListener('click', () => {
          stopAllPlay();
          emitVal(clampRound((values[spec.name] ?? min) - step), false);
        });
        incBtn.addEventListener('click', () => {
          stopAllPlay();
          emitVal(clampRound((values[spec.name] ?? min) + step), false);
        });

        row.append(decBtn, input, incBtn);
        wrap.append(row);

        const tickButtons: Array<{ btn: HTMLButtonElement; val: number }> = [];
        if (tickVals.length > 0) {
          const ticksRow = document.createElement('div');
          ticksRow.className = 'geogebra-slider-ticks';
          ticksRow.dir = 'ltr';
          for (const tVal of tickVals) {
            const tb = document.createElement('button');
            tb.type = 'button';
            tb.className = 'geogebra-tick-btn';
            tb.textContent = Number(tVal.toFixed(4)).toString();
            tb.addEventListener('click', () => {
              stopAllPlay();
              emitVal(tVal, true);
            });
            tickButtons.push({ btn: tb, val: tVal });
            ticksRow.append(tb);
          }
          wrap.append(ticksRow);
        }

        controlEls.set(spec.name, {
          spec,
          wrap,
          sync: (cur) => {
            if (document.activeElement !== input) {
              input.value = String(cur);
            }
            valBadge.textContent = Number(cur.toFixed(4)).toString();
            for (const { btn, val } of tickButtons) {
              const active = Math.abs(cur - val) < 1e-6;
              btn.classList.toggle('is-active', active);
              btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            }
          },
        });
      }

      grid.append(wrap);
    }
    root.append(grid);
  }

  // 3. Guided Presets Stepper + Inline Note Banner
  let presetIdx = -1;
  let scrollyEnabled = false;
  let intersectionObserver: IntersectionObserver | null = null;
  let presetPrevBtn: HTMLButtonElement | null = null;
  let presetNextBtn: HTMLButtonElement | null = null;
  let presetStatusEl: HTMLElement | null = null;
  let presetNoteEl: HTMLElement | null = null;
  const presetChipButtons: HTMLButtonElement[] = [];

  const applyPresetAt = (idx: number, emit = true) => {
    if (presets.length === 0) return;
    const bounded = ((idx % presets.length) + presets.length) % presets.length;
    presetIdx = bounded;
    const item = presets[bounded];
    presetChipButtons.forEach((b, i) => {
      b.classList.toggle('is-active', i === bounded);
      b.setAttribute('aria-pressed', i === bounded ? 'true' : 'false');
    });
    if (presetStatusEl) {
      presetStatusEl.textContent = isEn
        ? `Scene ${bounded + 1} / ${presets.length}`
        : `صحنهٔ ${bounded + 1} از ${presets.length}`;
    }
    if (presetNoteEl) {
      if (item.noteHtml || item.note) {
        presetNoteEl.hidden = false;
        if (item.noteHtml) presetNoteEl.innerHTML = item.noteHtml;
        else presetNoteEl.textContent = item.note || '';
      } else {
        presetNoteEl.hidden = true;
      }
    }
    if (emit) {
      for (const [k, v] of Object.entries(item.set)) {
        const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        if (Number.isFinite(n)) values[k] = n;
      }
      updateUi();
      opts.onChangeValues(item.set, true);
      opts.onStatusAnnouncement?.(item.label);
    }
  };

  const clearActivePreset = () => {
    presetIdx = -1;
    presetChipButtons.forEach((b) => {
      b.classList.remove('is-active');
      b.setAttribute('aria-pressed', 'false');
    });
    if (presetStatusEl) {
      presetStatusEl.textContent = isEn
        ? `${presets.length} scenes`
        : `${presets.length} صحنهٔ هدایت‌شده`;
    }
    if (presetNoteEl) {
      presetNoteEl.hidden = true;
      presetNoteEl.textContent = '';
    }
  };

  if (presets.length > 0) {
    const presetBar = document.createElement('div');
    presetBar.className = opts.inSplitCompact
      ? 'geogebra-presets-bar is-compact-split'
      : 'geogebra-presets-bar';

    const topRow = document.createElement('div');
    topRow.className = 'geogebra-presets-nav';

    presetPrevBtn = document.createElement('button');
    presetPrevBtn.type = 'button';
    presetPrevBtn.className = 'geogebra-tool-btn';
    presetPrevBtn.textContent = isEn ? '← Prev' : 'صحنهٔ قبلی';
    presetPrevBtn.addEventListener('click', () => {
      stopAllPlay();
      applyPresetAt(presetIdx <= 0 ? 0 : presetIdx - 1, true);
    });

    presetStatusEl = document.createElement('span');
    presetStatusEl.className = 'geogebra-presets-counter';
    presetStatusEl.textContent = isEn ? `${presets.length} scenes` : `${presets.length} صحنهٔ هدایت‌شده`;

    presetNextBtn = document.createElement('button');
    presetNextBtn.type = 'button';
    presetNextBtn.className = 'geogebra-tool-btn';
    presetNextBtn.textContent = isEn ? 'Next →' : 'صحنهٔ بعدی';
    presetNextBtn.addEventListener('click', () => {
      stopAllPlay();
      applyPresetAt(presetIdx < 0 ? 0 : presetIdx + 1, true);
    });

    const scrollyLabel = document.createElement('label');
    scrollyLabel.className = 'geogebra-scrolly-toggle';
    const scrollyCheck = document.createElement('input');
    scrollyCheck.type = 'checkbox';
    scrollyCheck.checked = false;
    scrollyCheck.addEventListener('change', () => {
      scrollyEnabled = scrollyCheck.checked;
      updateScrollytelling();
    });
    const scrollySpan = document.createElement('span');
    scrollySpan.textContent = isEn ? 'Sync with scroll' : 'همگام با اسکرول';
    scrollyLabel.append(scrollyCheck, scrollySpan);

    topRow.append(presetPrevBtn, presetStatusEl, presetNextBtn, scrollyLabel);

    const chips = document.createElement('div');
    chips.className = 'geogebra-preset-chips';
    presets.forEach((p, idx) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'geogebra-preset-chip';
      if (p.labelHtml) chip.innerHTML = p.labelHtml;
      else chip.textContent = p.label;
      chip.addEventListener('click', () => {
        stopAllPlay();
        applyPresetAt(idx, true);
      });
      presetChipButtons.push(chip);
      chips.append(chip);
    });

    presetNoteEl = document.createElement('div');
    presetNoteEl.className = 'geogebra-preset-note';
    presetNoteEl.hidden = true;

    presetBar.append(topRow, chips, presetNoteEl);
    root.append(presetBar);
  }

  const updateScrollytelling = () => {
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    if (!scrollyEnabled || typeof IntersectionObserver === 'undefined') return;
    const paramBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`.umko-param-btn[data-lab="${opts.labId}"]`),
    );
    if (paramBtns.length === 0) return;

    intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!scrollyEnabled) return;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
            const btn = (entry.target as HTMLElement).querySelector<HTMLButtonElement>(
              `.umko-param-btn[data-lab="${opts.labId}"]`,
            );
            if (btn && !btn.classList.contains('is-active')) {
              btn.click();
              break;
            }
          }
        }
      },
      { threshold: 0.65, rootMargin: '-25% 0px -35% 0px' },
    );

    const observed = new Set<Element>();
    for (const btn of paramBtns) {
      const hostItem = btn.closest('li, p') || btn;
      if (!observed.has(hostItem)) {
        observed.add(hostItem);
        intersectionObserver.observe(hostItem);
      }
    }
  };

  const updateUi = () => {
    for (const [name, entry] of controlEls) {
      if (entry.spec.visibleWhen) {
        let visible = true;
        try {
          visible = Boolean(evaluateExpression(entry.spec.visibleWhen, values));
        } catch {}
        entry.wrap.hidden = !visible;
      }
      if (Object.prototype.hasOwnProperty.call(values, name)) {
        entry.sync(values[name]);
      }
    }
    if (readouts.length > 0) renderReadouts();

    if (presets.length > 0) {
      const matchedIdx = presets.findIndex((p) => {
        const entries = Object.entries(p.set);
        if (entries.length === 0) return false;
        return entries.every(([k, rawV]) => {
          const num = typeof rawV === 'boolean' ? (rawV ? 1 : 0) : Number(rawV);
          return Number.isFinite(num) && Math.abs((values[k] ?? NaN) - num) < 1e-6;
        });
      });
      if (matchedIdx !== -1) {
        applyPresetAt(matchedIdx, false);
      } else if (presetIdx !== -1) {
        clearActivePreset();
      }
    }
  };

  updateUi();

  return {
    element: root,
    syncValues: (incoming) => {
      let changed = false;
      for (const [k, v] of Object.entries(incoming)) {
        const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
        if (Number.isFinite(n) && values[k] !== n) {
          values[k] = n;
          changed = true;
        }
      }
      if (changed) updateUi();
    },
    getValues: () => ({ ...values }),
    setActivePreset: (idx, emit = false) => applyPresetAt(idx, emit),
    dispose: () => {
      stopAllPlay();
      intersectionObserver?.disconnect();
    },
  };
}

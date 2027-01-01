/**
 * Pedagogical UX modules for GeoGebra & MathPlot labs:
 *  - POE Soft-Lock (Predict -> Observe -> Explain) with comparison feedback
 *  - Auto-graded Discovery Missions evaluated live against lab state
 *  - Snapshot / Ghost visual comparison overlay
 */

import { evaluateExpression, formatPlainMathText } from './expression-eval.mjs';
import { getLabState, updateLabState } from './state-store.ts';
import { showToast } from '../../scripts/toast.ts';

function bumpLabActivityToday(delta = 2): void {
  if (typeof window === 'undefined') return;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const raw = window.localStorage.getItem('garden-activity-days-v1');
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    map[day] = (map[day] ?? 0) + delta;
    window.localStorage.setItem('garden-activity-days-v1', JSON.stringify(map));
    window.dispatchEvent(new CustomEvent('garden:study-progress'));
  } catch {}
}

export interface LabPoeSpec {
  prompt: string;
  promptHtml?: string;
  type: 'number' | 'choice';
  expected?: number | string;
  tolerance?: number;
  options?: Array<{ value: string; label: string; labelHtml?: string }>;
  revealNote?: string;
  revealNoteHtml?: string;
}

export interface LabMissionSpec {
  id: string;
  title: string;
  titleHtml?: string;
  prompt: string;
  promptHtml?: string;
  check: string;
  success?: string;
  successHtml?: string;
}

export interface PoeGateController {
  element: HTMLElement | null;
  dismissAsReview: () => void;
  dispose: () => void;
}

export function mountPoeSoftLock(opts: {
  figure: HTMLElement;
  labId: string;
  lang: 'fa' | 'en';
  poe?: LabPoeSpec;
  onUnlock?: () => void;
  onTelemetry?: (kind: 'poe_answer', correct: boolean) => void;
}): PoeGateController {
  if (!opts.poe) return { element: null, dismissAsReview: () => {}, dispose: () => {} };
  const poe = opts.poe;
  const isEn = opts.lang === 'en';
  const existing = getLabState(opts.labId)?.poe;

  const box = document.createElement('div');
  box.className = 'geogebra-poe-gate';
  box.dir = isEn ? 'ltr' : 'rtl';
  box.dataset.geogebraPoe = opts.labId;

  const badge = document.createElement('span');
  badge.className = 'geogebra-poe-badge';
  badge.textContent = isEn ? 'Quick prediction' : 'پیش‌بینی سریع';

  const promptEl = document.createElement('div');
  promptEl.className = 'geogebra-poe-prompt';
  if (poe.promptHtml) promptEl.innerHTML = poe.promptHtml;
  else promptEl.textContent = poe.prompt;

  const feedbackEl = document.createElement('div');
  feedbackEl.className = 'geogebra-poe-feedback';
  feedbackEl.hidden = true;

  const getToggleLabel = (expanded: boolean) => {
    if (expanded) return isEn ? 'Hide' : 'بستن';
    if (box.classList.contains('is-skipped')) {
      return isEn ? 'Show prediction' : 'نمایش پرسش پیش‌بینی';
    }
    return isEn ? 'Prompt' : 'پرسش';
  };

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'geogebra-tool-btn geogebra-poe-toggle';
  toggleBtn.hidden = true;
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.textContent = getToggleLabel(false);
  toggleBtn.addEventListener('click', () => {
    const expanded = box.classList.toggle('is-expanded');
    toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggleBtn.textContent = getToggleLabel(expanded);
  });

  const showReveal = (correct?: boolean, skipped?: boolean, emitUnlock = true) => {
    box.classList.add('is-unlocked');
    box.classList.toggle('is-skipped', Boolean(skipped));
    feedbackEl.hidden = false;
    toggleBtn.hidden = false;
    feedbackEl.classList.remove('is-correct', 'is-retry', 'is-hint');
    if (skipped) {
      feedbackEl.textContent = isEn ? 'Prediction hidden' : 'پرسش پیش‌بینی پنهان شد';
    } else if (correct === true) {
      feedbackEl.classList.add('is-correct');
      const note = poe.revealNoteHtml || poe.revealNote || '';
      feedbackEl.innerHTML = `<strong>${isEn ? 'Spot on!' : 'پیش‌بینی دقیق بود ✓'}</strong> ${note}`;
    } else if (correct === false) {
      feedbackEl.classList.add('is-retry');
      const note = poe.revealNoteHtml || poe.revealNote || '';
      feedbackEl.innerHTML = `<strong>${isEn ? 'Compare with the model:' : 'حالا روی نمودار بررسی و مقایسه کنید:'}</strong> ${note}`;
    } else {
      const note = poe.revealNoteHtml || poe.revealNote || '';
      feedbackEl.innerHTML = note || (isEn ? 'Prediction recorded.' : 'پیش‌بینی شما ثبت شد.');
    }
    toggleBtn.textContent = getToggleLabel(box.classList.contains('is-expanded'));
    if (emitUnlock) opts.onUnlock?.();
  };

  const form = document.createElement('form');
  form.className = 'geogebra-poe-form';

  let selectedChoice = '';
  let numInput: HTMLInputElement | null = null;

  const clearHint = () => {
    if (feedbackEl.classList.contains('is-hint')) {
      feedbackEl.hidden = true;
      feedbackEl.classList.remove('is-hint');
    }
  };

  if (poe.type === 'choice' && Array.isArray(poe.options) && poe.options.length > 0) {
    const choiceWrap = document.createElement('div');
    choiceWrap.className = 'geogebra-poe-choices';
    for (const opt of poe.options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'geogebra-poe-choice-btn';
      if (opt.labelHtml) btn.innerHTML = opt.labelHtml;
      else btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        selectedChoice = opt.value;
        clearHint();
        for (const el of choiceWrap.querySelectorAll('.geogebra-poe-choice-btn')) {
          el.classList.toggle('is-selected', el === btn);
        }
      });
      choiceWrap.append(btn);
    }
    form.append(choiceWrap);
  } else {
    numInput = document.createElement('input');
    numInput.type = 'text';
    numInput.inputMode = 'decimal';
    numInput.dir = 'ltr';
    numInput.className = 'geogebra-poe-input';
    numInput.placeholder = isEn ? 'Your prediction (number)...' : 'عدد پیش‌بینی شما…';
    numInput.setAttribute('aria-label', poe.prompt);
    numInput.addEventListener('input', clearHint);
    form.append(numInput);
  }

  const actions = document.createElement('div');
  actions.className = 'geogebra-poe-actions';

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'geogebra-poe-submit';
  submitBtn.textContent = isEn ? 'Check prediction' : 'بررسی پیش‌بینی';

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'geogebra-tool-btn';
  skipBtn.textContent = isEn ? 'Dismiss' : 'بستن';
  skipBtn.addEventListener('click', () => {
    updateLabState(opts.labId, {
      poe: { answer: '', skipped: true, answeredAt: Date.now() },
    });
    showReveal(undefined, true);
  });

  actions.append(submitBtn, skipBtn);
  form.append(actions);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const rawAns = numInput ? numInput.value.trim() : selectedChoice.trim();
    if (!rawAns) {
      feedbackEl.hidden = false;
      feedbackEl.classList.remove('is-correct', 'is-retry');
      feedbackEl.classList.add('is-hint');
      feedbackEl.textContent = numInput
        ? isEn
          ? 'Enter a number first, or dismiss.'
          : 'ابتدا عددی وارد کنید یا پرسش را ببندید.'
        : isEn
          ? 'Select an option first, or dismiss.'
          : 'ابتدا یکی از گزینه‌ها را انتخاب کنید یا پرسش را ببندید.';
      numInput?.focus();
      return;
    }
    let isCorrect: boolean | undefined;
    if (poe.expected !== undefined) {
      if (typeof poe.expected === 'number') {
        const numAns = Number(rawAns);
        const tol = poe.tolerance ?? 1e-6;
        isCorrect = Number.isFinite(numAns) && Math.abs(numAns - poe.expected) <= tol;
      } else {
        isCorrect = rawAns === String(poe.expected);
      }
    }
    updateLabState(opts.labId, {
      poe: { answer: rawAns, isCorrect, answeredAt: Date.now() },
    });
    if (typeof isCorrect === 'boolean') {
      opts.onTelemetry?.('poe_answer', isCorrect);
    }
    showReveal(isCorrect, false);
  });

  box.append(badge, promptEl, form, feedbackEl, toggleBtn);
  if (existing && (existing.answeredAt > 0)) {
    showReveal(existing.isCorrect, existing.skipped);
  }

  return {
    element: box,
    dismissAsReview: () => {
      if (!box.classList.contains('is-unlocked')) {
        showReveal(undefined, true, false);
      }
    },
    dispose: () => {},
  };
}

export interface MissionsController {
  element: HTMLElement | null;
  evaluateState: (vars: Record<string, number>) => void;
  dispose: () => void;
}

export function createMissionsPanel(opts: {
  labId: string;
  lang: 'fa' | 'en';
  missions?: LabMissionSpec[];
  onMissionComplete?: (missionId: string) => void;
}): MissionsController {
  const list = opts.missions ?? [];
  if (list.length === 0) return { element: null, evaluateState: () => {}, dispose: () => {} };

  const isEn = opts.lang === 'en';
  const savedCompleted = new Set(getLabState(opts.labId)?.completedMissions ?? []);

  const panel = document.createElement('div');
  panel.className = 'geogebra-missions';
  panel.dir = isEn ? 'ltr' : 'rtl';
  panel.dataset.geogebraMissions = opts.labId;

  const heading = document.createElement('div');
  heading.className = 'geogebra-missions-head';
  const countSpan = document.createElement('span');
  const titleSpan = document.createElement('strong');
  titleSpan.textContent = isEn ? 'Discovery Missions' : 'مأموریت‌های اکتشافی';
  heading.append(titleSpan, countSpan);

  const cards = new Map<string, { card: HTMLElement; statusEl: HTMLElement; successEl: HTMLElement; spec: LabMissionSpec }>();
  const ul = document.createElement('div');
  ul.className = 'geogebra-missions-list';

  for (const spec of list) {
    const card = document.createElement('div');
    card.className = 'geogebra-mission-card';
    card.dataset.missionId = spec.id;

    const top = document.createElement('div');
    top.className = 'geogebra-mission-top';
    const titleEl = document.createElement('span');
    titleEl.className = 'geogebra-mission-title';
    if (spec.titleHtml) titleEl.innerHTML = spec.titleHtml;
    else titleEl.textContent = spec.title;

    const statusEl = document.createElement('span');
    statusEl.className = 'geogebra-mission-badge';
    top.append(titleEl, statusEl);

    const promptEl = document.createElement('div');
    promptEl.className = 'geogebra-mission-prompt';
    if (spec.promptHtml) promptEl.innerHTML = spec.promptHtml;
    else promptEl.textContent = spec.prompt;

    const successEl = document.createElement('div');
    successEl.className = 'geogebra-mission-success';
    if (spec.successHtml) successEl.innerHTML = spec.successHtml;
    else successEl.textContent = spec.success || (isEn ? 'Mission completed!' : 'مأموریت با موفقیت انجام شد ✓');

    card.append(top, promptEl, successEl);
    ul.append(card);
    cards.set(spec.id, { card, statusEl, successEl, spec });
  }

  const syncBadges = () => {
    countSpan.className = 'geogebra-missions-count';
    countSpan.textContent = isEn
      ? `${savedCompleted.size} / ${list.length} completed`
      : `${savedCompleted.size} از ${list.length} تکمیل‌شده`;
    for (const [id, entry] of cards) {
      const done = savedCompleted.has(id);
      entry.card.classList.toggle('is-completed', done);
      entry.statusEl.textContent = done
        ? isEn
          ? 'Completed ✓'
          : 'تکمیل شد ✓'
        : isEn
          ? 'In progress'
          : 'در حال انجام';
      entry.successEl.hidden = !done;
    }
  };

  syncBadges();
  panel.append(heading, ul);

  return {
    element: panel,
    evaluateState: (vars) => {
      let newlyCompleted = false;
      for (const spec of list) {
        if (savedCompleted.has(spec.id)) continue;
        try {
          const passed = Boolean(evaluateExpression(spec.check, vars));
          if (passed) {
            savedCompleted.add(spec.id);
            newlyCompleted = true;
            updateLabState(opts.labId, { completedMissions: [spec.id] });
            bumpLabActivityToday(2);
            opts.onMissionComplete?.(spec.id);
            const plainTitle = formatPlainMathText(spec.title);
            showToast(
              isEn
                ? `Mission completed: ${plainTitle}`
                : `مأموریت کامل شد: ${plainTitle}`,
              { variant: 'success', durationMs: 2800 },
            );
          }
        } catch {}
      }
      if (newlyCompleted) syncBadges();
    },
    dispose: () => {},
  };
}

export interface SnapshotController {
  element: HTMLElement;
  setSnapshot: (pngDataUrl: string, captionText?: string) => void;
  clear: () => void;
}

export function createSnapshotCompareLayer(lang: 'fa' | 'en'): SnapshotController {
  const isEn = lang === 'en';
  const wrap = document.createElement('div');
  wrap.className = 'geogebra-snapshot-layer';
  wrap.hidden = true;
  wrap.dir = isEn ? 'ltr' : 'rtl';

  const bar = document.createElement('div');
  bar.className = 'geogebra-snapshot-bar';

  const label = document.createElement('span');
  label.className = 'geogebra-snapshot-label';
  label.textContent = isEn ? 'Ghost snapshot comparison' : 'مقایسه با عکس لحظه‌ای (Ghost)';

  const opacityInput = document.createElement('input');
  opacityInput.type = 'range';
  opacityInput.min = '10';
  opacityInput.max = '90';
  opacityInput.value = '42';
  opacityInput.className = 'geogebra-snapshot-opacity';
  opacityInput.setAttribute('aria-label', isEn ? 'Snapshot opacity' : 'شفافیت عکس مقایسه');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'geogebra-tool-btn';
  closeBtn.textContent = isEn ? 'Clear' : 'بستن مقایسه';

  const img = document.createElement('img');
  img.className = 'geogebra-snapshot-img';
  img.alt = isEn ? 'Saved lab snapshot' : 'تصویر مقایسه‌شدهٔ آزمایشگاه';
  img.style.opacity = '0.42';

  opacityInput.addEventListener('input', () => {
    img.style.opacity = String(Number(opacityInput.value) / 100);
  });

  closeBtn.addEventListener('click', () => {
    wrap.hidden = true;
    img.removeAttribute('src');
  });

  bar.append(label, opacityInput, closeBtn);
  wrap.append(bar, img);

  return {
    element: wrap,
    setSnapshot: (dataUrl, captionText) => {
      img.src = dataUrl.startsWith('data:') ? dataUrl : `data:image/png;base64,${dataUrl}`;
      if (captionText) label.textContent = captionText;
      wrap.hidden = false;
    },
    clear: () => {
      wrap.hidden = true;
      img.removeAttribute('src');
    },
  };
}

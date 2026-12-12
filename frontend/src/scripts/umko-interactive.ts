import { enhanceProofLabs } from './proof-labs';

/**
 * UMKO v2.0 Interactive Controller (event delegation on `document`, zero React hydration):
 *  - `.umko-cloze`: click to reveal/hide blurred active-recall cloze spans.
 *  - `.umko-quick-check` / `.umko-qc-btn`: evaluate True/False choice & reveal explanation body.
 *  - `.umko-sidenote-toggle`: toggle inline/margin sidenote visibility.
 *  - `.umko-hyp` / `.umko-goal` / `.umko-step[data-uses|data-proves]`: bidirectional highlight on hover/click.
 *  - `.umko-param-btn`: apply parameter presets to `window.__gardenGgbApplets` & emit `garden:geogebra-param`.
 */

interface GeoGebraAppletLike {
  setValue?: (name: string, value: number) => void;
  evalCommand?: (cmd: string) => void;
}

declare global {
  interface Window {
    __umkoInteractiveBound?: boolean;
    __gardenGgbApplets?: Record<string, GeoGebraAppletLike>;
  }
}

function parseRefList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function clearHighlights(): void {
  for (const el of document.querySelectorAll('.umko-is-highlighted')) {
    el.classList.remove('umko-is-highlighted');
  }
}

function highlightByRefs(refs: string[], sourceEl?: HTMLElement | null): void {
  clearHighlights();
  if (!refs.length) return;
  if (sourceEl) sourceEl.classList.add('umko-is-highlighted');

  for (const ref of refs) {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(ref) : ref.replace(/["\\]/g, '');
    const targets = document.querySelectorAll<HTMLElement>(
      `[data-hyp-id="${escaped}"], [data-goal-id="${escaped}"], #${escaped}`
    );
    for (const target of targets) {
      target.classList.add('umko-is-highlighted');
    }
  }
}

function highlightStepsForAnchor(anchorId: string, sourceEl?: HTMLElement | null): void {
  clearHighlights();
  if (!anchorId) return;
  if (sourceEl) sourceEl.classList.add('umko-is-highlighted');

  const steps = document.querySelectorAll<HTMLElement>('.umko-step[data-uses], .umko-step[data-proves]');
  for (const step of steps) {
    const uses = parseRefList(step.getAttribute('data-uses'));
    const proves = parseRefList(step.getAttribute('data-proves'));
    if (uses.includes(anchorId) || proves.includes(anchorId)) {
      step.classList.add('umko-is-highlighted');
    }
  }
}

function parseParamAssignments(rawSet: string): Array<{ key: string; value: string }> {
  return rawSet
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) return null;
      return {
        key: pair.slice(0, eqIdx).trim(),
        value: pair.slice(eqIdx + 1).trim(),
      };
    })
    .filter((entry): entry is { key: string; value: string } => entry !== null && entry.key.length > 0);
}

function handleQuickCheckClick(btn: HTMLButtonElement): void {
  const card = btn.closest<HTMLElement>('.umko-quick-check');
  if (!card) return;

  const expected = (card.getAttribute('data-answer') || 'true').trim().toLowerCase();
  const choice = (btn.getAttribute('data-qc-choice') || '').trim().toLowerCase();
  const isCorrect = choice === expected;
  const isEnglish = Boolean(card.closest('[lang="en"]'));

  const buttons = card.querySelectorAll<HTMLButtonElement>('.umko-qc-btn');
  for (const b of buttons) {
    const selected = b === btn;
    b.setAttribute('aria-pressed', selected ? 'true' : 'false');
    b.classList.remove('is-correct', 'is-wrong');
    if (selected) {
      b.classList.add(isCorrect ? 'is-correct' : 'is-wrong');
    }
  }

  card.classList.remove('is-correct', 'is-wrong');
  card.classList.add(isCorrect ? 'is-correct' : 'is-wrong');

  const feedback = card.querySelector<HTMLElement>('.umko-qc-feedback');
  if (feedback) {
    feedback.hidden = false;
    feedback.textContent = isCorrect
      ? isEnglish
        ? 'Correct!'
        : 'پاسخ درست است!'
      : isEnglish
        ? 'Not quite — see the explanation below.'
        : 'پاسخ نادرست است — توضیح زیر را ببینید.';
  }

  const body = card.querySelector<HTMLElement>('.umko-qc-body');
  if (body) {
    body.hidden = false;
  }
}

function handleParamButtonClick(btn: HTMLButtonElement): void {
  const lab = (btn.getAttribute('data-lab') || '').trim();
  const rawSet = (btn.getAttribute('data-set') || '').trim();
  if (!rawSet) return;

  const params = parseParamAssignments(rawSet);

  // Highlight active preset among sibling buttons targeting the same lab
  if (lab) {
    const escapedLab = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(lab) : lab.replace(/["\\]/g, '');
    for (const sibling of document.querySelectorAll<HTMLButtonElement>(`.umko-param-btn[data-lab="${escapedLab}"]`)) {
      sibling.classList.toggle('is-active', sibling === btn);
    }
  }

  // Apply directly to registered GeoGebra applet instance if available
  const applet = lab ? window.__gardenGgbApplets?.[lab] : undefined;
  if (applet) {
    for (const { key, value } of params) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && typeof applet.setValue === 'function') {
        applet.setValue(key, numeric);
      } else if (typeof applet.evalCommand === 'function') {
        applet.evalCommand(`${key} = ${value}`);
      }
    }
  }

  // Always notify listeners (including lazy-mounted GeoGebra components)
  window.dispatchEvent(
    new CustomEvent('garden:geogebra-param', {
      bubbles: true,
      detail: { lab, set: rawSet, params, button: btn },
    })
  );
}

function isClozeRevealed(btn: Element): boolean {
  return btn.getAttribute('aria-pressed') === 'true' || btn.classList.contains('is-revealed');
}

function isEnglishContext(el: Element): boolean {
  const lang = (
    el.closest('[lang]')?.getAttribute('lang') ||
    document.documentElement.lang ||
    ''
  ).toLowerCase();
  return lang.startsWith('en');
}

const CLOZE_CONTAINER_SELECTOR =
  'section.umko-box, details.umko-box > .umko-box-body, .umko-proof, [role="tabpanel"]';

export function syncClozeBars(root: ParentNode = document): void {
  for (const bar of root.querySelectorAll<HTMLElement>('[data-cloze-bar]')) {
    const container = bar.parentElement;
    if (!container) continue;
    const clozes = Array.from(container.querySelectorAll<HTMLButtonElement>('.umko-cloze'));
    const total = clozes.length;
    const revealed = clozes.filter(isClozeRevealed).length;
    const allRevealed = total > 0 && revealed === total;
    const isEn = isEnglishContext(bar);

    bar.classList.toggle('is-complete', allRevealed);

    const progress = bar.querySelector<HTMLElement>('[data-cloze-progress]');
    if (progress) {
      progress.textContent = isEn
        ? `${revealed} / ${total} revealed`
        : `${revealed.toLocaleString('fa-IR')} / ${total.toLocaleString('fa-IR')} تکمیل‌شده`;
    }

    const bulk = bar.querySelector<HTMLButtonElement>('[data-cloze-bulk]');
    if (bulk) {
      bulk.textContent = isEn
        ? allRevealed
          ? 'Hide all'
          : 'Reveal all'
        : allRevealed
          ? 'مخفی‌سازی همه'
          : 'نمایش همه';
      bulk.setAttribute('aria-pressed', allRevealed ? 'true' : 'false');
    }
  }
}

export function enhanceClozeContainers(root: ParentNode = document): void {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(CLOZE_CONTAINER_SELECTOR));
  for (const container of candidates) {
    if (container.querySelector(':scope > [data-cloze-bar]')) continue;
    const clozes = container.querySelectorAll('.umko-cloze');
    if (clozes.length < 2) continue;

    // Skip outer wrappers when an inner nested container holds its own >=2 cloze group
    const hasInnerClozeContainer = Array.from(
      container.querySelectorAll<HTMLElement>(CLOZE_CONTAINER_SELECTOR),
    ).some((nested) => nested !== container && nested.querySelectorAll('.umko-cloze').length >= 2);
    if (hasInnerClozeContainer) continue;

    const bar = document.createElement('div');
    bar.className = 'umko-cloze-bar';
    bar.setAttribute('data-cloze-bar', '');

    const progress = document.createElement('span');
    progress.className = 'umko-cloze-progress';
    progress.setAttribute('data-cloze-progress', '');

    const bulkBtn = document.createElement('button');
    bulkBtn.type = 'button';
    bulkBtn.className = 'umko-cloze-bulk-btn';
    bulkBtn.setAttribute('data-cloze-bulk', '');
    bulkBtn.setAttribute('aria-pressed', 'false');

    bar.append(progress, bulkBtn);
    container.prepend(bar);
  }
  syncClozeBars(root);
}

export function initUmkoInteractive(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  enhanceClozeContainers(document);
  enhanceProofLabs(document, highlightByRefs, clearHighlights);
  if (window.__umkoInteractiveBound) return;
  window.__umkoInteractiveBound = true;

  let pinnedHighlight = false;

  document.addEventListener('garden:cloze-sync', () => {
    syncClozeBars(document);
  });

  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    // 0. Bulk Cloze toggle inside a Cloze Proof bar
    const bulkBtn = target.closest<HTMLButtonElement>('[data-cloze-bulk]');
    if (bulkBtn) {
      const container = bulkBtn.closest(CLOZE_CONTAINER_SELECTOR) ?? bulkBtn.parentElement?.parentElement;
      if (container) {
        const clozes = Array.from(container.querySelectorAll<HTMLButtonElement>('.umko-cloze'));
        const shouldReveal = !clozes.every(isClozeRevealed);
        for (const c of clozes) {
          c.setAttribute('aria-pressed', shouldReveal ? 'true' : 'false');
          c.classList.toggle('is-revealed', shouldReveal);
          c.dataset.revealed = shouldReveal ? 'true' : 'false';
        }
        syncClozeBars(container);
      }
      return;
    }

    // 1. Cloze toggle
    const clozeBtn = target.closest<HTMLButtonElement>('.umko-cloze');
    if (clozeBtn) {
      const next = clozeBtn.getAttribute('aria-pressed') !== 'true';
      clozeBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
      clozeBtn.classList.toggle('is-revealed', next);
      clozeBtn.dataset.revealed = next ? 'true' : 'false';
      syncClozeBars(clozeBtn.closest(CLOZE_CONTAINER_SELECTOR) ?? document);
      return;
    }

    // 2. Quick-check buttons
    const qcBtn = target.closest<HTMLButtonElement>('.umko-qc-btn');
    if (qcBtn) {
      handleQuickCheckClick(qcBtn);
      return;
    }

    // 3. Sidenote toggle
    const sidenoteToggle = target.closest<HTMLButtonElement>('.umko-sidenote-toggle');
    if (sidenoteToggle) {
      const wrap = sidenoteToggle.closest<HTMLElement>('.umko-sidenote-wrap');
      const next = sidenoteToggle.getAttribute('aria-expanded') !== 'true';
      sidenoteToggle.setAttribute('aria-expanded', next ? 'true' : 'false');
      if (wrap) wrap.classList.toggle('is-open', next);
      return;
    }

    // 4. GeoGebra parameter preset button
    const paramBtn = target.closest<HTMLButtonElement>('.umko-param-btn');
    if (paramBtn) {
      handleParamButtonClick(paramBtn);
      return;
    }

    // 5. Proof step badge jump & highlight
    const badge = target.closest<HTMLElement>('.umko-step-badge[data-umko-ref]');
    if (badge) {
      const ref = badge.getAttribute('data-umko-ref') || '';
      if (ref) {
        pinnedHighlight = true;
        highlightByRefs([ref], badge.closest<HTMLElement>('.umko-step'));
        const anchor = document.getElementById(ref);
        if (anchor) {
          anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
      return;
    }

    // 6. Click on hypothesis / goal anchor to toggle pinned highlight of dependent steps
    const anchorEl = target.closest<HTMLElement>('.umko-hyp[data-hyp-id], .umko-goal[data-goal-id]');
    if (anchorEl) {
      const anchorId = anchorEl.getAttribute('data-hyp-id') || anchorEl.getAttribute('data-goal-id') || '';
      if (pinnedHighlight && anchorEl.classList.contains('umko-is-highlighted')) {
        pinnedHighlight = false;
        clearHighlights();
      } else {
        pinnedHighlight = true;
        highlightStepsForAnchor(anchorId, anchorEl);
      }
      return;
    }

    // Clicking elsewhere clears pinned highlight
    if (pinnedHighlight) {
      pinnedHighlight = false;
      clearHighlights();
    }
  });

  document.addEventListener('pointerover', (event) => {
    if (pinnedHighlight) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const anchorEl = target.closest<HTMLElement>('.umko-hyp[data-hyp-id], .umko-goal[data-goal-id]');
    if (anchorEl) {
      const anchorId = anchorEl.getAttribute('data-hyp-id') || anchorEl.getAttribute('data-goal-id') || '';
      highlightStepsForAnchor(anchorId, anchorEl);
      return;
    }

    const stepEl = target.closest<HTMLElement>('.umko-step[data-uses], .umko-step[data-proves]');
    if (stepEl) {
      const refs = [
        ...parseRefList(stepEl.getAttribute('data-uses')),
        ...parseRefList(stepEl.getAttribute('data-proves')),
      ];
      highlightByRefs(refs, stepEl);
    }
  });

  document.addEventListener('pointerout', (event) => {
    if (pinnedHighlight) return;
    const target = event.target as HTMLElement | null;
    const related = event.relatedTarget as HTMLElement | null;
    if (!target) return;

    const prevHost = target.closest<HTMLElement>(
      '.umko-hyp[data-hyp-id], .umko-goal[data-goal-id], .umko-step[data-uses], .umko-step[data-proves]'
    );
    if (prevHost && (!related || !prevHost.contains(related))) {
      clearHighlights();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (pinnedHighlight) {
      pinnedHighlight = false;
      clearHighlights();
    }
    for (const openNote of document.querySelectorAll<HTMLElement>('.umko-sidenote-wrap.is-open')) {
      openNote.classList.remove('is-open');
      const toggle = openNote.querySelector<HTMLButtonElement>('.umko-sidenote-toggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    }
  });
}

initUmkoInteractive();

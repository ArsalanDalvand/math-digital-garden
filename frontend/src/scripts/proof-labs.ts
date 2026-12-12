import {
  buildProofGraph,
  computeDropHypothesisImpact,
  createParsonsShuffle,
  type ProofAnchor,
  type ProofStepInput,
  validateParsonsOrder,
} from '../lib/proof-interactive';

const SVG_NS = 'http://www.w3.org/2000/svg';

type ProofMode = 'normal' | 'stepper' | 'scramble' | 'dag';

function parseRefList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function truncateText(text: string, maxLen = 24): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function formatNumber(n: number, isEn: boolean): string {
  return isEn ? String(n) : n.toLocaleString('fa-IR');
}

function collectProofAnchors(
  proofEl: HTMLElement,
  steps: ProofStepInput[],
): { hypotheses: ProofAnchor[]; goals: ProofAnchor[] } {
  const scopeRoot = proofEl.closest('article.note') ?? document;
  const referenced = new Set<string>();
  const provedRefs = new Set<string>();
  for (const s of steps) {
    for (const u of s.uses) referenced.add(u);
    for (const p of s.proves) provedRefs.add(p);
  }

  const hypotheses: ProofAnchor[] = [];
  const hypSeen = new Set<string>();
  for (const el of scopeRoot.querySelectorAll<HTMLElement>('.umko-hyp[data-hyp-id]')) {
    const id = (el.getAttribute('data-hyp-id') || '').trim();
    if (!id || hypSeen.has(id)) continue;
    if (referenced.size > 0 && !referenced.has(id)) continue;
    hypSeen.add(id);
    hypotheses.push({ id, label: truncateText(el.textContent || id, 28) });
  }
  // Fallback if steps reference implicit hypothesis ids without DOM anchors
  for (const ref of referenced) {
    const isProducedByStep = steps.some((s) => !s.distractor && s.proves.includes(ref));
    if (!hypSeen.has(ref) && !isProducedByStep) {
      hypSeen.add(ref);
      hypotheses.push({ id: ref, label: ref });
    }
  }

  const goals: ProofAnchor[] = [];
  const goalSeen = new Set<string>();
  for (const el of scopeRoot.querySelectorAll<HTMLElement>('.umko-goal[data-goal-id]')) {
    const id = (el.getAttribute('data-goal-id') || '').trim();
    if (!id || goalSeen.has(id)) continue;
    if (provedRefs.size > 0 && !provedRefs.has(id)) continue;
    goalSeen.add(id);
    goals.push({ id, label: truncateText(el.textContent || id, 28) });
  }
  for (const gId of provedRefs) {
    const consumedByLaterStep = steps.some((s) => !s.distractor && s.uses.includes(gId));
    if (!goalSeen.has(gId) && !consumedByLaterStep) {
      goalSeen.add(gId);
      goals.push({ id: gId, label: gId });
    }
  }

  return { hypotheses, goals };
}

export function enhanceProofLabs(
  root: ParentNode = document,
  onHighlightRefs?: (refs: string[], sourceEl?: HTMLElement | null) => void,
  onClearHighlights?: () => void,
): void {
  const proofs = Array.from(root.querySelectorAll<HTMLElement>('.umko-proof'));

  proofs.forEach((proofEl, proofIdx) => {
    if (proofEl.dataset.proofEnhanced === 'true') return;
    const stepEls = Array.from(proofEl.querySelectorAll<HTMLElement>('.umko-step'));
    if (stepEls.length < 2) return;

    // Avoid duplicating Proof Lab toolbars when an outer foldable :::proof wraps a nested transcluded :::::proof
    const hasInnerStructuredProof = Array.from(
      proofEl.querySelectorAll<HTMLElement>('.umko-proof'),
    ).some((nested) => nested !== proofEl && nested.querySelectorAll('.umko-step').length >= 2);
    if (hasInnerStructuredProof) return;

    proofEl.dataset.proofEnhanced = 'true';
    const isEn = Boolean(proofEl.closest('[lang="en"]'));

    const stepRecords: ProofStepInput[] = stepEls.map((stepEl, sIdx) => {
      if (!stepEl.id) {
        stepEl.id = `umko-proof-${proofIdx}-step-${sIdx}`;
      }
      const titleText =
        stepEl.querySelector('.umko-step-title')?.textContent?.trim() ||
        (isEn ? `Step ${sIdx + 1}` : `گام ${formatNumber(sIdx + 1, false)}`);
      return {
        id: stepEl.id,
        index: sIdx,
        title: titleText,
        uses: parseRefList(stepEl.getAttribute('data-uses')),
        proves: parseRefList(stepEl.getAttribute('data-proves')),
        cites: parseRefList(stepEl.getAttribute('data-cites')),
        distractor: stepEl.getAttribute('data-distractor') === 'true',
        reason: stepEl.getAttribute('data-reason') || '',
      };
    });

    const stepElById = new Map(stepEls.map((el) => [el.id, el]));
    for (const stepRec of stepRecords) {
      const stepNode = stepElById.get(stepRec.id);
      const header = stepNode?.querySelector<HTMLElement>('.umko-step-header');
      if (header && !header.querySelector('[data-step-comment]')) {
        const cmtBtn = document.createElement('button');
        cmtBtn.type = 'button';
        cmtBtn.className = 'umko-step-comment-btn';
        cmtBtn.dataset.stepComment = stepRec.id;
        cmtBtn.title = isEn ? 'Comment on this proof step' : 'ثبت دیدگاه روی این گام';
        cmtBtn.textContent = isEn ? '💬 Note' : '💬 دیدگاه گام';
        cmtBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const quote = `> [${isEn ? 'Step' : 'گام'}: ${stepRec.title}] (#${stepRec.id})\n\n`;
          const openBtn = document.querySelector<HTMLButtonElement>(
            '[data-library-command="comments"]',
          );
          if (openBtn) {
            openBtn.click();
            setTimeout(() => {
              const area = document.querySelector<HTMLTextAreaElement>(
                '[data-library-body] textarea, textarea[name="content"]',
              );
              if (area && !area.value.trim()) {
                area.value = quote;
                area.focus();
              }
            }, 280);
          }
        });
        header.append(cmtBtn);
      }
    }
    const realStepEls = stepEls.filter((el) => el.getAttribute('data-distractor') !== 'true');

    const bodyHost =
      proofEl.querySelector<HTMLElement>(':scope > .umko-box-body') ?? proofEl;

    const toolbar = document.createElement('div');
    toolbar.className = 'umko-proof-toolbar';
    toolbar.setAttribute('data-proof-toolbar', '');
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', isEn ? 'Interactive proof tools' : 'ابزارهای تعاملی برهان');

    const toolbarTitle = document.createElement('span');
    toolbarTitle.className = 'umko-proof-toolbar-label';
    toolbarTitle.textContent = isEn ? 'Proof Lab:' : 'آزمایشگاه برهان:';
    toolbar.append(toolbarTitle);

    const makeModeBtn = (mode: Exclude<ProofMode, 'normal'>, label: string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'umko-proof-mode-btn';
      btn.dataset.proofMode = mode;
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = label;
      return btn;
    };

    const btnStepper = makeModeBtn('stepper', isEn ? 'Step-by-Step' : 'گام‌به‌گام');
    const btnScramble = makeModeBtn('scramble', isEn ? 'Proof Scramble' : 'چالش مرتب‌سازی');
    const btnDag = makeModeBtn('dag', isEn ? 'Dependency Mini-DAG' : 'مینی‌گراف وابستگی');
    toolbar.append(btnStepper, btnScramble, btnDag);

    // Sub-panels created lazily and reused cleanly
    const stepperBar = document.createElement('div');
    stepperBar.className = 'umko-proof-stepper-bar';
    stepperBar.setAttribute('data-proof-stepper-bar', '');
    stepperBar.hidden = true;

    const scramblePanel = document.createElement('div');
    scramblePanel.className = 'umko-proof-scramble';
    scramblePanel.setAttribute('data-proof-scramble', '');
    scramblePanel.hidden = true;

    const dagPanel = document.createElement('div');
    dagPanel.className = 'umko-proof-dag-panel';
    dagPanel.setAttribute('data-proof-dag-panel', '');
    dagPanel.hidden = true;

    bodyHost.prepend(toolbar, stepperBar, scramblePanel, dagPanel);

    let activeMode: ProofMode = 'normal';
    let stepperIndex = 0;
    let droppedHypId = '';

    const applyStepperView = () => {
      const stepsToWalk = realStepEls.length > 0 ? realStepEls : stepEls;
      for (const el of stepEls) {
        if (realStepEls.length > 0 && el.getAttribute('data-distractor') === 'true') {
          el.classList.add('is-stepper-hidden');
          el.classList.remove('is-stepper-active');
        }
      }

      stepsToWalk.forEach((el, idx) => {
        el.hidden = false;
        el.classList.toggle('is-stepper-hidden', idx > stepperIndex);
        el.classList.toggle('is-stepper-active', idx === stepperIndex);
        if (idx === stepperIndex && el.tagName === 'DETAILS') {
          (el as HTMLDetailsElement).open = true;
        }
      });

      const currentEl = stepsToWalk[stepperIndex];
      if (currentEl) {
        const refs = [
          ...parseRefList(currentEl.getAttribute('data-uses')),
          ...parseRefList(currentEl.getAttribute('data-proves')),
        ];
        if (refs.length && onHighlightRefs) {
          onHighlightRefs(refs, currentEl);
        }
      }

      const prevBtn = stepperBar.querySelector<HTMLButtonElement>('[data-stepper-prev]');
      const nextBtn = stepperBar.querySelector<HTMLButtonElement>('[data-stepper-next]');
      const counter = stepperBar.querySelector<HTMLElement>('[data-stepper-counter]');
      if (prevBtn) prevBtn.disabled = stepperIndex <= 0;
      if (nextBtn) nextBtn.disabled = stepperIndex >= stepsToWalk.length - 1;
      if (counter) {
        counter.textContent = isEn
          ? `Step ${stepperIndex + 1} of ${stepsToWalk.length}`
          : `گام ${formatNumber(stepperIndex + 1, false)} از ${formatNumber(stepsToWalk.length, false)}`;
      }
    };

    const ensureStepperControls = () => {
      if (stepperBar.childElementCount > 0) return;
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'umko-stepper-ctrl-btn';
      prevBtn.dataset.stepperPrev = '';
      prevBtn.textContent = isEn ? 'Previous' : 'گام قبلی';

      const counter = document.createElement('span');
      counter.className = 'umko-stepper-counter';
      counter.dataset.stepperCounter = '';

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'umko-stepper-ctrl-btn';
      nextBtn.dataset.stepperNext = '';
      nextBtn.textContent = isEn ? 'Next (Space)' : 'گام بعدی (Space)';

      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'umko-stepper-ctrl-btn';
      allBtn.dataset.stepperAll = '';
      allBtn.textContent = isEn ? 'Show All' : 'نمایش همه';

      prevBtn.addEventListener('click', () => {
        if (stepperIndex > 0) {
          stepperIndex -= 1;
          applyStepperView();
        }
      });
      nextBtn.addEventListener('click', () => {
        const total = realStepEls.length > 0 ? realStepEls.length : stepEls.length;
        if (stepperIndex < total - 1) {
          stepperIndex += 1;
          applyStepperView();
        }
      });
      allBtn.addEventListener('click', () => {
        const total = realStepEls.length > 0 ? realStepEls.length : stepEls.length;
        stepperIndex = Math.max(0, total - 1);
        applyStepperView();
      });

      stepperBar.append(prevBtn, counter, nextBtn, allBtn);
    };

    const renderScramblePanel = () => {
      scramblePanel.replaceChildren();
      scramblePanel.removeAttribute('data-validation-state');

      const intro = document.createElement('p');
      intro.className = 'umko-scramble-intro';
      intro.textContent = isEn
        ? 'Arrange the proof steps into valid logical order. Mark any mathematically invalid step as a distractor.'
        : 'گام‌های برهان را به ترتیب منطقی درست بچینید و اگر گام گمراه‌کننده‌ای می‌بینید، آن را به‌عنوان «گام انحرافی» کنار بگذارید.';

      const list = document.createElement('ol');
      list.className = 'umko-scramble-list';
      list.setAttribute('data-scramble-list', '');

      const resultBox = document.createElement('p');
      resultBox.className = 'umko-scramble-result';
      resultBox.setAttribute('data-scramble-result', '');
      resultBox.setAttribute('role', 'status');
      resultBox.setAttribute('aria-live', 'polite');

      let deck = createParsonsShuffle(stepRecords).map((s) => ({
        step: s,
        excluded: false,
      }));

      let dragSrcIdx = -1;

      const redrawCards = () => {
        list.replaceChildren();
        deck.forEach((entry, idx) => {
          const card = document.createElement('li');
          card.className = 'umko-scramble-card';
          if (entry.excluded) card.classList.add('is-excluded');
          card.dataset.scrambleCard = '';
          card.dataset.stepId = entry.step.id;
          card.draggable = true;

          const head = document.createElement('div');
          head.className = 'umko-scramble-card-head';

          const titleWrap = document.createElement('div');
          titleWrap.className = 'umko-scramble-card-title';
          const origTitle = stepElById.get(entry.step.id)?.querySelector('.umko-step-title');
          if (origTitle) {
            titleWrap.append(origTitle.cloneNode(true));
          } else {
            titleWrap.textContent = entry.step.title;
          }

          const ctrls = document.createElement('div');
          ctrls.className = 'umko-scramble-card-ctrls';

          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'umko-scramble-icon-btn';
          upBtn.dataset.scrambleUp = '';
          upBtn.disabled = idx === 0;
          upBtn.setAttribute('aria-label', isEn ? 'Move step up' : 'انتقال به بالا');
          upBtn.textContent = '↑';
          upBtn.addEventListener('click', () => {
            if (idx <= 0) return;
            [deck[idx - 1], deck[idx]] = [deck[idx], deck[idx - 1]];
            redrawCards();
          });

          const downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.className = 'umko-scramble-icon-btn';
          downBtn.dataset.scrambleDown = '';
          downBtn.disabled = idx >= deck.length - 1;
          downBtn.setAttribute('aria-label', isEn ? 'Move step down' : 'انتقال به پایین');
          downBtn.textContent = '↓';
          downBtn.addEventListener('click', () => {
            if (idx >= deck.length - 1) return;
            [deck[idx + 1], deck[idx]] = [deck[idx], deck[idx + 1]];
            redrawCards();
          });

          const excludeBtn = document.createElement('button');
          excludeBtn.type = 'button';
          excludeBtn.className = 'umko-scramble-exclude-btn';
          excludeBtn.dataset.scrambleExclude = '';
          excludeBtn.setAttribute('aria-pressed', entry.excluded ? 'true' : 'false');
          excludeBtn.textContent = entry.excluded
            ? isEn
              ? 'Distractor ✓'
              : 'حذف شد ✓'
            : isEn
              ? 'Mark Distractor'
              : 'گام انحرافی';
          excludeBtn.addEventListener('click', () => {
            entry.excluded = !entry.excluded;
            redrawCards();
          });

          ctrls.append(upBtn, downBtn, excludeBtn);
          head.append(titleWrap, ctrls);

          const snippet = document.createElement('p');
          snippet.className = 'umko-scramble-card-snippet';
          const origBodyText =
            stepElById.get(entry.step.id)?.querySelector('.umko-step-body')?.textContent || '';
          snippet.textContent = truncateText(origBodyText, 160);

          card.append(head, snippet);

          card.addEventListener('dragstart', () => {
            dragSrcIdx = idx;
            card.classList.add('is-dragging');
          });
          card.addEventListener('dragend', () => {
            dragSrcIdx = -1;
            card.classList.remove('is-dragging');
          });
          card.addEventListener('dragover', (e) => {
            e.preventDefault();
          });
          card.addEventListener('drop', (e) => {
            e.preventDefault();
            if (dragSrcIdx === -1 || dragSrcIdx === idx) return;
            const [moved] = deck.splice(dragSrcIdx, 1);
            deck.splice(idx, 0, moved);
            dragSrcIdx = -1;
            redrawCards();
          });

          list.append(card);
        });
      };

      const footer = document.createElement('div');
      footer.className = 'umko-scramble-footer';

      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = 'umko-scramble-primary-btn';
      checkBtn.dataset.scrambleCheck = '';
      checkBtn.textContent = isEn ? 'Check Order' : 'بررسی ترتیب';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'umko-stepper-ctrl-btn';
      resetBtn.dataset.scrambleReset = '';
      resetBtn.textContent = isEn ? 'Reshuffle' : 'به‌هم‌ریختن دوباره';

      checkBtn.addEventListener('click', () => {
        const res = validateParsonsOrder(
          deck.map((d) => ({ id: d.step.id, excluded: d.excluded })),
          stepRecords,
        );
        scramblePanel.dataset.validationState = res.valid ? 'valid' : 'invalid';

        const cards = list.querySelectorAll<HTMLElement>('[data-scramble-card]');
        cards.forEach((cardEl) => {
          const sid = cardEl.dataset.stepId || '';
          cardEl.classList.remove(
            'is-valid',
            'is-misplaced',
            'is-unexcluded-distractor',
            'is-wrongly-excluded',
          );
          if (res.misplacedIds.includes(sid)) {
            cardEl.classList.add('is-misplaced');
          } else if (res.unexcludedDistractors.some((d) => d.id === sid)) {
            cardEl.classList.add('is-unexcluded-distractor');
          } else if (res.wronglyExcluded.includes(sid)) {
            cardEl.classList.add('is-wrongly-excluded');
          } else if (res.valid) {
            cardEl.classList.add('is-valid');
          }
        });

        if (res.valid) {
          resultBox.textContent = isEn
            ? `Exact logical order! (${res.score}/${res.total})`
            : `چیدمان و تشخیص گام‌های انحرافی کاملاً درست است! (${formatNumber(res.score, false)} از ${formatNumber(res.total, false)})`;
        } else {
          const hints: string[] = [];
          if (res.misplacedIds.length > 0) {
            hints.push(
              isEn
                ? `${res.misplacedIds.length} step(s) out of logical order.`
                : `${formatNumber(res.misplacedIds.length, false)} گام در ترتیب منطقی نادرست قرار دارند.`,
            );
          }
          if (res.unexcludedDistractors.length > 0) {
            const reason = res.unexcludedDistractors.find((d) => d.reason)?.reason;
            hints.push(
              isEn
                ? `${res.unexcludedDistractors.length} invalid distractor step(s) still included.${reason ? ` Hint: ${reason}` : ''}`
                : `${formatNumber(res.unexcludedDistractors.length, false)} گام انحرافی هنوز حذف نشده است.${reason ? ` نکته: ${reason}` : ''}`,
            );
          }
          if (res.wronglyExcluded.length > 0) {
            hints.push(
              isEn
                ? `${res.wronglyExcluded.length} essential step(s) were wrongly excluded.`
                : `${formatNumber(res.wronglyExcluded.length, false)} گام ضروری به‌اشتباه حذف شده است.`,
            );
          }
          resultBox.textContent = hints.join(' ');
        }
      });

      resetBtn.addEventListener('click', () => {
        deck = createParsonsShuffle(stepRecords).map((s) => ({
          step: s,
          excluded: false,
        }));
        scramblePanel.removeAttribute('data-validation-state');
        resultBox.textContent = '';
        redrawCards();
      });

      footer.append(checkBtn, resetBtn);
      redrawCards();
      scramblePanel.append(intro, list, footer, resultBox);
    };

    const renderDagPanel = () => {
      dagPanel.replaceChildren();
      droppedHypId = '';
      const { hypotheses, goals } = collectProofAnchors(proofEl, stepRecords);
      const graph = buildProofGraph({ hypotheses, steps: stepRecords, goals });

      const header = document.createElement('div');
      header.className = 'umko-dag-header';
      header.textContent = isEn
        ? 'Click any blue hypothesis node to stress-test what breaks without it:'
        : 'روی هر فرض آبی‌رنگ کلیک کنید تا ببینید با حذف آن کدام گام‌ها و هدف‌های برهان از کار می‌افتند:';

      const status = document.createElement('p');
      status.className = 'umko-dag-status';
      status.setAttribute('data-proof-dag-status', '');
      status.setAttribute('role', 'status');
      status.textContent = isEn
        ? 'All hypotheses active.'
        : 'همهٔ فرض‌ها فعال هستند.';

      const svgWrap = document.createElement('div');
      svgWrap.className = 'umko-dag-svg-wrap';
      svgWrap.dir = 'ltr';

      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('data-proof-dag-svg', '');
      svg.setAttribute('class', 'umko-proof-dag-svg');
      svg.setAttribute('viewBox', `0 0 ${graph.width} ${graph.height}`);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', isEn ? 'Proof dependency DAG' : 'گراف وابستگی برهان');

      const defs = document.createElementNS(SVG_NS, 'defs');
      const marker = document.createElementNS(SVG_NS, 'marker');
      marker.setAttribute('id', `umko-dag-arrow-${proofIdx}`);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '9');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '6');
      marker.setAttribute('markerHeight', '6');
      marker.setAttribute('orient', 'auto-start-reverse');
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z');
      path.setAttribute('fill', 'currentColor');
      marker.append(path);
      defs.append(marker);
      svg.append(defs);

      const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
      const edgeEls: Array<{ key: string; el: SVGLineElement }> = [];
      const nodeEls: Array<{ id: string; el: SVGGElement }> = [];

      for (const edge of graph.edges) {
        const src = nodeById.get(edge.from);
        const dst = nodeById.get(edge.to);
        if (!src || !dst) continue;
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('class', 'umko-dag-edge');
        line.setAttribute('data-edge-key', edge.key);
        line.setAttribute('x1', String(src.x + 68));
        line.setAttribute('y1', String(src.y));
        line.setAttribute('x2', String(dst.x - 68));
        line.setAttribute('y2', String(dst.y));
        line.setAttribute('marker-end', `url(#umko-dag-arrow-${proofIdx})`);
        svg.append(line);
        edgeEls.push({ key: edge.key, el: line });
      }

      const updateImpactHighlight = () => {
        const impact = computeDropHypothesisImpact(graph, droppedHypId);
        for (const { key, el } of edgeEls) {
          el.classList.toggle('is-broken', impact.affectedEdgeKeys.has(key));
        }
        for (const { id, el } of nodeEls) {
          el.classList.toggle('is-dropped', id === droppedHypId);
          el.classList.toggle(
            'is-broken',
            impact.affectedStepIds.has(id) || impact.affectedGoalIds.has(id),
          );
        }
        if (!droppedHypId) {
          status.textContent = isEn ? 'All hypotheses active.' : 'همهٔ فرض‌ها فعال هستند.';
        } else {
          status.textContent = isEn
            ? `Without ${droppedHypId}: ${impact.affectedStepIds.size} step(s) and ${impact.affectedGoalIds.size} goal(s) break.`
            : `با حذف فرض ${droppedHypId}: ${formatNumber(impact.affectedStepIds.size, false)} گام و ${formatNumber(impact.affectedGoalIds.size, false)} هدف برهان دچار شکست می‌شوند.`;
        }
      };

      for (const node of graph.nodes) {
        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', `umko-dag-node umko-dag-${node.kind}`);
        g.setAttribute('data-node-id', node.id);
        g.setAttribute('data-node-kind', node.kind);
        if (node.kind === 'hyp') {
          g.setAttribute('role', 'button');
          g.setAttribute('tabindex', '0');
          g.setAttribute(
            'aria-label',
            isEn ? `Toggle hypothesis ${node.id}` : `بررسی اثر حذف فرض ${node.id}`,
          );
          const toggleDrop = () => {
            droppedHypId = droppedHypId === node.id ? '' : node.id;
            updateImpactHighlight();
          };
          g.addEventListener('click', toggleDrop);
          g.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleDrop();
            }
          });
        }

        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(node.x - 66));
        rect.setAttribute('y', String(node.y - 20));
        rect.setAttribute('width', '132');
        rect.setAttribute('height', '40');
        rect.setAttribute('rx', '8');

        const label = document.createElementNS(SVG_NS, 'text');
        label.setAttribute('x', String(node.x));
        label.setAttribute('y', String(node.y + 4));
        label.setAttribute('text-anchor', 'middle');
        label.textContent =
          node.kind === 'hyp' || node.kind === 'goal'
            ? node.id
            : truncateText(node.label, 18);

        const titleTip = document.createElementNS(SVG_NS, 'title');
        titleTip.textContent = `${node.id}: ${node.label}`;

        g.append(rect, label, titleTip);
        svg.append(g);
        nodeEls.push({ id: node.id, el: g });
      }

      svgWrap.append(svg);
      dagPanel.append(header, svgWrap, status);
    };

    const setMode = (nextMode: ProofMode) => {
      activeMode = activeMode === nextMode ? 'normal' : nextMode;
      if (activeMode !== 'normal') {
        let ancestor: HTMLElement | null = proofEl;
        while (ancestor) {
          if (ancestor.tagName === 'DETAILS') {
            (ancestor as HTMLDetailsElement).open = true;
          }
          ancestor = ancestor.parentElement;
        }
      }

      btnStepper.setAttribute('aria-pressed', String(activeMode === 'stepper'));
      btnScramble.setAttribute('aria-pressed', String(activeMode === 'scramble'));
      btnDag.setAttribute('aria-pressed', String(activeMode === 'dag'));

      // Reset shared visibility before activating chosen mode
      stepperBar.hidden = activeMode !== 'stepper';
      scramblePanel.hidden = activeMode !== 'scramble';
      dagPanel.hidden = activeMode !== 'dag';
      for (const el of stepEls) {
        el.hidden = activeMode === 'scramble';
        el.classList.remove('is-stepper-hidden', 'is-stepper-active');
      }
      if (onClearHighlights) onClearHighlights();

      if (activeMode === 'stepper') {
        stepperIndex = 0;
        ensureStepperControls();
        applyStepperView();
      } else if (activeMode === 'scramble') {
        renderScramblePanel();
      } else if (activeMode === 'dag') {
        renderDagPanel();
      }
    };

    btnStepper.addEventListener('click', () => setMode('stepper'));
    btnScramble.addEventListener('click', () => setMode('scramble'));
    btnDag.addEventListener('click', () => setMode('dag'));

    proofEl.addEventListener('keydown', (event) => {
      if (activeMode !== 'stepper') return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select, [contenteditable]')) return;

      const total = realStepEls.length > 0 ? realStepEls.length : stepEls.length;
      if (event.key === ' ' && !target?.closest('button, a, summary')) {
        event.preventDefault();
        if (stepperIndex < total - 1) {
          stepperIndex += 1;
          applyStepperView();
        }
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (stepperIndex < total - 1) {
          stepperIndex += 1;
          applyStepperView();
        }
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (stepperIndex > 0) {
          stepperIndex -= 1;
          applyStepperView();
        }
      } else if (event.key === 'Escape') {
        setMode('normal');
      }
    });
  });
}

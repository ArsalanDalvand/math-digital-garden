/**
 * Pure theme-aware bilingual SVG renderers for the 4 Microlab interactive widgets:
 *   - `venn`          (2-set Venn operations + interactive 4-region membership probe)
 *   - `cantor`        (Cantor ternary set stages E_0..E_5 + ternary tooltip + measure bar)
 *   - `tromino`       (Recursive 2^n x 2^n L-tromino tiling around ANY clickable hole)
 *   - `cantor-zigzag` (Cantor diagonal Q+ bijection + duplicate rays + Hilbert's Hotel mode)
 *   - `compactness`   (Open cover staircase + auto-zoom near 0 + dynamic bisection proof on [0, 1])
 *
 * Zero DOM dependencies — called identically by live browser registry & headless Chromium poster generator.
 */

import {
  buildCantorStages,
  buildCantorZigzag,
  cantorStageStats,
  computeBisectionProof,
  computeOpenCoverState,
  defaultTrominoHole,
  evalVennMembership,
  solveTromino,
} from './math-core.mjs';

/** @param {string} raw */
function esc(raw) {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** @param {'light'|'dark'|'sepia'} theme */
function getPalette(theme) {
  if (theme === 'dark') {
    return {
      bg: '#0f172a',
      panel: '#1e293b',
      border: '#334155',
      fg: '#e2e8f0',
      muted: '#94a3b8',
      grid: '#1e293b',
      gridStrong: '#475569',
      chipBg: '#0b1220',
      holeBg: '#020617',
    };
  }
  if (theme === 'sepia') {
    return {
      bg: '#f8f2e4',
      panel: '#efe5cf',
      border: '#c7b899',
      fg: '#292524',
      muted: '#57534e',
      grid: '#e5d9bf',
      gridStrong: '#a89878',
      chipBg: '#f3ebd8',
      holeBg: '#1c1917',
    };
  }
  return {
    bg: '#ffffff',
    panel: '#f8fafc',
    border: '#cbd5e1',
    fg: '#0f172a',
    muted: '#64748b',
    grid: '#e2e8f0',
    gridStrong: '#94a3b8',
    chipBg: '#f1f5f9',
    holeBg: '#0f172a',
  };
}

/**
 * 1. Interactive 2-Set Venn Diagram (`venn`)
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en', probeRegion?: string }} [opts]
 */
export function renderVennSvg(vars, opts = {}) {
  const W = opts.width || 800;
  const H = opts.height || 480;
  const theme = opts.theme || 'light';
  const isEn = opts.lang === 'en';
  const p = getPalette(theme);
  const mode = Math.max(1, Math.min(4, Math.round(vars.mode ?? 1)));

  const colorMap = {
    1: { fill: '#2563eb', text: theme === 'dark' ? '#93c5fd' : '#1d4ed8', label: 'A ∩ B', descEn: 'Both A and B (AND)', descFa: 'هم در A و هم در B (و منطقی)' },
    2: { fill: '#0d9488', text: theme === 'dark' ? '#5eead4' : '#0f766e', label: 'A ∪ B', descEn: 'In A or B or both (OR)', descFa: 'در A یا B یا هر دو (یای شمولی)' },
    3: { fill: '#d97706', text: theme === 'dark' ? '#fcd34d' : '#b45309', label: 'A \\ B', descEn: 'In A but NOT in B', descFa: 'در A و نه در B (تفاضل)' },
    4: { fill: '#7c3aed', text: theme === 'dark' ? '#c4b5fd' : '#6d28d9', label: 'A △ B', descEn: 'In exactly one of A, B (XOR)', descFa: 'دقیقاً در یکی از A یا B (یای انحصاری)' },
  };
  const activeMeta = colorMap[/** @type {1|2|3|4} */ (mode)];
  const opFill = activeMeta.fill;
  const opOpacity = theme === 'dark' ? '0.46' : '0.32';

  const rx = 58;
  const ry = 32;
  const rw = W - 116;
  const rh = H - 78;
  const cy = ry + rh / 2 + 8;
  const cxA = W / 2 - 92;
  const cxB = W / 2 + 92;
  const R = 136;

  const probe = opts.probeRegion || 'both';
  const probeCoords = {
    onlyA: { x: cxA - 72, y: cy + 8, inA: true, inB: false, txt: 'x ∈ A \\ B' },
    both: { x: W / 2, y: cy + 8, inA: true, inB: true, txt: 'x ∈ A ∩ B' },
    onlyB: { x: cxB + 72, y: cy + 8, inA: false, inB: true, txt: 'x ∈ B \\ A' },
    outside: { x: rx + rw - 110, y: ry + rh - 42, inA: false, inB: false, txt: 'x ∈ U \\ (A ∪ B)' },
  };
  const pr = probeCoords[/** @type {keyof typeof probeCoords} */ (probe)] || probeCoords.both;
  const probeInRes = evalVennMembership(mode, pr.inA, pr.inB);
  const probeColor = probeInRes ? '#059669' : '#dc2626';

  const aActive = evalVennMembership(mode, true, false);
  const bActive = evalVennMembership(mode, false, true);
  const abActive = evalVennMembership(mode, true, true);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<defs>`,
    `<clipPath id="ml-clipA"><circle cx="${cxA}" cy="${cy}" r="${R}"/></clipPath>`,
    `<clipPath id="ml-clipB"><circle cx="${cxB}" cy="${cy}" r="${R}"/></clipPath>`,
    `<mask id="ml-maskOnlyA"><rect x="0" y="0" width="${W}" height="${H}" fill="white"/><circle cx="${cxB}" cy="${cy}" r="${R}" fill="black"/></mask>`,
    `<mask id="ml-maskOnlyB"><rect x="0" y="0" width="${W}" height="${H}" fill="white"/><circle cx="${cxA}" cy="${cy}" r="${R}" fill="black"/></mask>`,
    `</defs>`,
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
    // Universe frame
    `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="18" fill="${p.panel}" stroke="${p.border}" stroke-width="2.2" data-venn-region="outside" style="cursor:pointer"/>`,
    `<text x="${rx + 22}" y="${ry + 32}" fill="${p.muted}" font-size="22" font-weight="700" font-style="italic">U</text>`,
    // Only-A shaded region
    `<circle cx="${cxA}" cy="${cy}" r="${R}" mask="url(#ml-maskOnlyA)" fill="${aActive ? opFill : 'transparent'}" fill-opacity="${opOpacity}" data-venn-region="onlyA" style="cursor:pointer"/>`,
    // Only-B shaded region
    `<circle cx="${cxB}" cy="${cy}" r="${R}" mask="url(#ml-maskOnlyB)" fill="${bActive ? opFill : 'transparent'}" fill-opacity="${opOpacity}" data-venn-region="onlyB" style="cursor:pointer"/>`,
    // Intersection region (A ∩ B)
    `<circle cx="${cxB}" cy="${cy}" r="${R}" clip-path="url(#ml-clipA)" fill="${abActive ? opFill : 'transparent'}" fill-opacity="${theme === 'dark' ? '0.56' : '0.42'}" data-venn-region="both" style="cursor:pointer"/>`,
    // Circle outlines
    `<circle cx="${cxA}" cy="${cy}" r="${R}" fill="none" stroke="#2563eb" stroke-width="3.2" pointer-events="none"/>`,
    `<circle cx="${cxB}" cy="${cy}" r="${R}" fill="none" stroke="#dc2626" stroke-width="3.2" pointer-events="none"/>`,
    // Circle titles (positioned cleanly above circle outlines)
    `<text x="${cxA - 68}" y="${cy - R - 10}" text-anchor="middle" fill="${theme === 'dark' ? '#60a5fa' : '#1d4ed8'}" font-size="24" font-weight="800" font-style="italic" pointer-events="none">A</text>`,
    `<text x="${cxB + 68}" y="${cy - R - 10}" text-anchor="middle" fill="${theme === 'dark' ? '#f87171' : '#b91c1c'}" font-size="24" font-weight="800" font-style="italic" pointer-events="none">B</text>`,
    // Region micro-hints
    `<text x="${cxA - 72}" y="${cy - 34}" text-anchor="middle" fill="${p.muted}" font-size="13" font-weight="600" pointer-events="none">A \\ B</text>`,
    `<text x="${W / 2}" y="${cy - 34}" text-anchor="middle" fill="${p.muted}" font-size="13" font-weight="600" pointer-events="none">A ∩ B</text>`,
    `<text x="${cxB + 72}" y="${cy - 34}" text-anchor="middle" fill="${p.muted}" font-size="13" font-weight="600" pointer-events="none">B \\ A</text>`,
    // Active probe dot (clickable/movable across regions)
    `<circle cx="${pr.x}" cy="${pr.y}" r="18" fill="${probeColor}" fill-opacity="0.20" stroke="${probeColor}" stroke-width="2" pointer-events="none"/>`,
    `<circle cx="${pr.x}" cy="${pr.y}" r="6.5" fill="${probeColor}" stroke="${p.bg}" stroke-width="2" pointer-events="none"/>`,
    `<text x="${pr.x}" y="${pr.y + 34}" text-anchor="middle" fill="${probeColor}" font-size="13.5" font-weight="700" pointer-events="none">x (${probeInRes ? '✓' : '✗'})</text>`,
    // Bottom formula banner
    `<rect x="${W / 2 - 190}" y="${ry + rh - 52}" width="380" height="40" rx="12" fill="${p.bg}" stroke="${activeMeta.fill}" stroke-opacity="0.45" stroke-width="1.5"/>`,
    `<text x="${W / 2}" y="${ry + rh - 26}" text-anchor="middle" fill="${activeMeta.text}" font-size="17" font-weight="800">${esc(activeMeta.label)}</text>`,
    isEn
      ? `<text x="${W / 2}" y="${H - 16}" text-anchor="middle" fill="${p.muted}" font-size="13.5" font-weight="500">${esc(activeMeta.descEn)} · Click any region to probe x</text>`
      : `<text x="${W / 2}" y="${H - 16}" text-anchor="middle" direction="rtl" unicode-bidi="isolate" fill="${p.muted}" font-size="13.5" font-weight="500">${esc(activeMeta.descFa).replace(/\b([AB])\b/g, '<tspan direction="ltr" unicode-bidi="isolate">$1</tspan>')} — برای بررسی عضویت <tspan direction="ltr" unicode-bidi="isolate">x</tspan> روی هر ناحیه کلیک کنید</text>`,
    `</svg>`,
  ].join('');
}

/**
 * 2. Interactive Cantor Ternary Set (`cantor`) — stages E_0 .. E_5
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en', hoverInfo?: string }} [opts]
 */
export function renderCantorSvg(vars, opts = {}) {
  const W = opts.width || 800;
  const H = opts.height || 480;
  const theme = opts.theme || 'light';
  const isEn = opts.lang === 'en';
  const p = getPalette(theme);
  const n = Math.max(0, Math.min(5, Math.round(vars.n ?? 2)));
  const stages = buildCantorStages(n);
  const stats = cantorStageStats(n);

  const leftPad = 94;
  const rightPad = 112;
  const barW = W - leftPad - rightPad;
  const topY = 58;
  const rowGap = Math.min(58, Math.max(44, (H - 178) / Math.max(1, n)));
  const stageColors = ['#334155', '#2563eb', '#0284c7', '#059669', '#7c3aed', '#db2777'];
  const stageColorsDark = ['#e2e8f0', '#60a5fa', '#38bdf8', '#34d399', '#a78bfa', '#f472b6'];

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
  ];

  // Vertical reference guide lines at 0, 1/3, 2/3, 1
  const bottomGuideY = topY + n * rowGap + 24;
  for (const [val, lbl] of [
    [0, '0'],
    [1 / 3, '1/3'],
    [2 / 3, '2/3'],
    [1, '1'],
  ]) {
    const gx = (leftPad + Number(val) * barW).toFixed(1);
    parts.push(`<line x1="${gx}" y1="${topY - 18}" x2="${gx}" y2="${bottomGuideY}" stroke="${p.gridStrong}" stroke-opacity="0.38" stroke-dasharray="4 4" stroke-width="1.2"/>`);
    parts.push(`<text x="${gx}" y="${topY - 26}" text-anchor="middle" fill="${p.muted}" font-size="13" font-weight="700" font-family="ui-monospace, SFMono-Regular, monospace">${lbl}</text>`);
  }

  // Highlight main removed middle third (1/3, 2/3)
  if (n >= 1) {
    const rx = (leftPad + barW / 3).toFixed(1);
    const rw = (barW / 3).toFixed(1);
    parts.push(`<rect x="${rx}" y="${topY + 12}" width="${rw}" height="${Math.max(12, bottomGuideY - topY - 16).toFixed(1)}" fill="#ef4444" fill-opacity="${theme === 'dark' ? '0.09' : '0.06'}"/>`);
  }

  // Draw each stage E_0 .. E_n
  for (const st of stages) {
    const y = topY + st.stage * rowGap;
    const col = theme === 'dark' ? stageColorsDark[st.stage] : stageColors[st.stage];
    const stStats = cantorStageStats(st.stage);

    // Subtle removed-third ticks on this row
    for (const rem of st.removed) {
      const rx = (leftPad + rem.a * barW).toFixed(2);
      const rw = Math.max(0.8, (rem.b - rem.a) * barW).toFixed(2);
      parts.push(`<rect x="${rx}" y="${(y - 4).toFixed(1)}" width="${rw}" height="8" rx="1.5" fill="#ef4444" fill-opacity="0.22"/>`);
    }

    // Remaining closed intervals (hoverable/clickable!)
    for (const iv of st.intervals) {
      const ix = (leftPad + iv.a * barW).toFixed(2);
      const iw = Math.max(2.2, (iv.b - iv.a) * barW).toFixed(2);
      const info = `E${st.stage}: [${iv.numA}/${iv.denom}, ${iv.numB}/${iv.denom}] · ${iv.ternary}`;
      parts.push(
        `<rect x="${ix}" y="${(y - 7).toFixed(1)}" width="${iw}" height="14" rx="3" fill="${col}" data-cantor-info="${esc(info)}" style="cursor:pointer"><title>${esc(info)}</title></rect>`,
      );
    }

    // Left stage label E_k
    parts.push(
      `<text x="${leftPad - 18}" y="${(y + 5).toFixed(1)}" text-anchor="end" fill="${col}" font-size="16" font-weight="800" font-family="ui-monospace, SFMono-Regular, monospace">E${st.stage}</text>`,
    );

    // Right exact fraction length
    parts.push(
      `<text x="${leftPad + barW + 18}" y="${(y + 5).toFixed(1)}" text-anchor="start" fill="${p.muted}" font-size="13.5" font-weight="700" font-family="ui-monospace, SFMono-Regular, monospace">${stStats.totalMeasureFrac}</text>`,
    );
  }

  // Bottom Measure Comparison Bar
  const mbY = H - 72;
  const mbH = 18;
  const remW = Math.max(2, stats.totalMeasureDecimal * barW);
  const delW = Math.max(0, barW - remW);
  const remCol = theme === 'dark' ? stageColorsDark[n] : stageColors[n];
  parts.push(`<rect x="${leftPad}" y="${mbY}" width="${remW.toFixed(1)}" height="${mbH}" rx="4" fill="${remCol}"/>`);
  if (delW > 1) {
    parts.push(`<rect x="${(leftPad + remW).toFixed(1)}" y="${mbY}" width="${delW.toFixed(1)}" height="${mbH}" rx="4" fill="#ef4444" fill-opacity="0.28"/>`);
  }
  parts.push(`<rect x="${leftPad}" y="${mbY}" width="${barW}" height="${mbH}" rx="4" fill="none" stroke="${p.border}" stroke-width="1.2"/>`);

  if (opts.hoverInfo) {
    parts.push(
      `<text x="${W / 2}" y="${H - 22}" text-anchor="middle" direction="ltr" fill="${remCol}" font-size="13.5" font-weight="700">${esc(opts.hoverInfo)}</text>`,
    );
  } else if (isEn) {
    const enTxt = `Remaining: ${stats.totalMeasureFrac} ≈ ${(stats.totalMeasureDecimal * 100).toFixed(1)}% (${stats.count} segments of length ${stats.pieceLength}) · Hover any bar`;
    parts.push(
      `<text x="${W / 2}" y="${H - 22}" text-anchor="middle" fill="${p.muted}" font-size="13.5" font-weight="600">${esc(enTxt)}</text>`,
    );
  } else {
    parts.push(
      `<text x="${W / 2}" y="${H - 22}" text-anchor="middle" direction="rtl" unicode-bidi="isolate" fill="${p.muted}" font-size="13.5" font-weight="600">طول باقی‌مانده: <tspan direction="ltr" unicode-bidi="isolate">${esc(stats.totalMeasureFrac)} ≈ ${(stats.totalMeasureDecimal * 100).toFixed(1)}%</tspan> (${stats.count} بازه به طول <tspan direction="ltr" unicode-bidi="isolate">${esc(stats.pieceLength)}</tspan>)</text>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

/**
 * 3. Interactive Recursive L-Tromino Tiling (`tromino`) — click ANY cell to move hole!
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en' }} [opts]
 */
export function renderTrominoSvg(vars, opts = {}) {
  const W = opts.width || 800;
  const H = opts.height || 480;
  const theme = opts.theme || 'light';
  const isEn = opts.lang === 'en';
  const p = getPalette(theme);
  const n = Math.max(1, Math.min(3, Math.round(vars.n ?? 2)));
  const maxDepth = Math.max(1, Math.min(3, Math.round(vars.depth ?? 3)));
  const size = 2 ** n;
  const defHole = defaultTrominoHole(n);
  const hasExplicitHole =
    Number.isFinite(vars.holeR) &&
    Number.isFinite(vars.holeC) &&
    vars.holeR >= 0 &&
    vars.holeR < size &&
    vars.holeC >= 0 &&
    vars.holeC < size;
  const holeR = hasExplicitHole ? Math.round(vars.holeR) : defHole.holeR;
  const holeC = hasExplicitHole ? Math.round(vars.holeC) : defHole.holeC;

  const solved = solveTromino(n, holeR, holeC);
  const boardPx = Math.min(H - 96, W - 260);
  const cell = boardPx / size;
  const bx = (W - boardPx) / 2 - 42;
  const by = (H - boardPx) / 2 - 8;

  // Palette by recursion depth: root center L = emerald, depth 2 = amber, depth 3 = indigo/violet/blue
  const depthColors = [
    theme === 'dark' ? '#10b981' : '#059669',
    theme === 'dark' ? '#f59e0b' : '#d97706',
    theme === 'dark' ? '#60a5fa' : '#2563eb',
  ];
  const quadColors = ['#2563eb', '#7c3aed', '#0284c7', '#db2777'];

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
    // Board base
    `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${boardPx.toFixed(1)}" height="${boardPx.toFixed(1)}" rx="6" fill="${p.panel}" stroke="${p.gridStrong}" stroke-width="2.6"/>`,
  ];

  // Grid cells (clickable to move missing square!)
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const cx = bx + c * cell;
      const cy = by + r * cell;
      const isHole = r === solved.holeR && c === solved.holeC;
      const checker = (r + c) % 2 === 1;
      const bgFill = isHole
        ? p.holeBg
        : checker
          ? theme === 'dark'
            ? '#162032'
            : '#f1f5f9'
          : p.bg;
      parts.push(
        `<rect x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" fill="${bgFill}" stroke="${p.border}" stroke-width="0.9" data-tromino-cell="${r},${c}" style="cursor:pointer"/>`,
      );
      if (isHole) {
        parts.push(
          `<line x1="${(cx + cell * 0.28).toFixed(1)}" y1="${(cy + cell * 0.28).toFixed(1)}" x2="${(cx + cell * 0.72).toFixed(1)}" y2="${(cy + cell * 0.72).toFixed(1)}" stroke="#f8fafc" stroke-width="2.6" stroke-linecap="round" pointer-events="none"/>`,
          `<line x1="${(cx + cell * 0.72).toFixed(1)}" y1="${(cy + cell * 0.28).toFixed(1)}" x2="${(cx + cell * 0.28).toFixed(1)}" y2="${(cy + cell * 0.72).toFixed(1)}" stroke="#f8fafc" stroke-width="2.6" stroke-linecap="round" pointer-events="none"/>`,
        );
      }
    }
  }

  // Draw L-tromino tiles up to `maxDepth`
  let visibleTiles = 0;
  for (const tile of solved.tiles) {
    if (tile.depth > maxDepth) continue;
    visibleTiles += 1;
    const fill =
      tile.depth === 1
        ? depthColors[0]
        : tile.depth === 2
          ? depthColors[1]
          : quadColors[tile.quadrant % quadColors.length];
    const fillOp = tile.depth === 1 ? '0.72' : tile.depth === 2 ? '0.54' : '0.42';
    const gap = Math.max(1.5, cell * 0.045);

    // Draw each cell of the L-tile as connected padded squares sharing same tile color
    for (const [tr, tc] of tile.cells) {
      const hasUp = tile.cells.some(([r, c]) => r === tr - 1 && c === tc);
      const hasDn = tile.cells.some(([r, c]) => r === tr + 1 && c === tc);
      const hasLt = tile.cells.some(([r, c]) => r === tr && c === tc - 1);
      const hasRt = tile.cells.some(([r, c]) => r === tr && c === tc + 1);
      const x = bx + tc * cell + (hasLt ? 0 : gap);
      const y = by + tr * cell + (hasUp ? 0 : gap);
      const w = cell - (hasLt ? 0 : gap) - (hasRt ? 0 : gap);
      const h = cell - (hasUp ? 0 : gap) - (hasDn ? 0 : gap);
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" fill-opacity="${fillOp}" pointer-events="none"/>`,
      );
      // Outer boundary strokes only on non-shared edges
      const sw = tile.depth === 1 ? '2.6' : '1.9';
      if (!hasUp) parts.push(`<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${fill}" stroke-width="${sw}" pointer-events="none"/>`);
      if (!hasDn) parts.push(`<line x1="${x.toFixed(1)}" y1="${(y + h).toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${fill}" stroke-width="${sw}" pointer-events="none"/>`);
      if (!hasLt) parts.push(`<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${fill}" stroke-width="${sw}" pointer-events="none"/>`);
      if (!hasRt) parts.push(`<line x1="${(x + w).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${fill}" stroke-width="${sw}" pointer-events="none"/>`);
    }
  }

  // Quadrant split guide lines
  if (n >= 2) {
    const midX = (bx + boardPx / 2).toFixed(1);
    const midY = (by + boardPx / 2).toFixed(1);
    parts.push(`<line x1="${midX}" y1="${by.toFixed(1)}" x2="${midX}" y2="${(by + boardPx).toFixed(1)}" stroke="${p.fg}" stroke-opacity="0.55" stroke-width="2" stroke-dasharray="6 4" pointer-events="none"/>`);
    parts.push(`<line x1="${bx.toFixed(1)}" y1="${midY}" x2="${(bx + boardPx).toFixed(1)}" y2="${midY}" stroke="${p.fg}" stroke-opacity="0.55" stroke-width="2" stroke-dasharray="6 4" pointer-events="none"/>`);
  }

  // Right-side concise legend
  const lx = bx + boardPx + 26;
  const totalTiles = (size * size - 1) / 3;
  parts.push(
    `<text x="${lx}" y="${by + 28}" fill="${p.fg}" font-size="16" font-weight="800">${size} × ${size}</text>`,
    `<text x="${lx}" y="${by + 54}" fill="${p.muted}" font-size="13" font-weight="600">${isEn ? `Tiles: ${visibleTiles}/${totalTiles}` : `کاشی‌ها: ${visibleTiles} از ${totalTiles}`}</text>`,
    `<rect x="${lx}" y="${by + 84}" width="16" height="16" rx="3" fill="${p.holeBg}"/>`,
    `<text x="${lx + 24}" y="${by + 97}" fill="${p.muted}" font-size="12.5">${isEn ? 'Missing cell' : 'خانهٔ حذف‌شده'}</text>`,
    `<rect x="${lx}" y="${by + 112}" width="16" height="16" rx="3" fill="${depthColors[0]}" fill-opacity="0.72"/>`,
    `<text x="${lx + 24}" y="${by + 125}" fill="${p.muted}" font-size="12.5">${isEn ? 'Depth 1 (center)' : 'عمق ۱ (مرکزی)'}</text>`,
    `<rect x="${lx}" y="${by + 140}" width="16" height="16" rx="3" fill="${depthColors[1]}" fill-opacity="0.58"/>`,
    `<text x="${lx + 24}" y="${by + 153}" fill="${p.muted}" font-size="12.5">${isEn ? 'Depth 2' : 'عمق ۲'}</text>`,
    `<rect x="${lx}" y="${by + 168}" width="16" height="16" rx="3" fill="${quadColors[0]}" fill-opacity="0.48"/>`,
    `<text x="${lx + 24}" y="${by + 181}" fill="${p.muted}" font-size="12.5">${isEn ? 'Depth 3 (leaves)' : 'عمق ۳ (برگ‌ها)'}</text>`,
    isEn
      ? `<text x="${lx}" y="${by + 228}" fill="${depthColors[0]}" font-size="12" font-weight="700">Hole: (${holeR + 1}, ${holeC + 1})</text>`
      : `<text x="${lx}" y="${by + 228}" fill="${depthColors[0]}" font-size="12" font-weight="700">حفره: (${holeR + 1}, ${holeC + 1})</text>`,
    // Bottom interactive hint
    `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" fill="${p.muted}" font-size="13.5" font-weight="600">${isEn ? 'Click any square on the board to move the missing cell and re-tile live' : 'روی هر خانه از صفحه کلیک کنید تا حفره جابه‌جا و کاشی‌کاری دوباره محاسبه شود'}</text>`,
    `</svg>`,
  );
  return parts.join('');
}

/**
 * 4. Interactive Cantor Diagonal Zigzag & Hilbert's Hotel (`cantor-zigzag`)
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en', selectedKey?: string }} [opts]
 */
export function renderCantorZigzagSvg(vars, opts = {}) {
  const W = opts.width || 800;
  const H = opts.height || 480;
  const theme = opts.theme || 'light';
  const isEn = opts.lang === 'en';
  const p = getPalette(theme);
  const hotelMode = Math.round(vars.hotelMode ?? 0);
  const showRays = Math.round(vars.showRays ?? 1) === 1;
  const step = Math.max(1, Math.min(36, Math.round(vars.step ?? 10)));

  if (hotelMode === 1 || hotelMode === 2) {
    // Hilbert's Hotel visual shift strip (mode 1: n -> n + 1, mode 2: n -> 2n)
    const count = 8;
    const cw = Math.min(72, (W - 140) / (count + 1));
    const startX = (W - count * cw) / 2;
    const yTop = 128;
    const yBot = 286;
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
      `<defs><marker id="hh-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#2563eb"/></marker></defs>`,
      `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
      `<text x="${W / 2}" y="54" text-anchor="middle" fill="${p.fg}" font-size="18" font-weight="800">${hotelMode === 1 ? (isEn ? "Hilbert's Hotel: 1 New Guest (n ↦ n + 1)" : 'هتل هیلبرت: یک مهمان تازه (n ↦ n + 1)') : (isEn ? "Hilbert's Hotel: Infinite Bus (n ↦ 2n)" : 'هتل هیلبرت: اتوبوس نامتناهی (n ↦ 2n)')}</text>`,
    ];
    for (let i = 1; i <= count; i += 1) {
      const x = startX + (i - 1) * cw;
      const target = hotelMode === 1 ? i + 1 : 2 * i;
      const isFree = hotelMode === 1 ? i === 1 : i % 2 === 1;
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${yTop}" width="${(cw - 8).toFixed(1)}" height="54" rx="8" fill="${p.panel}" stroke="${p.border}" stroke-width="1.6"/>`,
        `<text x="${(x + (cw - 8) / 2).toFixed(1)}" y="${yTop + 32}" text-anchor="middle" fill="${p.fg}" font-size="15" font-weight="700">${i}</text>`,
        `<rect x="${x.toFixed(1)}" y="${yBot}" width="${(cw - 8).toFixed(1)}" height="54" rx="8" fill="${isFree ? '#10b981' : '#2563eb'}" fill-opacity="${isFree ? '0.20' : '0.16'}" stroke="${isFree ? '#059669' : '#2563eb'}" stroke-width="1.8"/>`,
        `<text x="${(x + (cw - 8) / 2).toFixed(1)}" y="${yBot + 32}" text-anchor="middle" fill="${isFree ? '#059669' : '#2563eb'}" font-size="14" font-weight="800">${isFree ? (isEn ? 'FREE' : 'خالی') : (hotelMode === 1 ? i - 1 : i / 2)}</text>`,
      );
      if (target <= count) {
        const tx = startX + (target - 1) * cw + (cw - 8) / 2;
        const sx = x + (cw - 8) / 2;
        parts.push(
          `<path d="M ${sx.toFixed(1)} ${yTop + 58} C ${sx.toFixed(1)} ${yTop + 110}, ${tx.toFixed(1)} ${yBot - 56}, ${tx.toFixed(1)} ${yBot - 6}" fill="none" stroke="#2563eb" stroke-width="2" marker-end="url(#hh-arr)"/>`,
        );
      }
    }
    parts.push(
      `<text x="${W / 2}" y="${H - 36}" text-anchor="middle" fill="${p.muted}" font-size="13.5" font-weight="600">${hotelMode === 1 ? (isEn ? 'Room 1 becomes vacant for the new guest while every existing guest shifts right' : 'اتاق ۱ برای مهمان جدید خالی می‌شود و همهٔ مهمان‌های قبلی یک خانه جابه‌جا می‌شوند') : (isEn ? 'All odd rooms (1, 3, 5, …) become vacant for countably many new guests' : 'تمام اتاق‌های فرد (۱، ۳، ۵، …) برای بی‌نهایت مهمان تازه خالی می‌شوند')}</text>`,
      `</svg>`,
    );
    return parts.join('');
  }

  const pts = buildCantorZigzag(6);
  const gridPx = Math.min(H - 110, W - 260);
  const stepPx = gridPx / 5;
  const gx0 = (W - gridPx) / 2 - 36;
  const gy0 = H - 64;
  const toX = (/** @type {number} */ pVal) => gx0 + (pVal - 1) * stepPx;
  const toY = (/** @type {number} */ qVal) => gy0 - (qVal - 1) * stepPx;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
  ];

  // Grid lines & axis labels
  for (let i = 1; i <= 6; i += 1) {
    const x = toX(i).toFixed(1);
    const y = toY(i).toFixed(1);
    parts.push(
      `<line x1="${x}" y1="${toY(1).toFixed(1)}" x2="${x}" y2="${toY(6).toFixed(1)}" stroke="${p.gridStrong}" stroke-opacity="0.28" stroke-width="1.3"/>`,
      `<line x1="${toX(1).toFixed(1)}" y1="${y}" x2="${toX(6).toFixed(1)}" y2="${y}" stroke="${p.gridStrong}" stroke-opacity="0.28" stroke-width="1.3"/>`,
      `<text x="${x}" y="${(gy0 + 26).toFixed(1)}" text-anchor="middle" fill="${p.muted}" font-size="13" font-weight="700" font-family="ui-monospace, SFMono-Regular, monospace">${i}</text>`,
      `<text x="${(gx0 - 24).toFixed(1)}" y="${(toY(i) + 5).toFixed(1)}" text-anchor="end" fill="${p.muted}" font-size="13" font-weight="700" font-family="ui-monospace, SFMono-Regular, monospace">${i}</text>`,
    );
  }
  parts.push(
    `<text x="${(gx0 + gridPx / 2).toFixed(1)}" y="${gy0 + 48}" text-anchor="middle" fill="${p.fg}" font-size="13" font-weight="700">p</text>`,
    `<text x="${gx0 - 46}" y="${(gy0 - gridPx / 2).toFixed(1)}" text-anchor="middle" fill="${p.fg}" font-size="13" font-weight="700">q</text>`,
  );

  // Duplicate fraction rays through origin (1:1, 1:2, 2:1, 1:3, 3:1)
  if (showRays) {
    for (const [x1, y1, x2, y2, col] of [
      [1, 1, 6, 6, '#f59e0b'],
      [1, 2, 3, 6, '#fbbf24'],
      [2, 1, 6, 3, '#fbbf24'],
      [1, 3, 2, 6, '#f59e0b'],
      [3, 1, 6, 2, '#f59e0b'],
    ]) {
      parts.push(
        `<line x1="${toX(Number(x1)).toFixed(1)}" y1="${toY(Number(y1)).toFixed(1)}" x2="${toX(Number(x2)).toFixed(1)}" y2="${toY(Number(y2)).toFixed(1)}" stroke="${col}" stroke-opacity="0.65" stroke-width="2" stroke-dasharray="5 4"/>`,
      );
    }
  }

  // Zigzag polyline up to `step`
  if (step >= 2) {
    const polyPts = pts
      .slice(0, step)
      .map((pt) => `${toX(pt.p).toFixed(1)},${toY(pt.q).toFixed(1)}`)
      .join(' ');
    parts.push(
      `<polyline points="${polyPts}" fill="none" stroke="#059669" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.82"/>`,
    );
  }

  // Lattice nodes (clickable!)
  const curPt = pts[step - 1];
  const selKey = opts.selectedKey || '';
  for (const pt of pts) {
    const cx = toX(pt.p);
    const cy = toY(pt.q);
    const visited = pt.k <= step;
    const isCur = pt.k === step;
    const isSel = selKey === `${pt.p},${pt.q}`;
    const fill = isCur
      ? '#dc2626'
      : visited
        ? pt.reduced
          ? '#2563eb'
          : '#f59e0b'
        : p.panel;
    const stroke = isSel ? '#7c3aed' : visited ? p.bg : p.gridStrong;
    const r = isCur ? 13 : visited ? 10 : 8;
    parts.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? '3' : '1.8'}" data-zigzag-cell="${pt.p},${pt.q}" style="cursor:pointer"><title>k=${pt.k}: ${pt.p}/${pt.q}${pt.reduced ? '' : ` = ${pt.rp}/${pt.rq}`}</title></circle>`,
    );
    if (visited) {
      parts.push(
        `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="${pt.k >= 10 ? '9.5' : '10.5'}" font-weight="800" pointer-events="none">${pt.k}</text>`,
      );
    }
  }

  // Right-side summary card
  const rx = gx0 + gridPx + 42;
  const ry = gy0 - gridPx;
  const active = selKey ? pts.find((pt) => `${pt.p},${pt.q}` === selKey) || curPt : curPt;
  parts.push(
    `<rect x="${rx}" y="${ry}" width="176" height="196" rx="12" fill="${p.panel}" stroke="${p.border}" stroke-width="1.4"/>`,
    isEn
      ? `<text x="${rx + 16}" y="${ry + 30}" fill="${p.muted}" font-size="12" font-weight="700">Active Lattice Point</text>`
      : `<text x="${rx + 160}" y="${ry + 30}" text-anchor="start" direction="rtl" unicode-bidi="isolate" fill="${p.muted}" font-size="12" font-weight="700">نقطهٔ فعال</text>`,
    isEn
      ? `<text x="${rx + 16}" y="${ry + 62}" fill="${p.fg}" font-size="22" font-weight="800" font-family="ui-monospace, SFMono-Regular, monospace">${active.p}/${active.q}</text>`
      : `<text x="${rx + 160}" y="${ry + 62}" text-anchor="end" fill="${p.fg}" font-size="22" font-weight="800" font-family="ui-monospace, SFMono-Regular, monospace">${active.p}/${active.q}</text>`,
    isEn
      ? `<text x="${rx + 16}" y="${ry + 88}" fill="${active.reduced ? '#2563eb' : '#d97706'}" font-size="13" font-weight="700">${active.reduced ? 'Reduced (gcd = 1)' : `Dup = ${active.rp}/${active.rq}`}</text>`
      : `<text x="${rx + 160}" y="${ry + 88}" direction="rtl" unicode-bidi="isolate" fill="${active.reduced ? '#2563eb' : '#d97706'}" font-size="13" font-weight="700">${active.reduced ? 'ساده (<tspan direction="ltr" unicode-bidi="isolate">gcd = 1</tspan>)' : `تکراری: <tspan direction="ltr" unicode-bidi="isolate">${active.rp}/${active.rq}</tspan>`}</text>`,
    isEn
      ? `<text x="${rx + 16}" y="${ry + 118}" fill="${p.muted}" font-size="12.5" font-weight="600">k = ${active.k} · s = ${active.diag}</text>`
      : `<text x="${rx + 160}" y="${ry + 118}" text-anchor="end" fill="${p.muted}" font-size="12.5" font-weight="600">k = ${active.k} · s = ${active.diag}</text>`,
    isEn
      ? `<text x="${rx + 16}" y="${ry + 144}" fill="#059669" font-size="12.5" font-weight="700">Unique Q+: ${curPt.uniqCount}</text>`
      : `<text x="${rx + 160}" y="${ry + 144}" direction="rtl" unicode-bidi="isolate" fill="#059669" font-size="12.5" font-weight="700">یکتای <tspan direction="ltr" unicode-bidi="isolate">ℚ⁺</tspan>: ${curPt.uniqCount}</text>`,
    `<circle cx="${rx + 22}" cy="${ry + 170}" r="5.5" fill="#2563eb"/>`,
    `<text x="${rx + 34}" y="${ry + 174}" fill="${p.muted}" font-size="11.5">${isEn ? 'Reduced' : 'ساده'}</text>`,
    `<circle cx="${rx + 98}" cy="${ry + 170}" r="5.5" fill="#f59e0b"/>`,
    `<text x="${rx + 110}" y="${ry + 174}" fill="${p.muted}" font-size="11.5">${isEn ? 'Duplicate' : 'تکراری'}</text>`,
    `</svg>`,
  );
  return parts.join('');
}

/**
 * 5. Interactive Compactness & Heine–Borel Proof Lab (`compactness`)
 *    - Mode 1: Open cover U = {(1/n, 1) : n >= 2} staircase, auto-zoom magnifier near 0, and optional G_0 around 0
 *    - Mode 2: Dynamic nested bisection I_0 ⊃ ... ⊃ I_k toward clickable p ∈ [0, 1] with adjustable radius r
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en' }} [opts]
 */
export function renderCompactnessSvg(vars, opts = {}) {
  const W = opts.width || 800;
  const H = opts.height || 480;
  const theme = opts.theme || 'light';
  const isEn = opts.lang === 'en';
  const p = getPalette(theme);
  const mode = Math.round(vars.mode ?? 1) === 2 ? 2 : 1;

  const isDark = theme === 'dark';
  const trackColor = isDark ? '#cbd5e1' : '#334155';
  const emerald = isDark ? '#34d399' : '#059669';
  const emeraldSoft = isDark ? '#10b981' : '#047857';
  const red = isDark ? '#f87171' : '#dc2626';
  const redText = isDark ? '#fca5a5' : '#b91c1c';
  const blue = isDark ? '#60a5fa' : '#2563eb';
  const violet = isDark ? '#a78bfa' : '#7c3aed';
  const violetText = isDark ? '#c4b5fd' : '#6d28d9';
  const teal = isDark ? '#2dd4bf' : '#0d9488';

  const subDigit = (/** @type {number} */ num) =>
    String(num).replace(/[0-9]/g, (d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]);

  /** @type {string[]} */
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Vazirmatn, ui-sans-serif, system-ui, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>`,
  ];

  if (mode === 1) {
    const cover = computeOpenCoverState(vars.m ?? 3, vars.coverZero ?? 0);
    const { m, N, r0, leftEdge, coverZero, covered, witness, viewMax, staircaseIndices } = cover;
    const x0 = 78;
    const x1 = W - 58;
    const span = x1 - x0;
    const toX = (/** @type {number} */ t) => x0 + t * span;

    // Header title (separate LTR/RTL elements to avoid Chromium SVG bracket mirroring)
    const rangeStr = m > 1 ? `G₂ … G${subDigit(N)}` : 'G₂';
    if (isEn) {
      const extraTitle = coverZero ? ' + G₀ around 0' : '';
      parts.push(
        `<text x="36" y="27" fill="${p.fg}" font-size="14" font-weight="700">Open cover U = {(1/n, 1) : n ≥ 2} — m = ${m} set${m === 1 ? '' : 's'} (${rangeStr})${esc(extraTitle)}</text>`,
      );
    } else {
      const extraFa = coverZero ? ' با افزودن همسایگی صفر' : '';
      parts.push(
        `<text x="36" y="27" text-anchor="start" direction="ltr" fill="${p.fg}" font-size="13.2" font-weight="700">U = {(1/n, 1) : n ≥ 2}   (${rangeStr}${coverZero ? ' + G₀' : ''})</text>`,
        `<text x="${W - 36}" y="27" text-anchor="start" direction="rtl" fill="${p.fg}" font-size="13.5" font-weight="700">پوشش باز با دقیقاً ${m} مجموعه${extraFa}</text>`,
      );
    }

    // Optional G_0 = (-r0, r0) band around 0 on main track
    if (coverZero === 1) {
      const g0Left = x0 - 12;
      const g0Right = toX(r0);
      parts.push(
        `<rect x="${g0Left}" y="46" width="${(g0Right - g0Left).toFixed(1)}" height="188" rx="6" fill="${violet}" fill-opacity="${isDark ? '0.20' : '0.12'}" stroke="${violet}" stroke-width="1.5" stroke-dasharray="5 3"/>`,
        `<rect x="${g0Left}" y="34" width="126" height="19" rx="5" fill="${p.bg}" stroke="${violet}" stroke-opacity="0.55" stroke-width="1"/>`,
        `<text x="${g0Left + 63}" y="47" text-anchor="middle" direction="ltr" unicode-bidi="isolate" fill="${violetText}" font-size="10.8" font-weight="700">G₀ = (−${r0.toFixed(2)}, ${r0.toFixed(2)})</text>`,
      );
    }

    // Staircase of individual open cover sets G_n = (1/n, 1)
    const count = staircaseIndices.length;
    const topY = 66;
    const botY = 160;
    const rowStep = count <= 1 ? 0 : Math.min(20, (botY - topY) / (count - 1));
    staircaseIndices.forEach((nVal, idx) => {
      const ry = count === 1 ? 112 : topY + idx * rowStep;
      if (nVal === null) {
        parts.push(
          `<text x="48" y="${(ry + 4).toFixed(1)}" text-anchor="end" fill="${p.muted}" font-size="13" font-weight="700">⋮</text>`,
          `<line x1="${x0 + 48}" y1="${ry.toFixed(1)}" x2="${x1 - 48}" y2="${ry.toFixed(1)}" stroke="${p.muted}" stroke-width="1.5" stroke-dasharray="2 8" opacity="0.45"/>`,
        );
        return;
      }
      const lx = toX(1 / nVal);
      const isLast = nVal === N;
      const barCol = isLast ? emerald : emeraldSoft;
      const barOp = isLast ? '1' : isDark ? '0.58' : '0.50';
      parts.push(
        `<text x="52" y="${(ry + 4).toFixed(1)}" text-anchor="end" fill="${isLast ? emerald : p.muted}" font-size="11.5" font-weight="${isLast ? '700' : '500'}">G${subDigit(nVal)}</text>`,
        `<line x1="${lx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${barCol}" stroke-width="${isLast ? '4.5' : '3'}" stroke-opacity="${barOp}"/>`,
        `<circle cx="${lx.toFixed(1)}" cy="${ry.toFixed(1)}" r="3.4" fill="${p.bg}" stroke="${barCol}" stroke-width="1.8" stroke-opacity="${barOp}"/>`,
        `<circle cx="${x1.toFixed(1)}" cy="${ry.toFixed(1)}" r="3.4" fill="${p.bg}" stroke="${barCol}" stroke-width="1.8" stroke-opacity="${barOp}"/>`,
      );
      if (isLast || count <= 3) {
        const lblText = `(1/${nVal}, 1)`;
        parts.push(
          `<text x="${(x1 - 10).toFixed(1)}" y="${(ry - 5).toFixed(1)}" text-anchor="end" fill="${isLast ? emerald : p.muted}" font-size="10.2" font-weight="600">${lblText}</text>`,
        );
      }
    });

    // Union bar ⋃_{n=2}^N G_n = (1/N, 1)
    const uX = toX(leftEdge);
    parts.push(
      `<line x1="${uX.toFixed(1)}" y1="192" x2="${x1.toFixed(1)}" y2="192" stroke="${emerald}" stroke-width="6.5" stroke-linecap="round"/>`,
      `<circle cx="${uX.toFixed(1)}" cy="192" r="4.8" fill="${p.bg}" stroke="${emerald}" stroke-width="2.2"/>`,
      `<circle cx="${x1.toFixed(1)}" cy="192" r="4.8" fill="${p.bg}" stroke="${emerald}" stroke-width="2.2"/>`,
      `<rect x="${x1 - 160}" y="170" width="152" height="17" rx="4" fill="${p.bg}" fill-opacity="0.9"/>`,
      `<text x="${x1 - 10}" y="182" text-anchor="end" fill="${emerald}" font-size="11.5" font-weight="700">⋃ = (1/${N}, 1)</text>`,
      `<text x="52" y="196" text-anchor="end" fill="${emerald}" font-size="11.5" font-weight="700">${isEn ? 'Union' : 'اجتماع'}</text>`,
    );

    // Base interval (0, 1) or [0, 1)
    parts.push(
      `<text x="52" y="226" text-anchor="end" direction="ltr" unicode-bidi="isolate" fill="${p.fg}" font-size="11.5" font-weight="700">${coverZero ? '[0, 1)' : '(0, 1)'}</text>`,
      `<line x1="${x0}" y1="222" x2="${x1}" y2="222" stroke="${trackColor}" stroke-width="4.5" stroke-linecap="round"/>`,
    );
    if (!covered) {
      const gx1 = toX(cover.gapLeft);
      const gx2 = toX(cover.gapRight);
      const wx = toX(witness);
      parts.push(
        `<line x1="${gx1.toFixed(1)}" y1="222" x2="${gx2.toFixed(1)}" y2="222" stroke="${red}" stroke-width="6.5" stroke-linecap="butt"/>`,
        `<circle cx="${wx.toFixed(1)}" cy="222" r="5" fill="${red}" stroke="${p.bg}" stroke-width="1.6"/>`,
      );
    } else {
      const ox1 = toX(cover.overlapLeft);
      const ox2 = toX(cover.overlapRight);
      parts.push(
        `<line x1="${ox1.toFixed(1)}" y1="222" x2="${ox2.toFixed(1)}" y2="222" stroke="${teal}" stroke-width="7.5"/>`,
      );
    }
    // Endpoints at 0 and 1
    parts.push(
      `<circle cx="${x0}" cy="222" r="5.2" fill="${coverZero ? violet : p.bg}" stroke="${coverZero ? violet : trackColor}" stroke-width="2.2"/>`,
      `<circle cx="${x1}" cy="222" r="5.2" fill="${p.bg}" stroke="${trackColor}" stroke-width="2.2"/>`,
    );

    // Main ruler ticks
    for (const [val, lbl] of [
      [0, '0'],
      [0.25, '1/4'],
      [0.5, '1/2'],
      [0.75, '3/4'],
      [1, '1'],
    ]) {
      const tx = toX(Number(val));
      parts.push(
        `<line x1="${tx.toFixed(1)}" y1="230" x2="${tx.toFixed(1)}" y2="236" stroke="${p.muted}" stroke-width="1.4"/>`,
        `<text x="${tx.toFixed(1)}" y="248" text-anchor="middle" fill="${p.muted}" font-size="11">${lbl}</text>`,
      );
    }

    // Divider
    parts.push(
      `<line x1="34" y1="259" x2="${W - 34}" y2="259" stroke="${p.border}" stroke-width="1.5" stroke-dasharray="5 4"/>`,
    );

    // Auto-Zoom Magnifier Card
    const cardX = 34;
    const cardY = 269;
    const cardW = W - 68;
    const cardH = 197;
    const zx0 = 84;
    const zx1 = W - 84;
    const zSpan = zx1 - zx0;
    const toZX = (/** @type {number} */ t) => zx0 + (Math.min(viewMax, Math.max(0, t)) / viewMax) * zSpan;
    const zoomFactor = (1 / viewMax).toFixed(1);

    parts.push(
      `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="14" fill="${p.panel}" stroke="${p.border}" stroke-width="1.6"/>`,
      isEn
        ? `<text x="${cardX + 18}" y="${cardY + 25}" fill="${p.fg}" font-size="12.5" font-weight="700">Auto-zoom near 0: [0, ${viewMax.toFixed(3)}] (×${zoomFactor})</text>`
        : `<text x="${cardX + 18}" y="${cardY + 25}" text-anchor="start" direction="ltr" fill="${p.muted}" font-size="12" font-weight="700">[0, ${viewMax.toFixed(3)}]  (×${zoomFactor})</text><text x="${cardX + cardW - 18}" y="${cardY + 25}" text-anchor="start" direction="rtl" fill="${p.fg}" font-size="12.5" font-weight="700">بزرگ‌نمایی نزدیک صفر</text>`,
    );

    const zTop = 324;
    const zAxisY = 378;
    const zLeftEdgeX = toZX(leftEdge);
    const zR0X = toZX(r0);

    if (coverZero === 0) {
      const zWitX = toZX(witness);
      const pillCx = Math.max(zx0 + 48, Math.min(zx1 - 48, zWitX));
      parts.push(
        `<rect x="${zx0}" y="${zTop}" width="${Math.max(4, zLeftEdgeX - zx0).toFixed(1)}" height="${zAxisY - zTop}" fill="${red}" fill-opacity="${isDark ? '0.20' : '0.13'}" stroke="${red}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
        `<rect x="${zLeftEdgeX.toFixed(1)}" y="${zTop + 18}" width="${Math.max(0, zx1 - zLeftEdgeX).toFixed(1)}" height="${zAxisY - (zTop + 18)}" fill="${emerald}" fill-opacity="${isDark ? '0.18' : '0.12'}"/>`,
        `<line x1="${zx0}" y1="${zAxisY}" x2="${zx1}" y2="${zAxisY}" stroke="${trackColor}" stroke-width="3.5"/>`,
        `<line x1="${zx0}" y1="${zAxisY}" x2="${zLeftEdgeX.toFixed(1)}" y2="${zAxisY}" stroke="${red}" stroke-width="6.5"/>`,
        `<line x1="${zLeftEdgeX.toFixed(1)}" y1="${zAxisY}" x2="${zx1}" y2="${zAxisY}" stroke="${emerald}" stroke-width="6.5"/>`,
        // Witness vertical drop line + dot + pill
        `<line x1="${zWitX.toFixed(1)}" y1="${zTop - 2}" x2="${zWitX.toFixed(1)}" y2="${zAxisY}" stroke="${red}" stroke-width="2" stroke-dasharray="4 3"/>`,
        `<circle cx="${zWitX.toFixed(1)}" cy="${zAxisY}" r="6.5" fill="${red}" stroke="${p.panel}" stroke-width="2"/>`,
        `<rect x="${(pillCx - 46).toFixed(1)}" y="${zTop - 22}" width="92" height="20" rx="5" fill="${p.bg}" stroke="${red}" stroke-opacity="0.6" stroke-width="1"/>`,
        `<text x="${pillCx.toFixed(1)}" y="${zTop - 8}" text-anchor="middle" fill="${redText}" font-size="11.5" font-weight="700">P = 1/${2 * N}</text>`,
        // Endpoints at 0 and 1/N
        `<circle cx="${zx0}" cy="${zAxisY}" r="5.5" fill="${p.panel}" stroke="${trackColor}" stroke-width="2.2"/>`,
        `<circle cx="${zLeftEdgeX.toFixed(1)}" cy="${zAxisY}" r="5.5" fill="${red}" stroke="${p.panel}" stroke-width="1.8"/>`,
        // Covered region label
        `<text x="${((zLeftEdgeX + zx1) / 2).toFixed(1)}" y="${zTop + 42}" text-anchor="middle" fill="${emerald}" font-size="12.5" font-weight="700">G${subDigit(N)} = (1/${N}, 1)</text>`,
      );
    } else if (!covered) {
      const zWitX = toZX(witness);
      parts.push(
        `<rect x="${zx0}" y="${zTop}" width="${Math.max(0, zR0X - zx0).toFixed(1)}" height="${zAxisY - zTop}" fill="${violet}" fill-opacity="${isDark ? '0.22' : '0.14'}" stroke="${violet}" stroke-width="1.4" stroke-dasharray="4 3"/>`,
        `<rect x="${zR0X.toFixed(1)}" y="${zTop}" width="${Math.max(4, zLeftEdgeX - zR0X).toFixed(1)}" height="${zAxisY - zTop}" fill="${red}" fill-opacity="${isDark ? '0.24' : '0.16'}" stroke="${red}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
        `<rect x="${zLeftEdgeX.toFixed(1)}" y="${zTop + 14}" width="${Math.max(0, zx1 - zLeftEdgeX).toFixed(1)}" height="${zAxisY - (zTop + 14)}" fill="${emerald}" fill-opacity="${isDark ? '0.20' : '0.12'}"/>`,
        `<line x1="${zx0}" y1="${zAxisY}" x2="${zR0X.toFixed(1)}" y2="${zAxisY}" stroke="${violet}" stroke-width="6.5"/>`,
        `<line x1="${zR0X.toFixed(1)}" y1="${zAxisY}" x2="${zLeftEdgeX.toFixed(1)}" y2="${zAxisY}" stroke="${red}" stroke-width="6.5"/>`,
        `<line x1="${zLeftEdgeX.toFixed(1)}" y1="${zAxisY}" x2="${zx1}" y2="${zAxisY}" stroke="${emerald}" stroke-width="6.5"/>`,
        `<circle cx="${zx0}" cy="${zAxisY}" r="5.5" fill="${violet}" stroke="${p.panel}" stroke-width="1.6"/>`,
        `<circle cx="${zR0X.toFixed(1)}" cy="${zAxisY}" r="5" fill="${red}" stroke="${p.panel}" stroke-width="1.5"/>`,
        `<circle cx="${zLeftEdgeX.toFixed(1)}" cy="${zAxisY}" r="5" fill="${red}" stroke="${p.panel}" stroke-width="1.5"/>`,
        `<circle cx="${zWitX.toFixed(1)}" cy="${zAxisY}" r="6" fill="${red}" stroke="${p.panel}" stroke-width="1.8"/>`,
        `<text x="${((zx0 + zR0X) / 2).toFixed(1)}" y="${zTop + 26}" text-anchor="middle" fill="${violetText}" font-size="11.5" font-weight="700">G₀</text>`,
        `<text x="${zWitX.toFixed(1)}" y="${zTop - 6}" text-anchor="middle" fill="${redText}" font-size="11" font-weight="700">P ≈ ${witness.toFixed(3)}</text>`,
        `<text x="${Math.min(zx1 - 56, (zLeftEdgeX + zx1) / 2).toFixed(1)}" y="${zTop + 38}" text-anchor="middle" fill="${emerald}" font-size="12" font-weight="700">G${subDigit(N)}</text>`,
      );
    } else {
      const ovX1 = toZX(leftEdge);
      const ovX2 = toZX(r0);
      const ovMid = (ovX1 + ovX2) / 2;
      parts.push(
        `<rect x="${zx0}" y="${zTop}" width="${Math.max(0, ovX2 - zx0).toFixed(1)}" height="${zAxisY - zTop}" fill="${violet}" fill-opacity="${isDark ? '0.20' : '0.13'}" stroke="${violet}" stroke-width="1.4" stroke-dasharray="4 3"/>`,
        `<rect x="${ovX1.toFixed(1)}" y="${zTop + 12}" width="${Math.max(0, zx1 - ovX1).toFixed(1)}" height="${zAxisY - (zTop + 12)}" fill="${emerald}" fill-opacity="${isDark ? '0.18' : '0.11'}" stroke="${emerald}" stroke-width="1.4" stroke-dasharray="4 3"/>`,
        `<rect x="${ovX1.toFixed(1)}" y="${zTop}" width="${Math.max(4, ovX2 - ovX1).toFixed(1)}" height="${zAxisY - zTop}" fill="${teal}" fill-opacity="0.34"/>`,
        `<line x1="${zx0}" y1="${zAxisY}" x2="${ovX1.toFixed(1)}" y2="${zAxisY}" stroke="${violet}" stroke-width="6.5"/>`,
        `<line x1="${ovX1.toFixed(1)}" y1="${zAxisY}" x2="${ovX2.toFixed(1)}" y2="${zAxisY}" stroke="${teal}" stroke-width="7.5"/>`,
        `<line x1="${ovX2.toFixed(1)}" y1="${zAxisY}" x2="${zx1}" y2="${zAxisY}" stroke="${emerald}" stroke-width="6.5"/>`,
        `<circle cx="${zx0}" cy="${zAxisY}" r="5.5" fill="${violet}" stroke="${p.panel}" stroke-width="1.6"/>`,
        `<circle cx="${ovX1.toFixed(1)}" cy="${zAxisY}" r="5" fill="${p.panel}" stroke="${emerald}" stroke-width="2.2"/>`,
        `<circle cx="${ovX2.toFixed(1)}" cy="${zAxisY}" r="5" fill="${p.panel}" stroke="${violet}" stroke-width="2.2"/>`,
        `<rect x="${(Math.max(zx0 + 48, Math.min(zx1 - 48, ovMid)) - 48).toFixed(1)}" y="${zTop - 22}" width="96" height="19" rx="5" fill="${p.bg}" stroke="${teal}" stroke-opacity="0.7" stroke-width="1"/>`,
        `<text x="${Math.max(zx0 + 48, Math.min(zx1 - 48, ovMid)).toFixed(1)}" y="${zTop - 8}" text-anchor="middle" fill="${teal}" font-size="11" font-weight="700">G₀ ∩ G${subDigit(N)} ≠ ∅</text>`,
        `<text x="${((zx0 + ovX1) / 2).toFixed(1)}" y="${zTop + 34}" text-anchor="middle" fill="${violetText}" font-size="11.5" font-weight="700">G₀</text>`,
        `<text x="${((ovX2 + zx1) / 2).toFixed(1)}" y="${zTop + 38}" text-anchor="middle" fill="${emerald}" font-size="12" font-weight="700">G${subDigit(N)}</text>`,
      );
    }

    // Zoom axis tick labels (stagger when 1/N and r0 sit close)
    const closeTicks = coverZero === 1 && Math.abs(zLeftEdgeX - zR0X) < 58;
    parts.push(
      `<text x="${zx0}" y="399" text-anchor="middle" fill="${p.muted}" font-size="11">0</text>`,
      `<text x="${zx1}" y="399" text-anchor="middle" fill="${p.muted}" font-size="11">${viewMax.toFixed(3)}</text>`,
      `<text x="${zLeftEdgeX.toFixed(1)}" y="399" text-anchor="middle" fill="${covered ? emerald : redText}" font-size="11" font-weight="700">1/${N}</text>`,
    );
    if (coverZero === 1) {
      parts.push(
        `<text x="${zR0X.toFixed(1)}" y="${closeTicks ? '413' : '399'}" text-anchor="middle" fill="${violetText}" font-size="10.8" font-weight="700">${r0.toFixed(2)}</text>`,
      );
    }

    // Bottom status caption inside zoom card (strictly separated LTR math & RTL Persian)
    if (coverZero === 0) {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="445" text-anchor="middle" fill="${redText}" font-size="12.2" font-weight="700">Uncovered gap (0, 1/${N}] stays non-empty for every finite m — P = 1/${2 * N} escapes</text>`
          : `<text x="${W / 2}" y="434" text-anchor="middle" direction="ltr" fill="${redText}" font-size="12.2" font-weight="700">(0, 1/${N}] ≠ ∅   ·   P = 1/${2 * N} ∉ (1/${N}, 1)</text><text x="${W / 2}" y="454" text-anchor="middle" direction="rtl" fill="${redText}" font-size="11.8" font-weight="700">این شکاف قرمز به ازای هر شمار متناهی از مجموعه‌ها ناتهی می‌ماند</text>`,
      );
    } else if (!covered) {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="445" text-anchor="middle" fill="${redText}" font-size="12.2" font-weight="700">Remaining gap [${r0.toFixed(2)}, 1/${N}] between G₀ and G${subDigit(N)} — raise m to ≥ 8</text>`
          : `<text x="${W / 2}" y="434" text-anchor="middle" direction="ltr" fill="${redText}" font-size="12.2" font-weight="700">[${r0.toFixed(2)}, 1/${N}]   ·   P ≈ ${witness.toFixed(3)}</text><text x="${W / 2}" y="454" text-anchor="middle" direction="rtl" fill="${redText}" font-size="11.8" font-weight="700">هنوز شکافی میان دو پوشش باقی است — تعداد مجموعه‌ها را به ۸ یا بیشتر برسانید</text>`,
      );
    } else {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="445" text-anchor="middle" fill="${teal}" font-size="12.2" font-weight="700">Overlap (1/${N}, ${r0.toFixed(2)}): just TWO sets {G₀, G${subDigit(N)}} cover all of [0, 1) ✓</text>`
          : `<text x="${W / 2}" y="434" text-anchor="middle" direction="ltr" fill="${teal}" font-size="12.2" font-weight="700">G₀ ∩ G${subDigit(N)} = (1/${N}, ${r0.toFixed(2)})   ·   [0, 1) ⊆ G₀ ∪ G${subDigit(N)}</text><text x="${W / 2}" y="454" text-anchor="middle" direction="rtl" fill="${teal}" font-size="11.8" font-weight="700">تنها همین دو مجموعه کل بازهٔ نیمه‌باز را می‌پوشانند ✓</text>`,
      );
    }
  } else {
    // MODE 2: Dynamic Nested Bisection Proof on [0, 1] (Rudin Theorems 2.38 & 2.40)
    const showCover = vars.showCover === undefined ? 1 : vars.showCover ? 1 : 0;
    const bis = computeBisectionProof(vars.k ?? 3, vars.p ?? 0.33, vars.r ?? 0.08);
    const { k, r, steps, lenK, denomK, trapped, kGuar } = bis;
    const pt = bis.p;
    const isContradiction = showCover === 1 && trapped;

    // 4-step proof-order ribbon
    const ribbonItems = isEn
      ? [
          { label: '① I₀ ⊃ … ⊃ Iₖ', active: true, col: blue },
          { label: '② p ∈ ⋂ Iₖ (2.38)', active: k >= 1, col: blue },
          { label: '③ Gₐ₀ ∋ p', active: showCover === 1, col: violet },
          { label: '④ Iₖ ⊆ Gₐ₀ ✓', active: isContradiction, col: emerald },
        ]
      : [
          { label: '① I₀ ⊃ … ⊃ Iₖ', active: true, col: blue },
          { label: '② p ∈ ⋂ Iₖ (2.38)', active: k >= 1, col: blue },
          { label: '③ Gₐ₀ ∋ p', active: showCover === 1, col: violet },
          { label: '④ Iₖ ⊆ Gₐ₀ ✓', active: isContradiction, col: emerald },
        ];
    const rbGap = 10;
    const rbW = (W - 64 - 3 * rbGap) / 4;
    ribbonItems.forEach((item, idx) => {
      const slot = isEn ? idx : 3 - idx;
      const rx = 32 + slot * (rbW + rbGap);
      parts.push(
        `<rect x="${rx.toFixed(1)}" y="14" width="${rbW.toFixed(1)}" height="28" rx="8" fill="${item.active ? item.col : p.panel}" fill-opacity="${item.active ? (isDark ? '0.22' : '0.13') : '1'}" stroke="${item.active ? item.col : p.border}" stroke-width="${item.active ? '1.6' : '1'}"/>`,
        `<text x="${(rx + rbW / 2).toFixed(1)}" y="32" text-anchor="middle" direction="ltr" unicode-bidi="isolate" fill="${item.active ? item.col : p.muted}" font-size="11.4" font-weight="700">${esc(item.label)}</text>`,
      );
    });

    const bx0 = 76;
    const bx1 = 708;
    const bSpan = bx1 - bx0;
    const toBX = (/** @type {number} */ t) => bx0 + t * bSpan;
    const axisY = 392;

    // Clickable interactive region to relocate p
    parts.push(
      `<rect x="${bx0}" y="54" width="${bSpan}" height="354" fill="transparent" data-bisect-track="1" data-bx0="${bx0}" data-bx1="${bx1}" style="cursor:crosshair"/>`,
    );

    // Optional open neighborhood band (p - r, p + r) ⊆ G_{α₀}
    if (showCover === 1) {
      const nL = Math.max(0, pt - r);
      const nR = Math.min(1, pt + r);
      const nx1 = toBX(nL);
      const nx2 = toBX(nR);
      const pillCx = Math.max(152, Math.min(632, (nx1 + nx2) / 2));
      parts.push(
        `<rect x="${nx1.toFixed(1)}" y="68" width="${Math.max(4, nx2 - nx1).toFixed(1)}" height="${axisY - 68}" fill="${isContradiction ? emerald : violet}" fill-opacity="${isDark ? '0.18' : '0.12'}" stroke="${isContradiction ? emerald : violet}" stroke-width="1.6" stroke-dasharray="5 3" pointer-events="none"/>`,
        `<rect x="${(pillCx - 92).toFixed(1)}" y="49" width="184" height="19" rx="5" fill="${p.bg}" stroke="${isContradiction ? emerald : violet}" stroke-opacity="0.65" stroke-width="1" pointer-events="none"/>`,
        `<text x="${pillCx.toFixed(1)}" y="62" text-anchor="middle" direction="ltr" unicode-bidi="isolate" fill="${isContradiction ? emerald : violetText}" font-size="11" font-weight="700" pointer-events="none">(p−r, p+r) ⊆ Gₐ₀  (r=${r.toFixed(2)})</text>`,
      );
    }

    // Vertical guide line at p
    const px = toBX(pt);
    parts.push(
      `<line x1="${px.toFixed(1)}" y1="74" x2="${px.toFixed(1)}" y2="${axisY}" stroke="${violet}" stroke-width="1.8" stroke-dasharray="4 3" pointer-events="none"/>`,
    );

    // Nested bisection rows I_0 .. I_k
    for (const st of steps) {
      const ry = 88 + st.j * 43;
      const isFinal = st.j === k;
      const barCol =
        st.j === 0 ? trackColor : isFinal && isContradiction ? emerald : blue;
      const sx1 = toBX(st.a);
      const sx2 = toBX(st.b);
      const lenLbl = st.denom === 1 ? '1' : `1/${st.denom}`;

      parts.push(
        `<text x="58" y="${ry + 4}" text-anchor="end" fill="${isFinal && isContradiction ? emerald : st.j === 0 ? p.fg : blue}" font-size="12.5" font-weight="700" pointer-events="none">I${subDigit(st.j)}</text>`,
        `<text x="720" y="${ry + 4}" text-anchor="start" fill="${isFinal && isContradiction ? emerald : p.muted}" font-size="11.5" font-weight="${isFinal ? '700' : '500'}" pointer-events="none">${lenLbl}</text>`,
      );

      if (st.discarded) {
        const dx1 = toBX(st.discarded.a);
        const dx2 = toBX(st.discarded.b);
        const cutX = st.side === 'L' ? sx2 : sx1;
        parts.push(
          `<line x1="${dx1.toFixed(1)}" y1="${ry}" x2="${dx2.toFixed(1)}" y2="${ry}" stroke="${p.muted}" stroke-width="2.4" stroke-dasharray="4 3" opacity="0.45" pointer-events="none"/>`,
          `<line x1="${cutX.toFixed(1)}" y1="${ry - 7}" x2="${cutX.toFixed(1)}" y2="${ry + 7}" stroke="${p.muted}" stroke-width="1.6" opacity="0.7" pointer-events="none"/>`,
        );
      }

      parts.push(
        `<line x1="${sx1.toFixed(1)}" y1="${ry}" x2="${sx2.toFixed(1)}" y2="${ry}" stroke="${barCol}" stroke-width="${st.j === 0 ? '4.8' : '5.5'}" stroke-linecap="round" pointer-events="none"/>`,
        `<circle cx="${sx1.toFixed(1)}" cy="${ry}" r="4" fill="${barCol}" stroke="${p.bg}" stroke-width="1.2" pointer-events="none"/>`,
        `<circle cx="${sx2.toFixed(1)}" cy="${ry}" r="4" fill="${barCol}" stroke="${p.bg}" stroke-width="1.2" pointer-events="none"/>`,
      );
    }

    // Bottom [0, 1] axis
    parts.push(
      `<line x1="${bx0}" y1="${axisY}" x2="${bx1}" y2="${axisY}" stroke="${trackColor}" stroke-width="2.6" pointer-events="none"/>`,
    );
    for (const [val, lbl] of [
      [0, '0'],
      [0.25, '1/4'],
      [0.5, '1/2'],
      [0.75, '3/4'],
      [1, '1'],
    ]) {
      const tx = toBX(Number(val));
      parts.push(
        `<line x1="${tx.toFixed(1)}" y1="${axisY - 5}" x2="${tx.toFixed(1)}" y2="${axisY + 5}" stroke="${trackColor}" stroke-width="1.6" pointer-events="none"/>`,
        `<text x="${tx.toFixed(1)}" y="${axisY + 19}" text-anchor="middle" fill="${p.muted}" font-size="11" pointer-events="none">${lbl}</text>`,
      );
    }

    // Interactive p marker on axis
    const pPillX = Math.max(bx0 + 36, Math.min(bx1 - 36, px));
    parts.push(
      `<circle cx="${px.toFixed(1)}" cy="${axisY}" r="7" fill="${violet}" stroke="${p.bg}" stroke-width="2" pointer-events="none"/>`,
      `<rect x="${(pPillX - 34).toFixed(1)}" y="${axisY - 30}" width="68" height="19" rx="5" fill="${p.bg}" stroke="${violet}" stroke-opacity="0.7" stroke-width="1" pointer-events="none"/>`,
      `<text x="${pPillX.toFixed(1)}" y="${axisY - 16}" text-anchor="middle" direction="ltr" unicode-bidi="isolate" fill="${violetText}" font-size="11" font-weight="700" pointer-events="none">p = ${pt.toFixed(2)}</text>`,
    );

    // Bottom status banner
    const stCol = showCover === 0 ? blue : isContradiction ? emerald : violetText;
    const stBg = showCover === 0 ? blue : isContradiction ? emerald : violet;
    parts.push(
      `<rect x="32" y="424" width="${W - 64}" height="34" rx="9" fill="${stBg}" fill-opacity="${isDark ? '0.16' : '0.10'}" stroke="${stBg}" stroke-opacity="0.5" stroke-width="1.2"/>`,
    );
    if (showCover === 0) {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="446" text-anchor="middle" fill="${stCol}" font-size="12" font-weight="700">Turn on Gₐ₀ to apply the open-cover hypothesis around p ∈ ⋂ Iₖ</text>`
          : `<text x="52" y="446" text-anchor="start" direction="ltr" fill="${stCol}" font-size="12" font-weight="700">p ∈ ⋂ Iₖ  →  Gₐ₀ ∋ p</text><text x="${W - 52}" y="446" text-anchor="start" direction="rtl" fill="${stCol}" font-size="12" font-weight="700">برای اعمال فرض پوشش باز، کلید همسایگی را روشن کنید</text>`,
      );
    } else if (isContradiction) {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="446" text-anchor="middle" fill="${stCol}" font-size="12" font-weight="700">I${subDigit(k)} ⊆ (p−r, p+r) ⊆ Gₐ₀ — a single set covers I${subDigit(k)} (contradiction ✓)</text>`
          : `<text x="52" y="446" text-anchor="start" direction="ltr" fill="${stCol}" font-size="12.2" font-weight="700">I${subDigit(k)} ⊆ (p−r, p+r) ⊆ Gₐ₀</text><text x="${W - 52}" y="446" text-anchor="start" direction="rtl" fill="${stCol}" font-size="12" font-weight="700">یک تک‌مجموعه کل این بازه را پوشاند — تناقض ✓</text>`,
      );
    } else {
      parts.push(
        isEn
          ? `<text x="${W / 2}" y="446" text-anchor="middle" fill="${stCol}" font-size="12" font-weight="700">2⁻${k > 0 ? '¹²³⁴⁵⁶'[k - 1] : '⁰'} = ${lenK.toFixed(4)} — keep bisecting (guaranteed for k ≥ ${kGuar})</text>`
          : `<text x="52" y="446" text-anchor="start" direction="ltr" fill="${stCol}" font-size="12" font-weight="700">|I${subDigit(k)}| = ${lenK.toFixed(4)}   (k ≥ ${kGuar})</text><text x="${W - 52}" y="446" text-anchor="start" direction="rtl" fill="${stCol}" font-size="12" font-weight="700">هنوز بیرون از همسایگی باز است — دوتکه‌سازی را ادامه دهید</text>`,
      );
    }

    // Subtle click hint
    parts.push(
      isEn
        ? `<text x="${W / 2}" y="473" text-anchor="middle" fill="${p.muted}" font-size="11">Click anywhere on [0, 1] to relocate p · Dashed halves had finite subcovers</text>`
        : `<text x="${W / 2}" y="473" text-anchor="middle" direction="rtl" fill="${p.muted}" font-size="11">برای جابه‌جایی نقطهٔ حدی روی بازه کلیک کنید · نیمه‌های خط‌چین کنار گذاشته شده‌اند</text>`,
    );
  }

  parts.push(`</svg>`);
  return parts.join('');
}

/**
 * Dispatcher calling the matching Microlab SVG renderer.
 * @param {string} widget
 * @param {Record<string, number>} vars
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark'|'sepia', lang?: 'fa'|'en', extra?: Record<string, string> }} [opts]
 */
export function renderMicrolabSvgString(widget, vars, opts = {}) {
  const extra = opts.extra || {};
  if (widget === 'venn') {
    return renderVennSvg(vars, { ...opts, probeRegion: extra.probeRegion });
  }
  if (widget === 'cantor') {
    return renderCantorSvg(vars, { ...opts, hoverInfo: extra.hoverInfo });
  }
  if (widget === 'tromino') {
    return renderTrominoSvg(vars, opts);
  }
  if (widget === 'cantor-zigzag') {
    return renderCantorZigzagSvg(vars, { ...opts, selectedKey: extra.selectedKey });
  }
  if (widget === 'compactness') {
    return renderCompactnessSvg(vars, opts);
  }
  return renderVennSvg(vars, opts);
}

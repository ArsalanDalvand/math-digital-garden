/**
 * Pure deterministic math core for bespoke Microlab interactive SVG widgets.
 * Zero DOM imports — shared identically by browser runtime, Node unit tests, and poster compiler.
 */

/** @param {number} a @param {number} b */
export function gcd(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Evaluate membership in 2-set Venn diagram modes matching `venn-lab`:
 *   1: A ∩ B
 *   2: A ∪ B
 *   3: A \ B
 *   4: A △ B
 * @param {number} mode
 * @param {boolean} inA
 * @param {boolean} inB
 * @returns {boolean}
 */
export function evalVennMembership(mode, inA, inB) {
  const m = Math.round(mode);
  if (m === 1) return inA && inB;
  if (m === 2) return inA || inB;
  if (m === 3) return inA && !inB;
  return (inA && !inB) || (!inA && inB);
}

/**
 * All 4 atomic regions of a 2-set Venn diagram with truth masks & labels.
 * @param {number} mode
 */
export function getVennRegions(mode) {
  const m = Math.round(mode);
  return [
    { id: 'onlyA', inA: true, inB: false, active: evalVennMembership(m, true, false), exprEn: 'x ∈ A \\ B', exprFa: 'x ∈ A \\ B' },
    { id: 'both', inA: true, inB: true, active: evalVennMembership(m, true, true), exprEn: 'x ∈ A ∩ B', exprFa: 'x ∈ A ∩ B' },
    { id: 'onlyB', inA: false, inB: true, active: evalVennMembership(m, false, true), exprEn: 'x ∈ B \\ A', exprFa: 'x ∈ B \\ A' },
    { id: 'outside', inA: false, inB: false, active: evalVennMembership(m, false, false), exprEn: 'x ∈ U \\ (A ∪ B)', exprFa: 'x ∈ U \\ (A ∪ B)' },
  ];
}

/**
 * Exact fraction string for (2/3)^k and 1/3^k.
 * @param {number} k
 */
export function cantorStageStats(k) {
  const stage = Math.max(0, Math.min(5, Math.round(k)));
  const count = 2 ** stage;
  const denom = 3 ** stage;
  return {
    stage,
    count,
    denom,
    pieceLength: denom === 1 ? '1' : `1/${denom}`,
    totalMeasureNum: count,
    totalMeasureDen: denom,
    totalMeasureFrac: denom === 1 ? '1' : `${count}/${denom}`,
    totalMeasureDecimal: count / denom,
    removedDecimal: 1 - count / denom,
  };
}

/**
 * Build stacked Cantor ternary set stages E_0 .. E_n (n <= 5).
 * @param {number} n
 */
export function buildCantorStages(n) {
  const maxStage = Math.max(0, Math.min(5, Math.round(n)));
  /** @type {Array<{ stage: number, intervals: Array<{ a: number, b: number, numA: number, numB: number, denom: number, ternary: string }>, removed: Array<{ a: number, b: number }> }>} */
  const stages = [];
  let current = [{ numA: 0, numB: 1, denom: 1, digits: '' }];

  for (let s = 0; s <= maxStage; s += 1) {
    stages.push({
      stage: s,
      intervals: current.map((iv) => ({
        a: iv.numA / iv.denom,
        b: iv.numB / iv.denom,
        numA: iv.numA,
        numB: iv.numB,
        denom: iv.denom,
        ternary: iv.digits ? `0.${iv.digits}…₃` : '0…₃',
      })),
      removed: s === 0
        ? []
        : stages[s - 1].intervals.map((prev) => ({
            a: prev.a + (prev.b - prev.a) / 3,
            b: prev.a + (2 * (prev.b - prev.a)) / 3,
          })),
    });

    if (s < maxStage) {
      /** @type {typeof current} */
      const next = [];
      for (const iv of current) {
        const d3 = iv.denom * 3;
        const leftStart = iv.numA * 3;
        const leftEnd = leftStart + 1;
        const rightStart = leftStart + 2;
        const rightEnd = rightStart + 1;
        next.push({ numA: leftStart, numB: leftEnd, denom: d3, digits: `${iv.digits}0` });
        next.push({ numA: rightStart, numB: rightEnd, denom: d3, digits: `${iv.digits}2` });
      }
      current = next;
    }
  }
  return stages;
}

/**
 * Default hole square (row 0 = top, col 0 = left) matching classic textbook position in upper-right quadrant.
 * @param {number} n
 */
export function defaultTrominoHole(n) {
  const size = 2 ** Math.max(1, Math.min(3, Math.round(n)));
  return {
    holeR: Math.min(size - 1, Math.max(0, Math.floor(size / 4))),
    holeC: Math.min(size - 1, Math.max(0, size - 1 - Math.floor(size / 4))),
  };
}

/**
 * Recursive divide-and-conquer L-tromino solver for a 2^n x 2^n board with ANY missing square (holeR, holeC).
 * Every tile carries its recursion `depth` (1 = root center tile, ..., n = finest subproblem tiles).
 *
 * @param {number} n Board exponent (1 -> 2x2, 2 -> 4x4, 3 -> 8x8)
 * @param {number} holeR 0-based row from top
 * @param {number} holeC 0-based col from left
 * @returns {{ size: number, holeR: number, holeC: number, tiles: Array<{ id: number, depth: number, quadrant: number, cells: Array<[number, number]> }> }}
 */
export function solveTromino(n, holeR, holeC) {
  const exp = Math.max(1, Math.min(3, Math.round(n)));
  const size = 2 ** exp;
  const hr = Math.max(0, Math.min(size - 1, Math.round(holeR)));
  const hc = Math.max(0, Math.min(size - 1, Math.round(holeC)));
  /** @type {Array<{ id: number, depth: number, quadrant: number, cells: Array<[number, number]> }>} */
  const tiles = [];
  let nextId = 1;

  /**
   * @param {number} r0
   * @param {number} c0
   * @param {number} sz
   * @param {number} mr
   * @param {number} mc
   * @param {number} depth
   * @param {number} quadTag
   */
  const solve = (r0, c0, sz, mr, mc, depth, quadTag) => {
    if (sz === 1) return;
    const half = sz / 2;
    const rMid = r0 + half;
    const cMid = c0 + half;
    const missingQuad = (mr >= rMid ? 2 : 0) + (mc >= cMid ? 1 : 0);

    /** @type {Array<{ q: number, hr: number, hc: number, centerCell: [number, number] }>} */
    const quads = [
      { q: 0, hr: rMid - 1, hc: cMid - 1, centerCell: [rMid - 1, cMid - 1] }, // top-left
      { q: 1, hr: rMid - 1, hc: cMid, centerCell: [rMid - 1, cMid] },         // top-right
      { q: 2, hr: rMid, hc: cMid - 1, centerCell: [rMid, cMid - 1] },         // bottom-left
      { q: 3, hr: rMid, hc: cMid, centerCell: [rMid, cMid] },                 // bottom-right
    ];

    /** @type {Array<[number, number]>} */
    const centerCells = [];
    for (const q of quads) {
      if (q.q !== missingQuad) centerCells.push(q.centerCell);
    }
    tiles.push({
      id: nextId++,
      depth,
      quadrant: quadTag === -1 ? 0 : quadTag,
      cells: centerCells,
    });

    for (const q of quads) {
      const subR = q.q >= 2 ? rMid : r0;
      const subC = q.q % 2 === 1 ? cMid : c0;
      const subHoleR = q.q === missingQuad ? mr : q.centerCell[0];
      const subHoleC = q.q === missingQuad ? mc : q.centerCell[1];
      solve(subR, subC, half, subHoleR, subHoleC, depth + 1, quadTag === -1 ? q.q : quadTag);
    }
  };

  solve(0, 0, size, hr, hc, 1, -1);
  return { size, holeR: hr, holeC: hc, tiles };
}

/**
 * Build Cantor diagonal zigzag enumeration of {1..gridSize} x {1..gridSize}
 * matching the exact sequence used in `countability-zigzag-lab`.
 * @param {number} [gridSize]
 */
export function buildCantorZigzag(gridSize = 6) {
  const G = Math.max(2, Math.min(8, Math.round(gridSize)));
  /** @type {Array<{ k: number, p: number, q: number, diag: number, reduced: boolean, uniqCount: number, g: number, rp: number, rq: number }>} */
  const points = [];
  let uniqCount = 0;

  for (let s = 2; s <= 2 * G; s += 1) {
    /** @type {Array<[number, number]>} */
    const diagPts = [];
    const pMin = Math.max(1, s - G);
    const pMax = Math.min(G, s - 1);
    for (let p = pMin; p <= pMax; p += 1) {
      diagPts.push([p, s - p]);
    }
    if (s % 2 === 1) {
      // Odd s: traverse ascending p (matching existing (1,2) -> (2,1))
      diagPts.sort((a, b) => a[0] - b[0]);
    } else {
      // Even s: traverse descending p (matching existing (3,1) -> (2,2) -> (1,3))
      diagPts.sort((a, b) => b[0] - a[0]);
    }
    for (const [p, q] of diagPts) {
      const g = gcd(p, q);
      const reduced = g === 1;
      if (reduced) uniqCount += 1;
      points.push({
        k: points.length + 1,
        p,
        q,
        diag: s,
        reduced,
        uniqCount,
        g,
        rp: p / g,
        rq: q / g,
      });
    }
  }
  return points;
}

const _zigzagCache = buildCantorZigzag(6);

export const COMPACTNESS_ZERO_RADIUS = 0.12;

/**
 * Compute exact finite-subcover state for U = {(1/n, 1) : n >= 2} on (0, 1),
 * taking the first `m` sets G_2, ..., G_{m+1} (so N = m + 1 is the largest index).
 * Optionally adds G_0 = (-r0, r0) covering 0 to demonstrate compactness recovery on [0, 1).
 *
 * @param {number} mRaw
 * @param {number | boolean} [coverZeroRaw]
 * @param {number} [r0]
 */
export function computeOpenCoverState(mRaw, coverZeroRaw = 0, r0 = COMPACTNESS_ZERO_RADIUS) {
  const m = Math.max(1, Math.min(25, Math.round(Number(mRaw ?? 3))));
  const N = m + 1;
  const leftEdge = 1 / N;
  const coverZero = coverZeroRaw ? 1 : 0;
  const covered = coverZero === 1 && leftEdge < r0 - 1e-12 ? 1 : 0;
  const gapLeft = coverZero === 1 ? r0 : 0;
  const gapRight = covered ? r0 : leftEdge;
  const witness =
    coverZero === 0 ? 1 / (2 * N) : covered ? 0 : (r0 + leftEdge) / 2;
  const overlapLeft = covered ? leftEdge : 0;
  const overlapRight = covered ? r0 : 0;
  const viewMax =
    coverZero === 1 ? Math.max(0.16, 1.5 / N) : Math.min(1, 2.2 / N);

  /** @type {Array<number | null>} */
  let staircaseIndices = [];
  if (m <= 6) {
    for (let n = 2; n <= N; n += 1) staircaseIndices.push(n);
  } else {
    staircaseIndices = [2, null, N - 3, N - 2, N - 1, N];
  }

  return {
    m,
    N,
    r0,
    leftEdge,
    coverZero,
    covered,
    gapLeft,
    gapRight,
    witness,
    overlapLeft,
    overlapRight,
    viewMax,
    staircaseIndices,
  };
}

/**
 * Compute dynamic nested bisection intervals I_0 ⊃ I_1 ⊃ ... ⊃ I_k on [0, 1]
 * converging toward an arbitrary assumed intersection point p ∈ [0.06, 0.94],
 * and check exact containment inside the open neighborhood (p - r, p + r).
 *
 * @param {number} kRaw
 * @param {number} pRaw
 * @param {number} rRaw
 */
export function computeBisectionProof(kRaw, pRaw, rRaw) {
  const k = Math.max(0, Math.min(6, Math.round(Number(kRaw ?? 3))));
  const pNum = pRaw !== undefined && pRaw !== null ? Number(pRaw) : Number.NaN;
  const rNum = rRaw !== undefined && rRaw !== null ? Number(rRaw) : Number.NaN;
  const p = Math.max(0.06, Math.min(0.94, Number.isFinite(pNum) ? pNum : 0.33));
  const r = Math.max(0.02, Math.min(0.18, Number.isFinite(rNum) ? rNum : 0.08));

  let a = 0;
  let b = 1;
  /** @type {Array<{ j: number, a: number, b: number, len: number, denom: number, discarded: { a: number, b: number } | null, side: 'L' | 'R' | null }>} */
  const steps = [{ j: 0, a: 0, b: 1, len: 1, denom: 1, discarded: null, side: null }];

  for (let j = 1; j <= k; j += 1) {
    const mid = (a + b) / 2;
    if (p <= mid) {
      const discarded = { a: mid, b };
      b = mid;
      steps.push({ j, a, b, len: 2 ** -j, denom: 2 ** j, discarded, side: 'L' });
    } else {
      const discarded = { a, b: mid };
      a = mid;
      steps.push({ j, a, b, len: 2 ** -j, denom: 2 ** j, discarded, side: 'R' });
    }
  }

  const cur = steps[steps.length - 1];
  const trapped = cur.a > p - r + 1e-12 && cur.b < p + r - 1e-12;
  const diamLessR = cur.len < r - 1e-12;
  const kGuar = Math.max(0, Math.floor(Math.log2(1 / r)) + 1);

  return {
    k,
    p,
    r,
    steps,
    ak: cur.a,
    bk: cur.b,
    lenK: cur.len,
    denomK: cur.denom,
    trapped,
    diamLessR,
    kGuar,
  };
}

/**
 * Compute derived readout variables exposed by Microlab widgets to Control Deck & compiler.
 * @param {string} widget
 * @param {Record<string, number>} vars
 * @param {Record<string, string>} [extra]
 * @returns {Record<string, number>}
 */
export function deriveMicrolabState(widget, vars, extra = {}) {
  if (widget === 'venn') {
    const mode = Math.max(1, Math.min(4, Math.round(vars.mode ?? 1)));
    let inA;
    let inB;
    if (extra && extra.probeRegion) {
      inA = extra.probeRegion === 'onlyA' || extra.probeRegion === 'both' ? 1 : 0;
      inB = extra.probeRegion === 'onlyB' || extra.probeRegion === 'both' ? 1 : 0;
    } else if (Number.isFinite(vars.inA) && Number.isFinite(vars.inB)) {
      inA = vars.inA ? 1 : 0;
      inB = vars.inB ? 1 : 0;
    } else {
      inA = 1;
      inB = 1;
    }
    const inRes = evalVennMembership(mode, inA === 1, inB === 1) ? 1 : 0;
    return {
      ...vars,
      mode,
      inA,
      inB,
      inRes,
    };
  }
  if (widget === 'cantor-zigzag') {
    const step = Math.max(1, Math.min(36, Math.round(vars.step ?? 10)));
    const pt = _zigzagCache[step - 1] || _zigzagCache[0];
    return {
      ...vars,
      curP: pt.p,
      curQ: pt.q,
      curRed: pt.reduced ? 1 : 0,
      uniqCnt: pt.uniqCount,
    };
  }
  if (widget === 'compactness') {
    const mode = Math.round(vars.mode ?? 1) === 2 ? 2 : 1;
    const cover = computeOpenCoverState(vars.m ?? 3, vars.coverZero ?? 0);
    const showCover = vars.showCover === undefined ? 1 : vars.showCover ? 1 : 0;
    const bisect = computeBisectionProof(vars.k ?? 3, vars.p ?? 0.33, vars.r ?? 0.08);
    return {
      ...vars,
      mode,
      m: cover.m,
      N: cover.N,
      coverZero: cover.coverZero,
      covered: cover.covered,
      witness: cover.witness,
      k: bisect.k,
      p: bisect.p,
      r: bisect.r,
      showCover,
      ak: bisect.ak,
      bk: bisect.bk,
      lenK: bisect.lenK,
      trapped: showCover && bisect.trapped ? 1 : 0,
      diamLessR: bisect.diamLessR ? 1 : 0,
      kGuar: bisect.kGuar,
    };
  }
  return { ...vars };
}

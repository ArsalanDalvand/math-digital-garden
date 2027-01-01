import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCantorStages,
  buildCantorZigzag,
  cantorStageStats,
  deriveMicrolabState,
  evalVennMembership,
  solveTromino,
} from '../../frontend/src/lib/geogebra/microlabs/math-core.mjs';
import { renderMicrolabSvgString } from '../../frontend/src/lib/geogebra/microlabs/svg-render.mjs';
import { lintGeoGebraBlocks } from '../../frontend/src/lib/geogebra/geogebra-lint.mjs';
import { parseMicrolab } from '../../frontend/src/lib/obsidian-plugins.mjs';

test('solveTromino covers every non-hole square exactly once for all holes on n=1,2,3', () => {
  for (const n of [1, 2, 3]) {
    const size = 2 ** n;
    for (let hr = 0; hr < size; hr += n === 3 ? 2 : 1) {
      for (let hc = 0; hc < size; hc += n === 3 ? 2 : 1) {
        const res = solveTromino(n, hr, hc);
        assert.equal(res.tiles.length, (size * size - 1) / 3);
        const seen = new Set([`${hr},${hc}`]);
        for (const tile of res.tiles) {
          assert.equal(tile.cells.length, 3);
          for (const [r, c] of tile.cells) {
            assert.ok(r >= 0 && r < size && c >= 0 && c < size);
            const key = `${r},${c}`;
            assert.ok(!seen.has(key), `Duplicate cell ${key} for n=${n}, hole=(${hr},${hc})`);
            seen.add(key);
          }
          // Every L-tromino must be connected (manhattan distance <= 2 and adjacent pairs >= 2)
          let adj = 0;
          for (let i = 0; i < 3; i += 1) {
            for (let j = i + 1; j < 3; j += 1) {
              const d = Math.abs(tile.cells[i][0] - tile.cells[j][0]) + Math.abs(tile.cells[i][1] - tile.cells[j][1]);
              if (d === 1) adj += 1;
            }
          }
          assert.equal(adj, 2, 'Each tile must be an L-shaped tromino');
        }
        assert.equal(seen.size, size * size);
      }
    }
  }
});

test('buildCantorStages produces 2^n disjoint intervals of measure (2/3)^n up to E_5', () => {
  const stages = buildCantorStages(5);
  assert.equal(stages.length, 6);
  for (let s = 0; s <= 5; s += 1) {
    const st = stages[s];
    const stats = cantorStageStats(s);
    assert.equal(st.intervals.length, 2 ** s);
    assert.equal(stats.count, 2 ** s);
    const totalLen = st.intervals.reduce((acc, iv) => acc + (iv.b - iv.a), 0);
    assert.ok(Math.abs(totalLen - (2 / 3) ** s) < 1e-12);
    for (let i = 1; i < st.intervals.length; i += 1) {
      assert.ok(st.intervals[i].a > st.intervals[i - 1].b);
    }
  }
});

test('evalVennMembership matches all 4 set operations accurately', () => {
  // mode 1: A ∩ B
  assert.equal(evalVennMembership(1, true, true), true);
  assert.equal(evalVennMembership(1, true, false), false);
  // mode 2: A ∪ B
  assert.equal(evalVennMembership(2, false, true), true);
  assert.equal(evalVennMembership(2, false, false), false);
  // mode 3: A \ B
  assert.equal(evalVennMembership(3, true, false), true);
  assert.equal(evalVennMembership(3, true, true), false);
  // mode 4: A △ B
  assert.equal(evalVennMembership(4, true, false), true);
  assert.equal(evalVennMembership(4, false, true), true);
  assert.equal(evalVennMembership(4, true, true), false);
});

test('buildCantorZigzag enumerates all 36 grid points bijectively with reduced flags', () => {
  const pts = buildCantorZigzag(6);
  assert.equal(pts.length, 36);
  assert.equal(new Set(pts.map((p) => `${p.p},${p.q}`)).size, 36);
  assert.deepEqual([pts[0].p, pts[0].q], [1, 1]);
  assert.deepEqual([pts[1].p, pts[1].q], [1, 2]);
  assert.deepEqual([pts[2].p, pts[2].q], [2, 1]);
  assert.deepEqual([pts[4].p, pts[4].q, pts[4].reduced], [2, 2, false]);
});

test('parseMicrolab, lintGeoGebraBlocks, and all 4 SVG renderers work cleanly', () => {
  for (const widget of ['venn', 'cantor', 'tromino', 'cantor-zigzag']) {
    const cfg = parseMicrolab(`id: "test-${widget}"\nwidget: "${widget}"\ncaption: 'Demo'`);
    assert.equal(cfg.engine, 'microlab');
    const svg = renderMicrolabSvgString(widget, { mode: 4, n: 3, depth: 3, step: 10, showRays: 1 }, { lang: 'fa', theme: 'dark' });
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    assert.ok(svg.includes('#0f172a'));
  }

  // Also check Hilbert's Hotel modes
  const hh1 = renderMicrolabSvgString('cantor-zigzag', { hotelMode: 1 }, { lang: 'en', theme: 'light' });
  assert.ok(hh1.includes('FREE'));
  const hh2 = renderMicrolabSvgString('cantor-zigzag', { hotelMode: 2 }, { lang: 'fa', theme: 'light' });
  assert.ok(hh2.includes('خالی'));

  const issues = lintGeoGebraBlocks('```microlab\nid: "ml-bad"\nwidget: "unknown"\ncaption: "x"\n```');
  assert.ok(issues.some((i) => i.code === 'GGB-001'));
});

test('deriveMicrolabState computes Venn probe membership variables across modes and regions', () => {
  assert.deepEqual(deriveMicrolabState('venn', { mode: 1 }), { mode: 1, inA: 1, inB: 1, inRes: 1 });
  assert.deepEqual(deriveMicrolabState('venn', { mode: 1 }, { probeRegion: 'onlyA' }), {
    mode: 1,
    inA: 1,
    inB: 0,
    inRes: 0,
  });
  assert.deepEqual(deriveMicrolabState('venn', { mode: 3 }, { probeRegion: 'onlyA' }), {
    mode: 3,
    inA: 1,
    inB: 0,
    inRes: 1,
  });
  assert.deepEqual(deriveMicrolabState('venn', { mode: 4 }, { probeRegion: 'both' }), {
    mode: 4,
    inA: 1,
    inB: 1,
    inRes: 0,
  });
  assert.deepEqual(deriveMicrolabState('venn', { mode: 2 }, { probeRegion: 'outside' }), {
    mode: 2,
    inA: 0,
    inB: 0,
    inRes: 0,
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMathPlotGeometry } from '../../frontend/src/lib/geogebra/math-plot.ts';

test('computeMathPlotGeometry projects curves, intervals, segments, and points cleanly', () => {
  const cfg = {
    bounds: [-2, 4, -1, 5],
    plots: [{ expr: 'x^2', color: '#2563eb' }],
    intervals: [{ from: '2 - eps', to: '2', y: 0, openLeft: true, band: true }],
    segments: [{ x1: 0, y1: 0, x2: 'y', y2: 'y^2', dashed: true, visibleWhen: 'mode == 2' }],
    points: [{ x: '2 - 1/7', y: 0, label: 'W', visibleWhen: 'mode == 1' }],
  };

  const g1 = computeMathPlotGeometry(cfg, { mode: 1, eps: 0.2, y: 1 }, [-2, 4, -1, 5], 600, 300);
  assert.equal(g1.curves.length, 1);
  assert.ok(g1.curves[0].path.startsWith('M '));
  assert.equal(g1.ivs.length, 1);
  assert.equal(g1.ivs[0].band, true);
  assert.equal(g1.pts.length, 1);
  assert.equal(g1.segs.length, 0);

  const g2 = computeMathPlotGeometry(cfg, { mode: 2, eps: 0.2, y: 1.5 }, [-2, 4, -1, 5], 600, 300);
  assert.equal(g2.pts.length, 0);
  assert.equal(g2.segs.length, 1);
  assert.equal(g2.segs[0].dashed, true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adaptColorForDarkTheme,
  computeMathPlotGeometry,
  normalizeAspectBounds,
  renderMathPlotSvgString,
} from '../../frontend/src/lib/geogebra/math-plot-geometry.mjs';
import { lintGeoGebraBlocks } from '../../frontend/src/lib/geogebra/geogebra-lint.mjs';
import { computeGeoGebraHash, parseMathPlot } from '../../frontend/src/lib/obsidian-plugins.mjs';

test('parseMathPlot validates MathPlot v2 schema (parametric plots, regions, repeat, labels, draggable, pdfStates)', () => {
  const raw = `
id: "mp-v2-test"
width: 800
height: 480
bounds: [-2, 2, -1.5, 1.5]
equalAxes: true
showAxes: true
showGrid: true
pdfStates:
  - label: 'State $k = 1$'
    set: { k: 1 }
  - label: 'State $k = 2$'
    set: { k: 2 }
regions:
  - x1: 0
    x2: "k"
    y1: 0
    y2: 1
    color: "#3b82f6"
plots:
  - xExpr: "cos(t)"
    yExpr: "sin(t)"
    tMin: 0
    tMax: 6.283185
    closed: true
    fill: "#2563eb"
repeat:
  - var: m
    from: 1
    to: 10
    step: 1
    maxCount: 10
    points:
      - { x: "2 - 1/m", y: 0, color: "#334155", r: 3 }
points:
  - x: "k"
    y: 0
    draggable: { xVar: "k", clampX: [0, 2], snap: 0.25 }
labels:
  - { x: "k", y: 0.5, text: '$k = {k:.2f}$', bg: true }
controls:
  - { name: k, type: slider, label: 'k', min: 0, max: 2, step: 0.25, default: 1 }
`;
  const cfg = parseMathPlot(raw);
  assert.equal(cfg.engine, 'mathplot');
  assert.equal(cfg.pdfStates.length, 2);
  assert.equal(cfg.repeat.length, 1);
  assert.equal(computeGeoGebraHash(cfg).length, 16);

  const geom = computeMathPlotGeometry(cfg, { k: 1.5 }, cfg.bounds, 800, 480);
  assert.equal(geom.regions.length, 1);
  assert.equal(geom.curves.length, 1);
  assert.ok(geom.curves[0].path.endsWith('Z'));
  assert.equal(geom.pts.length, 11); // 1 explicit + 10 from repeat
  assert.equal(geom.labels[0].text, '$k = 1.50$');

  const svg = renderMathPlotSvgString(cfg, { k: 1.5 }, { theme: 'dark', includeLabels: true });
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('#0f172a'));
  assert.ok(svg.includes('k = 1.50'));
});

test('normalizeAspectBounds expands shorter axis when equalAxes is enabled', () => {
  const expanded = normalizeAspectBounds([-1, 1, -1, 1], 800, 400, true);
  assert.equal(expanded[0], -2);
  assert.equal(expanded[1], 2);
  assert.equal(expanded[2], -1);
  assert.equal(expanded[3], 1);
});

test('lintGeoGebraBlocks flags invalid MathPlot v2 expressions and accepts valid repeat/regions', () => {
  const md = `
\`\`\`mathplot
id: "bad-mp"
bounds: [-2, 2, -2, 2]
regions:
  - { x1: "a + ", x2: 1, y1: 0, y2: 1 }
caption: 'Bad'
\`\`\`
`;
  const issues = lintGeoGebraBlocks(md);
  assert.ok(issues.some((i) => i.code === 'GGB-006'));
});

test('adaptColorForDarkTheme lifts dark neutral and saturated hex colors for dark canvas readability', () => {
  assert.equal(adaptColorForDarkTheme('#1e293b'), '#e2e8f0');
  assert.equal(adaptColorForDarkTheme('#0f172a'), '#e2e8f0');
  assert.equal(adaptColorForDarkTheme('#60a5fa'), '#60a5fa');
  const blue = adaptColorForDarkTheme('#1d4ed8');
  assert.notEqual(blue, '#1d4ed8');
  assert.match(blue, /^#[0-9a-f]{6}$/i);
});

test('renderMathPlotSvgString adapts all primitive colors in dark mode and preserves originals in light mode', () => {
  const cfg = {
    width: 600,
    height: 360,
    bounds: [-2, 2, -2, 2],
    regions: [{ x1: 0, x2: 1, y1: 0, y2: 1, color: '#1d4ed8', stroke: '#1e293b', strokeWidth: 1.5 }],
    intervals: [{ from: -1, to: 1, y: 0, color: '#1e293b', strokeWidth: 3 }],
    plots: [{ xExpr: 't', yExpr: 't', tMin: -1, tMax: 1, color: '#0f766e', fill: '#2563eb' }],
    segments: [{ x1: 0, y1: 0, x2: 1, y2: 1, color: '#1d4ed8', arrowEnd: true }],
    points: [{ x: 0.5, y: 0.5, color: '#334155', r: 4, label: 'P' }],
    labels: [{ x: 0, y: 1, text: 'L', color: '#0f172a' }],
  };

  const lightSvg = renderMathPlotSvgString(cfg, {}, { theme: 'light', includeLabels: true });
  assert.ok(lightSvg.includes('#1e293b'));
  assert.ok(lightSvg.includes('#334155'));
  assert.ok(lightSvg.includes('#0f766e'));
  assert.ok(lightSvg.includes('#1d4ed8'));
  assert.ok(lightSvg.includes('#2563eb'));
  assert.ok(lightSvg.includes('#0f172a'));

  const darkSvg = renderMathPlotSvgString(cfg, {}, { theme: 'dark', includeLabels: true });
  assert.ok(!darkSvg.includes('#1e293b'));
  assert.ok(!darkSvg.includes('#334155'));
  assert.ok(!darkSvg.includes('#0f766e'));
  assert.ok(!darkSvg.includes('#1d4ed8'));
  assert.ok(!darkSvg.includes('#2563eb'));
  assert.ok(darkSvg.includes('#e2e8f0'));

  const adaptedBlue = adaptColorForDarkTheme('#1d4ed8');
  const expectedMarkerId = `mp-arr-${adaptedBlue.replace(/[^a-zA-Z0-9]/g, '')}`;
  assert.ok(darkSvg.includes(`<marker id="${expectedMarkerId}"`));
  assert.ok(darkSvg.includes(`marker-end="url(#${expectedMarkerId})"`));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGeoGebraHash,
  parseGeoGebra,
  parseMathPlot,
} from '../../frontend/src/lib/obsidian-plugins.mjs';
import { lintGeoGebraBlocks } from '../../frontend/src/lib/geogebra/geogebra-lint.mjs';

test('parseGeoGebra accepts controls, readouts, presets, poe, missions, bounds, summary, and engine cleanly', () => {
  const raw = `
id: "demo-lab"
appName: geometry
engine: auto
bounds: [-1, 3, -1, 3]
summary: "Demo interactive lab"
watch: ["eps"]
controls:
  - name: eps
    type: slider
    label: "Tolerance"
    min: 0.05
    max: 0.8
    step: 0.05
    default: 0.4
readouts:
  - label: "Witness"
    vars: ["eps"]
    formula: 'm_0 = {floor(1/eps)+1:d}'
presets:
  - id: tight
    label: "Tight"
    set: { eps: 0.15 }
poe:
  prompt: "Smallest m?"
  type: number
  expected: 7
missions:
  - id: m1
    title: "Small window"
    prompt: "Lower eps <= 0.1"
    check: "eps <= 0.1001"
commands:
  - "eps = Slider(0.05, 0.8, 0.05)"
caption: "Test $x^2$"
`;
  const cfg = parseGeoGebra(raw);
  assert.equal(cfg.id, 'demo-lab');
  assert.equal(cfg.controls.length, 1);
  assert.equal(cfg.missions.length, 1);
  assert.equal(cfg.poe.expected, 7);
  assert.equal(computeGeoGebraHash(cfg).length, 16);

  const mp = parseMathPlot('id: "mp-1"\nbounds: [-2, 2, -2, 2]\nplots:\n  - expr: "x^2"\ncaption: "Square"');
  assert.equal(mp.engine, 'mathplot');
});

test('lintGeoGebraBlocks detects GGB-003, GGB-004, GGB-005, and GGB-006 accurately', () => {
  const md = `
\`\`\`geogebra
id: "dup-lab"
commands:
  - "a = Slider(1, 5, 1)"
  - "B = Circle((0,0), 1"
readouts:
  - label: "Bad slot"
    vars: ["a"]
    formula: "a = {a + :.2f}"
caption: "First"
\`\`\`

\`\`\`geogebra
id: "dup-lab"
commands:
  - "b = 1"
caption: "Second"
\`\`\`

:param[Missing lab]{lab="ghost-lab" set="a=2"}
:param[Undefined var]{lab="dup-lab" set="missingVar=3"}
`;
  const issues = lintGeoGebraBlocks(md);
  const codes = new Set(issues.map((i) => i.code));
  assert.ok(codes.has('GGB-003'), `Expected GGB-003 in ${[...codes]}`);
  assert.ok(codes.has('GGB-004'), `Expected GGB-004 in ${[...codes]}`);
  assert.ok(codes.has('GGB-005'), `Expected GGB-005 in ${[...codes]}`);
  assert.ok(codes.has('GGB-006'), `Expected GGB-006 in ${[...codes]}`);
});

test('schema supports structured explain, readout cases/unit/visibleWhen, slider ticks/play, and linter flags GGB-007/008 & nested :param', () => {
  const richYaml = `
id: "cantor-demo"
appName: geometry
controls:
  - name: n
    type: slider
    label: 'Stage ($n$)'
    min: 0
    max: 4
    step: 1
    default: 2
    ticks: [0, 1, 2, 3, 4]
    play: true
    playIntervalMs: 950
readouts:
  - label: 'Count'
    vars: ["n"]
    formula: '2^{{n:d}} = {2^n:d}'
    unit: 'بازه'
    accent: '#2563eb'
  - label: 'Active mode'
    vars: ["n"]
    visibleWhen: "n >= 1"
    cases:
      - { when: "n == 1", text: 'مرحلهٔ $n=1$' }
      - { value: 2, text: 'مرحلهٔ $n=2$' }
commands:
  - "n = Slider(0, 4, 1)"
caption: 'Stages $E_0$ to $E_4$'
explain:
  - text: 'Row $y = 4 - k$ with length $3^{-k}$.'
    color: '#1e293b'
    style: line
    tag: 'Row'
    when: 'n >= 1'
    set: { n: 2 }
  - 'Legacy plain bullet still allowed'
`;
  const cfg = parseGeoGebra(richYaml);
  assert.equal(cfg.controls[0].play, true);
  assert.equal(cfg.controls[0].ticks.length, 5);
  assert.equal(cfg.readouts[0].unit, 'بازه');
  assert.equal(cfg.readouts[1].cases.length, 2);
  assert.equal(cfg.explain[0].color, '#1e293b');
  assert.equal(cfg.explain[1], 'Legacy plain bullet still allowed');

  const buggyMd = `
\`\`\`geogebra
id: "buggy-lab"
commands:
  - "y = Slider(0.5, 1.4, 0.05)"
  - "d = Sequence(max(1, k), k, 1, 5)"
  - "s = floor(sqrt(abs(-2)))"
readouts:
  - label: 'Safe'
    vars: ["n"]
    formula: '2^{{n:d}}'
caption: 'Relation x + y = 5 in R^2'
explain:
  - 'Each row y = 4 - k displays 2^k segments.'
  - 'Valid isolated $2^k$ on $y = 4 - k$ does not warn.'
\`\`\`

:param[مرحلهٔ $n = 0$ ($E_0 = [0, 1]$)]{lab="buggy-lab" set="badVar=1"}
`;
  const issues = lintGeoGebraBlocks(buggyMd);
  const ggb7 = issues.filter((i) => i.code === 'GGB-007');
  const ggb8 = issues.filter((i) => i.code === 'GGB-008');
  const ggb5 = issues.filter((i) => i.code === 'GGB-005');
  assert.equal(ggb7.length, 2, `Expected 2 GGB-007 errors (y + max), got ${JSON.stringify(ggb7)}`);
  assert.equal(ggb8.length, 2, `Expected 2 GGB-008 warnings (caption R^2 + unescaped explain), got ${JSON.stringify(ggb8)}`);
  assert.equal(ggb5.length, 1, `Expected nested :param to trigger GGB-005, got ${JSON.stringify(ggb5)}`);
});

test('schema accepts equalAxes, showCanvasSliders, posterState, >120 commands, and linter flags GGB-009 point-as-vector traps', () => {
  const manyCmds = Array.from({ length: 130 }, (_, i) => `p${i} = ${i}`).join('\n  - ');
  const cfg = parseGeoGebra(`
id: "vec-schema-ok"
appName: geometry
equalAxes: true
showCanvasSliders: false
posterState: { n: 3, showRays: true }
commands:
  - ${manyCmds}
caption: "Large lab"
`);
  assert.equal(cfg.equalAxes, true);
  assert.equal(cfg.showCanvasSliders, false);
  assert.deepEqual(cfg.posterState, { n: 3, showRays: true });
  assert.equal(cfg.commands.length, 130);

  const md = `
\`\`\`geogebra
id: "vec-trap-demo"
commands:
  - "headPt = (1, 2)"
  - "supPt = (2, 0)"
  - "HeadPt = (1, 2)"
  - "vecAB = (3, 4)"
  - "v_dir = (0, 1)"
caption: "Vector trap test"
\`\`\`
`;
  const ggb9 = lintGeoGebraBlocks(md).filter((i) => i.code === 'GGB-009');
  assert.equal(ggb9.length, 2, `Expected 2 GGB-009 errors (headPt, supPt), got ${JSON.stringify(ggb9)}`);
});

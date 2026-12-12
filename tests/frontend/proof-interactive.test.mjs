import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProofGraph,
  computeDropHypothesisImpact,
  createParsonsShuffle,
  validateParsonsOrder,
} from '../../frontend/src/lib/proof-interactive.ts';

const SAMPLE_HYPS = [
  { id: 'H1', label: 'E bounded' },
  { id: 'H2', label: 'E closed' },
];

const SAMPLE_GOALS = [{ id: 'G', label: 'E compact' }];

const SAMPLE_STEPS = [
  {
    id: 'step-1',
    index: 0,
    title: 'Enclose E inside I',
    uses: ['H1'],
    proves: ['S1'],
    cites: ['theorem-k-cells-are-compact'],
    distractor: false,
  },
  {
    id: 'step-2',
    index: 1,
    title: 'Closed subset of compact I is compact',
    uses: ['H2', 'S1'],
    proves: ['G'],
    cites: ['closed-subsets-of-compact-sets'],
    distractor: false,
  },
  {
    id: 'step-3',
    index: 2,
    title: 'Distractor claim',
    uses: [],
    proves: [],
    cites: [],
    distractor: true,
    reason: 'Fails in infinite dimensions',
  },
];

test('buildProofGraph layers hypotheses, non-distractor steps, and goals cleanly', () => {
  const graph = buildProofGraph({
    hypotheses: SAMPLE_HYPS,
    steps: SAMPLE_STEPS,
    goals: SAMPLE_GOALS,
  });

  const ids = new Set(graph.nodes.map((n) => n.id));
  assert.equal(ids.has('H1'), true);
  assert.equal(ids.has('H2'), true);
  assert.equal(ids.has('step-1'), true);
  assert.equal(ids.has('step-2'), true);
  assert.equal(ids.has('step-3'), false, 'distractors must not enter DAG');
  assert.equal(ids.has('G'), true);

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('H1')?.layer, 0);
  assert.equal(byId.get('step-1')?.layer, 1);
  assert.equal(byId.get('step-2')?.layer, 2);
  assert.equal(byId.get('G')?.layer, 3);
  assert.equal(
    graph.edges.some((e) => e.from === 'step-1' && e.to === 'step-2' && e.claim === 'S1'),
    true,
  );
});

test('computeDropHypothesisImpact propagates transitive breakage without touching independent branch', () => {
  const graph = buildProofGraph({
    hypotheses: [
      { id: 'H1', label: 'H1' },
      { id: 'H2', label: 'H2' },
    ],
    steps: [
      { id: 's1', index: 0, title: 'Step 1', uses: ['H1'], proves: ['C1'], cites: [], distractor: false },
      { id: 's2', index: 1, title: 'Step 2', uses: ['C1'], proves: ['G1'], cites: [], distractor: false },
      { id: 's3', index: 2, title: 'Independent', uses: ['H2'], proves: ['G2'], cites: [], distractor: false },
    ],
    goals: [
      { id: 'G1', label: 'G1' },
      { id: 'G2', label: 'G2' },
    ],
  });

  const impact = computeDropHypothesisImpact(graph, 'H1');
  assert.deepEqual([...impact.affectedStepIds].sort(), ['s1', 's2']);
  assert.deepEqual([...impact.affectedGoalIds].sort(), ['G1']);
  assert.equal(impact.affectedStepIds.has('s3'), false);
  assert.equal(impact.affectedGoalIds.has('G2'), false);
});

test('createParsonsShuffle always changes order when >= 2 items', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const shuffled = createParsonsShuffle(items, 42);
  assert.equal(shuffled.length, 4);
  assert.notDeepEqual(
    shuffled.map((x) => x.id),
    items.map((x) => x.id),
  );
  assert.deepEqual(
    shuffled.map((x) => x.id).sort(),
    ['a', 'b', 'c', 'd'],
  );
});

test('validateParsonsOrder verifies sequence, intra-proof dependencies, and distractor exclusion', () => {
  // Exact valid submission
  const ok = validateParsonsOrder(
    [
      { id: 'step-1', excluded: false },
      { id: 'step-2', excluded: false },
      { id: 'step-3', excluded: true },
    ],
    SAMPLE_STEPS,
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.score, 3);
  assert.deepEqual(ok.misplacedIds, []);
  assert.deepEqual(ok.unexcludedDistractors, []);

  // Distractor left included + step order swapped
  const bad = validateParsonsOrder(
    [
      { id: 'step-2', excluded: false },
      { id: 'step-1', excluded: false },
      { id: 'step-3', excluded: false },
    ],
    SAMPLE_STEPS,
  );
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.misplacedIds, ['step-2']);
  assert.equal(bad.unexcludedDistractors.length, 1);
  assert.equal(bad.unexcludedDistractors[0].reason, 'Fails in infinite dimensions');

  // Linear fallback without proves -> uses links (Heine-Borel style)
  const linearSteps = [
    { id: 'a', index: 0, title: '1', uses: ['H1'], proves: [], cites: [], distractor: false },
    { id: 'b', index: 1, title: '2', uses: ['H1'], proves: [], cites: [], distractor: false },
    { id: 'c', index: 2, title: '3', uses: ['H1'], proves: ['G'], cites: [], distractor: false },
  ];
  const swappedLinear = validateParsonsOrder(
    [
      { id: 'b', excluded: false },
      { id: 'a', excluded: false },
      { id: 'c', excluded: false },
    ],
    linearSteps,
  );
  assert.equal(swappedLinear.valid, false);
  assert.deepEqual(swappedLinear.misplacedIds, ['a']);
});

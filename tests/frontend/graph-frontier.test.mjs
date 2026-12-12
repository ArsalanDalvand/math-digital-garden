import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLearningFrontier,
  estimatePathReadingMinutes,
} from '../../frontend/src/lib/graph/frontier.ts';

function makeNode(id, kind) {
  return {
    id,
    title: id,
    kind,
    kindLabel: kind,
    lightColor: '#000',
    darkColor: '#fff',
    shape: 'circle',
    level: 'L2_calc_basic',
    bookSlug: '',
    chapterSlug: '',
    rank: 0,
    x: 0,
    y: 0,
  };
}

function makeLink(sourceId, targetId, primaryRel = 'rel_requires') {
  return {
    source: makeNode(sourceId, 'concept'),
    target: makeNode(targetId, 'concept'),
    primaryRel,
    isTyped: true,
    bidirectional: false,
  };
}

test('computeLearningFrontier classifies completed, ready, locked nodes and selects bestNext', () => {
  const nodes = [
    makeNode('ax', 'axiom'),
    makeNode('def1', 'concept'),
    makeNode('thm1', 'assertion'),
    makeNode('thm2', 'assertion'),
  ];
  // thm1 requires ax; def1 requires ax; thm2 requires def1 & thm1
  const links = [
    makeLink('thm1', 'ax', 'rel_requires'),
    makeLink('def1', 'ax', 'rel_requires'),
    makeLink('thm2', 'def1', 'rel_requires'),
    makeLink('thm2', 'thm1', 'rel_requires'),
  ];

  // ax is read -> def1 and thm1 are ready; thm2 is locked
  const f = computeLearningFrontier(nodes, links, ['ax']);
  assert.equal(f.statusById.ax, 'completed');
  assert.equal(f.statusById.def1, 'ready');
  assert.equal(f.statusById.thm1, 'ready');
  assert.equal(f.statusById.thm2, 'locked');
  assert.equal(f.counts.completed, 1);
  assert.equal(f.counts.ready, 2);
  assert.equal(f.counts.locked, 1);
  assert.equal(f.bestNext?.id, 'def1'); // ties on unlocksCount broken by lower pedagogical tier (concept before assertion)
});

test('estimatePathReadingMinutes calculates total and remaining reading minutes', () => {
  const est = estimatePathReadingMinutes(
    [
      { nodeId: 'a', kind: 'concept' },
      { nodeId: 'b', kind: 'assertion' },
      { nodeId: 'c', kind: 'proof' },
    ],
    ['a'],
  );
  assert.equal(est.totalMinutes, 21); // 6 + 7 + 8
  assert.equal(est.remainingMinutes, 15); // 7 + 8
  assert.equal(est.totalCount, 3);
  assert.equal(est.remainingCount, 2);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { findNewlyUnlockedExercises } from '../../frontend/src/lib/exercise-unlocker.ts';

test('findNewlyUnlockedExercises surfaces unread problems whose prerequisites are now complete', () => {
  const nodes = [
    { id: 'c1', title: 'Concept 1', kind: 'concept' },
    { id: 'c2', title: 'Theorem 2', kind: 'assertion' },
    { id: 'ex-1', title: 'Exercise 1', kind: 'problem' },
    { id: 'ex-2', title: 'Exercise 2', kind: 'problem' },
  ];
  const edges = [
    { source: 'ex-1', target: 'c1', primaryRel: 'rel_requires', isTyped: true },
    { source: 'ex-1', target: 'c2', primaryRel: 'rel_applies_theorem', isTyped: true },
    { source: 'ex-2', target: 'c1', primaryRel: 'rel_requires', isTyped: true },
  ];

  // When only c1 is read, ex-2 unlocks, ex-1 waits for c2
  const afterC1 = findNewlyUnlockedExercises({
    newlyReadSlug: 'c1',
    readSlugs: ['c1'],
    nodes,
    edges,
  });
  assert.deepEqual(afterC1, [{ slug: 'ex-2', title: 'Exercise 2' }]);

  // Once c2 is read too, ex-1 unlocks
  const afterC2 = findNewlyUnlockedExercises({
    newlyReadSlug: 'c2',
    readSlugs: ['c1', 'c2'],
    nodes,
    edges,
  });
  assert.deepEqual(afterC2, [{ slug: 'ex-1', title: 'Exercise 1' }]);
});

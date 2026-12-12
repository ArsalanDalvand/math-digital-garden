import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARENA_CHALLENGES,
  evaluateArenaChoice,
  METRIC_ZOO_SPACES,
} from '../../frontend/src/lib/counterexample-arena.ts';

test('every Counterexample Arena challenge has at least one valid and one invalid space', () => {
  for (const ch of ARENA_CHALLENGES) {
    const valid = METRIC_ZOO_SPACES.filter((s) => ch.matches(s));
    const invalid = METRIC_ZOO_SPACES.filter((s) => !ch.matches(s));
    assert.ok(valid.length >= 1, `Challenge ${ch.id} should match >=1 counterexample`);
    assert.ok(invalid.length >= 1, `Challenge ${ch.id} should reject non-counterexamples`);
  }
});

test('evaluateArenaChoice validates correct and incorrect selections cleanly', () => {
  const heineBorel = ARENA_CHALLENGES.find((c) => c.id === 'closed-bounded-not-compact');
  assert.ok(heineBorel);
  assert.equal(evaluateArenaChoice(heineBorel, 'l2-basis', 'en').correct, true);
  assert.equal(evaluateArenaChoice(heineBorel, 'unit-closed', 'en').correct, false);
});

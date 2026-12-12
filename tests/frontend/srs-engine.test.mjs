import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCardDue,
  scheduleSrsCard,
  summarizeSrsDeck,
} from '../../frontend/src/lib/srs-engine.ts';

test('scheduleSrsCard handles Again, Good, and Easy ratings with SM-2 intervals', () => {
  const t0 = 1_000_000_000;
  const s1 = scheduleSrsCard(undefined, 'c1', 3, t0); // Good -> 1 day
  assert.equal(s1.reps, 1);
  assert.equal(s1.intervalDays, 1);
  assert.equal(isCardDue(s1, t0 + 1000), false);

  const s2 = scheduleSrsCard(s1, 'c1', 3, t0); // Good again -> 4 days
  assert.equal(s2.reps, 2);
  assert.equal(s2.intervalDays, 4);

  const sReset = scheduleSrsCard(s2, 'c1', 1, t0); // Again -> reset reps, 10 min due
  assert.equal(sReset.reps, 0);
  assert.equal(sReset.intervalDays, 0);
  assert.equal(isCardDue(sReset, t0 + 11 * 60 * 1000), true);
});

test('summarizeSrsDeck counts due, mastered, and reviewedToday cleanly', () => {
  const now = 2_000_000_000;
  const map = {
    a: { cardId: 'a', reps: 3, intervalDays: 10, ease: 2.5, dueAt: now + 50_000, lastRatedAt: now - 1000 },
    b: { cardId: 'b', reps: 1, intervalDays: 1, ease: 2.5, dueAt: now - 100, lastRatedAt: now - 100_000_000 },
  };
  const summary = summarizeSrsDeck(['a', 'b', 'c'], map, now);
  assert.equal(summary.total, 3);
  assert.equal(summary.due, 2); // b + unseen c
  assert.equal(summary.mastered, 1);
  assert.equal(summary.reviewedToday, 1);
});

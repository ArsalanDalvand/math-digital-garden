import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHeatmapCells,
  computeStudyAnalytics,
} from '../../frontend/src/lib/study-analytics.ts';

test('buildHeatmapCells creates 84 daily buckets with normalized heat levels', () => {
  const cells = buildHeatmapCells(
    { '2026-12-06': 7, '2026-12-05': 2, '2026-12-04': 1 },
    84,
    '2026-12-06',
  );
  assert.equal(cells.length, 84);
  assert.equal(cells[83].date, '2026-12-06');
  assert.equal(cells[83].level, 4);
  assert.equal(cells[82].level, 2);
  assert.equal(cells[81].level, 1);
  assert.equal(cells[0].level, 0);
});

test('computeStudyAnalytics summarizes read notes, solved exercises, CBM score, and streak', () => {
  const summary = computeStudyAnalytics({
    readSlugs: ['ordered-field-and-order-props', 'rudin-ch1-ex-01', 'rudin-ch2-ex-16'],
    cbmStore: {
      attempts: {
        q1: { quizId: 'q1', confidence: 'high', correct: true, points: 3, at: 1000 },
      },
    },
    activityDays: { '2026-12-06': 4, '2026-12-05': 2 },
    todayIso: '2026-12-06',
  });
  assert.equal(summary.readCount, 3);
  assert.equal(summary.solvedExercisesCount, 2);
  assert.equal(summary.cbmScore, 3);
  assert.equal(summary.streakDays, 2);
  assert.ok(summary.estimatedStudyMinutes >= 21);
});

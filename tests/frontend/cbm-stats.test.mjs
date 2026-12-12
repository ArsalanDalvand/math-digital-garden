import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCbmPoints,
  recordCbmAttempt,
  summarizeCbmCalibration,
} from '../../frontend/src/lib/cbm-stats.ts';

test('computeCbmPoints applies Gardner CBM asymmetric scoring cleanly', () => {
  assert.equal(computeCbmPoints('high', true), 3);
  assert.equal(computeCbmPoints('high', false), -6);
  assert.equal(computeCbmPoints('medium', true), 2);
  assert.equal(computeCbmPoints('medium', false), -2);
  assert.equal(computeCbmPoints('low', true), 1);
  assert.equal(computeCbmPoints('low', false), 0);
});

test('recordCbmAttempt and summarizeCbmCalibration aggregate buckets and overconfidence', () => {
  let store = { attempts: {} };
  store = recordCbmAttempt(store, 'q1', 'high', true, 1000);
  store = recordCbmAttempt(store, 'q2', 'high', false, 2000);
  store = recordCbmAttempt(store, 'q3', 'medium', true, 3000);

  const summary = summarizeCbmCalibration(store);
  assert.equal(summary.totalAttempts, 3);
  assert.equal(summary.totalScore, -1); // 3 - 6 + 2 = -1
  assert.equal(summary.overconfidentCount, 1);
  assert.equal(summary.buckets.high.total, 2);
  assert.equal(summary.buckets.high.accuracyPct, 50);
  assert.equal(summary.buckets.medium.accuracyPct, 100);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeForwardImpact } from '../../frontend/src/lib/forward-impact.ts';

test('computeForwardImpact aggregates downstream theorems/exercises sorted by relation priority', () => {
  const bySlug = new Map([
    [
      'lub-prop',
      {
        slug: 'lub-prop',
        kind: 'concept',
        lang: 'fa',
        reverseRelations: {
          rel_requires: ['archimedean', 'heine-borel'],
          rel_applies_theorem: ['ex-1-4'],
        },
        backlinks: ['roadmap-ch1', 'extra-note', 'lub-prop--en'],
      },
    ],
    ['archimedean', { slug: 'archimedean', kind: 'assertion', title_fa: 'خاصیت ارشمیدسی', lang: 'fa' }],
    ['heine-borel', { slug: 'heine-borel', kind: 'assertion', title_fa: 'هاینه–بورل', lang: 'fa' }],
    ['ex-1-4', { slug: 'ex-1-4', kind: 'problem', title_fa: 'تمرین ۱.۴', lang: 'fa' }],
    ['roadmap-ch1', { slug: 'roadmap-ch1', kind: 'roadmap', title_fa: 'نقشه راه', lang: 'fa' }],
    ['extra-note', { slug: 'extra-note', kind: 'concept', title_fa: 'یادداشت تکمیلی', lang: 'fa' }],
    ['lub-prop--en', { slug: 'lub-prop--en', kind: 'concept', title_en: 'LUB EN', lang: 'en' }],
  ]);

  const current = bySlug.get('lub-prop');
  assert.ok(current);
  const summary = computeForwardImpact(current, bySlug, 'fa', {
    assertion: { label: 'قضیه', color: '#2563eb' },
    problem: { label: 'مسئله', color: '#db2777' },
  }, 4);

  assert.equal(summary.total, 4);
  assert.equal(summary.theoremsCount, 2);
  assert.equal(summary.exercisesCount, 1);
  assert.equal(summary.conceptsCount, 1);
  assert.deepEqual(
    summary.items.map((i) => i.slug),
    ['archimedean', 'heine-borel', 'ex-1-4', 'extra-note'],
  );
  assert.equal(summary.items[0].relationLabel, 'پیش‌نیاز برای');
  assert.equal(summary.items[2].relationLabel, 'کاربرد در حل');
});

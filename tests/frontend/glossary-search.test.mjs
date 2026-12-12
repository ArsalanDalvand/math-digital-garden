import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeGlossaryText,
  searchGlossaryEntries,
} from '../../frontend/src/lib/glossary-search.ts';

const SAMPLE = [
  { letter: 'c', en: 'compact set', ims_fa: 'مجموعهٔ فشرده', encyclopedia_fa: '', member_suggested_fa: '' },
  { letter: 'c', en: 'compact', ims_fa: 'فشرده', encyclopedia_fa: '', member_suggested_fa: '' },
  { letter: 'c', en: 'connected space', ims_fa: 'فضای همبند', encyclopedia_fa: 'فضاي همبند', member_suggested_fa: '' },
  { letter: 'b', en: 'bounded set', ims_fa: 'مجموعهٔ کران‌دار', encyclopedia_fa: '', member_suggested_fa: '' },
];

test('normalizeGlossaryText normalizes Arabic/Persian variants and whitespace', () => {
  assert.equal(normalizeGlossaryText('  فضاي\u200c همبند  '), 'فضای همبند');
});

test('searchGlossaryEntries ranks exact matches first and filters by letter', () => {
  const res = searchGlossaryEntries(SAMPLE, { q: 'compact' });
  assert.equal(res.total, 2);
  assert.equal(res.items[0].en, 'compact');
  assert.equal(res.items[1].en, 'compact set');

  const letterRes = searchGlossaryEntries(SAMPLE, { letter: 'b' });
  assert.equal(letterRes.total, 1);
  assert.equal(letterRes.items[0].en, 'bounded set');
});

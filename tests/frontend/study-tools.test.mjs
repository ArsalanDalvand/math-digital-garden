import assert from 'node:assert/strict';
import test from 'node:test';

import { findNoteNeighbors } from '../../frontend/src/lib/note-pager.mjs';
import {
  buildBookRoadmap,
  buildChapterGuide,
  extractSectionCode,
} from '../../frontend/src/lib/roadmap-builder.mjs';
import { buildSearchFilterHref, formatSearchSnippetHtml } from '../../frontend/src/lib/search-format.mjs';
import { cataloguePageHref } from '../../frontend/src/lib/catalogue-pagination.mjs';
import {
  STUDY_RESUME_STORAGE_KEY,
  STUDY_STORAGE_KEY,
  computeSubtreeStudyStats,
  estimateReadingMinutes,
  markStudySlugRead,
  normalizeStudyState,
  parseResumeState,
  parseStudyState,
  recordResumeEntry,
  toggleStudySlug,
} from '../../frontend/src/lib/study-state.mjs';

test('study state normalizes, parses safely, and toggles read/bookmarked slugs immutably', () => {
  assert.equal(STUDY_STORAGE_KEY, 'garden-study-progress-v1');
  assert.deepEqual(normalizeStudyState(null), { read: [], bookmarked: [] });
  assert.deepEqual(parseStudyState('{bad-json'), { read: [], bookmarked: [] });

  const initial = parseStudyState(
    JSON.stringify({
      read: ['heine-borel', 'heine-borel', ' ', 42],
      bookmarked: ['cantor-set'],
    }),
  );
  assert.deepEqual(initial, { read: ['heine-borel'], bookmarked: ['cantor-set'] });

  const toggledOn = toggleStudySlug(initial, 'read', 'bolzano-weierstrass');
  assert.equal(toggledOn.active, true);
  assert.deepEqual(toggledOn.nextState.read, ['heine-borel', 'bolzano-weierstrass']);
  assert.deepEqual(initial.read, ['heine-borel']);

  const toggledOff = toggleStudySlug(toggledOn.nextState, 'read', 'heine-borel');
  assert.equal(toggledOff.active, false);
  assert.deepEqual(toggledOff.nextState.read, ['bolzano-weierstrass']);
});

test('computeSubtreeStudyStats counts nested leaves and decode failures safely', () => {
  const tree = [
    {
      label: 'فشردگی',
      items: [
        { label: 'قضیه هاینه-بورل', link: '/notes/heine-borel' },
        { label: 'قضیه وایرشتراس', link: '/notes/weierstrass' },
      ],
    },
    { label: 'مجموعه کانتور', link: '/notes/cantor-set' },
  ];
  const stats = computeSubtreeStudyStats(
    tree,
    new Set(['heine-borel', 'cantor-set']),
    new Set(['cantor-set']),
    (href) => (href?.startsWith('/notes/') ? href.slice('/notes/'.length) : ''),
  );
  assert.deepEqual(stats, { total: 3, read: 2, bookmarked: 1 });
});

test('note pager skips embedded skipInPager proofs while keeping direct proof URLs navigable', () => {
  const tree = [
    {
      label: 'فصل ۸',
      items: [
        { label: 'قضیه هاینه-بورل', link: '/notes/heine-borel' },
        { label: 'برهان قضیه هاینه-بورل', link: '/notes/proof-heine-borel', skipInPager: true },
        { label: 'قضیه وایرشتراس', link: '/notes/weierstrass' },
      ],
    },
  ];

  const fromHB = findNoteNeighbors(tree, 'heine-borel');
  assert.equal(fromHB.prev, null);
  assert.equal(fromHB.next?.link, '/notes/weierstrass');

  const fromW = findNoteNeighbors(tree, 'weierstrass');
  assert.equal(fromW.prev?.link, '/notes/heine-borel');
  assert.equal(fromW.next, null);

  // Direct visit to standalone proof URL still resolves nearest real neighbors cleanly.
  const fromProof = findNoteNeighbors(tree, 'proof-heine-borel');
  assert.equal(fromProof.prev?.link, '/notes/heine-borel');
  assert.equal(fromProof.next?.link, '/notes/weierstrass');
});

test('search filter and pagination helpers preserve lang parameter', () => {
  const href = buildSearchFilterHref(
    { q: '۲.۴۱', book: 'baby-rudin', kind: 'assertion', lang: 'fa' },
    'kind',
  );
  const parsed = new URL(href, 'http://localhost');
  assert.equal(parsed.searchParams.get('q'), '۲.۴۱');
  assert.equal(parsed.searchParams.get('book'), 'baby-rudin');
  assert.equal(parsed.searchParams.get('lang'), 'fa');
  assert.equal(parsed.searchParams.get('kind'), null);

  const pageHref = cataloguePageHref('۲.۴۱', '', 2, { book: 'baby-rudin', lang: 'en' });
  const pageUrl = new URL(pageHref, 'http://localhost');
  assert.equal(pageUrl.searchParams.get('lang'), 'en');
  assert.equal(pageUrl.searchParams.get('book'), 'baby-rudin');
});

test('search snippet formatter strips UMKO directives and renders inline KaTeX formulas', () => {
  const raw =
    ':::abstract[هدف آزمایشگاه] اگر :hyp[$\\forall x \\exists y (x + y = 5)$]{#H1} برقرار باشد، مقدار واقعی را بیابید. :::';
  const html = formatSearchSnippetHtml(raw, 'مقدار واقعی');
  assert.doesNotMatch(html, /:::abstract/);
  assert.doesNotMatch(html, /:hyp\[/);
  assert.match(html, /class="katex"/);
  assert.match(html, /<mark class="search-hit">مقدار واقعی<\/mark>/);
});

test('note pager computes effective index excluding skipInPager proofs plus chapter trail metadata', () => {
  const tree = [
    {
      label: 'اصول آنالیز ریاضی (رودین)',
      items: [
        {
          label: 'فصل ۱',
          items: [{ label: 'درسنامه ۱', link: '/notes/ch1-handout' }],
        },
        {
          label: 'فصل ۲',
          items: [
            { label: 'درسنامه ۲', link: '/notes/ch2-handout' },
            {
              label: 'فشردگی',
              items: [
                { label: 'قضیه اول', link: '/notes/thm-1' },
                { label: 'برهان اول', link: '/notes/proof-1', skipInPager: true },
                { label: 'قضیه دوم', link: '/notes/thm-2' },
              ],
            },
          ],
        },
      ],
    },
  ];

  const nav = findNoteNeighbors(tree, 'thm-2');
  assert.equal(nav.bookLabel, 'اصول آنالیز ریاضی (رودین)');
  assert.equal(nav.chapterLabel, 'فصل ۲');
  assert.equal(nav.groupLabel, 'فشردگی');
  assert.equal(nav.index, 3);
  assert.equal(nav.total, 4);
  assert.equal(nav.chapterIndex, 2);
  assert.equal(nav.chapterTotal, 3);
  assert.equal(nav.bookEntrySlug, 'ch1-handout');
  assert.equal(nav.chapterEntrySlug, 'ch2-handout');
});

test('markStudySlugRead, estimateReadingMinutes, and resume state helpers behave safely', () => {
  const base = { read: ['a'], bookmarked: [] };
  const first = markStudySlugRead(base, 'b');
  assert.equal(first.added, true);
  assert.deepEqual(first.nextState.read, ['a', 'b']);

  const repeat = markStudySlugRead(first.nextState, 'b');
  assert.equal(repeat.added, false);
  assert.deepEqual(repeat.nextState.read, ['a', 'b']);

  const md = [
    '---',
    'title: "Test"',
    '---',
    '```geogebra',
    'lots of ignored commands here '.repeat(40),
    '```',
    'یک دو سه '.repeat(120),
    '$$x^2 + y^2 = r^2$$',
  ].join('\n');
  const mins = estimateReadingMinutes(md);
  assert.equal(mins >= 2 && mins <= 4, true);

  assert.equal(STUDY_RESUME_STORAGE_KEY, 'garden-study-resume-v1');
  assert.deepEqual(parseResumeState('{bad'), { latest: null, byBook: {} });
  const nextResume = recordResumeEntry(parseResumeState(null), {
    slug: 'heine-borel-theorem-rk',
    title: 'قضیهٔ هاینه–بورل',
    bookSlug: 'baby-rudin',
    bookLabel: 'اصول آنالیز ریاضی',
    chapterLabel: 'فصل ۲',
    nextSlug: 'bolzano-weierstrass-theorem-rk',
    nextTitle: 'قضیهٔ وایرشتراس',
    index: 30,
    total: 46,
    updatedAt: 12345,
  });
  assert.equal(nextResume.latest?.slug, 'heine-borel-theorem-rk');
  assert.equal(nextResume.byBook['baby-rudin']?.nextSlug, 'bolzano-weierstrass-theorem-rk');
});

test('buildBookRoadmap extracts structured chapters, filters skipInPager proofs, and classifies buckets', () => {
  const tree = [
    {
      label: 'اصول آنالیز ریاضی (رودین)',
      items: [
        { label: 'نقشهٔ راه', link: '/notes/rudin-overview' },
        {
          label: 'فصل ۱',
          items: [
            { label: 'درسنامهٔ فصل ۱', link: '/notes/ch1-handout' },
            { label: 'میدان مرتب', link: '/notes/ordered-field' },
            { label: 'تمرین‌های فصل ۱', link: '/notes/ch1-exercises-hub' },
          ],
        },
        {
          label: 'فصل ۲',
          items: [
            {
              label: 'فشردگی',
              items: [
                { label: 'قضیه هاینه–بورل', link: '/notes/theorem-heine-borel' },
                { label: 'برهان هاینه–بورل', link: '/notes/proof-heine-borel', skipInPager: true },
                { label: 'آزمایشگاه بصری', link: '/notes/open-cover-lab' },
                { label: 'آزمون شبیه‌ساز', link: '/notes/ch08-mock-midterm-exam' },
              ],
            },
          ],
        },
      ],
    },
  ];
  const bySlug = new Map([
    ['ch1-handout', { slug: 'ch1-handout', title_fa: 'درسنامهٔ فصل ۱', kind: 'collection', subtype: 'chapter_handout' }],
    ['ordered-field', { slug: 'ordered-field', title_fa: '۱.۱۷–۱.۱۸ — میدان مرتب', kind: 'concept', subtype: 'structure' }],
    ['ch1-exercises-hub', { slug: 'ch1-exercises-hub', title_fa: 'تمرین‌های فصل ۱', kind: 'collection', subtype: 'problem_set' }],
    ['theorem-heine-borel', { slug: 'theorem-heine-borel', title_fa: '۲.۴۱ — قضیهٔ هاینه–بورل', kind: 'assertion', subtype: 'theorem' }],
    ['open-cover-lab', { slug: 'open-cover-lab', title_fa: 'آزمایشگاه پوشش باز', kind: 'visual_lab', subtype: 'geogebra_2d' }],
    ['ch08-mock-midterm-exam', { slug: 'ch08-mock-midterm-exam', title_fa: 'آزمون شبیه‌ساز', kind: 'problem', subtype: 'exam_mcq' }],
    ['rudin-ch1-ex-01', { slug: 'rudin-ch1-ex-01', title_fa: 'تمرین ۱.۱', kind: 'problem', subtype: 'university_proof' }],
  ]);

  tree[0].items[1].items.push({ label: 'تمرین ۱.۱', link: '/notes/rudin-ch1-ex-01' });

  const roadmap = buildBookRoadmap(tree, 'rudin-overview', bySlug, 'fa');
  assert.equal(roadmap.chapters.length, 2);
  // Handout, exercise hub, and individual problems are separated out of the theory timeline
  assert.equal(roadmap.totalCount, 4);
  assert.equal(roadmap.quickLinks.allSlugs.includes('rudin-overview'), false);
  assert.equal(roadmap.quickLinks.allSlugs.includes('ch1-handout'), false);
  assert.equal(roadmap.quickLinks.allSlugs.includes('ch1-exercises-hub'), false);
  assert.equal(roadmap.quickLinks.allSlugs.includes('rudin-ch1-ex-01'), false);
  assert.equal(roadmap.quickLinks.allSlugs.includes('proof-heine-borel'), false);
  assert.deepEqual(roadmap.trackSlugs.exercise, ['rudin-ch1-ex-01']);
  assert.equal(roadmap.quickLinks.startSlug, 'ch1-handout');
  assert.equal(roadmap.quickLinks.examSlug, 'ch08-mock-midterm-exam');
  assert.equal(roadmap.quickLinks.exercisesSlug, 'ch1-exercises-hub');
  assert.deepEqual(roadmap.bucketCounts, { theory: 2, lab: 1, exam: 1, exercise: 0 });

  assert.deepEqual(extractSectionCode('۲.۴۱ — قضیهٔ هاینه–بورل'), {
    code: '۲.۴۱',
    cleanTitle: 'قضیهٔ هاینه–بورل',
  });

  const guide = buildChapterGuide(tree, 'ch1-handout', bySlug, 'fa');
  assert.equal(guide.chapterLabel, 'فصل ۱');
  assert.equal(guide.exercisesSlug, 'ch1-exercises-hub');
  assert.equal(guide.allSlugs.includes('ordered-field'), true);
});


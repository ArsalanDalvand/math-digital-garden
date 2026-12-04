import { localizedNoteTitle } from './pipeline/wikilink-utils.mjs';
import { UMKO_KINDS } from './umko.mjs';

/**
 * @typedef {{
 *   slug: string;
 *   title: string;
 *   code: string;
 *   cleanTitle: string;
 *   kind: string;
 *   subtype: string;
 *   kindLabel: string;
 *   kindColor: string;
 *   filterBucket: 'theory' | 'lab' | 'exam' | 'exercise';
 * }} RoadmapItem
 */

/**
 * Extract note slug from a `/notes/<slug>` path.
 * @param {string | undefined} link
 * @returns {string}
 */
function slugFromLink(link) {
  if (!link || !link.startsWith('/notes/')) return '';
  const raw = link.slice('/notes/'.length).split('#')[0] ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Split leading section code like `۱.۱–۱.۲ — Title` or `2.31-2.32 — Title` into `{ code, cleanTitle }`.
 * @param {string} title
 * @returns {{ code: string; cleanTitle: string }}
 */
export function extractSectionCode(title) {
  const trimmed = String(title || '').trim();
  const match =
    /^([۰-۹0-9]+(?:[.٫][۰-۹0-9]+)*(?:(?:\s*[–—\-]\s*|\s*(?:و|&)\s*)[۰-۹0-9]+(?:[.٫][۰-۹0-9]+)*)*)\s*[—–]\s+(.+)$/.exec(
      trimmed,
    );
  if (!match) {
    return { code: '', cleanTitle: trimmed };
  }
  return { code: match[1].trim(), cleanTitle: match[2].trim() };
}

/**
 * Classify a note into a roadmap filter bucket for students.
 * @param {string} slug
 * @param {string} kind
 * @param {string} subtype
 * @returns {'theory' | 'lab' | 'exam' | 'exercise'}
 */
export function classifyRoadmapBucket(slug, kind, subtype) {
  if (kind === 'visual_lab' || kind === 'algorithm' || kind === 'code_kernel') {
    return 'lab';
  }
  if (
    kind === 'pitfall' ||
    kind === 'counterexample' ||
    slug.includes('cheatsheet') ||
    slug.includes('mock-midterm')
  ) {
    return 'exam';
  }
  if (
    kind === 'problem' ||
    kind === 'solution' ||
    subtype === 'problem_set' ||
    slug.includes('exercises-hub')
  ) {
    return 'exercise';
  }
  return 'theory';
}

/**
 * Build a leaf item record enriched with UMKO kind metadata, section code, and filter bucket.
 * @param {{ label?: string; link?: string; skipInPager?: boolean }} leaf
 * @param {Map<string, any>} bySlug
 * @param {'fa' | 'en'} lang
 * @returns {RoadmapItem | null}
 */
function buildLeafItem(leaf, bySlug, lang) {
  const slug = slugFromLink(leaf.link);
  if (!slug || leaf.skipInPager) return null;
  const note = bySlug.get(slug);
  const kind = typeof note?.kind === 'string' ? note.kind : '';
  const subtype = typeof note?.subtype === 'string' ? note.subtype : '';
  const kinds = /** @type {Record<string, { label: string; en?: string; color: string }>} */ (UMKO_KINDS);
  const k = kind ? kinds[kind] : undefined;
  const title = note ? localizedNoteTitle(note, lang) : String(leaf.label ?? slug);
  const { code, cleanTitle } = extractSectionCode(title);
  const kindLabel = k ? (lang === 'en' ? k.en || kind : k.label) : '';
  const kindColor = k?.color ?? 'var(--primary)';
  return {
    slug,
    title,
    code,
    cleanTitle,
    kind,
    subtype,
    kindLabel,
    kindColor,
    filterBucket: classifyRoadmapBucket(slug, kind, subtype),
  };
}

/**
 * Collect leaves recursively under a folder node, keeping optional sub-folder stage labels.
 * @param {any[]} items
 * @param {string} currentSlug
 * @param {Map<string, any>} bySlug
 * @param {'fa' | 'en'} lang
 */
function collectRawStages(items, currentSlug, bySlug, lang) {
  /** @type {Array<{ label: string; items: RoadmapItem[] }>} */
  const stages = [];
  /** @type {RoadmapItem[]} */
  let looseBefore = [];
  /** @type {RoadmapItem[]} */
  const allCollected = [];

  for (const child of items ?? []) {
    if (Array.isArray(child.items)) {
      if (looseBefore.length > 0) {
        stages.push({ label: '', items: looseBefore });
        looseBefore = [];
      }
      /** @type {RoadmapItem[]} */
      const subItems = [];
      for (const grand of child.items) {
        if (Array.isArray(grand.items)) {
          for (const nested of grand.items) {
            const built = buildLeafItem(nested, bySlug, lang);
            if (built && built.slug !== currentSlug) {
              subItems.push(built);
              allCollected.push(built);
            }
          }
        } else {
          const built = buildLeafItem(grand, bySlug, lang);
          if (built && built.slug !== currentSlug) {
            subItems.push(built);
            allCollected.push(built);
          }
        }
      }
      if (subItems.length > 0) {
        stages.push({ label: String(child.label ?? ''), items: subItems });
      }
    } else {
      const built = buildLeafItem(child, bySlug, lang);
      if (built && built.slug !== currentSlug) {
        looseBefore.push(built);
        allCollected.push(built);
      }
    }
  }

  if (looseBefore.length > 0) {
    stages.push({ label: '', items: looseBefore });
  }

  return { stages, allCollected };
}

/**
 * Build structured chapter entry for Book Roadmaps, separating individual exercise problems
 * into `exerciseSlugs` and excluding duplicate shortcut items (handout & exercise hub) from stages.
 * @param {string} label
 * @param {any[]} items
 * @param {string} currentSlug
 * @param {Map<string, any>} bySlug
 * @param {'fa' | 'en'} lang
 */
function buildChapterEntry(label, items, currentSlug, bySlug, lang) {
  const { stages: rawStages, allCollected } = collectRawStages(items, currentSlug, bySlug, lang);

  const handout = allCollected.find((i) => i.subtype === 'chapter_handout');
  const exercisesHub = allCollected.find(
    (i) => i.subtype === 'problem_set' || i.slug.includes('exercises-hub'),
  );
  const exam = allCollected.find(
    (i) => i.slug.includes('cheatsheet') || i.slug.includes('mock-midterm'),
  );

  const shortcutExclude = new Set(
    [handout?.slug, exercisesHub?.slug].filter((s) => Boolean(s)),
  );
  const isIndividualExercise = (/** @type {RoadmapItem} */ item) =>
    item.kind === 'problem' && !item.slug.includes('mock-midterm');

  /** @type {Array<{ label: string; items: RoadmapItem[] }>} */
  const stages = [];
  /** @type {string[]} */
  const visibleSlugs = [];
  /** @type {string[]} */
  const theorySlugs = [];
  /** @type {string[]} */
  const specialSlugs = [];
  /** @type {string[]} */
  const exerciseSlugs = [];
  /** @type {string[]} */
  const chapterAllSlugs = [];

  for (const item of allCollected) {
    chapterAllSlugs.push(item.slug);
    if (isIndividualExercise(item)) {
      exerciseSlugs.push(item.slug);
    } else if (item.filterBucket === 'lab' || item.filterBucket === 'exam') {
      specialSlugs.push(item.slug);
    } else if (item.slug !== exercisesHub?.slug) {
      theorySlugs.push(item.slug);
    }
  }

  for (const st of rawStages) {
    const filtered = st.items.filter(
      (item) => !shortcutExclude.has(item.slug) && !isIndividualExercise(item),
    );
    if (filtered.length > 0) {
      stages.push({ label: st.label, items: filtered });
      for (const item of filtered) visibleSlugs.push(item.slug);
    }
  }

  return {
    label,
    stages,
    allSlugs: visibleSlugs,
    chapterAllSlugs,
    theorySlugs,
    specialSlugs,
    exerciseSlugs,
    totalCount: visibleSlugs.length,
    handoutSlug: handout?.slug || '',
    exercisesSlug: exercisesHub?.slug || '',
    examSlug: exam?.slug || '',
  };
}

/**
 * Recursively check if a folder subtree contains a given note slug.
 * @param {any[]} items
 * @param {string} targetSlug
 * @returns {boolean}
 */
function branchContainsSlug(items, targetSlug) {
  for (const item of items ?? []) {
    if (Array.isArray(item.items)) {
      if (branchContainsSlug(item.items, targetSlug)) return true;
    } else if (slugFromLink(item.link) === targetSlug) {
      return true;
    }
  }
  return false;
}

/**
 * Build structured, filterable chapter & stage roadmap data for a `subtype: roadmap` note
 * from the active book's folder tree.
 * @param {any[]} tree
 * @param {string} currentSlug
 * @param {Map<string, any>} bySlug
 * @param {'fa' | 'en'} [noteLang]
 */
export function buildBookRoadmap(tree, currentSlug, bySlug, noteLang = 'fa') {
  const lang = noteLang === 'en' ? 'en' : 'fa';
  const empty = {
    bookLabel: '',
    chapters: /** @type {ReturnType<typeof buildChapterEntry>[]} */ ([]),
    totalCount: 0,
    bucketCounts: { theory: 0, lab: 0, exam: 0, exercise: 0 },
    trackSlugs: {
      theory: /** @type {string[]} */ ([]),
      exercise: /** @type {string[]} */ ([]),
      special: /** @type {string[]} */ ([]),
    },
    quickLinks: {
      startSlug: '',
      examSlug: '',
      exercisesSlug: '',
      allSlugs: /** @type {string[]} */ ([]),
    },
  };

  if (!Array.isArray(tree) || !currentSlug) return empty;
  const branch = tree.find(
    (b) => Array.isArray(b.items) && branchContainsSlug(b.items, currentSlug),
  );
  if (!branch) return empty;

  /** @type {ReturnType<typeof buildChapterEntry>[]} */
  const chapters = [];
  /** @type {RoadmapItem[]} */
  const standaloneItems = [];

  for (const entry of branch.items) {
    if (Array.isArray(entry.items)) {
      const ch = buildChapterEntry(String(entry.label ?? ''), entry.items, currentSlug, bySlug, lang);
      if (ch.totalCount > 0 || ch.exerciseSlugs.length > 0 || ch.handoutSlug) {
        chapters.push(ch);
      }
    } else {
      const built = buildLeafItem(entry, bySlug, lang);
      if (built && built.slug !== currentSlug) standaloneItems.push(built);
    }
  }

  if (standaloneItems.length > 0) {
    chapters.unshift({
      label: lang === 'en' ? 'Foundational Reference' : 'مبانی و قراردادهای مرجع',
      stages: [{ label: '', items: standaloneItems }],
      allSlugs: standaloneItems.map((i) => i.slug),
      chapterAllSlugs: standaloneItems.map((i) => i.slug),
      theorySlugs: standaloneItems.map((i) => i.slug),
      specialSlugs: [],
      exerciseSlugs: [],
      totalCount: standaloneItems.length,
      handoutSlug: '',
      exercisesSlug: '',
      examSlug: '',
    });
  }

  /** @type {string[]} */
  const allVisibleSlugs = [];
  /** @type {string[]} */
  const trackTheory = [];
  /** @type {string[]} */
  const trackExercise = [];
  /** @type {string[]} */
  const trackSpecial = [];
  const bucketCounts = { theory: 0, lab: 0, exam: 0, exercise: 0 };

  for (const ch of chapters) {
    for (const s of ch.allSlugs) allVisibleSlugs.push(s);
    for (const s of ch.theorySlugs) trackTheory.push(s);
    for (const s of ch.exerciseSlugs) trackExercise.push(s);
    for (const s of ch.specialSlugs) trackSpecial.push(s);
    for (const st of ch.stages) {
      for (const item of st.items) {
        bucketCounts[item.filterBucket] += 1;
      }
    }
  }

  const firstContentChapter = chapters.find((c) => c.handoutSlug || c.allSlugs.length > 0);
  const startSlug = firstContentChapter?.handoutSlug || allVisibleSlugs[0] || '';
  const examSlug = [...chapters].reverse().find((c) => c.examSlug)?.examSlug || '';
  const exercisesSlug = [...chapters].reverse().find((c) => c.exercisesSlug)?.exercisesSlug || '';

  return {
    bookLabel: String(branch.label ?? ''),
    chapters,
    totalCount: allVisibleSlugs.length,
    bucketCounts,
    trackSlugs: {
      theory: [...new Set(trackTheory)],
      exercise: [...new Set(trackExercise)],
      special: [...new Set(trackSpecial)],
    },
    quickLinks: {
      startSlug,
      examSlug,
      exercisesSlug,
      allSlugs: allVisibleSlugs,
    },
  };
}

/**
 * Build horizontal stage stepper data for a `subtype: chapter_handout` page from its chapter subtree.
 * @param {any[]} tree
 * @param {string} currentSlug
 * @param {Map<string, any>} bySlug
 * @param {'fa' | 'en'} [noteLang]
 */
export function buildChapterGuide(tree, currentSlug, bySlug, noteLang = 'fa') {
  const lang = noteLang === 'en' ? 'en' : 'fa';
  const empty = {
    bookLabel: '',
    chapterLabel: '',
    stages: /** @type {Array<{ label: string; slugs: string[]; firstSlug: string }>} */ ([]),
    allSlugs: /** @type {string[]} */ ([]),
    exercisesSlug: '',
    examSlug: '',
  };

  if (!Array.isArray(tree) || !currentSlug) return empty;
  const branch = tree.find(
    (b) => Array.isArray(b.items) && branchContainsSlug(b.items, currentSlug),
  );
  if (!branch) return empty;

  const chNode = branch.items.find(
    (/** @type {any} */ entry) =>
      Array.isArray(entry.items) && branchContainsSlug(entry.items, currentSlug),
  );
  if (!chNode) return empty;

  const { stages: rawStages, allCollected } = collectRawStages(
    chNode.items,
    currentSlug,
    bySlug,
    lang,
  );
  const exercisesHub = allCollected.find(
    (i) => i.subtype === 'problem_set' || i.slug.includes('exercises-hub'),
  );
  const exam = allCollected.find(
    (i) => i.slug.includes('cheatsheet') || i.slug.includes('mock-midterm'),
  );

  const stages = rawStages
    .map((st, idx) => {
      const cleanItems = st.items.filter((i) => i.slug !== currentSlug);
      return {
        label:
          st.label ||
          (lang === 'en' ? `Section ${idx + 1}` : `بخش ${(idx + 1).toLocaleString('fa-IR')}`),
        slugs: cleanItems.map((i) => i.slug),
        firstSlug: cleanItems[0]?.slug || '',
      };
    })
    .filter((st) => st.slugs.length > 0);

  const allSlugs = allCollected
    .filter((i) => i.slug !== currentSlug)
    .map((i) => i.slug);

  return {
    bookLabel: String(branch.label ?? ''),
    chapterLabel: String(chNode.label ?? ''),
    stages,
    allSlugs,
    exercisesSlug: exercisesHub?.slug || '',
    examSlug: exam?.slug || '',
  };
}

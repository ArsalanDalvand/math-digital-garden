export const STUDY_STORAGE_KEY = 'garden-study-progress-v1';
export const STUDY_RESUME_STORAGE_KEY = 'garden-study-resume-v1';

/**
 * @typedef {{ read: string[]; bookmarked: string[] }} StudyProgressState
 */

/** @param {unknown} raw @returns {StudyProgressState} */
export function normalizeStudyState(raw) {
  if (!raw || typeof raw !== 'object') {
    return { read: [], bookmarked: [] };
  }
  const obj = /** @type {{ read?: unknown; bookmarked?: unknown }} */ (raw);
  /** @param {unknown} val @returns {string[]} */
  const cleanList = (val) =>
    Array.isArray(val)
      ? [...new Set(val.filter((item) => typeof item === 'string' && item.trim()).map((s) => s.trim()))]
      : [];
  return {
    read: cleanList(obj.read),
    bookmarked: cleanList(obj.bookmarked),
  };
}

/** @param {string | null | undefined} jsonStr @returns {StudyProgressState} */
export function parseStudyState(jsonStr) {
  if (!jsonStr || typeof jsonStr !== 'string') return { read: [], bookmarked: [] };
  try {
    return normalizeStudyState(JSON.parse(jsonStr));
  } catch {
    return { read: [], bookmarked: [] };
  }
}

/**
 * Toggle `slug` in either `read` or `bookmarked` without mutating the input state.
 * @param {StudyProgressState} state
 * @param {'read' | 'bookmarked'} listKey
 * @param {string} slug
 * @returns {{ nextState: StudyProgressState; active: boolean }}
 */
export function toggleStudySlug(state, listKey, slug) {
  const norm = normalizeStudyState(state);
  const cleanSlug = typeof slug === 'string' ? slug.trim() : '';
  if (!cleanSlug) return { nextState: norm, active: false };
  const current = new Set(norm[listKey]);
  const willActivate = !current.has(cleanSlug);
  if (willActivate) current.add(cleanSlug);
  else current.delete(cleanSlug);
  return {
    nextState: {
      ...norm,
      [listKey]: [...current],
    },
    active: willActivate,
  };
}

/**
 * Compute read/bookmarked progress counts inside a sidebar subtree.
 * @param {Array<{ link?: string; items?: any[] }>} items
 * @param {Set<string>} readSet
 * @param {Set<string>} bookmarkSet
 * @param {(link?: string) => string} decodeSlug
 */
export function computeSubtreeStudyStats(items, readSet, bookmarkSet, decodeSlug) {
  let total = 0;
  let read = 0;
  let bookmarked = 0;
  for (const item of items ?? []) {
    if (Array.isArray(item.items)) {
      const sub = computeSubtreeStudyStats(item.items, readSet, bookmarkSet, decodeSlug);
      total += sub.total;
      read += sub.read;
      bookmarked += sub.bookmarked;
    } else if (item.link) {
      total += 1;
      const slug = decodeSlug(item.link);
      if (slug && readSet.has(slug)) read += 1;
      if (slug && bookmarkSet.has(slug)) bookmarked += 1;
    }
  }
  return { total, read, bookmarked };
}

/**
 * Mark `slug` as read idempotently without toggling it off if already read.
 * @param {StudyProgressState} state
 * @param {string} slug
 * @returns {{ nextState: StudyProgressState; added: boolean }}
 */
export function markStudySlugRead(state, slug) {
  const norm = normalizeStudyState(state);
  const cleanSlug = typeof slug === 'string' ? slug.trim() : '';
  if (!cleanSlug) return { nextState: norm, added: false };
  if (norm.read.includes(cleanSlug)) {
    return { nextState: norm, added: false };
  }
  return {
    nextState: {
      ...norm,
      read: [...norm.read, cleanSlug],
    },
    added: true,
  };
}

/**
 * Estimate reading time (in minutes) from raw Markdown, accounting for math blocks
 * while stripping frontmatter, interactive fences (GeoGebra/Mermaid/Quiz), and tags.
 * @param {string | null | undefined} rawMarkdown
 * @returns {number}
 */
export function estimateReadingMinutes(rawMarkdown) {
  if (!rawMarkdown || typeof rawMarkdown !== 'string') return 1;
  let text = rawMarkdown.replace(/^---[\s\S]*?\n---\r?\n?/, '');
  let displayMathCount = 0;
  text = text.replace(/\$\$[\s\S]*?\$\$/g, () => {
    displayMathCount += 1;
    return ' ';
  });
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/^ {0,3}:{3,}[^\r\n]*$/gm, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/!\[\[[^\]\r\n]+\]\]/g, ' ');
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const effectiveWords = words + displayMathCount * 10;
  return Math.max(1, Math.round(effectiveWords / 165));
}

/**
 * @typedef {{
 *   slug: string;
 *   title: string;
 *   bookSlug: string;
 *   bookLabel: string;
 *   chapterLabel: string;
 *   nextSlug: string;
 *   nextTitle: string;
 *   index: number;
 *   total: number;
 *   updatedAt: number;
 * }} StudyResumeEntry
 */

/** @param {unknown} raw @returns {StudyResumeEntry | null} */
function normalizeResumeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const slug = typeof obj.slug === 'string' ? obj.slug.trim() : '';
  if (!slug) return null;
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '');
  const num = (/** @type {unknown} */ v, fallback = 0) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    slug,
    title: str(obj.title) || slug,
    bookSlug: str(obj.bookSlug),
    bookLabel: str(obj.bookLabel),
    chapterLabel: str(obj.chapterLabel),
    nextSlug: str(obj.nextSlug),
    nextTitle: str(obj.nextTitle),
    index: Math.max(-1, Math.trunc(num(obj.index, -1))),
    total: Math.max(0, Math.trunc(num(obj.total, 0))),
    updatedAt: Math.max(0, Math.trunc(num(obj.updatedAt, 0))),
  };
}

/**
 * Parse serialized resume state `{ latest, byBook }`.
 * @param {string | null | undefined} jsonStr
 * @returns {{ latest: StudyResumeEntry | null; byBook: Record<string, StudyResumeEntry> }}
 */
export function parseResumeState(jsonStr) {
  if (!jsonStr || typeof jsonStr !== 'string') {
    return { latest: null, byBook: {} };
  }
  try {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || typeof parsed !== 'object') return { latest: null, byBook: {} };
    const latest = normalizeResumeEntry(parsed.latest);
    /** @type {Record<string, StudyResumeEntry>} */
    const byBook = {};
    if (parsed.byBook && typeof parsed.byBook === 'object') {
      for (const [k, v] of Object.entries(parsed.byBook)) {
        const cleanKey = typeof k === 'string' ? k.trim() : '';
        const entry = normalizeResumeEntry(v);
        if (cleanKey && entry) byBook[cleanKey] = entry;
      }
    }
    return { latest, byBook };
  } catch {
    return { latest: null, byBook: {} };
  }
}

/**
 * Immutably record a visited note as the latest resume checkpoint (and per-book checkpoint).
 * @param {{ latest: StudyResumeEntry | null; byBook: Record<string, StudyResumeEntry> } | null | undefined} state
 * @param {Partial<StudyResumeEntry> & { slug: string }} input
 * @returns {{ latest: StudyResumeEntry | null; byBook: Record<string, StudyResumeEntry> }}
 */
export function recordResumeEntry(state, input) {
  const prevLatest = state?.latest ? normalizeResumeEntry(state.latest) : null;
  const prevByBook = state?.byBook && typeof state.byBook === 'object' ? { ...state.byBook } : {};
  const entry = normalizeResumeEntry({ ...input, updatedAt: input?.updatedAt ?? Date.now() });
  if (!entry) {
    return { latest: prevLatest, byBook: prevByBook };
  }
  if (entry.bookSlug) {
    prevByBook[entry.bookSlug] = entry;
  }
  return {
    latest: entry,
    byBook: prevByBook,
  };
}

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
 * Flatten folder tree leaves in reading order while capturing nested folder trail labels.
 * @param {any[]} items
 * @param {string[]} trail
 * @param {Array<{ slug: string; title: string; link: string; skipInPager: boolean; trail: string[] }>} acc
 */
function collectLeaves(items, trail = [], acc = []) {
  for (const item of items ?? []) {
    if (Array.isArray(item.items)) {
      const nextTrail = item.label ? [...trail, String(item.label)] : trail;
      collectLeaves(item.items, nextTrail, acc);
    } else if (item.link) {
      const slug = slugFromLink(item.link);
      if (slug) {
        acc.push({
          slug,
          title: String(item.label ?? slug),
          link: String(item.link),
          skipInPager: Boolean(item.skipInPager),
          trail,
        });
      }
    }
  }
  return acc;
}

/** @param {{ slug: string; title: string; link: string } | null} leaf */
function toPagerItem(leaf) {
  if (!leaf) return null;
  return { slug: leaf.slug, title: leaf.title, link: leaf.link };
}

/** @param {Array<{ slug: string; title: string; link: string; skipInPager: boolean; trail: string[] }>} leaves @param {number} index @param {string} bookLabel */
function resolveNeighborsFromLeaves(leaves, index, bookLabel) {
  let prevLeaf = null;
  for (let i = index - 1; i >= 0; i--) {
    if (!leaves[i].skipInPager) {
      prevLeaf = leaves[i];
      break;
    }
  }
  let nextLeaf = null;
  for (let i = index + 1; i < leaves.length; i++) {
    if (!leaves[i].skipInPager) {
      nextLeaf = leaves[i];
      break;
    }
  }

  const effectiveLeaves = leaves.filter((l) => !l.skipInPager);
  const currentLeaf = leaves[index];
  let effectiveIndex = 0;
  if (effectiveLeaves.length > 0) {
    if (!currentLeaf.skipInPager) {
      effectiveIndex = Math.max(0, effectiveLeaves.indexOf(currentLeaf));
    } else {
      let before = 0;
      for (let i = 0; i < index; i++) {
        if (!leaves[i].skipInPager) before += 1;
      }
      effectiveIndex = Math.min(effectiveLeaves.length - 1, Math.max(0, before - 1));
    }
  }

  const chapterLabel = currentLeaf.trail[0] ?? '';
  const groupLabel = currentLeaf.trail[1] ?? '';
  const chapterLeaves = chapterLabel
    ? effectiveLeaves.filter((l) => (l.trail[0] ?? '') === chapterLabel)
    : [];
  let chapterIndex = -1;
  if (chapterLeaves.length > 0) {
    if (!currentLeaf.skipInPager) {
      chapterIndex = chapterLeaves.indexOf(currentLeaf);
    } else {
      let before = 0;
      for (let i = 0; i < index; i++) {
        if (!leaves[i].skipInPager && (leaves[i].trail[0] ?? '') === chapterLabel) before += 1;
      }
      chapterIndex = Math.min(chapterLeaves.length - 1, Math.max(0, before - 1));
    }
  }

  return {
    prev: toPagerItem(prevLeaf),
    next: toPagerItem(nextLeaf),
    bookLabel,
    index: effectiveIndex,
    total: effectiveLeaves.length || leaves.length,
    chapterLabel,
    groupLabel,
    chapterIndex,
    chapterTotal: chapterLeaves.length,
    bookEntrySlug: effectiveLeaves[0]?.slug ?? leaves[0]?.slug ?? '',
    chapterEntrySlug: chapterLeaves[0]?.slug ?? '',
  };
}

const EMPTY_NEIGHBORS = {
  prev: null,
  next: null,
  bookLabel: '',
  index: -1,
  total: 0,
  chapterLabel: '',
  groupLabel: '',
  chapterIndex: -1,
  chapterTotal: 0,
  bookEntrySlug: '',
  chapterEntrySlug: '',
};

/**
 * Compute previous and next note links scoped to the active note's top-level book/collection,
 * automatically skipping standalone proofs already transcluded inside theorem notes.
 * @param {any[]} tree
 * @param {string} currentSlug
 * @returns {{
 *   prev: { slug: string; title: string; link: string } | null;
 *   next: { slug: string; title: string; link: string } | null;
 *   bookLabel: string;
 *   index: number;
 *   total: number;
 *   chapterLabel: string;
 *   groupLabel: string;
 *   chapterIndex: number;
 *   chapterTotal: number;
 *   bookEntrySlug: string;
 *   chapterEntrySlug: string;
 * }}
 */
export function findNoteNeighbors(tree, currentSlug) {
  if (!Array.isArray(tree) || !currentSlug) {
    return { ...EMPTY_NEIGHBORS };
  }

  for (const branch of tree) {
    if (Array.isArray(branch.items)) {
      const leaves = collectLeaves(branch.items);
      const index = leaves.findIndex((item) => item.slug === currentSlug);
      if (index !== -1) {
        return resolveNeighborsFromLeaves(leaves, index, String(branch.label ?? ''));
      }
    }
  }

  const rootLeaves = collectLeaves(tree);
  const rootIndex = rootLeaves.findIndex((item) => item.slug === currentSlug);
  if (rootIndex === -1) {
    return { ...EMPTY_NEIGHBORS };
  }
  return resolveNeighborsFromLeaves(rootLeaves, rootIndex, '');
}

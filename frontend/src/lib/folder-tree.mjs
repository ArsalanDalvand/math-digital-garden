/** @type {Record<string, string>} */
const BOOK_TITLES = {
  'foundations-to-topology': 'مبانی منطق، برهان و نظریهٔ مجموعه‌ها',
  'foundations-to-topology-en': 'Foundations: Logic, Proofs & Set Theory (EN)',
  'baby-rudin': 'اصول آنالیز ریاضی (والتر رودین)',
  'baby-rudin-en': 'Principles of Mathematical Analysis (Rudin)',
  'axler-linear-algebra-done-right': 'جبر خطی آکسلر',
  axler: 'جبر خطی آکسلر',
  'abstract-algebra-and-matrices': 'جبر مجرد و ماتریس‌ها',
  'abstract-algebra': 'جبر مجرد و ماتریس‌ها',
};

/** @param {string} name */
function stripNoteExt(name) {
  return name.replace(/\.(md|ipynb)$/, '');
}

/** @param {string} part */
function isExcludedPart(part) {
  return part.startsWith('.') || part.startsWith('_');
}

/**
 * @param {string} itemName
 * @param {string[] | undefined} orderList
 * @returns {number | null}
 */
function findOrderRank(itemName, orderList) {
  if (!Array.isArray(orderList) || !orderList.length) return null;
  const stem = stripNoteExt(itemName);
  const idx = orderList.findIndex((entry) => entry === itemName || stripNoteExt(String(entry)) === stem);
  return idx >= 0 ? idx : null;
}

/**
 * @param {string[]} relParts
 * @param {Record<string, { title?: string; order?: string[]; exclude?: string[] }> | undefined} orderManifests
 */
function isExcludedByManifests(relParts, orderManifests) {
  if (!orderManifests) return false;
  for (let i = 0; i < relParts.length; i++) {
    const dirKey = relParts.slice(0, i).join('/');
    const manifest = orderManifests[dirKey];
    if (!manifest || !Array.isArray(manifest.exclude)) continue;
    const part = relParts[i];
    const stem = stripNoteExt(part);
    const matched = manifest.exclude.some((ex) => ex === part || stripNoteExt(String(ex)) === stem);
    if (matched) return true;
  }
  return false;
}

/**
 * Build hierarchical sidebar folder tree, respecting `_`-prefix exclusions and `_order.yaml`
 * ordering/titles (both via `note.render_meta.nav` and optional explicit `orderManifests`).
 *
 * @param {{
 *   title: string;
 *   slug: string;
 *   relative_path?: string;
 *   book_slug?: string;
 *   chapter_slug?: string;
 *   render_meta?: {
 *     nav?: {
 *       book_title?: string;
 *       skip_in_pager?: boolean;
 *       ranks?: Array<number | null>;
 *       folder_titles?: Record<string, string>;
 *     };
 *   };
 * }[]} notes
 * @param {Record<string, { title?: string; book_slug?: string; entry?: string; order?: string[]; exclude?: string[] }>} [orderManifests]
 */
export function folderTree(notes, orderManifests) {
  /** @type {any[]} */
  const root = [];

  for (const note of notes) {
    const rawSegments = note.relative_path ? note.relative_path.split('/').filter(Boolean) : [];
    if (rawSegments.some(isExcludedPart)) continue;

    // Segments inside the vault root (for `_order.yaml` lookup when explicit manifests are provided)
    const vaultSubSegments = rawSegments.length > 1 ? rawSegments.slice(1) : rawSegments;
    if (isExcludedByManifests(vaultSubSegments, orderManifests)) continue;

    const parts = (
      note.relative_path
        ? rawSegments.slice(0, -1)
        : [note.book_slug ?? 'ریاضی', note.chapter_slug ?? 'یادداشت‌ها']
    ).filter(Boolean);

    const nav = note.render_meta?.nav;
    const ranks = Array.isArray(nav?.ranks) ? nav.ranks : [];
    const folderTitles = nav?.folder_titles ?? {};

    let items = root;
    for (let i = 0; i < parts.length; i++) {
      const rawPart = parts[i];
      let label = rawPart;
      if (i === 0) {
        label = nav?.book_title || orderManifests?.['']?.title || BOOK_TITLES[rawPart] || rawPart;
      } else {
        const subFolderKey = vaultSubSegments.slice(0, i).join('/');
        label =
          folderTitles[subFolderKey] ||
          folderTitles[rawPart] ||
          orderManifests?.[subFolderKey]?.title ||
          rawPart;
      }

      let partRank = i > 0 && typeof ranks[i - 1] === 'number' ? ranks[i - 1] : null;
      if (partRank === null && i > 0 && orderManifests) {
        const parentKey = vaultSubSegments.slice(0, i - 1).join('/');
        partRank = findOrderRank(rawPart, orderManifests[parentKey]?.order);
      }

      let folder = items.find((x) => x.label === label && x.items);
      if (!folder) {
        folder = { label, items: [], _rank: partRank };
        items.push(folder);
      } else if (typeof partRank === 'number' && (folder._rank === null || partRank < folder._rank)) {
        folder._rank = partRank;
      }
      items = folder.items;
    }

    const leafFileName = rawSegments.length ? rawSegments[rawSegments.length - 1] : note.title;
    let leafRank =
      ranks.length > 0 && typeof ranks[ranks.length - 1] === 'number'
        ? ranks[ranks.length - 1]
        : null;
    if (leafRank === null && orderManifests) {
      const parentKey = vaultSubSegments.slice(0, -1).join('/');
      leafRank = findOrderRank(leafFileName, orderManifests[parentKey]?.order);
    }

    /** @type {{ label: string; link: string; _rank: number | null; skipInPager?: boolean }} */
    const leafNode = {
      label: note.title,
      link: `/notes/${encodeURIComponent(note.slug)}`,
      _rank: leafRank,
    };
    if (nav?.skip_in_pager === true) {
      leafNode.skipInPager = true;
    }
    items.push(leafNode);
  }

  const sortBranch = (/** @type {any[]} */ items) => {
    items.sort((a, b) => {
      const hasRankA = typeof a._rank === 'number';
      const hasRankB = typeof b._rank === 'number';
      if (hasRankA && hasRankB && a._rank !== b._rank) {
        return a._rank - b._rank;
      }
      if (hasRankA !== hasRankB) {
        return hasRankA ? -1 : 1;
      }
      const isFolderA = Boolean(a.items);
      const isFolderB = Boolean(b.items);
      if (isFolderA !== isFolderB) return isFolderA ? -1 : 1;
      return a.label.localeCompare(b.label, 'fa', { numeric: true, sensitivity: 'base' });
    });

    let totalCount = 0;
    for (const item of items) {
      delete item._rank;
      if (item.items) {
        item.count = sortBranch(item.items);
        totalCount += item.count;
      } else {
        totalCount += 1;
      }
    }
    return totalCount;
  };

  sortBranch(root);
  return root;
}

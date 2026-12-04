import { parseFrontmatter } from '@astrojs/markdown-remark';
import { LRUCache } from 'lru-cache';
import rehypeParse from 'rehype-parse';
import rehypeStringify from 'rehype-stringify';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { parseExcalidraw } from './excalidraw.mjs';
import {
  extractNotebookMeta,
  isJupyterNotebook,
  parseJupyterNotebook,
  renderJupyterNotebook,
} from './jupyter.mjs';
import {
  bodyStartsWithH1,
  escapePipesInTableWikilinks,
  runUmkoPipeline,
  stripObsidianComments,
} from './pipeline/index.mjs';
import {
  detectNoteLang,
  extractNotePaths,
  isMediaEmbed,
  localizedNoteTitle,
  normalizeLookup,
  noteHref,
  parseTypedWikilinkAttrs,
  parseWikilinkInner,
  resolveNotePeerSlug,
  resolveTargetCandidates,
  stripWikiBrackets,
} from './pipeline/wikilink-utils.mjs';
import { UMKO_RELATIONS } from './umko.mjs';
import { getVaultAssets } from './vault-assets.mjs';

export const RENDERER_VERSION = 'v7-umko-bilingual';
export {
  bodyStartsWithH1,
  detectNoteLang,
  escapePipesInTableWikilinks,
  localizedNoteTitle,
  noteHref,
  resolveNotePeerSlug,
};

/**
 * @typedef {{
 *   slug: string;
 *   title: string;
 *   current_content: string;
 *   current_hash?: string;
 *   book_slug?: string;
 *   chapter_slug?: string;
 *   relative_path?: string;
 *   render_meta?: Record<string, any>;
 * }} Note
 */

/**
 * @typedef {Note & {
 *   uid: string;
 *   fm_slug: string;
 *   lang: 'fa' | 'en';
 *   canonical_slug: string;
 *   peer_slug: string;
 *   kind: string;
 *   subtype: string;
 *   status: string;
 *   schema_version: string;
 *   title_fa: string;
 *   title_en: string;
 *   slogan_fa: string;
 *   slogan_en: string;
 *   msc_primary: string;
 *   msc_secondary: string[];
 *   tracks: string[];
 *   theory_scope: string;
 *   resolvedTheoryScope: { slug: string; title: string } | null;
 *   level: string;
 *   bloom_cognitive: string;
 *   bloom_knowledge: string;
 *   dok: number | undefined;
 *   sources: string[];
 *   authors: string[];
 *   instructor: string[];
 *   created: string;
 *   updated: string;
 *   superseded_by: string;
 *   resolvedSupersededBy: { slug: string; title: string } | null;
 *   tags: string[];
 *   aliases: string[];
 *   order: number;
 *   relations: Record<string, string[]>;
 *   resolvedRelations: Record<string, string[]>;
 *   reverseRelations: Record<string, string[]>;
 *   outgoing: string[];
 *   backlinks: string[];
 * }} IndexedNote
 */

/**
 * @typedef {IndexedNote & {
 *   html: string;
 *   previewHtml: string;
 *   referencePreviews: Record<string, string>;
 *   blocks: string[];
 *   headings: import('astro').MarkdownHeading[];
 *   hasLeadingH1?: boolean;
 * }} RenderedNote
 */

/**
 * @typedef {{
 *   notes: IndexedNote[];
 *   bySlug: Map<string, IndexedNote>;
 *   names: Map<string, string[]>;
 *   namesFingerprint: string;
 *   version: string;
 *   headings: Map<string, import('astro').MarkdownHeading[]>;
 *   blocks: Map<string, string[]>;
 *   elementIds: Map<string, string[]>;
 *   rawLinksBySlug: Map<string, Array<{ cleanTarget: string; anchor: string; isEmbed: boolean; rel?: string; attrs?: Record<string, string> }>>;
 * }} KnowledgeIndex
 */

/** @param {string} value */
function fastHash(value) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/** @param {Note} note */
function noteHash(note) {
  return typeof note.current_hash === 'string' && note.current_hash.length > 0
    ? note.current_hash
    : fastHash(note.current_content || '');
}

const htmlParser = unified().use(rehypeParse, { fragment: true });
const htmlStringifier = unified().use(rehypeStringify, { allowDangerousHtml: true });

/** @param {unknown} value */
const strings = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];

/** @param {unknown} value @returns {string[]} */
const stringOrList = (value) => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  return strings(value)
    .map((s) => s.trim())
    .filter(Boolean);
};

/** @param {string} raw */
function extractRawWikiLinks(raw) {
  if (isJupyterNotebook(raw)) {
    const nb = parseJupyterNotebook(raw);
    if (!nb) return [];
    /** @type {Array<{ cleanTarget: string; anchor: string; isEmbed: boolean; rel?: string; attrs?: Record<string, string> }>} */
    const allLinks = [];
    for (const cell of nb.cells) {
      if (cell.cell_type === 'markdown' && cell.source) {
        allLinks.push(...extractRawWikiLinks(cell.source));
      }
    }
    return allLinks;
  }
  const body = stripObsidianComments(parseFrontmatter(raw).content);
  const parts = body.split(
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|\$\$[\s\S]*?\$\$|(?<!\\)\$[^\n$]+?(?<!\\)\$)/g
  );
  /** @type {Array<{ cleanTarget: string; anchor: string; isEmbed: boolean; rel?: string; attrs?: Record<string, string> }>} */
  const links = [];
  for (let i = 0; i < parts.length; i += 2) {
    const chunk = parts[i];
    if (!chunk) continue;
    const regex = /(!?)\[\[([^\]\n]+)\]\](?:\{([^}\n]+)\})?/g;
    /** @type {RegExpExecArray | null} */
    let match;
    while ((match = regex.exec(chunk)) !== null) {
      const isEmbed = match[1] === '!';
      const { cleanTarget, anchor } = parseWikilinkInner(match[2]);
      if (!cleanTarget) continue;
      if (isEmbed && isMediaEmbed(cleanTarget)) continue;
      const { rel, attrs } = parseTypedWikilinkAttrs(match[3] || '');
      links.push({
        cleanTarget,
        anchor,
        isEmbed,
        ...(rel ? { rel, attrs } : {}),
      });
    }
  }
  return links;
}

/** @param {Note} note @returns {IndexedNote} */
function parseIndexedMeta(note) {
  const isNb = isJupyterNotebook(note.current_content);
  const nbMeta = isNb ? extractNotebookMeta(note.current_content) : null;
  const frontmatter = isNb
    ? (nbMeta?.frontmatter ?? {})
    : parseFrontmatter(note.current_content).frontmatter;
  const parsedTags = isNb ? (nbMeta?.tags ?? []) : strings(frontmatter.tags);
  /** @type {Record<string, string[]>} */
  const relations = {};
  for (const [k, v] of Object.entries(frontmatter)) {
    if (k.startsWith('rel_') && Array.isArray(v)) {
      relations[k] = v
        .map(String)
        .map((s) => stripWikiBrackets(s))
        .filter(Boolean);
    }
  }
  const fmSlug = typeof frontmatter.slug === 'string' ? frontmatter.slug.trim() : '';
  const lang = detectNoteLang({
    slug: note.slug,
    lang: typeof frontmatter.lang === 'string' ? frontmatter.lang : undefined,
    render_meta: note.render_meta,
  });
  const canonicalSlug =
    typeof note.render_meta?.canonical_slug === 'string' && note.render_meta.canonical_slug.trim()
      ? note.render_meta.canonical_slug.trim()
      : fmSlug || note.slug;
  const peerSlug =
    typeof note.render_meta?.peer_slug === 'string' ? note.render_meta.peer_slug.trim() : '';
  const titleFa =
    typeof frontmatter.title_fa === 'string'
      ? frontmatter.title_fa
      : typeof note.render_meta?.title_fa === 'string'
        ? note.render_meta.title_fa
        : lang === 'en'
          ? ''
          : note.title;
  const titleEn =
    typeof frontmatter.title_en === 'string'
      ? frontmatter.title_en
      : typeof note.render_meta?.title_en === 'string'
        ? note.render_meta.title_en
        : lang === 'en'
          ? note.title
          : '';
  const sloganFa =
    typeof frontmatter.slogan_fa === 'string'
      ? frontmatter.slogan_fa
      : typeof note.render_meta?.slogan_fa === 'string'
        ? note.render_meta.slogan_fa
        : '';
  const sloganEn =
    typeof frontmatter.slogan_en === 'string'
      ? frontmatter.slogan_en
      : typeof note.render_meta?.slogan_en === 'string'
        ? note.render_meta.slogan_en
        : '';

  return {
    ...note,
    uid: typeof frontmatter.uid === 'string' ? frontmatter.uid.trim() : '',
    fm_slug: fmSlug,
    lang,
    canonical_slug: canonicalSlug,
    peer_slug: peerSlug,
    kind: typeof frontmatter.kind === 'string' ? frontmatter.kind : '',
    subtype: typeof frontmatter.subtype === 'string' ? frontmatter.subtype : '',
    status: typeof frontmatter.status === 'string' ? frontmatter.status : 'canonical',
    schema_version:
      typeof frontmatter.schema_version === 'string' ? frontmatter.schema_version : '',
    title_fa: titleFa,
    title_en: titleEn,
    slogan_fa: sloganFa,
    slogan_en: sloganEn,
    msc_primary: typeof frontmatter.msc_primary === 'string' ? frontmatter.msc_primary : '',
    msc_secondary: strings(frontmatter.msc_secondary),
    tracks: strings(frontmatter.tracks),
    theory_scope: typeof frontmatter.theory_scope === 'string' ? frontmatter.theory_scope : '',
    resolvedTheoryScope: null,
    level: typeof frontmatter.level === 'string' ? frontmatter.level : '',
    bloom_cognitive:
      typeof frontmatter.bloom_cognitive === 'string' ? frontmatter.bloom_cognitive : '',
    bloom_knowledge:
      typeof frontmatter.bloom_knowledge === 'string' ? frontmatter.bloom_knowledge : '',
    dok: typeof frontmatter.dok === 'number' ? frontmatter.dok : undefined,
    sources: strings(frontmatter.sources),
    authors: strings(frontmatter.authors),
    instructor: stringOrList(frontmatter.instructor),
    created: typeof frontmatter.created === 'string' ? frontmatter.created : '',
    updated: typeof frontmatter.updated === 'string' ? frontmatter.updated : '',
    superseded_by:
      typeof frontmatter.superseded_by === 'string'
        ? stripWikiBrackets(frontmatter.superseded_by)
        : '',
    resolvedSupersededBy: null,
    tags: parsedTags,
    aliases: strings(frontmatter.aliases),
    order: Number(frontmatter.sidebar?.order) || 0,
    relations,
    resolvedRelations: {},
    reverseRelations: {},
    outgoing: [],
    backlinks: [],
  };
}

/**
 * @param {Map<string, string[]>} names
 * @param {string} keyRaw
 * @param {string} slug
 * @param {boolean} [exactOverride]
 */
function registerLookupName(names, keyRaw, slug, exactOverride = false) {
  if (!keyRaw) return;
  const key = normalizeLookup(keyRaw);
  if (!key) return;
  if (exactOverride) {
    names.set(key, [slug]);
    return;
  }
  const list = names.get(key);
  if (list) {
    if (!list.includes(slug)) list.push(slug);
  } else {
    names.set(key, [slug]);
  }
}

/**
 * @param {string} raw
 * @param {Map<string,string[]>} [names]
 * @param {Map<string,import('astro').MarkdownHeading[]>} [headings]
 * @param {boolean} [math]
 * @param {Map<string,string[]>} [blocks]
 * @param {Map<string, Note> | Note[]} [metadata]
 * @param {{
 *   linkResolver?: ((target: string) => string | null) | null;
 *   allowNotebook?: boolean;
 *   noteLang?: 'fa' | 'en' | '';
 *   elementIds?: Map<string, string[]>;
 * }} [options]
 */
async function render(
  raw,
  names = new Map(),
  headings = new Map(),
  math = true,
  blocks = new Map(),
  metadata = [],
  options = {}
) {
  if (options?.allowNotebook !== false && isJupyterNotebook(raw)) {
    const renderedNotebook = await renderJupyterNotebook(raw, (cellMd) =>
      render(cellMd, names, headings, math, blocks, metadata, {
        ...options,
        allowNotebook: false,
      })
    );
    if (renderedNotebook) {
      return {
        ...renderedNotebook,
        hasLeadingH1: false,
      };
    }
  }

  const vaultAssets = getVaultAssets();
  if (parseFrontmatter(raw).frontmatter['excalidraw-plugin'] || raw.trimStart().startsWith('{')) {
    try {
      const scene = await parseExcalidraw(raw, vaultAssets);
      if (scene) {
        /** @type {import('hast').Root} */
        const tree = {
          type: 'root',
          children: [
            {
              type: 'element',
              tagName: 'figure',
              properties: { 'data-excalidraw': JSON.stringify(scene) },
              children: [{ type: 'text', value: 'در حال نمایش نقاشی…' }],
            },
          ],
        };
        const html = htmlStringifier.stringify(tree);
        return {
          html,
          previewHtml: html,
          referencePreviews: /** @type {Record<string,string>} */ ({}),
          blocks: /** @type {string[]} */ ([]),
          headings: /** @type {import('astro').MarkdownHeading[]} */ ([]),
          outgoing: /** @type {string[]} */ ([]),
          hasLeadingH1: false,
        };
      }
    } catch {
      /* Invalid scenes remain readable Markdown; raw source is never changed. */
    }
  }

  return runUmkoPipeline(raw, {
    names,
    headings,
    math,
    blocks,
    elementIds: options?.elementIds,
    metadata,
    linkResolver: options?.linkResolver,
    noteLang: options?.noteLang,
  });
}

/** @param {string} raw @param {{ linkResolver?: ((target: string) => string | null) | null }} [options] */
export async function renderMarkdown(raw, options = {}) {
  return (await render(raw, undefined, undefined, true, undefined, [], options)).html;
}

/** @param {Note[]} notes @returns {IndexedNote[]} */
export function noteMetadata(notes) {
  return notes.map(parseIndexedMeta);
}

/** @param {import('hast').Root} tree @param {Map<string,import('hast').Root>} trees @param {string[]} chain */
function expandEmbeds(tree, trees, chain) {
  visit(tree, 'element', (node, _index, parent) => {
    const slug = String(node.properties.dataEmbedSlug ?? node.properties['data-embed-slug'] ?? '');
    if (!slug || chain.includes(slug) || chain.length >= 3) return;
    const original = trees.get(slug);
    if (!original) return;
    const anchor = String(
      node.properties.dataEmbedAnchor ?? node.properties['data-embed-anchor'] ?? ''
    );
    const embedded = structuredClone(original);
    if (anchor) {
      /** @type {import('hast').Element | undefined} */
      let block;
      visit(embedded, 'element', (element) => {
        if (element.properties.id === anchor) block = element;
      });
      if (!block) return;
      const start = embedded.children.indexOf(block);
      if (start >= 0 && /^h[1-6]$/.test(block.tagName)) {
        const level = Number(block.tagName[1]);
        let end = start + 1;
        while (end < embedded.children.length) {
          const next = embedded.children[end];
          if (
            next.type === 'element' &&
            /^h[1-6]$/.test(next.tagName) &&
            Number(next.tagName[1]) <= level
          ) {
            break;
          }
          end++;
        }
        embedded.children = embedded.children.slice(start, end);
      } else embedded.children = [block];
    }
    expandEmbeds(embedded, trees, [...chain, slug]);
    visit(embedded, 'element', (element) => {
      delete element.properties.id;
    });
    if (parent?.type === 'element' && parent.tagName === 'p') parent.tagName = 'div';
    node.tagName = 'div';
    node.properties = {
      'data-transclusion': slug,
      className: ['umko-transclusion', 'transclusion'],
    };
    node.children = embedded.children.filter((child) => child.type !== 'doctype');
  });
}

/** @param {string} html @returns {string[]} */
function extractElementIds(html) {
  if (!html || !html.includes('id=')) return [];
  const tree = htmlParser.parse(html);
  /** @type {Set<string>} */
  const ids = new Set();
  visit(tree, 'element', (element) => {
    const id = element.properties?.id;
    if (typeof id === 'string' && id.trim()) {
      ids.add(id.trim());
    }
  });
  return [...ids];
}

// Per-note bounded LRU caches
/** @type {LRUCache<string, { meta: IndexedNote; rawLinks: Array<{ cleanTarget: string; anchor: string; isEmbed: boolean; rel?: string; attrs?: Record<string, string> }> }>} */
const noteIndexEntryCache = new LRUCache({ max: 2000 });
/** @type {LRUCache<string, { headings: import('astro').MarkdownHeading[]; blocks: string[]; elementIds: string[] }>} */
const outlineCache = new LRUCache({ max: 2000 });
/** @type {LRUCache<string, KnowledgeIndex>} */
const indexCache = new LRUCache({ max: 8 });
/**
 * @type {LRUCache<string, {
 *   html: string;
 *   previewHtml: string;
 *   referencePreviews: Record<string, string>;
 *   blocks: string[];
 *   headings: import('astro').MarkdownHeading[];
 *   outgoing: string[];
 *   hasLeadingH1?: boolean;
 *   anchorDeps: Array<[string, string]>;
 * }>}
 */
const baseRenderCache = new LRUCache({ max: 1000 });
/**
 * @type {LRUCache<string, {
 *   html: string;
 *   embedDeps: Array<[string, string]>;
 * }>}
 */
const expandedRenderCache = new LRUCache({ max: 1000 });

export function clearKnowledgeCaches() {
  noteIndexEntryCache.clear();
  outlineCache.clear();
  indexCache.clear();
  baseRenderCache.clear();
  expandedRenderCache.clear();
}

/** @param {Note} note */
async function getOutline(note) {
  const hash = noteHash(note);
  const key = `out|${RENDERER_VERSION}|${note.slug}|${hash}`;
  const cached = outlineCache.get(key);
  if (cached) return cached;
  const out = await render(note.current_content, undefined, undefined, false);
  const entry = {
    headings: out.headings,
    blocks: out.blocks,
    elementIds: extractElementIds(out.html),
  };
  outlineCache.set(key, entry);
  return entry;
}

/** @param {Iterable<string>} slugs @param {KnowledgeIndex} index */
async function ensureOutlines(slugs, index) {
  /** @type {string[]} */
  const missing = [];
  for (const slug of slugs) {
    if (!index.headings.has(slug) && index.bySlug.has(slug)) {
      missing.push(slug);
    }
  }
  if (!missing.length) return;
  await Promise.all(
    missing.map(async (slug) => {
      const target = index.bySlug.get(slug);
      if (!target) return;
      const out = await getOutline(target);
      index.headings.set(slug, out.headings);
      index.blocks.set(slug, out.blocks);
      index.elementIds.set(slug, out.elementIds);
    })
  );
}

/** @param {string} targetSlug @param {string} anchor @param {KnowledgeIndex} index */
function hasValidAnchor(targetSlug, anchor, index) {
  if (!anchor) return true;
  const heading = index.headings
    .get(targetSlug)
    ?.find((item) => normalizeLookup(item.text) === normalizeLookup(anchor) || item.slug === anchor);
  if (heading) return true;
  if (anchor.startsWith('^') && index.blocks.get(targetSlug)?.includes(anchor.slice(1))) {
    return true;
  }
  return Boolean(!anchor.startsWith('^') && index.elementIds.get(targetSlug)?.includes(anchor));
}

/** @param {Note[]} notes @returns {Promise<KnowledgeIndex>} */
export async function buildKnowledgeIndex(notes) {
  const hashes = notes.map((note) => `${note.slug}:${noteHash(note)}`).sort();
  const version = fastHash(hashes.join('\n'));
  const cachedIndex = indexCache.get(version);
  if (cachedIndex && cachedIndex.notes.length === notes.length) {
    return cachedIndex;
  }

  /** @type {IndexedNote[]} */
  const metadata = [];
  /** @type {Map<string, IndexedNote>} */
  const bySlug = new Map();
  /** @type {Map<string, Array<{ cleanTarget: string; anchor: string; isEmbed: boolean; rel?: string; attrs?: Record<string, string> }>>} */
  const rawLinksBySlug = new Map();
  /** @type {Map<string, string[]>} */
  const names = new Map();

  for (const note of notes) {
    const hash = noteHash(note);
    const cacheKey = `idx|${RENDERER_VERSION}|${note.slug}|${hash}`;
    let cachedEntry = noteIndexEntryCache.get(cacheKey);
    if (!cachedEntry) {
      cachedEntry = {
        meta: parseIndexedMeta(note),
        rawLinks: extractRawWikiLinks(note.current_content),
      };
      noteIndexEntryCache.set(cacheKey, cachedEntry);
    }
    const metaCopy = {
      ...cachedEntry.meta,
      resolvedRelations: /** @type {Record<string, string[]>} */ ({}),
      reverseRelations: /** @type {Record<string, string[]>} */ ({}),
      outgoing: /** @type {string[]} */ ([]),
      backlinks: /** @type {string[]} */ ([]),
    };
    metadata.push(metaCopy);
    bySlug.set(metaCopy.slug, metaCopy);
    rawLinksBySlug.set(metaCopy.slug, cachedEntry.rawLinks);

    for (const name of [
      metaCopy.title,
      metaCopy.title_fa,
      metaCopy.title_en,
      ...metaCopy.aliases,
      ...extractNotePaths(metaCopy),
    ]) {
      registerLookupName(names, name, metaCopy.slug, false);
    }
  }

  // Exact canonical slugs and UIDs always win cleanly (parity with backend note_indexing.py),
  // while preserving bilingual pairs (`slug` + `slug--en`) that share `fm_slug` or `uid`.
  /** @type {Map<string, string[]>} */
  const uidLookup = new Map();
  for (const metaCopy of metadata) {
    registerLookupName(names, metaCopy.slug, metaCopy.slug, true);
    if (metaCopy.uid) {
      const uidKey = normalizeLookup(metaCopy.uid);
      if (uidKey) {
        const list = uidLookup.get(uidKey) ?? [];
        if (!list.includes(metaCopy.slug)) list.push(metaCopy.slug);
        uidLookup.set(uidKey, list);
      }
    }
  }
  for (const [uidKey, slugs] of uidLookup) {
    names.set(uidKey, slugs);
  }
  for (const metaCopy of metadata) {
    if (
      metaCopy.fm_slug &&
      normalizeLookup(metaCopy.fm_slug) !== normalizeLookup(metaCopy.slug)
    ) {
      const fmKey = normalizeLookup(metaCopy.fm_slug);
      if (!bySlug.has(metaCopy.fm_slug) && !names.has(fmKey)) {
        registerLookupName(names, metaCopy.fm_slug, metaCopy.slug, true);
      } else {
        registerLookupName(names, metaCopy.fm_slug, metaCopy.slug, false);
      }
    }
  }

  const namesFingerprint = fastHash(
    [...names.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, slugs]) => `${k}=${slugs.join(',')}`)
      .join('\n')
  );

  /** @type {KnowledgeIndex} */
  const index = {
    notes: metadata,
    bySlug,
    names,
    namesFingerprint,
    version,
    headings: new Map(),
    blocks: new Map(),
    elementIds: new Map(),
    rawLinksBySlug,
  };

  /** @type {Set<string>} */
  const anchorTargets = new Set();
  for (const note of metadata) {
    const rawLinks = rawLinksBySlug.get(note.slug) ?? [];
    for (const link of rawLinks) {
      if (!link.anchor) continue;
      const candidates = resolveTargetCandidates(link.cleanTarget, names, bySlug, note.lang);
      if (candidates.length === 1) {
        anchorTargets.add(candidates[0]);
      }
    }
  }
  await ensureOutlines(anchorTargets, index);

  /** @type {Map<string, Set<string>>} */
  const backlinkSets = new Map();
  const relationRegistry = /** @type {Record<string, { reverseKey?: string }>} */ (UMKO_RELATIONS);

  for (const note of metadata) {
    /** @type {Set<string>} */
    const outgoingSet = new Set();
    const rawLinks = rawLinksBySlug.get(note.slug) ?? [];
    for (const link of rawLinks) {
      const candidates = resolveTargetCandidates(link.cleanTarget, names, bySlug, note.lang);
      if (candidates.length === 1 && hasValidAnchor(candidates[0], link.anchor, index)) {
        const targetSlug = candidates[0];
        outgoingSet.add(targetSlug);
        if (link.rel && targetSlug !== note.slug) {
          note.resolvedRelations[link.rel] ??= [];
          if (!note.resolvedRelations[link.rel].includes(targetSlug)) {
            note.resolvedRelations[link.rel].push(targetSlug);
          }
        }
      }
    }

    for (const [relKey, targets] of Object.entries(note.relations || {})) {
      /** @type {string[]} */
      const resolvedSlugs = note.resolvedRelations[relKey] ? [...note.resolvedRelations[relKey]] : [];
      for (const t of targets) {
        const clean = t.replace(/\.md$/, '');
        const candidates = resolveTargetCandidates(clean, names, bySlug, note.lang);
        if (candidates.length === 1) {
          const targetSlug = candidates[0];
          if (!resolvedSlugs.includes(targetSlug)) resolvedSlugs.push(targetSlug);
          outgoingSet.add(targetSlug);
        }
      }
      if (resolvedSlugs.length) {
        note.resolvedRelations[relKey] = resolvedSlugs;
      }
    }

    // Resolve `theory_scope` and `superseded_by` links to canonical slugs + localized titles
    if (note.theory_scope) {
      const scopeTarget = stripWikiBrackets(note.theory_scope);
      const scopeCandidates = scopeTarget
        ? resolveTargetCandidates(scopeTarget, names, bySlug, note.lang)
        : [];
      if (scopeCandidates.length === 1) {
        const targetNote = bySlug.get(scopeCandidates[0]);
        if (targetNote) {
          note.resolvedTheoryScope = {
            slug: targetNote.slug,
            title: localizedNoteTitle(targetNote, note.lang),
          };
        }
      }
    }
    if (note.superseded_by) {
      const supTarget = stripWikiBrackets(note.superseded_by);
      const supCandidates = supTarget
        ? resolveTargetCandidates(supTarget, names, bySlug, note.lang)
        : [];
      if (supCandidates.length === 1) {
        const targetNote = bySlug.get(supCandidates[0]);
        if (targetNote) {
          note.resolvedSupersededBy = {
            slug: targetNote.slug,
            title: localizedNoteTitle(targetNote, note.lang),
          };
        }
      }
    }

    note.outgoing = [...outgoingSet];
    for (const targetSlug of note.outgoing) {
      let set = backlinkSets.get(targetSlug);
      if (!set) {
        set = new Set();
        backlinkSets.set(targetSlug, set);
      }
      set.add(note.slug);
    }
  }

  for (const source of metadata) {
    for (const [relKey, targets] of Object.entries(source.resolvedRelations)) {
      for (const targetSlug of targets) {
        const targetNote = bySlug.get(targetSlug);
        if (!targetNote) continue;
        targetNote.reverseRelations[relKey] ??= [];
        if (!targetNote.reverseRelations[relKey].includes(source.slug)) {
          targetNote.reverseRelations[relKey].push(source.slug);
        }
        const revKey = relationRegistry[relKey]?.reverseKey;
        if (revKey && revKey !== relKey) {
          Object.defineProperty(targetNote.reverseRelations, revKey, {
            get() {
              return targetNote.reverseRelations[relKey];
            },
            enumerable: false,
            configurable: true,
          });
        }
      }
    }
  }

  for (const note of metadata) {
    const incoming = backlinkSets.get(note.slug);
    note.backlinks = incoming ? [...incoming] : [];
  }

  indexCache.set(version, index);
  return index;
}

/** @param {IndexedNote} note @param {KnowledgeIndex} index */
async function renderBaseNote(note, index) {
  const hash = noteHash(note);
  const key = `base|${RENDERER_VERSION}|${note.slug}|${hash}|${index.namesFingerprint}`;
  const cached = baseRenderCache.get(key);
  if (
    cached &&
    cached.anchorDeps.every(([depSlug, depHash]) => {
      const target = index.bySlug.get(depSlug);
      return target && noteHash(target) === depHash;
    })
  ) {
    return cached;
  }

  const rawLinks = index.rawLinksBySlug.get(note.slug) ?? extractRawWikiLinks(note.current_content);
  const noteLang = detectNoteLang(note);
  /** @type {Set<string>} */
  const anchorSlugs = new Set();
  for (const link of rawLinks) {
    if (!link.anchor) continue;
    const candidates = resolveTargetCandidates(link.cleanTarget, index.names, index.bySlug, noteLang);
    if (candidates.length === 1) anchorSlugs.add(candidates[0]);
  }
  await ensureOutlines(anchorSlugs, index);

  /** @type {Array<[string, string]>} */
  const anchorDeps = [];
  for (const depSlug of anchorSlugs) {
    const depNote = index.bySlug.get(depSlug);
    if (depNote) anchorDeps.push([depSlug, noteHash(depNote)]);
  }

  const rendered = await render(
    note.current_content,
    index.names,
    index.headings,
    true,
    index.blocks,
    index.bySlug,
    { noteLang, elementIds: index.elementIds }
  );
  const entry = { ...rendered, anchorDeps };
  baseRenderCache.set(key, entry);
  return entry;
}

/** @param {import('hast').Root} tree @param {KnowledgeIndex} index @param {string[]} initialChain @param {Map<string, string>} embedDeps */
async function expandTreeEmbeds(tree, index, initialChain, embedDeps) {
  /** @type {Map<string, import('hast').Root>} */
  const trees = new Map();
  /** @type {Set<string>} */
  const visitedTargets = new Set();

  /** @param {import('hast').Root} root @param {string[]} chain */
  async function collectAndPrepare(root, chain) {
    /** @type {string[]} */
    const needed = [];
    visit(root, 'element', (node) => {
      const slug = String(
        node.properties.dataEmbedSlug ?? node.properties['data-embed-slug'] ?? ''
      );
      if (!slug || chain.includes(slug) || chain.length >= 3) return;
      if (!visitedTargets.has(slug)) {
        visitedTargets.add(slug);
        needed.push(slug);
      }
    });
    if (!needed.length) return;
    await Promise.all(
      needed.map(async (targetSlug) => {
        const targetNote = index.bySlug.get(targetSlug);
        if (!targetNote) return;
        embedDeps.set(targetSlug, noteHash(targetNote));
        const base = await renderBaseNote(targetNote, index);
        const targetTree = htmlParser.parse(base.html);
        trees.set(targetSlug, targetTree);
        if (base.html.includes('data-embed-slug')) {
          await collectAndPrepare(targetTree, [...chain, targetSlug]);
        }
      })
    );
  }

  await collectAndPrepare(tree, initialChain);
  expandEmbeds(tree, trees, initialChain);
}

/**
 * Render a single note using prebuilt KnowledgeIndex, expanding embeds only if present.
 * @param {IndexedNote} note
 * @param {KnowledgeIndex} index
 * @returns {Promise<RenderedNote>}
 */
export async function renderSingleNote(note, index) {
  const base = await renderBaseNote(note, index);
  const outgoing = note.outgoing.length
    ? [...new Set([...base.outgoing, ...note.outgoing])]
    : base.outgoing;
  if (!base.html.includes('data-embed-slug')) {
    return { ...note, ...base, outgoing };
  }

  const hash = noteHash(note);
  const expKey = `exp|${RENDERER_VERSION}|${note.slug}|${hash}|${index.namesFingerprint}`;
  const cachedExp = expandedRenderCache.get(expKey);
  if (
    cachedExp &&
    cachedExp.embedDeps.every(([depSlug, depHash]) => {
      const target = index.bySlug.get(depSlug);
      return target && noteHash(target) === depHash;
    })
  ) {
    return { ...note, ...base, outgoing, html: cachedExp.html };
  }

  const tree = htmlParser.parse(base.html);
  /** @type {Map<string, string>} */
  const embedDeps = new Map();
  await expandTreeEmbeds(tree, index, [note.slug], embedDeps);
  const html = htmlStringifier.stringify(tree);
  expandedRenderCache.set(expKey, { html, embedDeps: [...embedDeps.entries()] });
  return { ...note, ...base, outgoing, html };
}

/**
 * Render arbitrary Markdown content (e.g. live editor preview) against a KnowledgeIndex
 * without building/rendering the entire vault.
 * @param {string} raw
 * @param {KnowledgeIndex} index
 */
export async function renderNoteWithIndex(raw, index) {
  const fmLang = parseFrontmatter(raw).frontmatter?.lang;
  const noteLang = fmLang === 'en' ? 'en' : 'fa';
  const rawLinks = extractRawWikiLinks(raw);
  /** @type {Set<string>} */
  const anchorSlugs = new Set();
  for (const link of rawLinks) {
    if (!link.anchor) continue;
    const candidates = resolveTargetCandidates(link.cleanTarget, index.names, index.bySlug, noteLang);
    if (candidates.length === 1) anchorSlugs.add(candidates[0]);
  }
  await ensureOutlines(anchorSlugs, index);

  const result = await render(
    raw,
    index.names,
    index.headings,
    true,
    index.blocks,
    index.bySlug,
    { noteLang, elementIds: index.elementIds }
  );
  if (!result.html.includes('data-embed-slug')) return result.html;

  const tree = htmlParser.parse(result.html);
  await expandTreeEmbeds(tree, index, [], new Map());
  return htmlStringifier.stringify(tree);
}

/** @param {Note[]} notes @returns {Promise<RenderedNote[]>} */
export async function buildKnowledge(notes) {
  const index = await buildKnowledgeIndex(notes);
  return Promise.all(index.notes.map((note) => renderSingleNote(note, index)));
}

/** A private preview resolves public links without publishing private text in the graph.
 * @param {string} raw @param {RenderedNote[]} garden */
export async function renderNote(raw, garden) {
  /** @type {Map<string,string[]>} */
  const names = new Map();
  for (const note of garden) {
    for (const name of [
      note.title,
      note.title_fa,
      note.title_en,
      ...note.aliases,
      ...extractNotePaths(note),
    ]) {
      registerLookupName(names, name, note.slug, false);
    }
  }
  /** @type {Map<string, string[]>} */
  const uidLookup = new Map();
  for (const note of garden) {
    registerLookupName(names, note.slug, note.slug, true);
    if (note.uid) {
      const uidKey = normalizeLookup(note.uid);
      if (uidKey) {
        const list = uidLookup.get(uidKey) ?? [];
        if (!list.includes(note.slug)) list.push(note.slug);
        uidLookup.set(uidKey, list);
      }
    }
  }
  for (const [uidKey, slugs] of uidLookup) {
    names.set(uidKey, slugs);
  }
  for (const note of garden) {
    if (note.fm_slug && normalizeLookup(note.fm_slug) !== normalizeLookup(note.slug)) {
      registerLookupName(names, note.fm_slug, note.slug, false);
    }
  }
  const fmLang = parseFrontmatter(raw).frontmatter?.lang;
  const noteLang = fmLang === 'en' ? 'en' : 'fa';
  const elementIds = new Map(garden.map((note) => [note.slug, extractElementIds(note.html)]));
  const result = await render(
    raw,
    names,
    new Map(garden.map((note) => [note.slug, note.headings])),
    true,
    new Map(garden.map((note) => [note.slug, note.blocks])),
    garden,
    { noteLang, elementIds }
  );
  if (!result.html.includes('data-embed-slug')) return result.html;
  const tree = htmlParser.parse(result.html);
  expandEmbeds(
    tree,
    new Map(garden.map((note) => [note.slug, htmlParser.parse(note.html)])),
    []
  );
  return htmlStringifier.stringify(tree);
}

import { resolveVaultImage } from '../obsidian-plugins.mjs';
import { getVaultAssets } from '../vault-assets.mjs';

/** @param {string} value */
export const normalizeLookup = (value) => value.trim().normalize('NFC').toLocaleLowerCase('fa');

/** @param {string} slug */
export const noteHref = (slug) => `/notes/${encodeURIComponent(slug)}`;

/**
 * Determine the display/resolution locale (`'fa'` | `'en'`) of a note.
 * @param {{ slug?: string; lang?: string; render_meta?: { lang?: string } } | null | undefined} note
 * @returns {'fa' | 'en'}
 */
export function detectNoteLang(note) {
  if (!note) return 'fa';
  if (note.render_meta?.lang === 'en' || note.lang === 'en') return 'en';
  if (note.render_meta?.lang === 'fa' || note.lang === 'fa') return 'fa';
  if (typeof note.slug === 'string' && note.slug.endsWith('--en')) return 'en';
  return 'fa';
}

/**
 * Resolve the peer translation slug (`fa` <-> `en`) if present in `bySlug`.
 * @param {{ slug?: string; render_meta?: { peer_slug?: string } } | null | undefined} note
 * @param {Map<string, any> | null | undefined} bySlug
 * @returns {string}
 */
export function resolveNotePeerSlug(note, bySlug) {
  if (!note || !bySlug || typeof note.slug !== 'string' || !note.slug) return '';
  const metaPeer =
    typeof note.render_meta?.peer_slug === 'string' ? note.render_meta.peer_slug.trim() : '';
  if (metaPeer && metaPeer !== note.slug && bySlug.has(metaPeer)) return metaPeer;
  const derived = note.slug.endsWith('--en') ? note.slug.slice(0, -4) : `${note.slug}--en`;
  return derived && derived !== note.slug && bySlug.has(derived) ? derived : '';
}

/**
 * Pick the localized title of a note for a given locale (`'fa'` | `'en'`).
 * @param {{ slug?: string; title?: string; title_fa?: string; title_en?: string; render_meta?: { title_fa?: string; title_en?: string } } | null | undefined} note
 * @param {'fa' | 'en' | ''} [noteLang]
 * @returns {string}
 */
export function localizedNoteTitle(note, noteLang = 'fa') {
  if (!note) return '';
  if (noteLang === 'en') {
    return (
      note.render_meta?.title_en ||
      note.title_en ||
      note.title ||
      note.render_meta?.title_fa ||
      note.title_fa ||
      note.slug ||
      ''
    );
  }
  return (
    note.render_meta?.title_fa ||
    note.title_fa ||
    note.title ||
    note.render_meta?.title_en ||
    note.title_en ||
    note.slug ||
    ''
  );
}

/** @param {string} raw */
export function stripWikiBrackets(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\[\[(.*)\]\]$/, '$1')
    .split('|')[0]
    .trim();
}

/**
 * @param {{ relative_path?: string }} note
 * @returns {string[]}
 */
export function extractNotePaths(note) {
  if (!note.relative_path) return [];
  const base = note.relative_path.split('/').pop() ?? '';
  return [
    note.relative_path.replace(/\.(md|ipynb)$/, ''),
    note.relative_path.replace(/^[^/]+\//, '').replace(/\.(md|ipynb)$/, ''),
    base.replace(/\.(md|ipynb)$/, ''),
  ].filter(Boolean);
}

/**
 * @param {string} slug
 * @param {Map<string, any> | Array<{ slug: string }>} metadata
 */
function findNoteBySlug(slug, metadata) {
  if (!slug || !metadata) return undefined;
  return metadata instanceof Map ? metadata.get(slug) : metadata.find((m) => m.slug === slug);
}

/**
 * Resolve a clean target string against the canonical name/slug/uid index,
 * honoring note locale (`'fa'` | `'en'`) when bilingual `--en` peers exist.
 * @param {string} cleanTarget
 * @param {Map<string, string[]>} names
 * @param {Map<string, { slug: string; relative_path?: string; lang?: string; render_meta?: { lang?: string } }> | Array<{ slug: string; relative_path?: string; lang?: string; render_meta?: { lang?: string } }>} metadata
 * @param {'fa' | 'en' | ''} [noteLang]
 * @returns {string[]}
 */
export function resolveTargetCandidates(cleanTarget, names, metadata, noteLang = '') {
  const baseTarget = cleanTarget.replace(/\.excalidraw\.md$/, '.excalidraw');
  if (noteLang === 'en') {
    const enSlug = baseTarget.endsWith('--en') ? baseTarget : `${baseTarget}--en`;
    if (findNoteBySlug(enSlug, metadata)) return [enSlug];
    if (findNoteBySlug(baseTarget, metadata)) return [baseTarget];
  } else if (noteLang === 'fa') {
    if (findNoteBySlug(baseTarget, metadata)) return [baseTarget];
  }

  const key = normalizeLookup(baseTarget);
  let candidates = names.get(key) ?? [];
  if (!candidates.length && cleanTarget.includes('/')) {
    const stem = cleanTarget.split('/').pop()?.trim() ?? '';
    const cleanStem = stem.replace(/\.excalidraw\.md$/, '.excalidraw');
    if (noteLang === 'en') {
      const enStem = cleanStem.endsWith('--en') ? cleanStem : `${cleanStem}--en`;
      if (findNoteBySlug(enStem, metadata)) return [enStem];
    } else if (noteLang === 'fa') {
      if (findNoteBySlug(cleanStem, metadata)) return [cleanStem];
    }
    candidates = names.get(normalizeLookup(cleanStem)) ?? [];
  }
  if (candidates.length > 1 && cleanTarget.includes('/')) {
    const normalizedTarget = normalizeLookup(cleanTarget);
    const exact = candidates.filter((slug) => {
      const n = findNoteBySlug(slug, metadata);
      return n && normalizeLookup(n.relative_path || '').includes(normalizedTarget);
    });
    if (exact.length === 1) candidates = exact;
  }
  if (candidates.length > 1 && noteLang) {
    const langMatched = candidates.filter((slug) => {
      const n = findNoteBySlug(slug, metadata);
      return n && detectNoteLang(n) === noteLang;
    });
    if (langMatched.length === 1) candidates = langMatched;
  }
  return candidates;
}

/** @param {string} cleanTarget */
export function isMediaEmbed(cleanTarget) {
  return (
    cleanTarget.endsWith('.pdf') ||
    /\.(mp3|wav|ogg|m4a)$/i.test(cleanTarget) ||
    /\.(mp4|webm|ogv)$/i.test(cleanTarget) ||
    cleanTarget.endsWith('.canvas') ||
    Boolean(resolveVaultImage(cleanTarget, getVaultAssets()))
  );
}

/**
 * Parse typed attribute block `{rel=refutes, condition="dim = inf"}` after a wikilink.
 * @param {string} attrsRaw
 * @returns {{ rel: string; attrs: Record<string, string> }}
 */
export function parseTypedWikilinkAttrs(attrsRaw) {
  /** @type {Record<string, string>} */
  const attrs = {};
  if (!attrsRaw) return { rel: '', attrs };
  const re = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s}]+))/g;
  /** @type {RegExpExecArray | null} */
  let m;
  while ((m = re.exec(attrsRaw)) !== null) {
    const k = m[1];
    const v = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (k) attrs[k] = v;
  }
  const rawRel = attrs.rel || '';
  const rel = rawRel ? (rawRel.startsWith('rel_') ? rawRel : `rel_${rawRel}`) : '';
  return { rel, attrs };
}

/**
 * Parse inner text of `[[...]]` into clean target, anchor, and optional alias.
 * Supports escaped table pipes (`\|`).
 * @param {string} rawInner
 * @returns {{ targetAndAnchor: string; cleanTarget: string; anchor: string; alias: string | undefined; rawInner: string }}
 */
export function parseWikilinkInner(rawInner) {
  const pipeMatch = rawInner.match(/(?<!\\)\|/) || rawInner.match(/\\\|/);
  const targetAndAnchor =
    pipeMatch && pipeMatch.index !== undefined ? rawInner.slice(0, pipeMatch.index) : rawInner;
  const alias =
    pipeMatch && pipeMatch.index !== undefined
      ? rawInner.slice(pipeMatch.index + pipeMatch[0].length)
      : undefined;

  const hashIdx = targetAndAnchor.indexOf('#');
  const targetPart = hashIdx >= 0 ? targetAndAnchor.slice(0, hashIdx) : targetAndAnchor;
  const rawAnchor = hashIdx >= 0 ? targetAndAnchor.slice(hashIdx + 1) : '';
  const anchor = rawAnchor ? rawAnchor.replace(/[\s\\]+$/, '').trim() : '';
  const cleanTarget = targetPart
    .replace(/[\s\\\/]+$/, '')
    .trim()
    .replace(/\.(md|ipynb)$/, '');

  return { targetAndAnchor: targetAndAnchor.trim(), cleanTarget, anchor, alias, rawInner };
}

import { escapeHtml } from './canvas-sanitize.mjs';
import { createFreshMacros, renderIsolatedKatex } from './pipeline/katex-core.mjs';

const INLINE_MATH_RE =
  /(\\\$)|(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$|(?<!\\)\$((?:\\.|[^$\n\\])+?)(?<!\\)\$/g;

/**
 * Render prose strings containing inline $...$ or $$...$$ LaTeX formulas
 * into HTML-safe markup for slogans, card summaries, and quiz fields.
 * Uses isolated per-call macros so `\gdef` cannot leak across fields/requests.
 * @param {string | undefined | null} text
 * @returns {string}
 */
export function renderInlineMathHtml(text) {
  if (!text || typeof text !== 'string') return '';
  let out = '';
  let lastIndex = 0;
  const macros = createFreshMacros();
  INLINE_MATH_RE.lastIndex = 0;

  for (const match of text.matchAll(INLINE_MATH_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      out += escapeHtml(text.slice(lastIndex, start));
    }
    if (match[1]) {
      out += '$';
    } else {
      const displayMode = match[2] !== undefined;
      const formula = (match[2] ?? match[3] ?? '').trim();
      out += formula
        ? renderIsolatedKatex(formula, { displayMode, macros, throwOnError: false })
        : escapeHtml(match[0]);
    }
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    out += escapeHtml(text.slice(lastIndex));
  }
  return out;
}

const RICH_PROSE_TOKEN_RE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;

/**
 * Format plain prose segments outside math delimiters, rendering inline `` `code` ``
 * as isolated LTR code spans and `**bold**` as `<strong>` after HTML escaping.
 * @param {string} plain
 * @returns {string}
 */
function formatRichPlainSegment(plain) {
  if (!plain) return '';
  let out = '';
  let lastIdx = 0;
  RICH_PROSE_TOKEN_RE.lastIndex = 0;
  for (const m of plain.matchAll(RICH_PROSE_TOKEN_RE)) {
    const start = m.index ?? 0;
    if (start > lastIdx) {
      out += escapeHtml(plain.slice(lastIdx, start));
    }
    if (m[1] !== undefined) {
      out += `<code class="geogebra-inline-code" dir="ltr">${escapeHtml(m[1])}</code>`;
    } else if (m[2] !== undefined) {
      out += `<strong>${escapeHtml(m[2])}</strong>`;
    }
    lastIdx = start + m[0].length;
  }
  if (lastIdx < plain.length) {
    out += escapeHtml(plain.slice(lastIdx));
  }
  return out;
}

/**
 * Render prose strings containing `$...$` / `$$...$$` LaTeX formulas alongside
 * inline `` `code` `` and `**bold**` spans into safe HTML.
 * @param {string | undefined | null} text
 * @returns {string}
 */
export function renderInlineRichMathHtml(text) {
  if (!text || typeof text !== 'string') return '';
  let out = '';
  let lastIndex = 0;
  const macros = createFreshMacros();
  INLINE_MATH_RE.lastIndex = 0;

  for (const match of text.matchAll(INLINE_MATH_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      out += formatRichPlainSegment(text.slice(lastIndex, start));
    }
    if (match[1]) {
      out += '$';
    } else {
      const displayMode = match[2] !== undefined;
      const formula = (match[2] ?? match[3] ?? '').trim();
      out += formula
        ? renderIsolatedKatex(formula, { displayMode, macros, throwOnError: false })
        : escapeHtml(match[0]);
    }
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    out += formatRichPlainSegment(text.slice(lastIndex));
  }
  return out;
}

/**
 * Filter out internal editorial/workflow status tags (e.g. `status/ready`, `status-draft`)
 * while retaining reader-facing topic tags.
 * @param {unknown} tags
 * @returns {string[]}
 */
export function filterDisplayTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag) => typeof tag === 'string' && tag.trim() && !/^status([/-]|$)/i.test(tag.trim()));
}

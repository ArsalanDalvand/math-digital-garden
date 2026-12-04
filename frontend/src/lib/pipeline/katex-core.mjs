import katex from 'katex';
import { escapeHtml } from '../canvas-sanitize.mjs';

/**
 * Frozen base macro dictionary. Always clone via `createFreshMacros()` per document/render
 * so `\gdef` / `\newcommand` in one note or transclusion can never leak into another.
 * @type {Readonly<Record<string, string>>}
 */
export const BASE_MACROS = Object.freeze({
  '\\mathds': '\\mathbb',
});

/**
 * Create a fresh mutable macro map cloned from `BASE_MACROS`.
 * @returns {Record<string, string>}
 */
export function createFreshMacros() {
  return structuredClone(/** @type {Record<string, string>} */ (BASE_MACROS));
}

const PERSIAN_ARABIC_CHAR_RE = /[\u0600-\u06FF\u200C\u200E\u200F\u064B-\u065F\u0670]/;

/**
 * Strict KaTeX callback: allow ONLY non-Latin text metrics/Persian glyphs inside math,
 * and fail loudly on invalid/deprecated LaTeX constructs.
 * @param {string} errorCode
 * @param {string} errorMsg
 * @param {{ allowBbHtmlClass?: boolean }} [opts]
 * @returns {'ignore' | 'error'}
 */
export function umkoKatexStrict(errorCode, errorMsg, opts = {}) {
  if (errorCode === 'unicodeTextInMathMode' || errorCode === 'symbolNotInFont') {
    return 'ignore';
  }
  if (errorCode === 'unknownSymbol' && PERSIAN_ARABIC_CHAR_RE.test(String(errorMsg || ''))) {
    return 'ignore';
  }
  if (opts.allowBbHtmlClass && errorCode === 'htmlExtension') {
    return 'ignore';
  }
  return 'error';
}

/**
 * Narrow KaTeX trust callback: permit ONLY `\htmlClass{umko-bb}{...}` emitted by the
 * internal blackboard-digit micro-font shim. Rejects `\href`, `\url`, `\includegraphics`,
 * `\htmlStyle`, `\htmlId`, `\htmlData`, and all other classes.
 * @param {{ command?: string; class?: string } | null | undefined} context
 * @returns {boolean}
 */
export function umkoKatexTrust(context) {
  return Boolean(context && context.command === '\\htmlClass' && context.class === 'umko-bb');
}

const BB_COMMAND_BRACED_RE = /\\(mathbb|mathds)\s*\{([^{}]+)\}/g;
const BB_COMMAND_BARE_RE = /\\(mathbb|mathds)[ \t]+([0-9a-jl-z])(?![a-zA-Z0-9])/g;
const NEEDS_BB_SHIM_CHAR_RE = /[0-9a-jl-z]/;

/** @param {string} inner */
function rewriteBlackboardGroup(inner) {
  let out = '';
  for (const ch of inner) {
    if (/[0-9a-jl-z]/.test(ch)) {
      out += `\\htmlClass{umko-bb}{\\mathrm{${ch}}}`;
    } else if (/[A-Zk]/.test(ch)) {
      out += `\\mathbb{${ch}}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Rewrite `\mathbb{1}` / `\mathds{1}` / lowercase blackboard letters (except `k`)
 * into a narrowly-scoped `\htmlClass{umko-bb}{\mathrm{...}}` wrapper while leaving
 * standard `\mathbb{R}`..`\mathbb{Z}` untouched.
 * @param {string} tex
 * @returns {{ tex: string; usedShim: boolean }}
 */
export function preprocessBlackboardShim(tex) {
  if (!tex || (!tex.includes('\\mathbb') && !tex.includes('\\mathds'))) {
    return { tex, usedShim: false };
  }
  let usedShim = false;
  let next = tex.replace(BB_COMMAND_BRACED_RE, (full, _cmd, inner) => {
    if (!NEEDS_BB_SHIM_CHAR_RE.test(inner)) return full;
    usedShim = true;
    return rewriteBlackboardGroup(inner);
  });
  next = next.replace(BB_COMMAND_BARE_RE, (_full, _cmd, ch) => {
    usedShim = true;
    return `\\htmlClass{umko-bb}{\\mathrm{${ch}}}`;
  });
  return { tex: next, usedShim };
}

/** @param {string} text */
function toMathematicalDoubleStruck(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) {
      out += String.fromCodePoint(0x1d7d8 + (code - 48));
    } else if (code >= 97 && code <= 122) {
      out += String.fromCodePoint(0x1d552 + (code - 97));
    } else {
      out += ch;
    }
  }
  return out;
}

const ANNOTATION_RE = /<annotation encoding="application\/x-tex">[\s\S]*?<\/annotation>/;
const BB_SPAN_RE = /<span class="enclosing umko-bb">(<span class="[^"]*">[^<]*<\/span>)<\/span>/g;

/**
 * Map ASCII placeholder glyphs inside `.umko-bb` spans to Unicode Mathematical
 * Double-Struck codepoints (`U+1D7D8–U+1D7E1`, `U+1D552–U+1D56B`) and restore
 * the original TeX inside `<annotation encoding="application/x-tex">` for copy-tex.
 * @param {string} html
 * @param {string} originalTex
 * @param {boolean} usedShim
 * @returns {string}
 */
export function postprocessKatexHtml(html, originalTex, usedShim) {
  if (!usedShim) return html;
  let out = html.replace(
    ANNOTATION_RE,
    `<annotation encoding="application/x-tex">${escapeHtml(originalTex)}</annotation>`
  );
  out = out.replace(BB_SPAN_RE, (_full, innerSpan) => {
    const mapped = innerSpan.replace(
      />([^<]+)</g,
      (/** @type {string} */ _m, /** @type {string} */ txt) => `>${toMathematicalDoubleStruck(txt)}<`
    );
    return `<span class="enclosing umko-bb">${mapped}</span>`;
  });
  return out;
}

/**
 * Render LaTeX math with isolated per-document macros, strict validation, and
 * blackboard-digit micro-font shimming.
 * @param {string} tex
 * @param {{
 *   displayMode?: boolean;
 *   macros?: Record<string, string>;
 *   throwOnError?: boolean;
 * }} [options]
 * @returns {string}
 */
export function renderIsolatedKatex(tex, options = {}) {
  const displayMode = Boolean(options.displayMode);
  const macros = options.macros ?? createFreshMacros();
  const throwOnError = Boolean(options.throwOnError);

  const hasUnsafeExtensionCmd = /\\(?:href|url|includegraphics|htmlClass|htmlId|htmlStyle|htmlData)\b/.test(tex);
  const { tex: preparedTex, usedShim } = hasUnsafeExtensionCmd
    ? { tex, usedShim: false }
    : preprocessBlackboardShim(tex);

  try {
    const rawHtml = katex.renderToString(preparedTex, {
      displayMode,
      macros,
      throwOnError: true,
      trust: usedShim ? umkoKatexTrust : false,
      strict: (code, msg) => umkoKatexStrict(code, msg, { allowBbHtmlClass: usedShim }),
    });
    return postprocessKatexHtml(rawHtml, tex, usedShim);
  } catch (err) {
    if (throwOnError) throw err;
    const rawHtml = katex.renderToString(preparedTex, {
      displayMode,
      macros,
      throwOnError: false,
      trust: usedShim ? umkoKatexTrust : false,
      strict: 'ignore',
    });
    return postprocessKatexHtml(rawHtml, tex, usedShim);
  }
}

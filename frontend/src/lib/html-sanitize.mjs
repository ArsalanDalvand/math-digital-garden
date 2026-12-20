import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import rehypeStringify from 'rehype-stringify';

const htmlParser = unified().use(rehypeParse, { fragment: true });
const htmlSerializer = unified().use(rehypeStringify, { allowDangerousHtml: false });

const VOID_TAGS = new Set(['br', 'hr', 'wbr']);

const ALLOWED_TAGS = new Set([
  'a',
  'abbr',
  'annotation',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'button',
  'code',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'iframe',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'math',
  'mfrac',
  'mi',
  'mn',
  'mo',
  'mover',
  'mroot',
  'mrow',
  'ms',
  'mspace',
  'msqrt',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
  'ol',
  'p',
  'pre',
  'rp',
  'rt',
  'ruby',
  's',
  'section',
  'semantics',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'umko-tabs',
  'wbr',
]);

const ALLOWED_ROLES = new Set([
  'button',
  'group',
  'heading',
  'note',
  'region',
  'status',
  'tab',
  'tablist',
  'tabpanel',
]);

const ALLOWED_DATA_ATTRS = new Set([
  'data-uses',
  'data-proves',
  'data-cites',
  'data-distractor',
  'data-reason',
  'data-hyp-id',
  'data-goal-id',
  'data-ce',
  'data-answer',
  'data-hint',
  'data-lab',
  'data-set',
  'data-ratio',
  'data-sticky',
  'data-qc-choice',
  'data-note-preview',
  'data-wikilink-type',
  'data-wikilink-target',
  'data-geogebra',
  'data-geogebra-host',
  'data-geogebra-id',
  'data-geogebra-lang',
  'data-geogebra-poster',
  'data-geogebra-summary',
  'data-mathplot',
  'data-microlab',
]);

/**
 * Convert a HAST camelCase `data*` property key (e.g. `dataHypId`) to kebab-case (`data-hyp-id`).
 * @param {string} key
 * @returns {string}
 */
function hastDataKeyToKebab(key) {
  if (key.startsWith('data-')) return key.toLowerCase();
  if (!key.startsWith('data') || key.length <= 4) return '';
  return key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

const MATHML_TAGS = new Set([
  'annotation',
  'math',
  'mfrac',
  'mi',
  'mn',
  'mo',
  'mover',
  'mroot',
  'mrow',
  'ms',
  'mspace',
  'msqrt',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
  'semantics',
]);

/**
 * Validate hyperlink targets after stripping ASCII control characters and whitespace.
 * @param {unknown} rawHref
 * @returns {string | null}
 */
export function isSafeHref(rawHref) {
  if (typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters used to obfuscate URI schemes
  const normalized = trimmed.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (
    normalized.startsWith('https://') ||
    normalized.startsWith('http://') ||
    normalized.startsWith('mailto:') ||
    normalized.startsWith('#')
  ) {
    return trimmed;
  }
  if (normalized.startsWith('/') && !normalized.startsWith('//')) {
    return trimmed;
  }
  return null;
}

/**
 * Allow only external HTTP(S) origins inside user-authored raw HTML iframes.
 * Internal `/vault/` PDF embeds are generated directly as HAST elements in markdown.mjs.
 * @param {unknown} rawSrc
 * @returns {string | null}
 */
export function isSafeIframeSrc(rawSrc) {
  if (typeof rawSrc !== 'string') return null;
  const trimmed = rawSrc.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters before checking URL scheme
  const normalized = trimmed.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (normalized.startsWith('https://') || normalized.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

/** @param {Record<string, unknown>} props @param {string} tag */
function sanitizeElementProperties(props, tag) {
  /** @type {Record<string, unknown>} */
  const out = {};

  if (tag === 'iframe') {
    const safeSrc = isSafeIframeSrc(props.src);
    if (!safeSrc) return null;
    out.src = safeSrc;
    if (props.width != null && /^\d{1,4}(?:%|px)?$/i.test(String(props.width).trim())) {
      out.width = String(props.width).trim();
    }
    if (props.height != null && /^\d{1,4}(?:%|px)?$/i.test(String(props.height).trim())) {
      out.height = String(props.height).trim();
    }
    if (typeof props.title === 'string' && props.title.trim()) {
      out.title = props.title.trim().slice(0, 200);
    }
    out.sandbox = 'allow-scripts allow-popups';
    out.loading = 'lazy';
    out.referrerPolicy = 'no-referrer';
    return out;
  }

  if (typeof props.id === 'string' && /^[a-zA-Z][a-zA-Z0-9_:-]{0,127}$/.test(props.id.trim())) {
    out.id = props.id.trim();
  }
  if (typeof props.dir === 'string' && ['ltr', 'rtl', 'auto'].includes(props.dir.toLowerCase())) {
    out.dir = props.dir.toLowerCase();
  }
  if (typeof props.lang === 'string' && /^[a-zA-Z-]{2,16}$/.test(props.lang.trim())) {
    out.lang = props.lang.trim();
  }
  if (typeof props.title === 'string' && props.title.trim()) {
    out.title = props.title.trim().slice(0, 200);
  }
  if (typeof props.role === 'string' && ALLOWED_ROLES.has(props.role.trim().toLowerCase())) {
    out.role = props.role.trim().toLowerCase();
  }
  if (props.hidden !== undefined && props.hidden !== false) {
    out.hidden = true;
  }
  for (const [camelKey, kebabKey] of [
    ['ariaHidden', 'aria-hidden'],
    ['ariaExpanded', 'aria-expanded'],
    ['ariaPressed', 'aria-pressed'],
    ['ariaSelected', 'aria-selected'],
  ]) {
    const rawVal = props[camelKey] ?? props[kebabKey];
    if (rawVal === 'true' || rawVal === 'false' || typeof rawVal === 'boolean') {
      out[camelKey] = String(rawVal);
    }
  }
  const ariaLiveRaw = props.ariaLive ?? props['aria-live'];
  if (typeof ariaLiveRaw === 'string' && ['polite', 'assertive', 'off'].includes(ariaLiveRaw.trim().toLowerCase())) {
    out.ariaLive = ariaLiveRaw.trim().toLowerCase();
  }
  const ariaLabelRaw = props.ariaLabel ?? props['aria-label'];
  if (typeof ariaLabelRaw === 'string' && ariaLabelRaw.trim()) {
    out.ariaLabel = ariaLabelRaw.trim().slice(0, 200);
  }
  if (Array.isArray(props.className)) {
    const safeClasses = props.className
      .map((c) => String(c).trim())
      .filter((c) => /^[a-zA-Z0-9_-]+$/.test(c));
    if (safeClasses.length) out.className = safeClasses;
  }
  if (tag === 'button') {
    if (typeof props.type === 'string' && props.type.trim().toLowerCase() === 'button') {
      out.type = 'button';
    }
  }

  for (const [propKey, propVal] of Object.entries(props)) {
    if (!propKey.startsWith('data')) continue;
    const kebab = hastDataKeyToKebab(propKey);
    if (!kebab) continue;
    if (!ALLOWED_DATA_ATTRS.has(kebab) && !/^data-umko-[a-z0-9-]+$/.test(kebab)) continue;
    if (typeof propVal === 'string' || typeof propVal === 'number' || typeof propVal === 'boolean') {
      const maxLen =
        kebab === 'data-umko-quiz' ||
        kebab === 'data-geogebra' ||
        kebab === 'data-mathplot' ||
        kebab === 'data-microlab'
          ? 200_000
          : 500;
      out[kebab] = String(propVal).slice(0, maxLen);
    }
  }

  if (tag === 'img') {
    const rawSrc = typeof props.src === 'string' ? props.src.trim() : '';
    if (!rawSrc.startsWith('/') || rawSrc.startsWith('//')) return null;
    out.src = rawSrc.slice(0, 500);
    if (typeof props.alt === 'string') out.alt = props.alt.slice(0, 500);
    if (typeof props.loading === 'string' && ['lazy', 'eager'].includes(props.loading)) {
      out.loading = props.loading;
    }
    if (typeof props.decoding === 'string' && ['async', 'auto', 'sync'].includes(props.decoding)) {
      out.decoding = props.decoding;
    }
    return out;
  }

  if (tag === 'math') {
    if (props.xmlns === 'http://www.w3.org/1998/Math/MathML') {
      out.xmlns = props.xmlns;
    }
    if (typeof props.display === 'string' && ['block', 'inline'].includes(props.display.toLowerCase())) {
      out.display = props.display.toLowerCase();
    }
  } else if (tag === 'annotation') {
    if (
      typeof props.encoding === 'string' &&
      ['application/x-tex', 'text/plain'].includes(props.encoding.trim())
    ) {
      out.encoding = props.encoding.trim();
    }
  }
  if (MATHML_TAGS.has(tag)) {
    if (typeof props.mathvariant === 'string' && /^[a-z-]+$/.test(props.mathvariant.trim())) {
      out.mathvariant = props.mathvariant.trim();
    }
  }

  if (tag === 'a') {
    const safeHref = isSafeHref(props.href);
    if (safeHref) {
      out.href = safeHref;
    }
    if (props.target === '_blank') {
      out.target = '_blank';
      out.rel = ['noopener', 'noreferrer'];
    }
  } else if (tag === 'details') {
    if (props.open !== undefined && props.open !== false) {
      out.open = true;
    }
  } else if (tag === 'th' || tag === 'td') {
    if (typeof props.align === 'string' && ['left', 'right', 'center'].includes(props.align.toLowerCase())) {
      out.align = props.align.toLowerCase();
    }
    for (const spanKey of ['colSpan', 'rowSpan']) {
      const val = Number(props[spanKey]);
      if (Number.isInteger(val) && val >= 1 && val <= 100) {
        out[spanKey] = val;
      }
    }
  }

  return out;
}

/** @param {any} node @returns {any} */
function sanitizeHastNode(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'text') {
    return { type: 'text', value: String(node.value ?? '') };
  }
  if (node.type !== 'element') {
    return null;
  }
  const tag = String(node.tagName || '').toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) {
    return null;
  }
  const properties = sanitizeElementProperties(node.properties || {}, tag);
  if (properties === null) {
    return null;
  }
  const children = Array.isArray(node.children)
    ? node.children.map(sanitizeHastNode).filter(Boolean)
    : [];
  return {
    type: 'element',
    tagName: tag,
    properties,
    children,
  };
}

/**
 * Sanitize a raw HTML fragment node from remark-rehype using WHATWG HTML parsing.
 * Preserves split inline opening/closing tags (e.g. `<kbd>` ... `</kbd>`) while dropping all
 * unsafe elements, event handlers, obfuscated URIs, and privileged iframe flags.
 * @param {string} raw
 * @returns {string}
 */
export function sanitizeRawHtml(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const pureClose = trimmed.match(/^<\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>$/);
  if (pureClose) {
    const closeTag = pureClose[1].toLowerCase();
    if (ALLOWED_TAGS.has(closeTag) && !VOID_TAGS.has(closeTag)) {
      return `</${closeTag}>`;
    }
    return '';
  }

  const parsed = htmlParser.parse(raw);
  const children = (parsed.children || []).map(sanitizeHastNode).filter(Boolean);
  if (!children.length) return '';

  const serialized = htmlSerializer.stringify({ type: 'root', children });

  // If Markdown emitted a lone opening tag (e.g. `<kbd>` or `<details open>`) matched by a later
  // closing `raw` node, strip the auto-closed ending tag that rehype-stringify appended.
  const isLoneOpening = !raw.includes('</') && !/\/>\s*$/.test(trimmed);
  if (
    isLoneOpening &&
    children.length === 1 &&
    children[0].type === 'element' &&
    children[0].children.length === 0 &&
    !VOID_TAGS.has(children[0].tagName)
  ) {
    const closeSuffix = `</${children[0].tagName}>`;
    if (serialized.endsWith(closeSuffix)) {
      return serialized.slice(0, -closeSuffix.length);
    }
  }

  return serialized;
}

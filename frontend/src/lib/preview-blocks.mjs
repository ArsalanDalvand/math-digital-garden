import { unified } from 'unified';
import remarkParse from 'remark-parse';

const parser = unified().use(remarkParse);

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const UMKO_OPEN_RE = /^ {0,3}(:{3,})([a-zA-Z][a-zA-Z0-9_-]*)(?:\[[^\r\n]*\])?(?:\{[^\r\n]*\})?[ \t]*$/;
const UMKO_CLOSE_RE = /^ {0,3}(:{3,})[ \t]*$/;
const INTERACTIVE_FENCE_LANGS = new Set(['quiz', 'mermaid', 'geogebra', 'ggb']);

/**
 * Scan top-level UMKO v2.0 directive containers (`:::pitfall`, `:::::proof`, etc.)
 * and interactive fenced blocks (`quiz`, `mermaid`, `geogebra`, `ggb`) with exact offsets.
 * @param {string} raw
 * @returns {Array<{ from: number; to: number }>}
 */
function scanStructuredBlocks(raw) {
  /** @type {Array<{ from: number; to: number }>} */
  const ranges = [];
  /** @type {Array<{ colonCount: number; start: number }>} */
  const containerStack = [];

  /** @type {{ markerChar: string; markerLen: number; start: number; interactive: boolean } | null} */
  let activeFence = null;
  let offset = 0;

  while (offset < raw.length) {
    const nlIdx = raw.indexOf('\n', offset);
    const lineEndNoNl =
      nlIdx === -1
        ? raw.length
        : nlIdx > offset && raw[nlIdx - 1] === '\r'
          ? nlIdx - 1
          : nlIdx;
    const line = raw.slice(offset, lineEndNoNl);

    if (activeFence) {
      const fence = activeFence;
      const trimmed = line.replace(/^ {0,3}/, '').replace(/[ \t]+$/, '');
      if (
        trimmed.length >= fence.markerLen &&
        [...trimmed].every((ch) => ch === fence.markerChar)
      ) {
        if (fence.interactive && containerStack.length === 0) {
          ranges.push({ from: fence.start, to: lineEndNoNl });
        }
        activeFence = null;
      }
      offset = nlIdx === -1 ? raw.length : nlIdx + 1;
      continue;
    }

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (!(marker[0] === '`' && fenceMatch[2].includes('`'))) {
        activeFence = {
          markerChar: marker[0],
          markerLen: marker.length,
          start: offset,
          interactive: INTERACTIVE_FENCE_LANGS.has(info),
        };
        offset = nlIdx === -1 ? raw.length : nlIdx + 1;
        continue;
      }
    }

    const openMatch = UMKO_OPEN_RE.exec(line);
    if (openMatch) {
      containerStack.push({ colonCount: openMatch[1].length, start: offset });
      offset = nlIdx === -1 ? raw.length : nlIdx + 1;
      continue;
    }

    const closeMatch = UMKO_CLOSE_RE.exec(line);
    if (closeMatch && containerStack.length > 0) {
      const closeLen = closeMatch[1].length;
      let popped = containerStack.pop();
      // Unwind mismatched inner frames if an outer closing fence has >= colons.
      while (containerStack.length > 0 && popped && closeLen > popped.colonCount) {
        popped = containerStack.pop();
      }
      if (containerStack.length === 0 && popped) {
        ranges.push({ from: popped.start, to: lineEndNoNl });
      }
    }

    offset = nlIdx === -1 ? raw.length : nlIdx + 1;
  }

  // If a top-level container/fence stayed unclosed until EOF, ignore rather than mis-wrapping.
  return ranges;
}

/** @param {string} raw */
export function previewBlocks(raw) {
  const structured = scanStructuredBlocks(raw);
  /** @param {number} from @param {number} to */
  const overlapsStructured = (from, to) =>
    structured.some((r) => from < r.to && to > r.from);

  const mdBlocks = parser.parse(raw).children.flatMap((node) => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return [];
    if (overlapsStructured(from, to)) return [];
    const source = raw.slice(from, to);
    const callout = node.type === 'blockquote' && /^ {0,3}>[ \t]*\[![^\]\r\n]+\]/.test(source);
    const embed = node.type === 'paragraph' && /^!\[\[[^\]\r\n]+\]\]$/.test(source.trim());
    return callout || embed ? [{ from, to }] : [];
  });

  const combined = [...structured, ...mdBlocks].sort((a, b) => a.from - b.from || a.to - b.to);
  /** @type {Array<{ from: number; to: number; raw: string }>} */
  const out = [];
  let prevEnd = -1;
  for (const b of combined) {
    if (b.from < prevEnd) continue;
    out.push({ from: b.from, to: b.to, raw: raw.slice(b.from, b.to) });
    prevEnd = b.to;
  }
  return out;
}

/**
 * Strip Markdown, wikilinks, LaTeX delimiters, and UMKO directive syntax for rendered-to-raw line matching.
 * @param {string} line
 * @returns {string}
 */
export function stripMarkdownForMatch(line) {
  return String(line ?? '')
    .replace(/^ {0,3}:{3,}[a-zA-Z0-9_-]*\[?/, '')
    .replace(/\](?:\{[^}\r\n]*\})?[ \t]*$/, '')
    .replace(/\{#[a-zA-Z0-9_-]+\}[ \t]*$/, '')
    .replace(
      /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g,
      (_m, target, alias) => alias || target,
    )
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/:cloze\[([^\]]+)\](?:\{[^}]*\})?/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\$\$?([^$\n]+?)\$\$?/g, '$1')
    .replace(/^[\s>*#\-+0-9.)]+/, '')
    .replace(/[*_~\\{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Locate the document offset inside a raw Markdown block that best corresponds to clicked rendered text.
 * @param {string} raw
 * @param {number} baseFrom
 * @param {string} targetText
 * @param {number | null} [fallbackFraction]
 * @returns {number | null}
 */
export function findOffsetInBlock(raw, baseFrom, targetText, fallbackFraction = null) {
  const cleanTarget = String(targetText ?? '')
    .replace(/[*_~\\{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = raw.split('\n');

  if (cleanTarget.length >= 2) {
    let offset = 0;
    let bestOffset = null;
    let bestScore = 0;

    for (const line of lines) {
      const stripped = stripMarkdownForMatch(line);
      if (stripped.length >= 2) {
        if (stripped === cleanTarget) {
          return baseFrom + offset;
        }
        if (cleanTarget.includes(stripped) || stripped.includes(cleanTarget)) {
          const score = Math.min(stripped.length, cleanTarget.length);
          if (score > bestScore) {
            bestScore = score;
            bestOffset = baseFrom + offset;
          }
        }
      }
      offset += line.length + 1;
    }
    if (bestScore >= 4 && bestOffset !== null) {
      return bestOffset;
    }
  }

  if (typeof fallbackFraction === 'number' && Number.isFinite(fallbackFraction) && lines.length > 0) {
    const clamped = Math.max(0, Math.min(1, fallbackFraction));
    const targetIdx = Math.min(lines.length - 1, Math.max(0, Math.floor(clamped * lines.length)));
    let offset = 0;
    for (let i = 0; i < targetIdx; i++) {
      offset += lines[i].length + 1;
    }
    return baseFrom + offset;
  }

  return null;
}

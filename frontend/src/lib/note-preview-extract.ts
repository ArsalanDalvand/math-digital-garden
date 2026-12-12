/**
 * Extracts focused preview HTML (specific anchor element, theorem/definition box,
 * or primary formula block) from rendered note HTML without DOM dependencies.
 */

const PRIMARY_BOX_KINDS = new Set([
  'theorem',
  'definition',
  'proposition',
  'lemma',
  'corollary',
  'axiom',
  'property',
  'pitfall',
  'counterexample',
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a balanced HTML element starting at `startIndex` (supports nested tags of same name).
 */
function extractBalancedElementAt(html: string, startIndex: number): string | null {
  const openTagMatch = /^<([a-zA-Z0-9-]+)\b[^>]*>/.exec(html.slice(startIndex));
  if (!openTagMatch) return null;

  const tagName = openTagMatch[1].toLowerCase();
  if (openTagMatch[0].endsWith('/>')) return openTagMatch[0];

  const tagRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = startIndex;

  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const isClose = match[1] === '/';
    const selfClosing = match[0].endsWith('/>');
    if (isClose) {
      depth -= 1;
      if (depth <= 0) {
        return html.slice(startIndex, match.index + match[0].length);
      }
    } else if (!selfClosing) {
      depth += 1;
    }
  }
  return null;
}

function extractElementById(html: string, anchor: string): string | null {
  if (!anchor) return null;
  const escaped = escapeRegex(anchor);
  const idRe = new RegExp(`<([a-zA-Z0-9-]+)\\b[^>]*\\bid=(?:"${escaped}"|'${escaped}')[^>]*>`, 'i');
  const match = idRe.exec(html);
  if (!match) return null;

  const extracted = extractBalancedElementAt(html, match.index);
  if (!extracted) return null;

  // If the anchor itself is a small inline span inside a box/equation, wrap/return the enclosing box or paragraph when tiny
  if (extracted.length < 180) {
    const before = html.slice(0, match.index);
    const boxStart = before.lastIndexOf('<section class="umko-box');
    if (boxStart !== -1) {
      const boxCandidate = extractBalancedElementAt(html, boxStart);
      if (boxCandidate && (boxCandidate.includes(`id="${anchor}"`) || boxCandidate.includes(`id='${anchor}'`))) {
        return boxCandidate;
      }
    }
  }
  return extracted;
}

function extractPrimaryBox(html: string): string | null {
  const boxRe = /<(section|details)\b[^>]*\bdata-umko-kind=(?:"([a-zA-Z0-9_-]+)"|'([a-zA-Z0-9_-]+)')[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = boxRe.exec(html)) !== null) {
    const kind = (match[2] || match[3] || '').toLowerCase();
    if (!PRIMARY_BOX_KINDS.has(kind)) continue;
    const extracted = extractBalancedElementAt(html, match.index);
    if (extracted) {
      // If it was a collapsed <details>, force open in focused preview
      return extracted.replace(/^<details\b(?![^>]*\bopen\b)/i, '<details open');
    }
  }

  // Fallback: first display math block
  const mathMatch = /<span class="katex-display"[^>]*>/.exec(html) || /<div class="atomic-display-math"[^>]*>/.exec(html);
  if (mathMatch) {
    return extractBalancedElementAt(html, mathMatch.index);
  }
  return null;
}

export function extractFocusedPreviewHtml(
  fullHtml: string,
  { anchor = '', focus = '' }: { anchor?: string; focus?: string } = {},
): string | null {
  if (!fullHtml) return null;
  if (anchor) {
    const byId = extractElementById(fullHtml, anchor);
    if (byId) return byId;
  }
  if (focus === 'box' || anchor) {
    return extractPrimaryBox(fullHtml);
  }
  return null;
}

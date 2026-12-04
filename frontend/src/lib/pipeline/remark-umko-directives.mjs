import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { visit } from 'unist-util-visit';

const inlineTitleParser = unified().use(remarkParse).use(remarkMath);
const containerBodyParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/** Semantic callout / box container kinds supported in UMKO v2.0. */
const SEMANTIC_BOX_KINDS = new Set([
  'abstract',
  'definition',
  'axiom',
  'property',
  'theorem',
  'lemma',
  'corollary',
  'proposition',
  'pitfall',
  'remark',
  'example',
  'counterexample',
  'algorithm',
  'convention-note',
  'solution',
  'answer',
  'note',
  'tip',
  'warning',
  'hint',
  'question',
  'success',
  'info',
  'important',
  'caution',
  'danger',
  'failure',
  'quote',
  'fade-step',
]);

/** All recognized UMKO v2.0 container directive names. */
const SUPPORTED_CONTAINERS = new Set([
  ...SEMANTIC_BOX_KINDS,
  'tabs',
  'proof',
  'step',
  'warrant',
  'split',
  'pane',
  'quick-check',
]);

/** Supported UMKO v2.0 inline directive names. */
const INLINE_DIRECTIVE_NAMES = new Set(['hyp', 'goal', 'cloze', 'sidenote', 'param']);

/** Default titles when a container omits `[TITLE]`. */
/** @type {Record<string, string>} */
const DEFAULT_CONTAINER_TITLES = {
  abstract: 'چکیده',
  definition: 'تعریف',
  axiom: 'اصل موضوع',
  property: 'ویژگی',
  theorem: 'قضیه',
  lemma: 'لم',
  corollary: 'نتیجه',
  proposition: 'گزاره',
  pitfall: 'دام آموزشی',
  remark: 'تذکر',
  example: 'مثال',
  counterexample: 'مثال نقض',
  algorithm: 'الگوریتم',
  'convention-note': 'قرارداد نمادگذاری',
  solution: 'راه‌حل',
  answer: 'پاسخ',
  note: 'نکته',
  tip: 'راهنمایی',
  warning: 'هشدار',
  hint: 'سرنخ',
  question: 'پرسش',
  success: 'تبیین',
  info: 'اطلاعات',
  important: 'مهم',
  caution: 'احتیاط',
  danger: 'خطر',
  failure: 'عدم برقراری',
  quote: 'نقل‌قول',
  'fade-step': 'گام',
  proof: 'برهان',
  step: 'گام',
  warrant: 'توجیه',
  'quick-check': 'سنجش سریع',
};

/**
 * Annotate single-line `$$...$$` inlineMath nodes from isolated container sources before `remarkCallout`
 * so `promoteDoubleDollarDisplayMath` can promote them safely after `remarkCallout` without
 * shifting outer document offsets.
 * @param {import('mdast').Root} tree
 * @param {string} source
 */
export function markDoubleDollarInlineMath(tree, source) {
  visit(tree, 'inlineMath', (/** @type {any} */ node) => {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (typeof start !== 'number' || typeof end !== 'number') return;
    const spelling = source.slice(start, end);
    if (spelling.startsWith('$$') && spelling.endsWith('$$')) {
      node.data ??= {};
      node.data.umkoDoubleDollar = true;
    }
  });
}

/**
 * Promote single-line `$$...$$` inlineMath spans inside paragraphs into display `math`
 * blocks after `remarkCallout` has processed callout headers.
 * @param {import('mdast').Root} tree
 * @param {string} source
 */
export function promoteDoubleDollarDisplayMath(tree, source) {
  visit(tree, 'paragraph', (node, index, parent) => {
    if (!parent || index === undefined) return;
    /** @type {any[]} */
    const parts = [];
    /** @type {any[]} */
    let children = [];
    for (const child of node.children) {
      const tagged = Boolean(/** @type {any} */ (child).data?.umkoDoubleDollar);
      const spelling =
        !tagged && child.position?.start.offset !== undefined && child.position?.end.offset !== undefined
          ? source.slice(child.position.start.offset, child.position.end.offset)
          : '';
      if (child.type === 'inlineMath' && (tagged || (spelling.startsWith('$$') && spelling.endsWith('$$')))) {
        if (children.length) {
          parts.push({ type: 'paragraph', children });
          children = [];
        }
        parts.push({
          type: 'math',
          value: child.value,
          data: {
            hName: 'div',
            hProperties: { className: ['math', 'math-display'] },
            hChildren: [{ type: 'text', value: child.value }],
          },
        });
      } else {
        children.push(child);
      }
    }
    if (parts.length) {
      if (children.length) parts.push({ type: 'paragraph', children });
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    }
  });
}

/**
 * Strip up to `maxDepth` leading `>` blockquote markers so `> [!note]` inside a container
 * is preserved when the container is top-level (`maxDepth === 0`), while `> :::note`
 * inside a callout strips only its outer `>` prefix.
 * @param {string} line
 * @param {number} [maxDepth]
 */
function splitBlockquotePrefix(line, maxDepth = Infinity) {
  if (maxDepth === 0) return { prefix: '', content: line };
  let rest = line;
  let prefix = '';
  let depth = 0;
  while (depth < maxDepth) {
    const m = rest.match(/^([ \t]{0,3}>[ \t]?)(.*)$/);
    if (!m) break;
    prefix += m[1];
    rest = m[2];
    depth += 1;
  }
  return { prefix, content: rest };
}

/**
 * Scan a balanced bracketed segment starting at `startIdx` (`[` ... `]`), respecting
 * backslash escapes and nested `[...]` pairs (e.g. `[0, 1]` inside a title).
 * @param {string} text
 * @param {number} startIdx
 * @returns {{ content: string; endIdx: number } | null}
 */
function scanBalancedBrackets(text, startIdx) {
  if (text[startIdx] !== '[') return null;
  let depth = 0;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(startIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

/**
 * Scan a balanced braced attribute block starting at `startIdx` (`{` ... `}`),
 * respecting quoted string values so `reason="a}b"` does not terminate early.
 * @param {string} text
 * @param {number} startIdx
 * @returns {{ content: string; endIdx: number } | null}
 */
function scanBalancedBraces(text, startIdx) {
  if (text[startIdx] !== '{') return null;
  let depth = 0;
  /** @type {string | null} */
  let quote = null;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(startIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

/**
 * Parse UMKO v2.0 directive attributes from inside `{...}`:
 *   `#id`, `.class`, `key="value"`, `key='value'`, `key=bare`, and bare boolean flags (`foldable`, `distractor`).
 * @param {string} raw
 * @returns {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }}
 */
export function parseDirectiveAttrs(raw) {
  /** @type {string | null} */
  let id = null;
  /** @type {string[]} */
  const classes = [];
  /** @type {Record<string, string>} */
  const kv = Object.create(null);
  /** @type {Set<string>} */
  const flags = new Set();

  if (!raw || !raw.trim()) {
    return { id, classes, kv, flags };
  }

  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /[\s,]/.test(raw[i])) i++;
    if (i >= len) break;

    if (raw[i] === '#') {
      const start = i + 1;
      let end = start;
      while (end < len && !/[\s,]/.test(raw[end])) end++;
      const candidate = raw.slice(start, end);
      if (/^[a-zA-Z0-9_:-]+$/.test(candidate)) {
        id = candidate;
      }
      i = end;
      continue;
    }

    if (raw[i] === '.') {
      const start = i + 1;
      let end = start;
      while (end < len && !/[\s,]/.test(raw[end])) end++;
      const candidate = raw.slice(start, end);
      if (/^[a-zA-Z0-9_-]+$/.test(candidate)) {
        classes.push(candidate);
      }
      i = end;
      continue;
    }

    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_-]/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    if (!key) {
      i++;
      continue;
    }

    while (i < len && /[ \t]/.test(raw[i])) i++;
    if (i < len && raw[i] === '=') {
      i++;
      while (i < len && /[ \t]/.test(raw[i])) i++;
      let value = '';
      if (i < len && (raw[i] === '"' || raw[i] === "'")) {
        const q = raw[i++];
        while (i < len && raw[i] !== q) {
          if (raw[i] === '\\' && i + 1 < len) {
            i++;
          }
          value += raw[i++];
        }
        if (i < len && raw[i] === q) i++;
      } else {
        const valStart = i;
        while (i < len && !/[\s,]/.test(raw[i])) i++;
        value = raw.slice(valStart, i);
      }
      kv[key] = value;
    } else {
      flags.add(key);
    }
  }

  return { id, classes, kv, flags };
}

/**
 * Parse a container directive opening line (after stripping blockquote `>` prefixes).
 * Matches `:::<name>[optional title]{optional attrs}` with 3+ colons.
 * Rejects MyST braced syntax `:::{name}` and 3-colon `:::tabs`.
 *
 * @param {string} content
 * @returns {{
 *   colons: number;
 *   name: string;
 *   title: string | null;
 *   attrs: { id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> };
 * } | null}
 */
function parseContainerOpenLine(content) {
  const head = content.match(/^[ \t]{0,3}(:{3,})([a-z][a-z0-9-]*)/);
  if (!head) return null;

  const colons = head[1].length;
  const name = head[2];
  if (!SUPPORTED_CONTAINERS.has(name)) return null;
  // Preserve 3-colon `:::tabs` verbatim for Directive Guard (DIR-002)
  if (name === 'tabs' && colons < 4) return null;

  let pos = head[0].length;
  /** @type {string | null} */
  let title = null;
  let rawAttrs = '';

  if (pos < content.length && content[pos] === '[') {
    const bracketed = scanBalancedBrackets(content, pos);
    if (!bracketed) return null;
    title = bracketed.content.trim();
    pos = bracketed.endIdx + 1;
  }

  if (pos < content.length && content[pos] === '{') {
    const braced = scanBalancedBraces(content, pos);
    if (!braced) return null;
    rawAttrs = braced.content;
    pos = braced.endIdx + 1;
  }

  if (content.slice(pos).trim() !== '') {
    return null;
  }

  return {
    colons,
    name,
    title,
    attrs: parseDirectiveAttrs(rawAttrs),
  };
}

/**
 * Parse a `:::tab[title]` opening line inside a `::::tabs` container.
 * @param {string} content
 * @param {number} outerColons
 * @returns {{ colons: number; title: string } | null}
 */
function parseTabOpenLine(content, outerColons) {
  const head = content.match(/^[ \t]{0,3}(:{3,})tab(?=\[)/);
  if (!head) return null;
  const colons = head[1].length;
  if (colons >= outerColons) return null;
  const bracketed = scanBalancedBrackets(content, head[0].length);
  if (!bracketed) return null;
  if (content.slice(bracketed.endIdx + 1).trim() !== '') return null;
  return { colons, title: bracketed.content.trim() };
}

/**
 * Extract valid UMKO v2.0 container directive blocks (`:::` / `::::` / `:::::` with arbitrary
 * nesting depth) outside code fences and `$$...$$` display math, replacing each top-level block
 * with an unmistakable sentinel paragraph token.
 * Malformed MyST `{...}` or 3-colon `:::tabs` blocks are preserved verbatim for the Directive Guard.
 *
 * @param {string} markdown
 * @returns {{
 *   text: string;
 *   placeholders: Map<string, any>;
 * }}
 */
export function preprocessUmkoDirectives(markdown) {
  /** @type {Map<string, any>} */
  const placeholders = new Map();
  if (!markdown || !markdown.includes(':::')) {
    return { text: markdown, placeholders };
  }

  let tokenPrefix = 'UMKODIRTOKEN';
  while (markdown.includes(tokenPrefix)) {
    tokenPrefix += 'X';
  }

  const lines = markdown.split(/\r?\n/);
  /** @type {string[]} */
  const outLines = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inDisplayMath = false;
  let counter = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const { prefix, content } = splitBlockquotePrefix(rawLine);

    if (!inDisplayMath) {
      const fenceMatch = content.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (fenceMatch) {
        const ch = fenceMatch[1][0];
        const len = fenceMatch[1].length;
        if (!inFence) {
          inFence = true;
          fenceChar = ch;
          fenceLen = len;
        } else if (ch === fenceChar && len >= fenceLen && /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.test(content)) {
          inFence = false;
        }
        outLines.push(rawLine);
        continue;
      }
    }

    if (!inFence && /^[ \t]{0,3}\$\$[ \t]*$/.test(content)) {
      inDisplayMath = !inDisplayMath;
      outLines.push(rawLine);
      continue;
    }

    if (inFence || inDisplayMath) {
      outLines.push(rawLine);
      continue;
    }

    const openSpec = parseContainerOpenLine(content);
    if (!openSpec) {
      outLines.push(rawLine);
      continue;
    }

    const outerColons = openSpec.colons;
    const prefixDepth = (prefix.match(/>/g) || []).length;

    // Scan forward for matching closing colon fence (supporting arbitrary nesting depth)
    let closeIdx = -1;
    let innerFence = false;
    let innerFenceChar = '';
    let innerFenceLen = 0;
    let innerMath = false;
    let nestingDepth = 1;

    for (let j = i + 1; j < lines.length; j++) {
      const cand = splitBlockquotePrefix(lines[j], prefixDepth);
      const candDepth = (cand.prefix.match(/>/g) || []).length;
      if (prefixDepth > 0 && candDepth < prefixDepth) {
        break;
      }
      const cText = cand.content;
      if (!innerMath) {
        const fm = cText.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
        if (fm) {
          const ch = fm[1][0];
          const len = fm[1].length;
          if (!innerFence) {
            innerFence = true;
            innerFenceChar = ch;
            innerFenceLen = len;
          } else if (ch === innerFenceChar && len >= innerFenceLen && /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.test(cText)) {
            innerFence = false;
          }
          continue;
        }
      }
      if (!innerFence && /^[ \t]{0,3}\$\$[ \t]*$/.test(cText)) {
        innerMath = !innerMath;
        continue;
      }
      if (innerFence || innerMath) continue;

      const closeMatch = cText.match(/^[ \t]{0,3}(:{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1].length >= outerColons) {
        nestingDepth -= 1;
        if (nestingDepth === 0) {
          closeIdx = j;
          break;
        }
        continue;
      }

      const nestedOpen = parseContainerOpenLine(cText);
      if (nestedOpen && nestedOpen.colons >= outerColons) {
        nestingDepth += 1;
      }
    }

    if (closeIdx === -1) {
      // Unclosed block: leave literal for safety / Directive Guard
      outLines.push(rawLine);
      continue;
    }

    if (openSpec.name === 'tabs') {
      /** @type {Array<{ title: string; body: string }>} */
      const tabs = [];
      let currentTab = /** @type {{ title: string; bodyLines: string[]; colons: number; innerDepth: number } | null} */ (null);
      innerFence = false;
      innerMath = false;

      for (let j = i + 1; j < closeIdx; j++) {
        const inner = splitBlockquotePrefix(lines[j], prefixDepth).content;

        if (!innerMath) {
          const fm = inner.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
          if (fm) {
            const ch = fm[1][0];
            const len = fm[1].length;
            if (!innerFence) {
              innerFence = true;
              innerFenceChar = ch;
              innerFenceLen = len;
            } else if (ch === innerFenceChar && len >= innerFenceLen && /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.test(inner)) {
              innerFence = false;
            }
          }
        }
        if (!innerFence && /^[ \t]{0,3}\$\$[ \t]*$/.test(inner)) {
          innerMath = !innerMath;
        }

        if (!innerFence && !innerMath) {
          const openTab = parseTabOpenLine(inner, outerColons);
          if (openTab && (!currentTab || currentTab.innerDepth === 0)) {
            if (currentTab) {
              tabs.push({ title: currentTab.title, body: currentTab.bodyLines.join('\n') });
            }
            currentTab = {
              title: openTab.title,
              bodyLines: [],
              colons: openTab.colons,
              innerDepth: 0,
            };
            continue;
          }
          if (currentTab) {
            const nestedInTab = parseContainerOpenLine(inner);
            if (nestedInTab && nestedInTab.colons >= currentTab.colons) {
              currentTab.innerDepth += 1;
              currentTab.bodyLines.push(inner);
              continue;
            }
            const closeTabMatch = inner.match(/^[ \t]{0,3}(:{3,})[ \t]*$/);
            if (closeTabMatch && closeTabMatch[1].length >= currentTab.colons) {
              if (currentTab.innerDepth > 0) {
                currentTab.innerDepth -= 1;
                currentTab.bodyLines.push(inner);
                continue;
              }
              if (closeTabMatch[1].length === currentTab.colons) {
                tabs.push({ title: currentTab.title, body: currentTab.bodyLines.join('\n') });
                currentTab = null;
                continue;
              }
            }
          }
        }

        if (currentTab) {
          currentTab.bodyLines.push(inner);
        }
      }

      if (currentTab) {
        tabs.push({ title: currentTab.title, body: currentTab.bodyLines.join('\n') });
      }

      if (!tabs.length) {
        outLines.push(rawLine);
        continue;
      }

      const token = `${tokenPrefix}${counter++}END`;
      placeholders.set(token, { kind: 'tabs', tabs });

      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== prefix.trim()) {
        outLines.push(prefix.trimEnd());
      }
      outLines.push(`${prefix}${token}`);
      outLines.push(prefix.trimEnd());
      i = closeIdx;
      continue;
    }

    // All other UMKO v2.0 container directives
    /** @type {string[]} */
    const bodyLines = [];
    for (let j = i + 1; j < closeIdx; j++) {
      bodyLines.push(splitBlockquotePrefix(lines[j], prefixDepth).content);
    }

    const token = `${tokenPrefix}${counter++}END`;
    placeholders.set(token, {
      kind: openSpec.name,
      title: openSpec.title,
      attrs: openSpec.attrs,
      body: bodyLines.join('\n'),
    });

    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== prefix.trim()) {
      outLines.push(prefix.trimEnd());
    }
    outLines.push(`${prefix}${token}`);
    outLines.push(prefix.trimEnd());
    i = closeIdx;
  }

  return { text: outLines.join('\n'), placeholders };
}

/** Backwards-compatible alias for `preprocessUmkoDirectives`. */
export const preprocessUmkoTabsDirectives = preprocessUmkoDirectives;

/**
 * Remark Directive Guard: preserves ordinary Persian colons, detects non-standard MyST
 * `{...}` directives and 3-colon `:::tabs`, and records non-fatal diagnostics on `file.data.umko`.
 */
export function remarkDirectiveGuard() {
  return (/** @type {import('mdast').Root} */ tree, /** @type {any} */ file) => {
    file.data.umko ??= {};
    file.data.umko.warnings ??= [];

    visit(tree, 'text', (node, _index, parent) => {
      if (!node.value || (parent && ['code', 'inlineCode', 'html'].includes(parent.type))) return;
      for (const line of node.value.split(/\r?\n/)) {
        if (/^[ \t]{0,3}:{3,}\{[a-zA-Z0-9_-]+\}/.test(line)) {
          file.data.umko.warnings.push({
            code: 'DIR-001',
            message: 'MyST braced directive syntax `:::{...}` is unsupported; use Generic Directives (`::::tabs`).',
          });
        } else if (/^[ \t]{0,3}:::tabs\b/.test(line)) {
          file.data.umko.warnings.push({
            code: 'DIR-002',
            message: 'Outer `tabs` container requires 4 colons (`::::tabs`).',
          });
        }
      }
    });
  };
}

/**
 * Parse inline title text into MDAST phrasing nodes so `$...$` and inline formatting
 * flow through `rehype-isolated-katex` with shared per-document macros.
 * @param {string} title
 */
function parseInlineTitleChildren(title) {
  const tree = inlineTitleParser.parse(title);
  const first = tree.children[0];
  if (first && first.type === 'paragraph' && Array.isArray(first.children)) {
    return first.children;
  }
  return [{ type: 'text', value: title }];
}

/**
 * Parse a container's inner markdown body recursively so nested UMKO containers,
 * GFM tables, math, callouts, wikilinks, and quizzes all remain native MDAST nodes.
 * @param {string} body
 * @param {any} file
 * @param {{ nextGroupId: () => number }} state
 */
function parseContainerBody(body, file, state) {
  const nested = preprocessUmkoDirectives(body);
  const bodyTree = containerBodyParser.parse(nested.text);
  markDoubleDollarInlineMath(bodyTree, nested.text);
  if (nested.placeholders.size > 0) {
    expandContainerPlaceholders(bodyTree, nested.placeholders, file, state);
  }
  return bodyTree.children;
}

/**
 * Build an MDAST element wrapper backed by `data.hName` / `data.hProperties`.
 * @param {string} hName
 * @param {Record<string, any>} hProperties
 * @param {any[]} children
 * @param {string} [nodeType]
 */
function makeElementNode(hName, hProperties, children, nodeType = 'umkoContainer') {
  return {
    type: nodeType,
    data: {
      hName,
      hProperties,
    },
    children,
  };
}

/**
 * Build a semantic UMKO box (`<details>` when foldable, `<section>` otherwise).
 * @param {string} kind
 * @param {string | null} title
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 * @param {any[]} bodyChildren
 */
function buildSemanticBoxNode(kind, title, attrs, bodyChildren) {
  const isFoldable = attrs.flags.has('foldable') || attrs.kv.foldable === 'true';
  const isOpen = attrs.flags.has('open') || attrs.kv.open === 'true';
  const displayTitle = title ?? DEFAULT_CONTAINER_TITLES[kind] ?? kind;

  /** @type {Record<string, any>} */
  const props = {
    className: ['umko-box', `umko-${kind}`, ...attrs.classes],
    'data-umko-kind': kind,
  };
  if (attrs.id) props.id = attrs.id;
  if (isFoldable && isOpen) props.open = true;

  const titleNode = makeElementNode(
    isFoldable ? 'summary' : 'div',
    { className: ['umko-box-title'] },
    parseInlineTitleChildren(displayTitle),
    'umkoTitle'
  );
  const bodyNode = makeElementNode('div', { className: ['umko-box-body'] }, bodyChildren);

  return makeElementNode(isFoldable ? 'details' : 'section', props, [titleNode, bodyNode]);
}

/**
 * Build a structured proof `step` node preserving `data-uses`, `data-proves`,
 * `data-cites`, `data-distractor`, and `data-reason`.
 * @param {string | null} title
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 * @param {any[]} bodyChildren
 */
function buildStepNode(title, attrs, bodyChildren) {
  const isFoldable = attrs.flags.has('foldable') || attrs.kv.foldable === 'true';
  const isOpen = attrs.flags.has('open') || attrs.kv.open === 'true';
  const isDistractor = attrs.flags.has('distractor') || attrs.kv.distractor === 'true';
  const displayTitle = title ?? DEFAULT_CONTAINER_TITLES.step;

  const classList = ['umko-step', ...attrs.classes];
  if (isDistractor) classList.push('umko-step-distractor');

  /** @type {Record<string, any>} */
  const props = {
    className: classList,
    'data-umko-kind': 'step',
  };
  if (attrs.id) props.id = attrs.id;
  if (attrs.kv.uses) props['data-uses'] = attrs.kv.uses;
  if (attrs.kv.proves) props['data-proves'] = attrs.kv.proves;
  if (attrs.kv.cites) props['data-cites'] = attrs.kv.cites;
  if (isDistractor) props['data-distractor'] = 'true';
  if (attrs.kv.reason) props['data-reason'] = attrs.kv.reason;
  if (isFoldable && isOpen) props.open = true;

  /** @type {any[]} */
  const headerChildren = [
    makeElementNode(
      'span',
      { className: ['umko-step-title'] },
      parseInlineTitleChildren(displayTitle),
      'umkoInline'
    ),
  ];

  /** @type {any[]} */
  const metaBadges = [];
  if (attrs.kv.uses) {
    for (const ref of attrs.kv.uses.split(',').map((s) => s.trim()).filter(Boolean)) {
      metaBadges.push(
        makeElementNode(
          'span',
          { className: ['umko-step-badge', 'umko-step-badge-uses'], dir: 'ltr', 'data-umko-ref': ref },
          [{ type: 'text', value: ref }],
          'umkoInline'
        )
      );
    }
  }
  if (attrs.kv.proves) {
    for (const ref of attrs.kv.proves.split(',').map((s) => s.trim()).filter(Boolean)) {
      metaBadges.push(
        makeElementNode(
          'span',
          { className: ['umko-step-badge', 'umko-step-badge-proves'], dir: 'ltr', 'data-umko-ref': ref },
          [{ type: 'text', value: `⊢ ${ref}` }],
          'umkoInline'
        )
      );
    }
  }
  if (metaBadges.length) {
    headerChildren.push(
      makeElementNode('span', { className: ['umko-step-meta'] }, metaBadges, 'umkoInline')
    );
  }

  const headerNode = makeElementNode(
    isFoldable ? 'summary' : 'div',
    { className: ['umko-step-header'] },
    headerChildren,
    'umkoTitle'
  );
  const bodyNode = makeElementNode('div', { className: ['umko-step-body'] }, bodyChildren);

  return makeElementNode(isFoldable ? 'details' : 'div', props, [headerNode, bodyNode]);
}

/**
 * Build a two-column `split` layout node with optional `ratio` (`a:b`) and `sticky`.
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 * @param {any[]} bodyChildren
 */
function buildSplitNode(attrs, bodyChildren) {
  /** @type {Record<string, any>} */
  const props = {
    className: ['umko-split', ...attrs.classes],
    'data-umko-kind': 'split',
  };
  if (attrs.id) props.id = attrs.id;
  if (attrs.kv.ratio && /^\d{1,2}:\d{1,2}$/.test(attrs.kv.ratio.trim())) {
    const ratio = attrs.kv.ratio.trim();
    const [left, right] = ratio.split(':');
    props['data-ratio'] = ratio;
    if (attrs.kv.sticky && ['left', 'right', 'start', 'end'].includes(attrs.kv.sticky.trim().toLowerCase())) {
      props['data-sticky'] = attrs.kv.sticky.trim().toLowerCase();
    }
    props.style = `--umko-split-left:${left}fr;--umko-split-right:${right}fr;`;
  } else if (attrs.kv.sticky && ['left', 'right', 'start', 'end'].includes(attrs.kv.sticky.trim().toLowerCase())) {
    props['data-sticky'] = attrs.kv.sticky.trim().toLowerCase();
  }
  return makeElementNode('div', props, bodyChildren);
}

/**
 * Build a `pane` node inside a `split` container.
 * @param {string | null} title
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 * @param {any[]} bodyChildren
 */
function buildPaneNode(title, attrs, bodyChildren) {
  /** @type {Record<string, any>} */
  const props = {
    className: ['umko-pane', ...attrs.classes],
    'data-umko-kind': 'pane',
  };
  if (attrs.id) props.id = attrs.id;
  const children = title
    ? [
        makeElementNode(
          'div',
          { className: ['umko-pane-title'] },
          parseInlineTitleChildren(title),
          'umkoTitle'
        ),
        ...bodyChildren,
      ]
    : bodyChildren;
  return makeElementNode('div', props, children);
}

/**
 * Build an interactive `quick-check` active-recall card with True/False buttons
 * and an initially hidden explanation body revealed on click.
 * @param {string | null} title
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 * @param {any[]} bodyChildren
 */
function buildQuickCheckNode(title, attrs, bodyChildren) {
  const rawAnswer = (attrs.kv.answer || '').trim().toLowerCase();
  const answer = rawAnswer === 'false' ? 'false' : 'true';
  const promptText = title ?? DEFAULT_CONTAINER_TITLES['quick-check'];

  /** @type {Record<string, any>} */
  const props = {
    className: ['umko-quick-check', ...attrs.classes],
    'data-umko-kind': 'quick-check',
    'data-answer': answer,
  };
  if (attrs.id) props.id = attrs.id;

  const promptNode = makeElementNode(
    'div',
    { className: ['umko-qc-prompt'] },
    parseInlineTitleChildren(promptText),
    'umkoTitle'
  );

  const actionsNode = makeElementNode('div', {
    className: ['umko-qc-actions'],
    role: 'group',
    ariaLabel: 'پاسخ سریع',
  }, [
    makeElementNode(
      'button',
      {
        type: 'button',
        className: ['umko-qc-btn'],
        'data-qc-choice': 'true',
        ariaPressed: 'false',
      },
      [{ type: 'text', value: 'درست / True' }],
      'umkoInline'
    ),
    makeElementNode(
      'button',
      {
        type: 'button',
        className: ['umko-qc-btn'],
        'data-qc-choice': 'false',
        ariaPressed: 'false',
      },
      [{ type: 'text', value: 'نادرست / False' }],
      'umkoInline'
    ),
  ]);

  const feedbackNode = makeElementNode(
    'div',
    { className: ['umko-qc-feedback'], ariaLive: 'polite', hidden: true },
    []
  );

  const explanationNode = makeElementNode(
    'div',
    { className: ['umko-qc-body'], hidden: true },
    bodyChildren
  );

  return makeElementNode('div', props, [promptNode, actionsNode, feedbackNode, explanationNode]);
}

/**
 * Expand container placeholders in `tree` into native MDAST nodes.
 * @param {import('mdast').Root} tree
 * @param {Map<string, any>} placeholders
 * @param {any} file
 * @param {{ nextGroupId: () => number }} state
 */
function expandContainerPlaceholders(tree, placeholders, file, state) {
  if (!placeholders || placeholders.size === 0) return;

  visit(tree, 'paragraph', (node, index, parent) => {
    if (!parent || index === undefined) return;
    if (node.children.length !== 1 || node.children[0].type !== 'text') return;
    const token = node.children[0].value.trim();
    const spec = placeholders.get(token);
    if (!spec) return;

    if (spec.kind === 'tabs') {
      const groupIdx = state.nextGroupId();
      const tabsListChildren = [];
      const panelNodes = [];

      for (let tIdx = 0; tIdx < spec.tabs.length; tIdx++) {
        const tab = spec.tabs[tIdx];
        const tabId = `umko-tab-${groupIdx}-${tIdx}`;
        const panelId = `umko-panel-${groupIdx}-${tIdx}`;
        const selected = tIdx === 0;

        tabsListChildren.push({
          type: 'paragraph',
          data: {
            hName: 'button',
            hProperties: {
              type: 'button',
              role: 'tab',
              id: tabId,
              ariaControls: panelId,
              ariaSelected: selected ? 'true' : 'false',
              tabIndex: selected ? 0 : -1,
              className: ['umko-tab-btn'],
              'data-tab-index': String(tIdx),
            },
          },
          children: parseInlineTitleChildren(tab.title),
        });

        const bodyChildren = parseContainerBody(tab.body, file, state);
        panelNodes.push({
          type: 'blockquote',
          data: {
            hName: 'div',
            hProperties: {
              className: ['umko-tab-panel'],
              role: 'tabpanel',
              id: panelId,
              ariaLabelledBy: tabId,
              'data-tab-panel-index': String(tIdx),
              ...(selected ? {} : { hidden: true }),
            },
          },
          children: bodyChildren,
        });
      }

      const tabsContainer = /** @type {any} */ ({
        type: 'blockquote',
        data: {
          hName: 'umko-tabs',
          hProperties: {
            className: ['umko-tabs'],
            'data-umko-tabs': '',
          },
        },
        children: [
          {
            type: 'blockquote',
            data: {
              hName: 'div',
              hProperties: {
                className: ['umko-tabs-list'],
                role: 'tablist',
              },
            },
            children: tabsListChildren,
          },
          ...panelNodes,
        ],
      });

      parent.children.splice(index, 1, tabsContainer);
      return index + 1;
    }

    const bodyChildren = parseContainerBody(spec.body, file, state);
    /** @type {any} */
    let replacement;

    if (spec.kind === 'step') {
      replacement = buildStepNode(spec.title, spec.attrs, bodyChildren);
    } else if (spec.kind === 'split') {
      replacement = buildSplitNode(spec.attrs, bodyChildren);
    } else if (spec.kind === 'pane') {
      replacement = buildPaneNode(spec.title, spec.attrs, bodyChildren);
    } else if (spec.kind === 'quick-check') {
      replacement = buildQuickCheckNode(spec.title, spec.attrs, bodyChildren);
    } else {
      // Semantic callout containers + `proof` + `warrant`
      replacement = buildSemanticBoxNode(spec.kind, spec.title, spec.attrs, bodyChildren);
    }

    parent.children.splice(index, 1, replacement);
    return index + 1;
  });
}

/**
 * Build an inline UMKO v2.0 MDAST node from a matched directive.
 * @param {string} name
 * @param {any[]} innerChildren
 * @param {{ id: string | null; classes: string[]; kv: Record<string, string>; flags: Set<string> }} attrs
 */
function buildInlineDirectiveNode(name, innerChildren, attrs) {
  if (name === 'hyp') {
    /** @type {Record<string, any>} */
    const props = {
      className: ['umko-hyp', ...attrs.classes],
    };
    if (attrs.id) {
      props.id = attrs.id;
      props['data-hyp-id'] = attrs.id;
    }
    if (attrs.kv.ce) {
      props['data-ce'] = attrs.kv.ce;
    }
    return makeElementNode('span', props, innerChildren, 'umkoInline');
  }

  if (name === 'goal') {
    /** @type {Record<string, any>} */
    const props = {
      className: ['umko-goal', ...attrs.classes],
    };
    if (attrs.id) {
      props.id = attrs.id;
      props['data-goal-id'] = attrs.id;
    }
    return makeElementNode('span', props, innerChildren, 'umkoInline');
  }

  if (name === 'cloze') {
    /** @type {Record<string, any>} */
    const props = {
      type: 'button',
      className: ['umko-cloze', ...attrs.classes],
      ariaPressed: 'false',
    };
    if (attrs.kv.hint) {
      props['data-hint'] = attrs.kv.hint;
      props.title = attrs.kv.hint;
    }
    const textSpan = makeElementNode('span', { className: ['umko-cloze-text'] }, innerChildren, 'umkoInline');
    return makeElementNode('button', props, [textSpan], 'umkoInline');
  }

  if (name === 'sidenote') {
    const toggleBtn = makeElementNode(
      'button',
      {
        type: 'button',
        className: ['umko-sidenote-toggle'],
        ariaExpanded: 'false',
      },
      [{ type: 'text', value: '*' }],
      'umkoInline'
    );
    const noteSpan = makeElementNode(
      'span',
      { className: ['umko-sidenote'] },
      innerChildren,
      'umkoInline'
    );
    return makeElementNode(
      'span',
      { className: ['umko-sidenote-wrap', ...attrs.classes] },
      [toggleBtn, noteSpan],
      'umkoInline'
    );
  }

  // `param`
  /** @type {Record<string, any>} */
  const props = {
    type: 'button',
    className: ['umko-param-btn', ...attrs.classes],
  };
  if (attrs.kv.lab) props['data-lab'] = attrs.kv.lab;
  if (attrs.kv.set) props['data-set'] = attrs.kv.set;
  return makeElementNode('button', props, innerChildren, 'umkoInline');
}

const INLINE_OPEN_RE = /:(hyp|goal|cloze|sidenote|param)\[/g;

/**
 * Find the next valid inline directive opening `:name[` in a `text` string,
 * ensuring it is not preceded by an identifier character or another colon.
 * @param {string} value
 * @param {number} fromIndex
 * @returns {{ name: string; startIdx: number; bracketStart: number } | null}
 */
function findNextInlineOpen(value, fromIndex) {
  INLINE_OPEN_RE.lastIndex = fromIndex;
  let match;
  while ((match = INLINE_OPEN_RE.exec(value)) !== null) {
    const startIdx = match.index;
    const prev = startIdx > 0 ? value[startIdx - 1] : '';
    if (prev && /[a-zA-Z0-9_:]/.test(prev)) {
      continue;
    }
    const name = match[1];
    if (!INLINE_DIRECTIVE_NAMES.has(name)) continue;
    return {
      name,
      startIdx,
      bracketStart: startIdx + match[0].length - 1,
    };
  }
  return null;
}

/**
 * Transform UMKO v2.0 inline directives (`:hyp`, `:goal`, `:cloze`, `:sidenote`, `:param`)
 * across phrasing sibling nodes (so `$...$` inlineMath, `**strong**`, `[0, 1]`, etc. inside `[...]`
 * are preserved as native MDAST children while `inlineCode` and `inlineMath` are never scanned as triggers).
 *
 * @param {any[]} children
 * @returns {any[]}
 */
function transformPhrasingChildren(children) {
  if (!Array.isArray(children) || children.length === 0) return children;

  /** @type {any[]} */
  const result = [];
  let idx = 0;

  while (idx < children.length) {
    const node = children[idx];
    if (!node || node.type !== 'text' || typeof node.value !== 'string' || !node.value.includes(':')) {
      result.push(node);
      idx++;
      continue;
    }

    const open = findNextInlineOpen(node.value, 0);
    if (!open) {
      result.push(node);
      idx++;
      continue;
    }

    // Attempt to locate the matching `]` across this text node and subsequent sibling nodes
    let depth = 1;
    let scanNodeIdx = idx;
    let scanCharIdx = open.bracketStart + 1;
    let foundClose = false;
    let closeNodeIdx = -1;
    let closeCharIdx = -1;

    while (scanNodeIdx < children.length && !foundClose) {
      const scanNode = children[scanNodeIdx];
      if (scanNode && scanNode.type === 'text' && typeof scanNode.value === 'string') {
        const str = scanNode.value;
        for (let c = scanCharIdx; c < str.length; c++) {
          const ch = str[c];
          if (ch === '\\' && c + 1 < str.length) {
            c += 1;
            continue;
          }
          if (ch === '[') {
            depth += 1;
          } else if (ch === ']') {
            depth -= 1;
            if (depth === 0) {
              foundClose = true;
              closeNodeIdx = scanNodeIdx;
              closeCharIdx = c;
              break;
            }
          }
        }
      }
      if (!foundClose) {
        scanNodeIdx += 1;
        scanCharIdx = 0;
      }
    }

    if (!foundClose) {
      // No matching `]`; keep this text node literal
      result.push(node);
      idx++;
      continue;
    }

    // Prefix text before `:name[`
    const beforeText = node.value.slice(0, open.startIdx);
    if (beforeText) {
      result.push({ type: 'text', value: beforeText });
    }

    // Collect inner phrasing children between `[` and matching `]`
    /** @type {any[]} */
    const innerChildren = [];
    if (closeNodeIdx === idx) {
      const innerText = node.value.slice(open.bracketStart + 1, closeCharIdx);
      if (innerText) innerChildren.push({ type: 'text', value: innerText });
    } else {
      const firstInnerText = node.value.slice(open.bracketStart + 1);
      if (firstInnerText) innerChildren.push({ type: 'text', value: firstInnerText });
      for (let k = idx + 1; k < closeNodeIdx; k++) {
        innerChildren.push(children[k]);
      }
      const closeNodeText = children[closeNodeIdx].value.slice(0, closeCharIdx);
      if (closeNodeText) innerChildren.push({ type: 'text', value: closeNodeText });
    }

    // Check for optional `{...}` attributes immediately after `]`
    const closeNode = children[closeNodeIdx];
    let afterOffset = closeCharIdx + 1;
    let rawAttrs = '';
    if (afterOffset < closeNode.value.length && closeNode.value[afterOffset] === '{') {
      const braced = scanBalancedBraces(closeNode.value, afterOffset);
      if (braced) {
        rawAttrs = braced.content;
        afterOffset = braced.endIdx + 1;
      }
    }

    const attrs = parseDirectiveAttrs(rawAttrs);
    const processedInner = transformPhrasingChildren(innerChildren);
    result.push(buildInlineDirectiveNode(open.name, processedInner, attrs));

    const remainderText = closeNode.value.slice(afterOffset);
    if (remainderText) {
      // Replace the consumed range's tail with remainder text so multiple directives in one text node are parsed
      const tailSlice = [{ type: 'text', value: remainderText }, ...children.slice(closeNodeIdx + 1)];
      const restTransformed = transformPhrasingChildren(tailSlice);
      result.push(...restTransformed);
      return result;
    }

    idx = closeNodeIdx + 1;
  }

  return result;
}

const PHRASING_PARENTS = new Set([
  'paragraph',
  'heading',
  'tableCell',
  'emphasis',
  'strong',
  'delete',
  'umkoTitle',
]);

/**
 * Walk the MDAST tree and transform UMKO v2.0 inline directives inside phrasing containers
 * (never touching `code`, `inlineCode`, `math`, `inlineMath`, or `html`).
 * @param {import('mdast').Root} tree
 */
export function transformInlineDirectives(tree) {
  visit(tree, (/** @type {any} */ node) => {
    if (!node || !Array.isArray(node.children)) return;
    if (PHRASING_PARENTS.has(node.type)) {
      node.children = transformPhrasingChildren(node.children);
    }
  });
}

/**
 * Remark plugin that expands extracted UMKO v2.0 container directives (`:::` / `::::` / `:::::`)
 * into semantic MDAST structures whose inner bodies remain native MDAST nodes, and transforms
 * inline UMKO v2.0 directives (`:hyp`, `:goal`, `:cloze`, `:sidenote`, `:param`).
 *
 * @param {Map<string, any>} placeholders
 */
export function remarkUmkoDirectives(placeholders) {
  let renderedGroupId = 0;
  const state = {
    nextGroupId: () => renderedGroupId++,
  };

  return (/** @type {import('mdast').Root} */ tree, /** @type {any} */ file) => {
    if (placeholders && placeholders.size > 0) {
      expandContainerPlaceholders(tree, placeholders, file, state);
    }
    transformInlineDirectives(tree);
  };
}

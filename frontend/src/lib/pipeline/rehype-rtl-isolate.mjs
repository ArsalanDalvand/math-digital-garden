import { unified } from 'unified';
import rehypeStringify from 'rehype-stringify';
import { visit } from 'unist-util-visit';
import { sanitizeRawHtml } from '../html-sanitize.mjs';
import { normalizeLookup } from './wikilink-utils.mjs';

const htmlStringifier = unified().use(rehypeStringify, { allowDangerousHtml: true });

/** @param {any} node @param {string} cls */
function hasClass(node, cls) {
  return Boolean(
    node &&
      node.type === 'element' &&
      Array.isArray(node.properties?.className) &&
      node.properties.className.includes(cls)
  );
}

/**
 * Final HAST post-processing & BiDi/RTL isolation stage:
 *  - Resolves self-note anchor links (`[[#heading]]` / `[[#^block-id]]`) using `rehypeHeadingIds`
 *    and `blockIds` from the current document.
 *  - Sanitizes raw HTML nodes while keeping MathML `<math>`/`<annotation>` intact.
 *  - Unwraps `<pre><figure>` (GeoGebra/Mermaid/Canvas) and `<pre><div class="umko-quiz-*">` wrappers.
 *  - Wraps tables in `.table-scroll[role="region"][tabIndex="0"]`.
 *  - Annotates `<pre>` code blocks with `tabIndex`, `role="region"`, `dir="ltr"`, and `aria-label`.
 *  - Records `hasLeadingH1`, `referencePreviews`, and `previewHtml` on `file.data`.
 *
 * @param {{
 *   referencePreviews?: Record<string, string>;
 *   blocks?: string[];
 * }} [options]
 */
export function rehypeRtlIsolate(options = {}) {
  const referencePreviews = options.referencePreviews ?? Object.create(null);
  const blockIds = options.blocks ?? [];

  return (/** @type {import('hast').Root} */ tree, /** @type {any} */ file) => {
    file.data.umko ??= {};
    const docHeadings = /** @type {Array<{ slug: string; text: string }>} */ (
      file.data.astro?.headings ?? []
    );
    const docBlocks = new Set([...blockIds, ...(file.data.umko.blockIds ?? [])]);

    // 1. Resolve self-note anchor links (`[[#heading]]` & `[[#^block-id]]`)
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'a') return;
      const selfAnchor = node.properties?.['data-self-anchor'] ?? node.properties?.dataSelfAnchor;
      if (typeof selfAnchor !== 'string' || !selfAnchor) return;

      delete node.properties['data-self-anchor'];
      delete node.properties.dataSelfAnchor;

      if (selfAnchor.startsWith('^')) {
        const bId = selfAnchor.slice(1);
        if (docBlocks.has(bId)) {
          node.properties.href = `#block-${bId}`;
          return;
        }
      } else {
        const norm = normalizeLookup(selfAnchor);
        const found = docHeadings.find(
          (h) => normalizeLookup(h.text) === norm || h.slug === selfAnchor
        );
        if (found) {
          node.properties.href = `#${found.slug}`;
          return;
        }
      }

      node.tagName = 'span';
      node.properties = {
        className: ['wiki-missing'],
        title: 'یادداشت یا بخش موجود نیست',
      };
    });

    // 2. Sanitize inline raw HTML nodes
    visit(tree, 'raw', (/** @type {any} */ node, index, parent) => {
      const sanitized = sanitizeRawHtml(node.value);
      if (!sanitized) {
        if (parent && index !== undefined) {
          parent.children.splice(index, 1);
          return index;
        }
        node.value = '';
        return;
      }
      node.value = sanitized;
    });

    // 3. Unwrap `<pre>` wrappers created by remark-rehype around figures/quizzes, and wrap tables
    visit(tree, 'element', (node, index, parent) => {
      const firstEl = node.children?.[0];
      if (
        node.tagName === 'pre' &&
        firstEl?.type === 'element' &&
        ((firstEl.tagName === 'figure' &&
          (firstEl.properties['data-geogebra'] ||
            firstEl.properties['data-mermaid'] !== undefined ||
            firstEl.properties['data-canvas-url'] !== undefined)) ||
          (firstEl.tagName === 'div' &&
            (hasClass(firstEl, 'umko-quiz-host') || hasClass(firstEl, 'umko-quiz-error')))) &&
        parent &&
        index !== undefined
      ) {
        if (Array.isArray(firstEl.properties?.className)) {
          firstEl.properties.className = firstEl.properties.className.filter(
            (c) => c !== 'language-quiz'
          );
        }
        parent.children[index] = firstEl;
        return index;
      }

      if (
        node.tagName === 'table' &&
        parent &&
        index !== undefined &&
        !(
          parent.type === 'element' &&
          Array.isArray(parent.properties?.className) &&
          parent.properties.className.includes('table-scroll')
        )
      ) {
        /** @type {import('hast').Element} */
        const wrapper = {
          type: 'element',
          tagName: 'div',
          properties: { className: ['table-scroll'], role: 'region', tabIndex: 0 },
          children: [node],
        };
        parent.children[index] = wrapper;
        return index + 1;
      }
    });

    // 4. Accessibility on code `<pre>` blocks (BiDi LTR isolation enforced in prose.css)
    let codeIndex = 0;
    visit(tree, 'element', (node) => {
      if (node.tagName === 'pre') {
        codeIndex += 1;
        Object.assign(node.properties, {
          tabIndex: 0,
          role: 'region',
          'aria-label':
            codeIndex === 1 ? 'بلوک کد' : `بلوک کد ${codeIndex.toLocaleString('fa-IR')}`,
        });
      }
    });

    // 5. Detect leading top-level H1 for duplicate Reader H1 suppression
    const firstNonEmpty = (tree.children || []).find(
      (child) => child.type !== 'text' || Boolean(child.value.trim())
    );
    file.data.umko.hasLeadingH1 = Boolean(
      firstNonEmpty && firstNonEmpty.type === 'element' && firstNonEmpty.tagName === 'h1'
    );

    // 6. Capture source paragraph previews before transclusions expand
    for (const tags of [['p'], ['li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']]) {
      visit(tree, 'element', (paragraph) => {
        if (!tags.includes(paragraph.tagName)) return;
        /** @type {Set<string>} */
        const targets = new Set();
        visit(paragraph, 'element', (node) => {
          const slug = node.properties['data-note-preview'] ?? node.properties['data-embed-slug'];
          if (typeof slug === 'string') targets.add(slug);
        });
        if (!targets.size) return;
        const snippet = structuredClone(paragraph);
        if (['li', 'td', 'th'].includes(snippet.tagName)) snippet.tagName = 'div';
        visit(snippet, 'element', (node) => {
          delete node.properties.id;
        });
        const html = htmlStringifier.stringify({ type: 'root', children: [snippet] });
        for (const slug of targets) referencePreviews[slug] ??= html;
      });
    }

    const preview = structuredClone({
      ...tree,
      children: tree.children
        .filter((node) => node.type !== 'text' || node.value.trim())
        .slice(0, 3),
    });
    visit(preview, 'element', (node) => {
      delete node.properties.id;
    });
    file.data.previewHtml = htmlStringifier.stringify(preview);
  };
}

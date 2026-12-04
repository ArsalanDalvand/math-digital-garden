import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { visit } from 'unist-util-visit';
import { createFreshMacros, renderIsolatedKatex } from './katex-core.mjs';

const htmlFragmentParser = unified().use(rehypeParse, { fragment: true });

/** @param {any} node @returns {string} */
function getElementText(node) {
  if (!node) return '';
  if (node.type === 'text') return String(node.value || '');
  if (Array.isArray(node.children)) return node.children.map(getElementText).join('');
  return '';
}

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
 * Isolated Rehype KaTeX plugin (replaces `rehype-katex`):
 *  - Clones `BASE_MACROS` cleanly per `VFile` (`structuredClone`) so `\gdef` never leaks across
 *    requests, notes, or transclusions.
 *  - Uses `umkoKatexStrict` & narrowly scoped `umkoKatexTrust` (`\htmlClass{umko-bb}` only).
 *  - Preserves equation `id` / `umko-equation` classes attached by `rehype-katex-eqref` or
 *    `remark-block-ids`.
 */
export function rehypeIsolatedKatex() {
  return (/** @type {import('hast').Root} */ tree) => {
    const fileMacros = createFreshMacros();

    visit(tree, 'element', (node, index, parent) => {
      if (!parent || index === undefined) return;

      // 1. Display math inside `<pre><code class="language-math math-display">`
      if (node.tagName === 'pre') {
        const elemChildren = (node.children || []).filter((c) => c.type === 'element');
        const codeNode = elemChildren.length === 1 ? elemChildren[0] : null;
        if (
          codeNode &&
          codeNode.tagName === 'code' &&
          hasClass(codeNode, 'language-math') &&
          hasClass(codeNode, 'math-display')
        ) {
          const tex = getElementText(codeNode);
          const rendered = renderIsolatedKatex(tex, {
            displayMode: true,
            macros: fileMacros,
            throwOnError: false,
          });
          const parsed = htmlFragmentParser.parse(rendered);
          const outNode = /** @type {any} */ (parsed.children[0]);
          if (outNode?.type === 'element') {
            const preservedId = node.properties?.id ?? codeNode.properties?.id;
            if (preservedId) {
              outNode.properties ??= {};
              outNode.properties.id = preservedId;
            }
            if (hasClass(node, 'umko-equation') || hasClass(codeNode, 'umko-equation')) {
              outNode.properties ??= {};
              outNode.properties.className = [
                ...(Array.isArray(outNode.properties.className) ? outNode.properties.className : []),
                'umko-equation',
              ];
            }
            parent.children[index] = outNode;
            return index + 1;
          }
        }
        return;
      }

      // 2. Promoted single-line display math `<div class="math math-display">`
      if (node.tagName === 'div' && hasClass(node, 'math-display')) {
        const tex = getElementText(node);
        const rendered = renderIsolatedKatex(tex, {
          displayMode: true,
          macros: fileMacros,
          throwOnError: false,
        });
        const parsed = htmlFragmentParser.parse(rendered);
        const outNode = /** @type {any} */ (parsed.children[0]);
        if (outNode?.type === 'element') {
          if (node.properties?.id) {
            outNode.properties ??= {};
            outNode.properties.id = node.properties.id;
          }
          if (hasClass(node, 'umko-equation')) {
            outNode.properties ??= {};
            outNode.properties.className = [
              ...(Array.isArray(outNode.properties.className) ? outNode.properties.className : []),
              'umko-equation',
            ];
          }
          parent.children[index] = outNode;
          return index + 1;
        }
        return;
      }

      // 3. Inline math `<code class="language-math math-inline">` or `<span class="math math-inline">`
      if (
        (node.tagName === 'code' || node.tagName === 'span') &&
        hasClass(node, 'math-inline')
      ) {
        const tex = getElementText(node);
        const rendered = renderIsolatedKatex(tex, {
          displayMode: false,
          macros: fileMacros,
          throwOnError: false,
        });
        const parsed = htmlFragmentParser.parse(rendered);
        if (parsed.children.length > 0) {
          parent.children.splice(index, 1, ...parsed.children);
          return index + parsed.children.length;
        }
      }
    });
  };
}

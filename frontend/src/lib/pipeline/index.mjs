import { parseFrontmatter, rehypeHeadingIds } from '@astrojs/markdown-remark';
import remarkCallout from '@r4ai/remark-callout';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { rehypeIsolatedKatex } from './rehype-isolated-katex.mjs';
import { rehypeKatexEqref } from './rehype-katex-eqref.mjs';
import { rehypeRtlIsolate } from './rehype-rtl-isolate.mjs';
import { remarkBlockIds } from './remark-block-ids.mjs';
import { remarkTypedWikilinks } from './remark-typed-wikilinks.mjs';
import { remarkUmkoCallouts } from './remark-umko-callouts.mjs';
import {
  preprocessUmkoDirectives,
  promoteDoubleDollarDisplayMath,
  remarkDirectiveGuard,
  remarkUmkoDirectives,
} from './remark-umko-directives.mjs';
import { remarkUmkoQuiz } from './remark-umko-quiz.mjs';

/** @param {string} content */
export function stripObsidianComments(content) {
  const parts = content.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(/%%[\s\S]*?%%/g, '');
    })
    .join('');
}

const GFM_TABLE_DELIM_RE = /^\s*(?:>\s*)?\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{0,}:?\s*$/;

/**
 * Escape unescaped `|` inside `[[target|alias]]` wikilinks appearing inside GFM table
 * blocks so `remark-gfm` does not split the cell before `remark-typed-wikilinks` parses them.
 * Raw Markdown in storage/editor stays untouched; only render-time text is adapted.
 * @param {string} content
 * @returns {string}
 */
export function escapePipesInTableWikilinks(content) {
  if (!content || !content.includes('[[')) return content;
  const parts = content.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1 || !part.includes('[[')) return part;
      return part
        .split(/(\r?\n\s*\r?\n)/)
        .map((block, bIdx) => {
          if (bIdx % 2 === 1 || !block.includes('[[')) return block;
          const lines = block.split('\n');
          if (!lines.some((line) => GFM_TABLE_DELIM_RE.test(line))) return block;
          return lines
            .map((line) => {
              if (!line.includes('[[') || !line.includes('|')) return line;
              const lineParts = line.split(/(`[^`\n]+`)/g);
              return lineParts
                .map((lp, lIdx) => {
                  if (lIdx % 2 === 1 || !lp.includes('[[')) return lp;
                  return lp.replace(/(!?\[\[[^\]\n]+\]\])/g, (wiki) =>
                    wiki.replace(/(?<!\\)\|/g, '\\|')
                  );
                })
                .join('');
            })
            .join('\n');
        })
        .join('');
    })
    .join('');
}

/**
 * Check whether rendered note HTML begins directly with a top-level `<h1>` heading.
 * @param {string} html
 * @returns {boolean}
 */
export function bodyStartsWithH1(html) {
  return typeof html === 'string' && /^\s*<h1(?:\s|>)/i.test(html);
}

/**
 * Execute the deterministic 9-stage Unified (`Remark -> Rehype`) UMKO pipeline.
 * Framework-independent pure ESM function.
 *
 * Stage order:
 *  1. `remark-gfm`
 *  2. `remark-math` (+ single-line `$$...$$` display promotion)
 *  3. `remark-umko-directives` + `remark-directive-guard` (`::::tabs` / `:::tab[...]`, no MyST `{...}`)
 *  4. `remark-callout` + `remark-umko-callouts` (`[!answer]`, `[!proof]` sub-headings, spoiler tiers)
 *  5. `remark-umko-quiz` (before syntax highlighters, YAML control-char check, SSR KaTeX)
 *  6. `remark-typed-wikilinks` (strictly on MDAST `text` nodes after `remark-math`)
 *  7. `remark-block-ids` (`^block-id` after math and wikilinks)
 *  8. `remark-rehype` -> `rehypeHeadingIds` -> `rehype-katex-eqref` -> `rehype-isolated-katex`
 *  9. `rehype-rtl-isolate` -> `rehype-stringify`
 *
 * @param {string} raw
 * @param {{
 *   names?: Map<string, string[]>;
 *   headings?: Map<string, import('astro').MarkdownHeading[]>;
 *   math?: boolean;
 *   blocks?: Map<string, string[]>;
 *   metadata?: Map<string, any> | any[];
 *   linkResolver?: ((target: string) => string | null) | null;
 *   noteLang?: 'fa' | 'en' | '';
 *   elementIds?: Map<string, string[]>;
 * }} [options]
 */
export async function runUmkoPipeline(raw, options = {}) {
  const math = options.math !== false;
  /** @type {string[]} */
  const outgoing = [];
  /** @type {Record<string, string>} */
  const referencePreviews = Object.create(null);
  /** @type {string[]} */
  const blockIds = [];

  const bodyInput = escapePipesInTableWikilinks(
    stripObsidianComments(parseFrontmatter(raw).content)
  );
  const { text: preparedBody, placeholders } = preprocessUmkoDirectives(bodyInput);

  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkUmkoDirectives, placeholders)
    .use(remarkDirectiveGuard)
    .use(remarkCallout)
    .use(remarkUmkoCallouts)
    .use(() => (/** @type {import('mdast').Root} */ tree, /** @type {any} */ file) => {
      promoteDoubleDollarDisplayMath(tree, String(file));
    })
    .use(remarkUmkoQuiz, { names: options.names, metadata: options.metadata })
    .use(remarkTypedWikilinks, {
      names: options.names,
      headings: options.headings,
      blocks: options.blocks,
      metadata: options.metadata,
      linkResolver: options.linkResolver,
      noteLang: options.noteLang,
      elementIds: options.elementIds,
      outgoing,
    })
    .use(remarkBlockIds, blockIds)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeHeadingIds)
    .use(rehypeKatexEqref);

  if (math) {
    processor.use(rehypeIsolatedKatex);
  }

  processor
    .use(rehypeRtlIsolate, { referencePreviews, blocks: blockIds })
    .use(rehypeStringify, { allowDangerousHtml: true });

  const file = /** @type {any} */ (await processor.process(preparedBody));

  return {
    html: String(file),
    referencePreviews,
    previewHtml: String(file.data.previewHtml || ''),
    blocks: blockIds,
    headings: /** @type {import('astro').MarkdownHeading[]} */ (file.data.astro?.headings ?? []),
    outgoing: [...new Set(outgoing)],
    hasLeadingH1: Boolean(file.data.umko?.hasLeadingH1),
    typedEdges: /** @type {Array<any>} */ (file.data.umko?.edges ?? []),
    equations: /** @type {Array<any>} */ (file.data.umko?.equations ?? []),
  };
}

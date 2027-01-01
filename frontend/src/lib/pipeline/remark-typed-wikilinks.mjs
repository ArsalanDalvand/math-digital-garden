import { findAndReplace } from 'mdast-util-find-and-replace';
import { sanitizeUri } from 'micromark-util-sanitize-uri';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import { renderInlineMathHtml, renderInlineRichMathHtml } from '../inline-katex.mjs';
import {
  computeGeoGebraHash,
  parseGeoGebra,
  parseMathPlot,
  parseMicrolab,
  resolveVaultImage,
} from '../obsidian-plugins.mjs';
import staticLabPosters from '../../data/geogebra-posters.json' with { type: 'json' };
import { getVaultAssets } from '../vault-assets.mjs';

const explainHtmlParser = unified().use(rehypeParse, { fragment: true });
import {
  detectNoteLang,
  localizedNoteTitle,
  normalizeLookup,
  noteHref,
  parseTypedWikilinkAttrs,
  parseWikilinkInner,
  resolveTargetCandidates,
} from './wikilink-utils.mjs';

const NON_PROSE_PARENTS = [
  'link',
  'linkReference',
  'code',
  'inlineCode',
  'math',
  'inlineMath',
  'html',
  'definition',
  'footnoteReference',
];

const NON_PROSE_SET = new Set(NON_PROSE_PARENTS);
const ALLOWED_WIKILINK_ALIAS_NODE_TYPES = new Set([
  'inlineMath',
  'emphasis',
  'strong',
  'inlineCode',
  'delete',
  'text',
]);

/**
 * MDAST plugin running strictly AFTER `remark-gfm`, `remark-math`, `remark-umko-directives`,
 * `remark-umko-callouts`, and `remark-umko-quiz`.
 *
 * Transforms only MDAST `text` nodes (so `[[1, 2]]` in math, `$x^2$`, `[^1]` footnotes,
 * and code blocks are never corrupted):
 *  - `[[target#anchor|alias]]{rel=..., condition="..."}` & `![[embed]]`
 *  - Self-note links `[[#heading]]` and `[[#^block-id]]` (resolved after `rehypeHeadingIds`)
 *  - Media embeds (`.pdf`, audio, video, `.canvas`, vault images)
 *  - Highlights `==...==` and inline `#tag` links
 *  - Standard markdown link/image URI sanitization + optional custom `linkResolver`
 *  - Mermaid & GeoGebra fenced blocks
 *
 * @param {{
 *   names?: Map<string, string[]>;
 *   headings?: Map<string, import('astro').MarkdownHeading[]>;
 *   blocks?: Map<string, string[]>;
 *   elementIds?: Map<string, string[]>;
 *   metadata?: Map<string, any> | any[];
 *   linkResolver?: ((target: string) => string | null) | null;
 *   outgoing?: string[];
 *   noteLang?: 'fa' | 'en' | '';
 * }} [options]
 */
export function remarkTypedWikilinks(options = {}) {
  const names = options.names ?? new Map();
  const headings = options.headings ?? new Map();
  const blocks = options.blocks ?? new Map();
  const elementIds = options.elementIds ?? new Map();
  const metadata = options.metadata ?? [];
  const linkResolver = options.linkResolver ?? null;
  const outgoing = options.outgoing ?? [];
  const noteLang = options.noteLang ?? '';

  return (/** @type {import('mdast').Root} */ tree, /** @type {any} */ file) => {
    const vaultAssets = getVaultAssets();
    file.data.umko ??= {};
    file.data.umko.edges ??= [];

    /**
     * Build a wikilink or media-embed MDAST node.
     * When `richAliasChildren` is provided (cross-node wikilinks containing inline math/formatting),
     * those children are preserved inside the resulting link/span instead of flattening to text.
     * @param {string} bang
     * @param {string} rawInner
     * @param {string} attrsRaw
     * @param {any[] | null} [richAliasChildren]
     */
    function buildWikilinkNode(bang, rawInner, attrsRaw, richAliasChildren = null) {
      const isEmbed = bang === '!';
      const parsed = parseWikilinkInner(rawInner);
      const { cleanTarget, anchor, alias, targetAndAnchor } = parsed;
      const { rel, attrs } = parseTypedWikilinkAttrs(attrsRaw || '');
      const hasRichAlias = Array.isArray(richAliasChildren) && richAliasChildren.length > 0;

      const cleanAlias =
        alias !== undefined
          ? alias.replace(/\\\|/g, '|').replace(/^[\s\\\|]+|[\s\\\|]+$/g, '').trim()
          : undefined;

      const displayText =
        cleanAlias !== undefined && cleanAlias !== ''
          ? cleanAlias
          : cleanTarget === '' && anchor
            ? anchor.replace(/^\^/, '')
            : targetAndAnchor.replace(/^[\s\\\|]+|[\s\\\|]+$/g, '').trim();

      // 1. Custom linkResolver (personal library / shared / published routes)
      if (linkResolver && cleanTarget) {
        const resolvedUrl = linkResolver(targetAndAnchor) || linkResolver(cleanTarget);
        if (resolvedUrl) {
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'a',
              hProperties: {
                href: resolvedUrl,
                className: ['wiki-link'],
                ...(rel ? { 'data-edge-rel': rel } : {}),
              },
            },
            children: hasRichAlias ? richAliasChildren : [{ type: 'text', value: displayText }],
          });
        }
      }

      // 2. Media embeds
      if (isEmbed && cleanTarget) {
        if (cleanTarget.endsWith('.pdf')) {
          const pdfAsset = resolveVaultImage(cleanTarget, vaultAssets) || cleanTarget;
          const srcUrl = pdfAsset.startsWith('/') ? pdfAsset : `/vault/${pdfAsset}`;
          let page = '';
          let height = '500px';
          if (anchor) {
            const pageMatch = anchor.match(/page=(\d+)/);
            if (pageMatch) page = `#page=${pageMatch[1]}`;
            const heightMatch = anchor.match(/height=(\d+)/);
            if (heightMatch) height = `${heightMatch[1]}px`;
          } else if (cleanAlias && cleanAlias !== cleanTarget) {
            const hMatch = cleanAlias.match(/(\d+)/);
            if (hMatch) height = `${hMatch[1]}px`;
          }
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'figure',
              hProperties: { className: ['pdf-embed-wrapper'] },
              hChildren: [
                {
                  type: 'element',
                  tagName: 'iframe',
                  properties: {
                    src: srcUrl + page,
                    className: ['pdf-embed'],
                    style: `width:100%;height:${height};border:1px solid var(--border);border-radius:0.5rem;`,
                    title: cleanTarget,
                    loading: 'lazy',
                  },
                  children: [],
                },
              ],
            },
            children: [],
          });
        }
        if (/\.(mp3|wav|ogg|m4a)$/i.test(cleanTarget)) {
          const audioAsset = resolveVaultImage(cleanTarget, vaultAssets) || cleanTarget;
          const srcUrl = audioAsset.startsWith('/') ? audioAsset : `/vault/${audioAsset}`;
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'figure',
              hProperties: { className: ['audio-embed-wrapper'] },
              hChildren: [
                {
                  type: 'element',
                  tagName: 'audio',
                  properties: { controls: true, src: srcUrl, className: ['audio-embed'], preload: 'metadata' },
                  children: [],
                },
              ],
            },
            children: [],
          });
        }
        if (/\.(mp4|webm|ogv)$/i.test(cleanTarget)) {
          const videoAsset = resolveVaultImage(cleanTarget, vaultAssets) || cleanTarget;
          const srcUrl = videoAsset.startsWith('/') ? videoAsset : `/vault/${videoAsset}`;
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'figure',
              hProperties: { className: ['video-embed-wrapper'] },
              hChildren: [
                {
                  type: 'element',
                  tagName: 'video',
                  properties: {
                    controls: true,
                    src: srcUrl,
                    className: ['video-embed'],
                    style: 'max-width:100%;border-radius:0.5rem;',
                    preload: 'metadata',
                  },
                  children: [],
                },
              ],
            },
            children: [],
          });
        }
        if (cleanTarget.endsWith('.canvas')) {
          const canvasAsset = resolveVaultImage(cleanTarget, vaultAssets) || cleanTarget;
          const srcUrl = canvasAsset.startsWith('/') ? canvasAsset : `/vault/${canvasAsset}`;
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'figure',
              hProperties: {
                className: ['canvas-diagram'],
                'data-canvas-url': srcUrl,
                'data-canvas-title': cleanTarget,
              },
              hChildren: [
                {
                  type: 'element',
                  tagName: 'div',
                  properties: { className: ['canvas-placeholder'] },
                  children: [{ type: 'text', value: `در حال بارگذاری بوم: ${cleanTarget}` }],
                },
              ],
            },
            children: [],
          });
        }
        const image = resolveVaultImage(cleanTarget, vaultAssets);
        if (image) {
          const dimensions = String(cleanAlias ?? '').match(/^(\d+)(?:x(\d+))?$/);
          return /** @type {any} */ ({
            type: 'element',
            data: {
              umkoWikilink: true,
              hName: 'img',
              hProperties: {
                src: '/' + image.split('/').map(encodeURIComponent).join('/'),
                alt: cleanTarget,
                loading: 'lazy',
                ...(dimensions && Number(dimensions[1]) <= 1600 ? { width: Number(dimensions[1]) } : {}),
                ...(dimensions?.[2] && Number(dimensions[2]) <= 1600 ? { height: Number(dimensions[2]) } : {}),
              },
              hChildren: [],
            },
            children: [],
          });
        }
      }

      // 3. Self-note anchor links: `[[#heading]]` and `[[#^block-id]]`
      if (!isEmbed && cleanTarget === '' && anchor) {
        return /** @type {any} */ ({
          type: 'element',
          data: {
            umkoWikilink: true,
            hName: 'a',
            hProperties: {
              href: '#',
              className: ['wiki-link'],
              'data-self-anchor': anchor,
              ...(rel ? { 'data-edge-rel': rel } : {}),
            },
          },
          children: hasRichAlias ? richAliasChildren : [{ type: 'text', value: displayText }],
        });
      }

      if (!cleanTarget) return false;

      // 4. Cross-note links & transclusions
      const candidates = resolveTargetCandidates(cleanTarget, names, metadata, noteLang);
      const targetSlug = candidates.length === 1 ? candidates[0] : '';
      const heading =
        targetSlug && anchor
          ? headings
              .get(targetSlug)
              ?.find(
                (/** @type {{ text: string; slug: string }} */ item) =>
                  normalizeLookup(item.text) === normalizeLookup(anchor) || item.slug === anchor
              )
          : undefined;
      const block =
        targetSlug && anchor?.startsWith('^') && blocks.get(targetSlug)?.includes(anchor.slice(1))
          ? `block-${anchor.slice(1)}`
          : '';
      const elementId =
        targetSlug &&
        anchor &&
        !anchor.startsWith('^') &&
        elementIds.get(targetSlug)?.includes(anchor)
          ? anchor
          : '';
      const resolved =
        Boolean(targetSlug) &&
        (!anchor || Boolean(heading) || Boolean(block) || Boolean(elementId));

      if (rel) {
        file.data.umko.edges.push({
          targetSlug: resolved ? targetSlug : null,
          targetRaw: cleanTarget,
          anchor,
          rel,
          attrs,
        });
      }

      if (!resolved) {
        const ambiguousTitle =
          noteLang === 'en' ? 'Ambiguous note link' : 'نام مبهم است';
        const missingTitle =
          noteLang === 'en' ? 'Note or section not found' : 'یادداشت یا بخش موجود نیست';
        return /** @type {any} */ ({
          type: 'element',
          data: {
            umkoWikilink: true,
            hName: 'span',
            hProperties: {
              className: [candidates.length > 1 ? 'wiki-ambiguous' : 'wiki-missing'],
              title: candidates.length > 1 ? ambiguousTitle : missingTitle,
              ...(rel ? { 'data-edge-rel': rel } : {}),
            },
          },
          children: hasRichAlias ? richAliasChildren : [{ type: 'text', value: displayText }],
        });
      }

      outgoing.push(targetSlug);

      const targetNote =
        metadata instanceof Map
          ? metadata.get(targetSlug)
          : Array.isArray(metadata)
            ? metadata.find((m) => m.slug === targetSlug)
            : undefined;

      if (isEmbed) {
        return /** @type {any} */ ({
          type: 'element',
          data: {
            umkoWikilink: true,
            hName: 'span',
            hProperties: {
              'data-embed-slug': targetSlug,
              'data-embed-anchor': heading?.slug ?? (block || elementId),
            },
            hChildren: [
              {
                type: 'element',
                tagName: 'a',
                properties: { href: noteHref(targetSlug) },
                children: [
                  {
                    type: 'text',
                    value:
                      localizedNoteTitle(
                        targetNote,
                        noteLang || detectNoteLang(targetNote)
                      ) || cleanTarget,
                  },
                ],
              },
            ],
          },
          children: [],
        });
      }

      const hasExplicitAlias = cleanAlias !== undefined && cleanAlias !== '';
      const resolvedDisplayText = hasExplicitAlias
        ? displayText
        : (localizedNoteTitle(targetNote, noteLang || detectNoteLang(targetNote)) ||
            displayText);

      return /** @type {any} */ ({
        type: 'element',
        data: {
          umkoWikilink: true,
          hName: 'a',
          hProperties: {
            href:
              noteHref(targetSlug) +
              (heading
                ? `#${heading.slug}`
                : block
                  ? `#${block}`
                  : elementId
                    ? `#${elementId}`
                    : ''),
            className: ['wiki-link'],
            'data-note-preview': targetSlug,
            ...(rel ? { 'data-edge-rel': rel } : {}),
          },
        },
        children: hasRichAlias ? richAliasChildren : [{ type: 'text', value: resolvedDisplayText }],
      });
    }

    // Stitch cross-node wikilinks whose aliases contain inline math or formatting nodes
    // (because `remark-math` intentionally runs before `remarkTypedWikilinks`).
    visit(tree, (/** @type {any} */ node) => {
      if (NON_PROSE_SET.has(node.type) || node.data?.umkoWikilink) return SKIP;
      if (!Array.isArray(node.children) || node.children.length < 2) return;

      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];
        if (child?.type !== 'text' || typeof child.value !== 'string') continue;

        const openMatch = /(!?)\[\[([^\]\n]*\|[^\]\n]*)$/.exec(child.value);
        if (!openMatch) continue;

        const openPos = openMatch.index;
        const beforeText = child.value.slice(0, openPos);

        for (let j = i + 1; j < node.children.length; j += 1) {
          const cur = node.children[j];
          if (!cur || !ALLOWED_WIKILINK_ALIAS_NODE_TYPES.has(cur.type)) break;

          if (cur.type === 'text') {
            const closeIdx = cur.value.indexOf(']]');
            const beforeClose = closeIdx >= 0 ? cur.value.slice(0, closeIdx) : cur.value;
            if (beforeClose.includes('\n') || beforeClose.includes('[[')) break;

            if (closeIdx >= 0) {
              const afterClose = cur.value.slice(closeIdx + 2);
              const attrMatch = /^\{([^}\n]+)\}/.exec(afterClose);
              const attrsRaw = attrMatch ? attrMatch[1] : '';
              const remainderText = attrMatch ? afterClose.slice(attrMatch[0].length) : afterClose;

              const parsedOpen = parseWikilinkInner(openMatch[2]);
              const openAliasPrefix = (parsedOpen.alias ?? '')
                .replace(/\\\|/g, '|')
                .replace(/^[\s\\]+/, '');
              const closeAliasSuffix = beforeClose
                .replace(/\\\|/g, '|')
                .replace(/[\s\\]+$/, '');

              /** @type {any[]} */
              const richAliasChildren = [];
              if (openAliasPrefix) {
                richAliasChildren.push({ type: 'text', value: openAliasPrefix });
              }
              for (let k = i + 1; k < j; k += 1) {
                const mid = node.children[k];
                if (mid.type === 'text') {
                  richAliasChildren.push({ ...mid, value: mid.value.replace(/\\\|/g, '|') });
                } else {
                  richAliasChildren.push(mid);
                }
              }
              if (closeAliasSuffix) {
                richAliasChildren.push({ type: 'text', value: closeAliasSuffix });
              }

              const wikiNode = buildWikilinkNode(
                openMatch[1],
                openMatch[2],
                attrsRaw,
                richAliasChildren
              );
              if (wikiNode) {
                /** @type {any[]} */
                const replacement = [];
                if (beforeText) replacement.push({ type: 'text', value: beforeText });
                replacement.push(wikiNode);
                if (remainderText) replacement.push({ type: 'text', value: remainderText });
                node.children.splice(i, j - i + 1, ...replacement);
                i += beforeText ? 1 : 0;
              }
              break;
            }
          }
        }
      }
    });

    findAndReplace(
      tree,
      [
        [
          /(!?)\[\[([^\]\n]+)\]\](?:\{([^}\n]+)\})?/g,
          (_match, bang, rawInner, attrsRaw) => buildWikilinkNode(bang, rawInner, attrsRaw),
        ],
        [
          /==([^=\n]+)==/g,
          (_match, value) =>
            /** @type {any} */ ({
              type: 'element',
              data: { hName: 'mark' },
              children: [{ type: 'text', value }],
            }),
        ],
        [
          /(?:^|(?<=\s))#(?=[\p{L}\p{N}_\/-]*\p{L})([\p{L}\p{N}_\/-]+)/gu,
          (_match, tag) =>
            /** @type {any} */ ({
              type: 'element',
              data: {
                hName: 'a',
                hProperties: { className: ['tag'], href: `/search?tag=${encodeURIComponent(tag)}` },
              },
              children: [{ type: 'text', value: `#${tag}` }],
            }),
        ],
      ],
      { ignore: [...NON_PROSE_PARENTS, (/** @type {any} */ n) => Boolean(n?.data?.umkoWikilink)] }
    );

    // Link/image URI sanitization and Mermaid / GeoGebra fenced blocks
    visit(tree, (/** @type {any} */ node) => {
      if (node.type === 'link') {
        if (linkResolver && node.url && !/^(https?|mailto|ftp):/i.test(node.url)) {
          const resolved = linkResolver(node.url);
          if (resolved) node.url = resolved;
        }
        node.url = sanitizeUri(node.url, /^(https?|mailto)$/i) ? node.url : '';
      } else if (node.type === 'image' || node.type === 'definition') {
        node.url = sanitizeUri(node.url, /^(https?|mailto)$/i) ? node.url : '';
      } else if (node.type === 'code') {
        const lang = node.lang?.toLowerCase() ?? '';
        if (lang === 'mermaid' || lang === 'flowchart') {
          node.data = {
            hName: 'figure',
            hProperties: { className: ['mermaid-diagram'], 'data-mermaid': '' },
            hChildren: [
              {
                type: 'element',
                tagName: 'div',
                properties: { className: ['mermaid-chart'], 'data-mermaid-source': encodeURIComponent(node.value) },
                children: [{ type: 'text', value: 'در حال ترسیم نمودار…' }],
              },
              {
                type: 'element',
                tagName: 'details',
                properties: { className: ['mermaid-details'] },
                children: [
                  { type: 'element', tagName: 'summary', properties: {}, children: [{ type: 'text', value: 'کد منبع Mermaid' }] },
                  { type: 'element', tagName: 'pre', properties: { tabIndex: 0 }, children: [{ type: 'text', value: node.value }] },
                ],
              },
            ],
          };
        } else if (lang === 'geogebra' || lang === 'ggb' || lang === 'mathplot' || lang === 'microlab') {
          try {
            const config =
              lang === 'mathplot'
                ? parseMathPlot(node.value, vaultAssets)
                : lang === 'microlab'
                  ? parseMicrolab(node.value, vaultAssets)
                  : parseGeoGebra(node.value, vaultAssets);
            const effectiveLang =
              noteLang === 'en' || file.data?.umko?.lang === 'en' ? 'en' : 'fa';
            const hashKey = computeGeoGebraHash(config);
            const posterMap = /** @type {Record<string, string | string[]>} */ (staticLabPosters || {});
            const idPoster = config.id ? posterMap[`id:${config.id}`] : undefined;
            const hashPoster = posterMap[`hash:${hashKey}`];
            const resolvedPoster =
              config.poster ||
              (typeof idPoster === 'string' ? idPoster : undefined) ||
              (typeof hashPoster === 'string' ? hashPoster : undefined) ||
              '';

            const playFromFm = Boolean(file.data?.umko?.ggb_play_button);
            const explainItems = Array.isArray(config.explain)
              ? config.explain.map((/** @type {any} */ entry) => {
                  if (typeof entry === 'string') {
                    return {
                      text: entry,
                      textHtml: renderInlineRichMathHtml(entry),
                    };
                  }
                  return {
                    text: entry.text,
                    textHtml: renderInlineRichMathHtml(entry.text),
                    ...(entry.color ? { color: entry.color } : {}),
                    ...(entry.style ? { style: entry.style } : {}),
                    ...(entry.tag
                      ? { tag: entry.tag, tagHtml: renderInlineRichMathHtml(entry.tag) }
                      : {}),
                    ...(entry.when ? { when: entry.when } : {}),
                    ...(entry.set ? { set: entry.set } : {}),
                  };
                })
              : [];

            const enrichedConfig = {
              ...config,
              lang: effectiveLang,
              contentHash: hashKey,
              ...(resolvedPoster ? { poster: resolvedPoster } : {}),
              ...(config.playButton === undefined && playFromFm ? { playButton: true } : {}),
              ...(explainItems.length > 0 ? { explainItems } : {}),
              ...(Array.isArray(config.controls)
                ? {
                    controls: config.controls.map((/** @type {any} */ ctrl) => ({
                      ...ctrl,
                      labelHtml: renderInlineRichMathHtml(ctrl.label),
                      ...(Array.isArray(ctrl.options)
                        ? {
                            options: ctrl.options.map((/** @type {any} */ opt) => ({
                              ...opt,
                              labelHtml: renderInlineRichMathHtml(String(opt.label)),
                            })),
                          }
                        : {}),
                    })),
                  }
                : {}),
              ...(Array.isArray(config.readouts)
                ? {
                    readouts: config.readouts.map((/** @type {any} */ ro) => ({
                      ...ro,
                      labelHtml: renderInlineRichMathHtml(ro.label),
                      ...(Array.isArray(ro.cases)
                        ? {
                            cases: ro.cases.map((/** @type {any} */ cs) => ({
                              ...cs,
                              textHtml: renderInlineRichMathHtml(cs.text),
                            })),
                          }
                        : {}),
                    })),
                  }
                : {}),
              ...(Array.isArray(config.presets)
                ? {
                    presets: config.presets.map((/** @type {any} */ p) => ({
                      ...p,
                      labelHtml: renderInlineRichMathHtml(p.label),
                      ...(p.note ? { noteHtml: renderInlineRichMathHtml(p.note) } : {}),
                    })),
                  }
                : {}),
              ...(config.poe
                ? {
                    poe: {
                      ...config.poe,
                      promptHtml: renderInlineRichMathHtml(config.poe.prompt),
                      ...(config.poe.revealNote
                        ? { revealNoteHtml: renderInlineRichMathHtml(config.poe.revealNote) }
                        : {}),
                      ...(Array.isArray(config.poe.options)
                        ? {
                            options: config.poe.options.map((/** @type {any} */ o) => ({
                              ...o,
                              labelHtml: renderInlineRichMathHtml(o.label),
                            })),
                          }
                        : {}),
                    },
                  }
                : {}),
              ...(Array.isArray(config.missions)
                ? {
                    missions: config.missions.map((/** @type {any} */ m) => ({
                      ...m,
                      titleHtml: renderInlineRichMathHtml(m.title),
                      promptHtml: renderInlineRichMathHtml(m.prompt),
                      ...(m.success ? { successHtml: renderInlineRichMathHtml(m.success) } : {}),
                    })),
                  }
                : {}),
            };

            const isMathPlot = enrichedConfig.engine === 'mathplot' || lang === 'mathplot';
            const isMicrolab = enrichedConfig.engine === 'microlab' || lang === 'microlab';
            const attrName = isMicrolab
              ? 'data-microlab'
              : isMathPlot
                ? 'data-mathplot'
                : 'data-geogebra';
            const loadText =
              effectiveLang === 'en' ? 'Load interactive figure' : 'بارگذاری رسم تعاملی';
            const sourceLabel = effectiveLang === 'en' ? 'Source code' : 'کد اصلی رسم';
            const figureProps = {
              [attrName]: JSON.stringify(enrichedConfig),
              ...(enrichedConfig.id ? { 'data-geogebra-id': String(enrichedConfig.id) } : {}),
              ...(resolvedPoster ? { 'data-geogebra-poster': resolvedPoster } : {}),
              ...(enrichedConfig.summary
                ? { 'data-geogebra-summary': String(enrichedConfig.summary) }
                : {}),
            };
            const posterNodes = resolvedPoster
              ? [
                  {
                    type: 'element',
                    tagName: 'img',
                    properties: {
                      className: ['geogebra-poster'],
                      src: resolvedPoster,
                      alt: String(enrichedConfig.summary || enrichedConfig.caption || ''),
                      loading: 'lazy',
                      decoding: 'async',
                    },
                    children: [],
                  },
                ]
              : [];

            node.data = {
              hName: 'figure',
              hProperties: figureProps,
              hChildren: [
                {
                  type: 'element',
                  tagName: 'figcaption',
                  properties: {},
                  children: explainHtmlParser.parse(renderInlineRichMathHtml(config.caption)).children,
                },
                ...posterNodes,
                {
                  type: 'element',
                  tagName: 'button',
                  properties: { type: 'button' },
                  children: [{ type: 'text', value: loadText }],
                },
                {
                  type: 'element',
                  tagName: 'div',
                  properties: { 'data-geogebra-host': '' },
                  children: [],
                },
                {
                  type: 'element',
                  tagName: 'ul',
                  properties: {},
                  children: config.explain.map((/** @type {string | { text: string }} */ value) => {
                    const rawText = typeof value === 'string' ? value : value.text;
                    return {
                      type: 'element',
                      tagName: 'li',
                      properties: {},
                      children: explainHtmlParser.parse(renderInlineRichMathHtml(rawText)).children,
                    };
                  }),
                },
                {
                  type: 'element',
                  tagName: 'details',
                  properties: {},
                  children: [
                    {
                      type: 'element',
                      tagName: 'summary',
                      properties: {},
                      children: [{ type: 'text', value: sourceLabel }],
                    },
                    {
                      type: 'element',
                      tagName: 'pre',
                      properties: { tabIndex: 0, dir: 'ltr' },
                      children: [{ type: 'text', value: node.value }],
                    },
                  ],
                },
              ],
            };
          } catch {
            /* Invalid diagrams remain readable code blocks. */
          }
        }
      }
    });
  };
}

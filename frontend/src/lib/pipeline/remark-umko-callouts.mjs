import { visit } from 'unist-util-visit';

/**
 * UMKO post-callout MDAST plugin (runs right after `@r4ai/remark-callout`):
 *  - Ensures lowercase `data-callout-type`.
 *  - Inside `[!proof]` callouts, rewrites markdown headings (`> ### گام ۱: ...`) into
 *    `<div role="heading" aria-level="4" class="proof-step-title">` so Astro `rehypeHeadingIds`
 *    and `NoteOutline` TOC stay clean while preserving accessible heading semantics.
 *  - Marks collapsed `[!solution]-` / `[!answer]-` with `data-spoiler-tier="3"` and
 *    collapsed `[!proof]-` with `data-spoiler-tier="2"`.
 */
export function remarkUmkoCallouts() {
  return (/** @type {import('mdast').Root} */ tree) => {
    visit(tree, 'blockquote', (node) => {
      const hProps = /** @type {Record<string, any> | undefined} */ (node.data?.hProperties);
      if (!hProps || !hProps.dataCallout) return;

      const calloutType = String(hProps.dataCalloutType || '').toLowerCase();
      hProps.dataCalloutType = calloutType;

      const isCollapsedDetails = node.data?.hName === 'details' && hProps.open === false;
      if (isCollapsedDetails) {
        if (calloutType === 'solution' || calloutType === 'answer') {
          hProps['data-spoiler-tier'] = '3';
        } else if (calloutType === 'proof') {
          hProps['data-spoiler-tier'] = '2';
        }
      }

      if (calloutType === 'proof') {
        visit(node, 'heading', (headingNode) => {
          /** @type {any} */ (headingNode).type = 'paragraph';
          headingNode.data ??= {};
          headingNode.data.hName = 'div';
          headingNode.data.hProperties = {
            ...(headingNode.data.hProperties || {}),
            role: 'heading',
            ariaLevel: '4',
            className: ['proof-step-title'],
          };
        });
      }
    });
  };
}

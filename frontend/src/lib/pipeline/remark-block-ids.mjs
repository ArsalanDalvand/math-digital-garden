import { visit } from 'unist-util-visit';

/**
 * MDAST plugin running strictly AFTER `remark-math` and `remark-typed-wikilinks`.
 * Attaches `id="block-<id>"` to paragraphs, list items, or preceding blocks (callouts,
 * display math, tables, code fences) from trailing or standalone `^block-id` markers,
 * without touching math exponents (`$x^2$`) or GFM footnotes (`[^1]`).
 *
 * @param {string[]} [blockIdsOut]
 */
export function remarkBlockIds(blockIdsOut = []) {
  return (/** @type {import('mdast').Root} */ tree, /** @type {any} */ file) => {
    file.data.umko ??= {};
    file.data.umko.blockIds ??= [];

    visit(tree, 'paragraph', (node, index, parent) => {
      const last = node.children.at(-1);
      if (last?.type !== 'text') return;
      const found = last.value.match(/(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/);
      if (!found) return;

      const blockId = found[1];
      last.value = last.value.slice(0, found.index);

      const isStandalone =
        node.children.every((child) => child.type === 'text' && !child.value.trim()) &&
        index !== undefined &&
        index > 0 &&
        parent;

      const target = isStandalone ? parent.children[index - 1] : node;
      target.data ??= {};
      target.data.hProperties ??= {};
      target.data.hProperties.id = `block-${blockId}`;

      blockIdsOut.push(blockId);
      file.data.umko.blockIds.push(blockId);

      if (isStandalone) {
        parent.children.splice(index, 1);
        return index;
      }
    });
  };
}

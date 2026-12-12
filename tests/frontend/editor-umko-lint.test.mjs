import assert from 'node:assert/strict';
import test from 'node:test';
import { lintUmkoMarkdown } from '../../frontend/src/lib/editor-umko-lint.ts';

test('lintUmkoMarkdown accepts valid UMKO blocks and LaTeX without diagnostics', () => {
  const valid = `
:::theorem[Sample]{#thm-1}
For $x > 0$, we have:
$$
x^2 > 0.
$$
:sidenote[Quick remark without nested brackets]
:::
`;
  assert.deepEqual(lintUmkoMarkdown(valid), []);
});

test('lintUmkoMarkdown detects unclosed containers, unbalanced math, nested sidenotes, and empty wikilinks', () => {
  const broken = `
:::theorem[Open]
Bad inline $x + 1
:sidenote[nested [bracket] breaks]
Empty link [[]]
`;
  const diags = lintUmkoMarkdown(broken);
  const codes = new Set(diags.map((d) => d.code));
  assert.equal(codes.has('DIR-BAL'), true);
  assert.equal(codes.has('MATH-BAL'), true);
  assert.equal(codes.has('SIDE-001'), true);
  assert.equal(codes.has('LNK-EMPTY'), true);
});

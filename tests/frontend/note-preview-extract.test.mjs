import assert from 'node:assert/strict';
import test from 'node:test';
import { extractFocusedPreviewHtml } from '../../frontend/src/lib/note-preview-extract.ts';

const SAMPLE_HTML = `
<section class="umko-box umko-abstract" data-umko-kind="abstract"><div class="umko-box-body"><p>Intro text.</p></div></section>
<section class="umko-box umko-theorem" data-umko-kind="theorem" id="statement">
  <div class="umko-box-title">Heine-Borel Theorem</div>
  <div class="umko-box-body"><p>A subset of R^k is compact iff closed and bounded.</p></div>
</section>
<p>Additional exposition that should not appear in box focus.</p>
<div id="eq-cycle" class="atomic-display-math"><span class="katex-display">a = b</span></div>
`;

test('extractFocusedPreviewHtml pulls primary theorem box when focus=box', () => {
  const out = extractFocusedPreviewHtml(SAMPLE_HTML, { focus: 'box' });
  assert.ok(out);
  assert.ok(out.includes('Heine-Borel Theorem'));
  assert.equal(out.includes('Additional exposition'), false);
  assert.equal(out.includes('Intro text'), false);
});

test('extractFocusedPreviewHtml pulls exact target element by anchor id', () => {
  const out = extractFocusedPreviewHtml(SAMPLE_HTML, { anchor: 'eq-cycle' });
  assert.ok(out);
  assert.ok(out.includes('id="eq-cycle"'));
  assert.ok(out.includes('a = b'));
  assert.equal(out.includes('Heine-Borel Theorem'), false);
});

test('extractFocusedPreviewHtml returns null when neither anchor nor focus requested', () => {
  assert.equal(extractFocusedPreviewHtml(SAMPLE_HTML, {}), null);
});

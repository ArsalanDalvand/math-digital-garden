import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKnowledge,
  buildKnowledgeIndex,
  renderMarkdown,
  renderSingleNote,
} from '../../frontend/src/lib/markdown.mjs';
import { sanitizeRawHtml } from '../../frontend/src/lib/html-sanitize.mjs';
import { folderTree } from '../../frontend/src/lib/folder-tree.mjs';
import { findNoteNeighbors } from '../../frontend/src/lib/note-pager.mjs';

describe('Phase A — 9-Stage Unified AST Pipeline, Security & Vault Alignment', () => {
  it('isolates KaTeX \\gdef macros across renders so state never leaks between requests', async () => {
    const doc1 = 'تعریف ماکرو: $\\gdef\\leaked{42}\\leaked$';
    const doc2 = 'فرمول مستقل: $\\leaked$';

    const html1 = await renderMarkdown(doc1);
    const html2 = await renderMarkdown(doc2);

    assert.match(html1, /42/);
    assert.doesNotMatch(html2, /42/);
    assert.match(html2, /\\leaked/);
  });

  it('renders \\mathbb{1} and \\mathds{1} via umko-bb shim, restores copy-tex annotation, and rejects unsafe KaTeX commands', async () => {
    const html = await renderMarkdown(
      'تابع نشانگر $\\mathbb{1}_A + \\mathds{1}_B$ و حروف $\\mathbb{R}$ و $\\mathbb{z}$.'
    );
    assert.match(html, /class="enclosing umko-bb"/);
    assert.match(html, /\u{1D7D9}/u); // mathematical double-struck digit 1
    assert.match(html, /\u{1D56B}/u); // mathematical double-struck small z
    assert.match(html, /<annotation encoding="application\/x-tex">\\mathbb\{1\}_A \+ \\mathds\{1\}_B<\/annotation>/);

    const unsafe = await renderMarkdown(
      '$\\href{javascript:alert(1)}{x}$ and $\\htmlClass{evil}{x}$ and $\\htmlStyle{color:red}{x}$'
    );
    assert.doesNotMatch(unsafe, /href="javascript:/i);
    assert.doesNotMatch(unsafe, /class="evil"/);
    assert.doesNotMatch(unsafe, /style="[^"]*color:\s*red/i);
  });

  it('ignores Persian text metrics in math mode cleanly', async () => {
    const html = await renderMarkdown('$\\text{اگر } x > 0 \\text{ باشد}$');
    assert.match(html, /class="katex"/);
    assert.match(html, /اگر/);
  });

  it('numbers equation/align/gather via 2-pass SSR rehype-katex-eqref and links \\eqref/\\ref without client JS', async () => {
    const md = [
      '$$',
      '\\begin{equation}',
      '\\label{eq:pyth}',
      'a^2 + b^2 = c^2',
      '\\end{equation}',
      '$$',
      '',
      '$$',
      '\\begin{align}',
      '\\label{eq:first} x &= 1 \\\\',
      'y &= 2 \\notag \\\\',
      '\\label{eq:second} z &= 3',
      '\\end{align}',
      '$$',
      '',
      '$$',
      '\\begin{equation*}',
      'u = v',
      '\\end{equation*}',
      '$$',
      '',
      '$$',
      '\\begin{equation}',
      '\\label{eq:four}',
      'w = 1',
      '\\end{equation}',
      '$$',
      '',
      'مطابق رابطهٔ \\eqref{eq:pyth} و شمارهٔ \\ref{eq:second} و \\eqref{eq:four} و درون فرمول $\\eqref{eq:first}$ و $x + \\eqref{eq:pyth}$.',
    ].join('\n');

    const html = await renderMarkdown(md);
    assert.match(html, /id="eq-pyth"/);
    assert.match(html, /id="eq-first"/);
    assert.match(html, /id="eq-second"/);
    assert.match(html, /id="eq-four"/);
    assert.doesNotMatch(html, /\\label/);
    assert.match(html, /<a href="#eq-pyth" class="umko-eqref" dir="ltr">\(1\)<\/a>/);
    assert.match(html, /<a href="#eq-second" class="umko-ref" dir="ltr">3<\/a>/);
    assert.match(html, /<a href="#eq-four" class="umko-eqref" dir="ltr">\(4\)<\/a>/);
    assert.match(html, /<a href="#eq-first" class="umko-eqref" dir="ltr">\(2\)<\/a>/);
    assert.match(html, /\(1\)/);
  });

  it('supports [!answer], spoiler tiers, and proof sub-step pseudo-headings excluded from TOC', async () => {
    const notes = [
      {
        slug: 'thm-proof',
        title: 'قضیه با برهان گام‌بندی‌شده',
        current_content: [
          '# قضیه نمونه',
          '',
          '## صورت قضیه',
          '',
          '> [!proof]- اثبات کامل',
          '> ### گام ۱: فرض خلف',
          '> فرض کنید نادرست باشد.',
          '',
          '> [!solution]- راه‌حل تشریحی',
          '> متن راه‌حل.',
          '',
          '> [!answer]- کلید نهایی',
          '> گزینهٔ ۲.',
        ].join('\n'),
      },
    ];
    const garden = await buildKnowledge(notes);
    const rendered = garden[0];

    assert.equal(rendered.hasLeadingH1, true);
    assert.match(rendered.html, /data-callout-type="answer"/);
    assert.match(rendered.html, /data-callout-type="solution"[^>]*data-spoiler-tier="3"/);
    assert.match(rendered.html, /data-callout-type="answer"[^>]*data-spoiler-tier="3"/);
    assert.match(rendered.html, /data-callout-type="proof"[^>]*data-spoiler-tier="2"/);
    assert.match(
      rendered.html,
      /<div role="heading" aria-level="4" class="proof-step-title">گام ۱: فرض خلف<\/div>/
    );
    // Proof step heading must NOT pollute Astro TOC headings
    assert.deepEqual(
      rendered.headings.map((h) => h.text),
      ['قضیه نمونه', 'صورت قضیه']
    );
  });

  it('renders ::::tabs / :::tab[...] into Light-DOM <umko-tabs>, preserves nested syntax, and guards MyST/3-colon syntax', async () => {
    const md = [
      'متن با دونقطهٔ فارسی: مثلاً $x = 1$.',
      '',
      '::::tabs',
      ':::tab[نمادگذاری انتزاعی $G$]',
      'عنصر خنثی با $e$ نمایش داده می‌شود.',
      '',
      '> [!note] یادآوری',
      '> نکته داخل تب.',
      ':::',
      ':::tab[نمادگذاری جمعی]',
      'عنصر خنثی با $0$ نمایش داده می‌شود.',
      ':::',
      '::::',
      '',
      ':::{statement}',
      'نحو MyST نباید تبدیل شود.',
      ':::',
      '',
      '```markdown',
      '::::tabs',
      ':::tab[داخل کد]',
      'متن کد',
      ':::',
      '::::',
      '```',
    ].join('\n');

    const html = await renderMarkdown(md);
    assert.match(html, /<umko-tabs class="umko-tabs" data-umko-tabs="">/);
    assert.match(html, /role="tablist"/);
    assert.match(html, /role="tab"[^>]*aria-selected="true"/);
    assert.match(html, /role="tabpanel"/);
    assert.match(html, /data-callout-type="note"/);
    assert.match(html, /class="katex"/);
    // Persian colon untouched and MyST literal preserved
    assert.match(html, /متن با دونقطهٔ فارسی:/);
    assert.match(html, /:::\{statement\}/);
    // Code block untouched
    assert.match(html, /<pre[^>]*><code class="language-markdown">::::tabs/);
  });

  it('handles typed wikilinks {rel=...}, self-note anchors, block IDs, math arrays, and metadata resolution', async () => {
    const baseNote = {
      slug: 'heine-borel',
      title: 'قضیه هاینه-بورل',
      current_content: [
        '---',
        'uid: "MK-HB001"',
        'slug: "heine-borel-thm"',
        'title_fa: "قضیه هاینه-بورل در فضای اقلیدسی"',
        'title_en: "Heine-Borel Theorem"',
        'instructor: "دکتر علیرضا علائیان"',
        'theory_scope: "[[real-analysis]]"',
        'status: "deprecated"',
        'superseded_by: "[[compactness-criterion]]"',
        '---',
        '# قضیه هاینه-بورل',
        '',
        '## بیان قضیه',
        '',
        '> [!definition] تعریف فشردگی',
        '> زیرمجموعهٔ بسته و کراندار.',
        '',
        '^def-compact',
        '',
        'مراجعه به [[#بیان قضیه]] و [[#^def-compact]].',
        '',
        'آرایه درون ریاضی نباید بشکند: $[[1, 2]]$ و $x^2$ و پانویس[^f1].',
        '',
        '[^f1]: پاورقی استاندارد.',
      ].join('\n'),
    };

    const refuter = {
      slug: 'infinite-dim-counterexample',
      title: 'مثال نقض بی‌نهایت‌بعدی',
      current_content: [
        '# مثال نقض',
        '',
        'این فضا نشان می‌دهد [[MK-HB001|قضیهٔ هاینه-بورل]]{rel=refutes, condition="dim = inf"} برقرار نمی‌ماند.',
      ].join('\n'),
    };

    const theoryNote = {
      slug: 'real-analysis',
      title: 'آنالیز حقیقی',
      current_content: '---\ntitle_fa: "مبانی آنالیز حقیقی"\n---\n# آنالیز حقیقی',
    };

    const replacement = {
      slug: 'compactness-criterion',
      title: 'معیار فشردگی',
      current_content: '---\ntitle_fa: "معیار عمومی فشردگی"\n---\n# معیار فشردگی',
    };

    const index = await buildKnowledgeIndex([baseNote, refuter, theoryNote, replacement]);
    const hb = await renderSingleNote(index.bySlug.get('heine-borel'), index);
    const ce = await renderSingleNote(index.bySlug.get('infinite-dim-counterexample'), index);

    // Typed inline edge stripped from visible HTML and registered in knowledge index
    assert.doesNotMatch(ce.html, /\{rel=refutes/);
    assert.match(ce.html, /data-edge-rel="rel_refutes"/);
    assert.match(ce.html, /href="\/notes\/heine-borel"[^>]*>قضیهٔ هاینه-بورل<\/a>/);
    assert.deepEqual(ce.resolvedRelations.rel_refutes, ['heine-borel']);
    assert.deepEqual(hb.reverseRelations.rel_refutes, ['infinite-dim-counterexample']);

    // Self-note links & clean standalone block ID removal
    assert.match(hb.html, /href="#بیان-قضیه"/);
    assert.match(hb.html, /href="#block-def-compact"/);
    assert.match(hb.html, /id="block-def-compact"/);
    assert.doesNotMatch(hb.html, /<p>\s*<\/p>/);

    // Math arrays & footnotes intact
    assert.doesNotMatch(hb.html, /wiki-missing/);
    assert.match(hb.html, /data-footnote-ref/);

    // Metadata parity
    assert.deepEqual(hb.instructor, ['دکتر علیرضا علائیان']);
    assert.deepEqual(hb.resolvedTheoryScope, {
      slug: 'real-analysis',
      title: 'مبانی آنالیز حقیقی',
    });
    assert.deepEqual(hb.resolvedSupersededBy, {
      slug: 'compactness-criterion',
      title: 'معیار عمومی فشردگی',
    });
  });

  it('pre-renders quiz YAML with KaTeX, resolves pitfall_uid, and catches YAML double-quote corruption', async () => {
    const pitfallNote = {
      slug: 'pitfall-zero',
      title: 'دام تکینگی صفر',
      current_content: '---\nuid: "MK-08PF01"\nkind: "pitfall"\ntitle_fa: "دام تکینگی صفر"\n---\n# دام تکینگی',
    };
    const quizNote = {
      slug: 'quiz-page',
      title: 'خودآزمایی انتگرال',
      current_content: [
        '# تست',
        '',
        '```quiz',
        'id: "q1"',
        'time_sec: 45',
        'cbm: true',
        "prompt: 'انتگرال $\\\\int_0^1 x^2 dx$ چقدر است؟'",
        'options:',
        "  - text: '$\\\\frac{1}{2}$'",
        '    correct: false',
        '    pitfall_uid: "MK-08PF01"',
        "    nudge: 'مشتق $\\\\frac{x^3}{3}$ را دوباره بررسی کن.'",
        "    feedback: 'ضریب مخرج $3$ است.'",
        "  - text: '$\\\\frac{1}{3}$'",
        '    correct: true',
        "    feedback: 'درست است.'",
        '```',
      ].join('\n'),
    };

    const index = await buildKnowledgeIndex([pitfallNote, quizNote]);
    const rendered = await renderSingleNote(index.bySlug.get('quiz-page'), index);
    assert.match(rendered.html, /class="umko-quiz-host"/);
    assert.match(rendered.html, /data-spoiler-tier="3"/);
    assert.match(rendered.html, /data-umko-quiz="/);
    // Visible SSR preview must not leak correct flag
    const ssrPreview = rendered.html.slice(rendered.html.indexOf('umko-quiz-ssr'));
    assert.doesNotMatch(ssrPreview, /correct/);

    const hostMatch = rendered.html.match(/data-umko-quiz="([^"]+)"/);
    assert.ok(hostMatch);
    const decoded = JSON.parse(
      hostMatch[1]
        .replace(/&#x22;|&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
    );
    assert.equal(decoded.cbm, true);
    assert.equal(decoded.timeSec, 45);
    assert.match(decoded.promptHtml, /class="katex"/);
    assert.equal(decoded.options[0].pitfall.slug, 'pitfall-zero');
    assert.equal(decoded.options[0].pitfall.href, '/notes/pitfall-zero');

    // YAML double-quoted \frac -> \f control-char corruption must emit alert
    const brokenQuizHtml = await renderMarkdown(
      '```quiz\nprompt: "\\frac{1}{2}"\noptions:\n  - text: "a"\n    correct: true\n  - text: "b"\n    correct: false\n```'
    );
    assert.match(brokenQuizHtml, /class="umko-quiz-error"/);
    assert.match(brokenQuizHtml, /کاراکتر کنترلی/);
  });

  it('preserves MathML <math> and <annotation> in html-sanitize while stripping scripts and annotation-xml', () => {
    const clean = sanitizeRawHtml(
      '<math xmlns="http://www.w3.org/1998/Math/MathML" display="inline"><semantics><mrow><mi mathvariant="double-struck">R</mi></mrow><annotation encoding="application/x-tex">\\mathbb{R}</annotation><annotation-xml><script>alert(1)</script></annotation-xml></semantics></math>'
    );
    assert.match(clean, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML"/);
    assert.match(clean, /<annotation encoding="application\/x-tex">\\mathbb\{R\}<\/annotation>/);
    assert.doesNotMatch(clean, /annotation-xml/i);
    assert.doesNotMatch(clean, /<script/i);
  });

  it('orders folderTree & note-pager by _order.yaml manifests and excludes _raw/_pipeline paths', () => {
    const tree = folderTree(
      [
        {
          slug: 'raw-ocr',
          title: 'OCR خام',
          relative_path: 'algebra/_raw/page-01.md',
        },
        {
          slug: 'readme-doc',
          title: 'README',
          relative_path: 'algebra/README.md',
        },
        {
          slug: 'ch2-note',
          title: 'فصل دوم',
          relative_path: 'algebra/02-rings/intro.md',
        },
        {
          slug: 'ch1-b',
          title: 'زیرگروه',
          relative_path: 'algebra/01-groups/subgroup.md',
        },
        {
          slug: 'ch1-a',
          title: 'تعریف گروه',
          relative_path: 'algebra/01-groups/group-def.md',
        },
        {
          slug: 'moc',
          title: 'نقشه راه کلان',
          relative_path: 'algebra/00-MOC.md',
        },
      ],
      {
        '': {
          title: 'جبر پیشرفته',
          order: ['00-MOC', '01-groups', '02-rings'],
          exclude: ['README.md'],
        },
        '01-groups': {
          title: 'فصل اول: گروه‌ها',
          order: ['group-def', 'subgroup'],
        },
      }
    );

    assert.equal(tree.length, 1);
    const book = tree[0];
    assert.equal(book.label, 'جبر پیشرفته');
    // _raw and README excluded -> 4 notes total
    assert.equal(book.count, 4);
    assert.equal(book.items[0].label, 'نقشه راه کلان');
    assert.equal(book.items[1].label, 'فصل اول: گروه‌ها');
    assert.equal(book.items[1].items[0].label, 'تعریف گروه');
    assert.equal(book.items[1].items[1].label, 'زیرگروه');
    assert.equal(book.items[2].label, '02-rings');

    const nav0 = findNoteNeighbors(tree, 'moc');
    assert.equal(nav0.prev, null);
    assert.equal(nav0.next?.slug, 'ch1-a');
    const nav1 = findNoteNeighbors(tree, 'ch1-a');
    assert.equal(nav1.prev?.slug, 'moc');
    assert.equal(nav1.next?.slug, 'ch1-b');
  });
});

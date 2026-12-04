import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeProtectedAstHash,
  fixMarkdownDocument,
  lintMarkdownDocument,
  normalizePersianProseSpan,
} from '../../tools/garden/doc_linter.mjs';

test('normalizePersianProseSpan applies ISIRI 6219 & ZWNJ while preserving math words', () => {
  const input = 'اين كـتاب مي شود و مجموعه ها در ميانگين و ميدان و بيشتر و پارامتر با Python 3.12 .';
  const out = normalizePersianProseSpan(input);

  assert.ok(out.includes('این کتاب'), `expected ک/ی unification, got: ${out}`);
  assert.ok(out.includes('می\u200Cشود'), `expected ZWNJ on می شود, got: ${out}`);
  assert.ok(out.includes('مجموعه\u200Cها'), `expected ZWNJ on مجموعه ها, got: ${out}`);
  assert.ok(out.includes('میانگین'), `expected میانگین preserved, got: ${out}`);
  assert.ok(out.includes('میدان'), `expected میدان preserved, got: ${out}`);
  assert.ok(out.includes('بیشتر'), `expected بیشتر preserved, got: ${out}`);
  assert.ok(out.includes('پارامتر'), `expected پارامتر preserved, got: ${out}`);
  assert.ok(out.includes('Python 3.12'), `expected English version untouched, got: ${out}`);
  assert.ok(!out.includes('\u0640'), 'expected tatweel stripped');
});

test('fixMarkdownDocument guarantees idempotency and protected AST SHA-256 invariance', () => {
  const raw = [
    '---',
    'uid: MK-7F3K9A',
    'title_fa: "گروه كوچك"',
    'slug: small-group',
    '---',
    '',
    '# گروه كوچك',
    '',
    'در این يادداشت، عنصر $x \\in G$ ، با `مي شود` و [[كـتاب-قديمي|مجموعه ها مي شود]]{rel=depends_sig} بررسی مي شود.',
    '',
    '$$',
    '\\sum_{i=1}^{n} x_i = \\mathbb{R}^2',
    '$$',
    '',
    '```python',
    '# مي شود ك ي باید دست‌نخورده بماند',
    'x = "مجموعه ها"',
    '```',
    '',
    '<!-- نظر HTML با ك و ي -->',
    '',
    'لینک وب: [مرجع ك](https://example.com/ك/ي)',
    '',
    '::::tabs',
    ':::tab[روش اول مي شود]',
    'متن تب با مجموعه ها .',
    ':::',
    '::::',
    '',
    '^definition',
    '',
  ].join('\n');

  const hashBefore = computeProtectedAstHash(raw);
  const { fixed, editCount } = fixMarkdownDocument(raw);
  const hashAfter = computeProtectedAstHash(fixed);

  assert.ok(editCount > 0, 'expected surgical edits to occur');
  assert.equal(hashBefore, hashAfter, 'protected AST SHA-256 MUST remain strictly invariant');

  // Strict idempotency: fix(fix(doc)) === fix(doc)
  const secondPass = fixMarkdownDocument(fixed);
  assert.equal(secondPass.fixed, fixed, '--fix MUST be strictly idempotent');
  assert.equal(secondPass.editCount, 0, 'second --fix pass MUST produce zero edits');

  // Protected regions untouched byte-for-byte
  assert.ok(fixed.includes('title_fa: "گروه كوچك"'), 'YAML frontmatter must NOT be mutated');
  assert.ok(fixed.includes('`مي شود`'), 'inline code must NOT be mutated');
  assert.ok(fixed.includes('[[كـتاب-قديمي|مجموعه\u200Cها می\u200Cشود]]{rel=depends_sig}'), 'wikilink target untouched while alias fixed');
  assert.ok(fixed.includes('# مي شود ك ي باید دست‌نخورده بماند'), 'fenced code block untouched');
  assert.ok(fixed.includes('<!-- نظر HTML با ك و ي -->'), 'HTML comment untouched');
  assert.ok(fixed.includes('(https://example.com/ك/ي)'), 'URL untouched');
  assert.ok(fixed.includes('$x \\in G$،'), 'space before Persian comma after inline math removed');
  assert.ok(fixed.includes('::::tabs'), 'directive fences untouched');
  assert.ok(fixed.includes('^definition'), 'block-id untouched');
});

test('lintMarkdownDocument detects KaTeX, Persian math digits, mobile width, callouts, tables, directives, quiz, and Mermaid', () => {
  const broken = [
    '---',
    'uid: MK-8B2M4P',
    'kind: proof',
    'slogan_fa: "قضیه \\frac{1}{2}"',
    '---',
    '',
    '# عنوان اول 🚀',
    '# عنوان دوم',
    '',
    'فرمول خراب: $\\unknowncommand{x}$ و رقم فارسی $x + ۲ = 3$.',
    '',
    '$$a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11} + a_{12} + a_{13} + a_{14} + a_{15} + a_{16} + a_{17} = 0$$',
    '',
    '> [!Proof]- برهان',
    '> بدیهی است که نتیجه برقرار است.',
    '',
    '| ستون ۱ | ستون ۲ |',
    '| --- | --- |',
    '| الف | ب | ج |',
    '',
    ':::tabs',
    ':::tab[یک]',
    'متن',
    ':::',
    '',
    ':::{statement}',
    'نحو نامعتبر MyST',
    ':::',
    '',
    '```quiz',
    'prompt: "سوال \\frac{1}{2}"',
    'options:',
    '  - text: "الف"',
    '    correct: false',
    '  - text: "ب"',
    '    correct: false',
    '```',
    '',
    '```mermaid',
    'flowchart TD',
    '  A[گروه] --> B[حلقه]',
    '  style A fill:#ff0000',
    '```',
    '',
  ].join('\n');

  const res = lintMarkdownDocument(broken, { relPath: 'broken.md' });
  const rules = new Set(res.issues.map((i) => i.rule));

  assert.ok(rules.has('YAML-003'), 'should catch YAML control char from \\frac in double quotes');
  assert.ok(rules.has('HDG-001'), 'should catch multiple H1 headings');
  assert.ok(rules.has('HDG-002'), 'should catch emoji in H1');
  assert.ok(rules.has('MATH-001'), 'should catch KaTeX unknown command');
  assert.ok(rules.has('MATH-002'), 'should catch Persian digit inside math');
  assert.ok(rules.has('MATH-005'), 'should warn on long single-line display equation (>110 chars)');
  assert.ok(rules.has('CALL-001'), 'should catch uppercase callout [!Proof]');
  assert.ok(rules.has('TBL-001'), 'should catch GFM table column mismatch');
  assert.ok(rules.has('DIR-001'), 'should catch MyST braced directive');
  assert.ok(rules.has('DIR-002'), 'should catch 3-colon :::tabs');
  assert.ok(rules.has('QUIZ-002'), 'should catch control char in quiz YAML');
  assert.ok(rules.has('QUIZ-003'), 'should catch quiz with 0 correct options');
  assert.ok(rules.has('MMD-003'), 'should catch hardcoded Mermaid style fill:#');
  assert.ok(rules.has('MMD-005'), 'should warn on unquoted Persian Mermaid label');
  assert.ok(rules.has('STY-001'), 'should catch proof handwaving phrase as error');
  assert.equal(
    res.issues.find((i) => i.rule === 'STY-001')?.severity,
    'error',
    'STY-001 must be error severity inside kind=proof',
  );
});

test('STY-006 exempts valid mathematical participles while flagging calqued passive توسط', () => {
  const validMathDoc = [
    '---',
    'uid: MK-2C3D4E',
    'kind: concept',
    '---',
    '',
    '# زیرگروه تولیدشده',
    '',
    'این زیرگروه تولیدشده توسط مجموعه $S$ و همچنین فضای ایجادشده توسط بردارها و تابع تعریف‌شده توسط ضابطه است.',
    '',
  ].join('\n');

  const validRes = lintMarkdownDocument(validMathDoc, { relPath: 'valid.md' });
  assert.ok(
    !validRes.issues.some((i) => i.rule === 'STY-006'),
    'valid mathematical participles before توسط must NOT trigger STY-006',
  );

  const calquedDoc = [
    '---',
    'uid: MK-2C3D4F',
    'kind: concept',
    '---',
    '',
    '# متن ترجمه‌زده',
    '',
    'این قضیه توسط دانشجو خوانده شد و سپس تمرین توسط استاد حل شد.',
    '',
  ].join('\n');

  const calquedRes = lintMarkdownDocument(calquedDoc, { relPath: 'calqued.md' });
  assert.ok(
    calquedRes.issues.some((i) => i.rule === 'STY-006'),
    'calqued non-mathematical passive توسط (>=2) must trigger STY-006',
  );
});

test('UMKO v2.0 validates directive nesting (DIR-004), zero H1 (HDG-001), :hyp/:step extraction, LAB-001, and lossless --fix', () => {
  const validV2 = [
    '---',
    'uid: MK-7V2001',
    'kind: assertion',
    'subtype: theorem',
    'slug: lagrange-v2',
    'schema_version: "2.0.0"',
    'title_fa: "قضیه لاگرانژ"',
    '---',
    '',
    ':::theorem[قضیه لاگرانژ]{#statement}',
    'برای هر :hyp[گروه متناهی $(G, *)$ مي شود]{#H1 ce="ce-infinite"} و :hyp[زیرگروه $H \\le G$]{#H2} داریم :goal[$\\lvert H \\rvert \\mid \\lvert G \\rvert$]{#G}.',
    ':::',
    '',
    ':::::proof[برهان]{foldable}',
    '::::step[گام اول]{uses="H1,H2" proves="G"}',
    'تعداد هم‌دسته ها برابر اندیس است:cloze[مجموعه ها]{hint="تعریف"} و :sidenote[تذکر مي شود].',
    ':::warrant[چرا؟]',
    'بنابر فرض $H2$.',
    ':::',
    '::::',
    ':::::',
    '',
    'با کلیک روی :param[مقدار پایه]{lab="demo-lab" set="a=1"} نمودار تغییر مي کند.',
    '',
    '```mafs',
    'id: "demo-lab"',
    '```',
    '',
  ].join('\n');

  const linted = lintMarkdownDocument(validV2, { relPath: 'lagrange-v2.md', skipStyle: true });
  assert.equal(linted.issues.filter((i) => i.severity === 'error').length, 0, `unexpected v2 errors: ${JSON.stringify(linted.issues)}`);
  assert.ok(linted.blockIds.includes('statement'));
  assert.deepEqual(
    linted.hypotheses.map((h) => h.id),
    ['H1', 'H2'],
  );
  assert.equal(linted.proofSteps.length, 1);
  assert.deepEqual(linted.proofSteps[0].uses, ['H1', 'H2']);
  assert.equal(linted.clozeCount, 1);

  // Lossless --fix protects directive syntax & attrs while normalizing Persian inside prose
  const beforeHash = computeProtectedAstHash(validV2);
  const { fixed, editCount } = fixMarkdownDocument(validV2);
  assert.ok(editCount > 0);
  assert.equal(beforeHash, computeProtectedAstHash(fixed));
  assert.equal(fixMarkdownDocument(fixed).editCount, 0);
  assert.ok(fixed.includes(':::theorem[قضیه لاگرانژ]{#statement}'));
  assert.ok(fixed.includes('{#H1 ce="ce-infinite"}'));
  assert.ok(fixed.includes(':param[مقدار پایه]{lab="demo-lab" set="a=1"}'));
  assert.ok(fixed.includes('می\u200Cشود'));

  // Broken v2: duplicate H1 + bad nesting (inner colons >= outer colons) + missing lab id
  const brokenV2 = [
    '---',
    'uid: MK-7V2002',
    'kind: assertion',
    'subtype: theorem',
    'slug: broken-v2',
    'schema_version: "2.0.0"',
    'title_fa: "خراب"',
    '---',
    '',
    '# عنوان تکراری ممنوع',
    '',
    ':::proof[برهان با دونقطه غلط]',
    '::::step[گام با دونقطه بیشتر از والد]{uses="H1"}',
    'متن',
    '::::',
    ':::',
    '',
    ':param[آزمایش]{lab="ghost-lab" set="x=1"}',
    '',
    '```mafs',
    'id: "real-lab"',
    '```',
    '',
  ].join('\n');

  const brokenRes = lintMarkdownDocument(brokenV2, { relPath: 'broken-v2.md', skipStyle: true });
  const brules = new Set(brokenRes.issues.map((i) => i.rule));
  assert.ok(brules.has('HDG-001'), 'v2.0 must reject duplicate H1 in body');
  assert.ok(brules.has('DIR-004'), 'must catch inner directive colons >= outer colons');
  assert.ok(brules.has('LAB-001'), 'must warn on :param referencing undeclared lab id');
});

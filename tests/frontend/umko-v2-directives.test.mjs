import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runUmkoPipeline } from '../../frontend/src/lib/pipeline/index.mjs';
import { sanitizeRawHtml } from '../../frontend/src/lib/html-sanitize.mjs';
import { parseDirectiveAttrs } from '../../frontend/src/lib/pipeline/remark-umko-directives.mjs';

describe('UMKO v2.0 Directives, Structured Proofs, Inline Directives & Sanitization', () => {
  it('parses directive attributes including #id, flags, and quoted key-value pairs', () => {
    const parsed = parseDirectiveAttrs(
      '#statement foldable uses="H1,H2" proves="G" reason="contains } brace and spaces"'
    );
    assert.equal(parsed.id, 'statement');
    assert.equal(parsed.flags.has('foldable'), true);
    assert.equal(parsed.kv.uses, 'H1,H2');
    assert.equal(parsed.kv.proves, 'G');
    assert.equal(parsed.kv.reason, 'contains } brace and spaces');
  });

  it('renders semantic callout containers as <section> or foldable <details> with id, math, and wikilinks', async () => {
    const md = [
      ':::abstract[پیام محوری]',
      'مجموعهٔ $E \\subseteq \\mathbb{R}^k$ فشرده است.',
      ':::',
      '',
      ':::theorem[قضیهٔ هاینه–بورل در $\\mathbb{R}^k$]{#statement}',
      'فرض کنید :hyp[$E$ زیرمجموعه‌ای از فضای اقلیدسی $\\mathbb{R}^k$ باشد]{#H1}. آنگاه :goal[$E$ فشرده است]{#G}.',
      ':::',
      '',
      ':::remark[تذکر دربارهٔ فضاهای متری عمومی]{foldable}',
      'در فضاهای متری عمومی همیشه برقرار نیست.',
      ':::',
      '',
      ':::pitfall[دام رایج]{#pitfall}',
      'بسته و کران‌دار بودن در $\\mathbb{Q}$ کافی نیست.',
      ':::',
      '',
      ':::convention-note[قرارداد نمادگذاری]',
      'نماد $N_r(p)$ یعنی گوی باز به شعاع $r$.',
      ':::',
    ].join('\n');

    const { html } = await runUmkoPipeline(md);

    assert.match(html, /<section class="umko-box umko-abstract" data-umko-kind="abstract">/);
    assert.match(html, /<section class="umko-box umko-theorem" data-umko-kind="theorem" id="statement">/);
    assert.match(html, /<details class="umko-box umko-remark" data-umko-kind="remark">/);
    assert.match(html, /<summary class="umko-box-title">تذکر دربارهٔ فضاهای متری عمومی<\/summary>/);
    assert.match(html, /<div class="umko-box-body">/);
    assert.match(html, /<section class="umko-box umko-pitfall" data-umko-kind="pitfall" id="pitfall">/);
    assert.match(html, /<section class="umko-box umko-convention-note" data-umko-kind="convention-note">/);
    assert.match(html, /class="katex"/);
  });

  it('renders arbitrary colon nesting depth for structured proofs (:::::proof > ::::step > :::warrant)', async () => {
    const md = [
      ':::::proof[برهان قضیهٔ هاینه–بورل]{#proof-hb foldable}',
      '',
      '::::step[گام ۱: محصور کردن در حجره]{uses="H1,H2" proves="G" cites="theorem-k-cells-are-compact"}',
      'چون $E$ کران‌دار است، $E \\subseteq [-M, M]^k$.',
      '',
      ':::warrant[چرا $S$ نامتناهی است؟]{foldable}',
      'زیرا برای هر $n$ داریم $|x_n - x_0| < 1/n$.',
      ':::',
      '::::',
      '',
      '::::step[گزینهٔ گمراه‌کننده]{distractor reason="در فضای متری عمومی حجرهٔ فشرده نداریم"}',
      'این ادعا نادرست است.',
      '::::',
      '',
      ':::::',
    ].join('\n');

    const { html } = await runUmkoPipeline(md);

    assert.match(html, /<details class="umko-box umko-proof" data-umko-kind="proof" id="proof-hb">/);
    assert.match(
      html,
      /<div class="umko-step" data-umko-kind="step" data-uses="H1,H2" data-proves="G" data-cites="theorem-k-cells-are-compact">/
    );
    assert.match(html, /<details class="umko-box umko-warrant" data-umko-kind="warrant">/);
    assert.match(html, /<summary class="umko-box-title">چرا .* نامتناهی است؟<\/summary>/);
    assert.match(
      html,
      /<div class="umko-step umko-step-distractor" data-umko-kind="step" data-distractor="true" data-reason="در فضای متری عمومی حجرهٔ فشرده نداریم">/
    );
    // No raw colons leaked
    assert.doesNotMatch(html, /:::::proof/);
    assert.doesNotMatch(html, /::::step/);
    assert.doesNotMatch(html, /:::warrant/);
  });

  it('renders ::::split / :::pane layouts and interactive :::quick-check cards', async () => {
    const md = [
      '::::split{ratio="45:55" sticky="left"}',
      ':::pane[کنترل‌ها]',
      'از :param[مرحلهٔ n = 0 (E0 = [0, 1])]{lab="cantor-lab" set="n=0"} آغاز کنید.',
      ':::',
      ':::pane',
      'محتوای ستون دوم با فرمول $2^n$.',
      ':::',
      '::::',
      '',
      ':::quick-check[آیا هر مجموعهٔ بسته و کران‌دار فشرده است؟]{answer="false"}',
      'نادرست؛ در فضای متری گسستهٔ نامتناهی برقرار نیست.',
      ':::',
    ].join('\n');

    const { html } = await runUmkoPipeline(md);

    assert.match(html, /<div class="umko-split" data-umko-kind="split" data-ratio="45:55" data-sticky="left"/);
    assert.match(html, /<div class="umko-pane" data-umko-kind="pane">/);
    assert.match(html, /<div class="umko-pane-title">کنترل‌ها<\/div>/);
    assert.match(
      html,
      /<button type="button" class="umko-param-btn" data-lab="cantor-lab" data-set="n=0">مرحلهٔ n = 0 \(E0 = \[0, 1\]\)<\/button>/
    );
    assert.match(html, /<div class="umko-quick-check" data-umko-kind="quick-check" data-answer="false">/);
    assert.match(html, /data-qc-choice="true"[^>]*>درست \/ True<\/button>/);
    assert.match(html, /data-qc-choice="false"[^>]*>نادرست \/ False<\/button>/);
    assert.match(html, /<div class="umko-qc-body" hidden>/);
  });

  it('renders all inline UMKO v2.0 directives and ignores inline code, fenced code, and math', async () => {
    const md = [
      'فرض کنید :hyp[$E$ زیرمجموعهٔ $[a, b]$ باشد]{#H1 ce="اگر کران‌دار نباشد"} و :goal[$E$ فشرده است]{#G}.',
      '',
      'این تعریف :cloze[فشردگی]{hint="هر پوشش باز زیرپوشش متناهی دارد"} است :sidenote[مطابق قضیهٔ ۲.۴۱ رودین].',
      '',
      'تست کد درون‌خطی: `:hyp[نباید تبدیل شود]{#H9}` و `:cloze[خام]{hint="x"}`.',
      '',
      'تست ریاضی: $:hyp[x]$ و $f: [0, 1] \\to \\mathbb{R}$.',
      '',
      '```markdown',
      ':::theorem[درون کد]',
      ':cloze[خام]{hint="code"}',
      ':::',
      '```',
    ].join('\n');

    const { html } = await runUmkoPipeline(md);

    assert.match(html, /<span class="umko-hyp" id="H1" data-hyp-id="H1" data-ce="اگر کران‌دار نباشد">/);
    assert.match(html, /<span class="umko-goal" id="G" data-goal-id="G">/);
    assert.match(
      html,
      /<button type="button" class="umko-cloze" aria-pressed="false" data-hint="هر پوشش باز زیرپوشش متناهی دارد"[^>]*><span class="umko-cloze-text">فشردگی<\/span><\/button>/
    );
    assert.match(
      html,
      /<span class="umko-sidenote-wrap"><button type="button" class="umko-sidenote-toggle" aria-expanded="false">\*<\/button><span class="umko-sidenote">مطابق قضیهٔ ۲\.۴۱ رودین<\/span><\/span>/
    );
    // Inline code and fenced code remain untouched
    assert.match(html, /<code>:hyp\[نباید تبدیل شود\]\{#H9\}<\/code>/);
    assert.match(html, /<code>:cloze\[خام\]\{hint="x"\}<\/code>/);
    assert.match(html, /<pre[^>]*><code class="language-markdown">:::theorem\[درون کد\]/);
    assert.doesNotMatch(html, /id="H9"/);
  });

  it('keeps ::::tabs / :::tab[...] working and guards MyST/3-colon syntax', async () => {
    const md = [
      '::::tabs',
      ':::tab[بازه $[0, 1]$]',
      ':::note[نکته داخل تب]',
      'متن داخل تب.',
      ':::',
      ':::',
      ':::tab[بازه باز]',
      'متن دوم.',
      ':::',
      '::::',
      '',
      ':::{statement}',
      'نحو MyST باید دست‌نخورده بماند.',
      ':::',
    ].join('\n');

    const { html } = await runUmkoPipeline(md);
    assert.match(html, /<umko-tabs class="umko-tabs" data-umko-tabs="">/);
    assert.match(html, /<section class="umko-box umko-note" data-umko-kind="note">/);
    assert.match(html, /:::\{statement\}/);
  });

  it('sanitizes UMKO v2.0 raw HTML safely while blocking all XSS vectors', () => {
    const safeHtml = [
      '<section class="umko-box umko-theorem" id="statement" data-umko-kind="theorem" dir="rtl" lang="fa">',
      '<details open><summary>عنوان</summary>',
      '<button type="button" class="umko-cloze" data-hint="سرنخ" aria-pressed="false" aria-expanded="true">پاسخ</button>',
      '<span class="umko-hyp" data-hyp-id="H1" data-ce="نقض">فرض</span>',
      '<div class="umko-step" data-uses="H1" data-proves="G" data-cites="ref1" data-distractor="true" data-reason="دلیل"></div>',
      '<button type="button" class="umko-param-btn" data-lab="cantor" data-set="n=2">تنظیم</button>',
      '<div class="umko-quick-check" data-answer="false"></div>',
      '<figure><figcaption>توضیح</figcaption></figure>',
      '</details></section>',
    ].join('');

    const cleanedSafe = sanitizeRawHtml(safeHtml);
    assert.match(cleanedSafe, /<section[^>]*id="statement"[^>]*data-umko-kind="theorem"/);
    assert.match(cleanedSafe, /dir="rtl"/);
    assert.match(cleanedSafe, /lang="fa"/);
    assert.match(cleanedSafe, /<details open>/);
    assert.match(cleanedSafe, /<button[^>]*type="button"[^>]*data-hint="سرنخ"/);
    assert.match(cleanedSafe, /aria-pressed="false"/);
    assert.match(cleanedSafe, /aria-expanded="true"/);
    assert.match(cleanedSafe, /data-hyp-id="H1"/);
    assert.match(cleanedSafe, /data-ce="نقض"/);
    assert.match(cleanedSafe, /data-uses="H1"/);
    assert.match(cleanedSafe, /data-proves="G"/);
    assert.match(cleanedSafe, /data-cites="ref1"/);
    assert.match(cleanedSafe, /data-distractor="true"/);
    assert.match(cleanedSafe, /data-reason="دلیل"/);
    assert.match(cleanedSafe, /data-lab="cantor"/);
    assert.match(cleanedSafe, /data-set="n=2"/);
    assert.match(cleanedSafe, /data-answer="false"/);
    assert.match(cleanedSafe, /<figure><figcaption>توضیح<\/figcaption><\/figure>/);

    const xss = [
      '<section onclick="alert(1)" style="background:url(javascript:alert(1))" data-evil="x">',
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<a href="javascript:alert(1)">click</a>',
      '<button type="submit" onmouseover="evil()">btn</button>',
      '</section>',
    ].join('');

    const cleanedXss = sanitizeRawHtml(xss);
    assert.doesNotMatch(cleanedXss, /onclick/i);
    assert.doesNotMatch(cleanedXss, /onmouseover/i);
    assert.doesNotMatch(cleanedXss, /onerror/i);
    assert.doesNotMatch(cleanedXss, /<script/i);
    assert.doesNotMatch(cleanedXss, /javascript:/i);
    assert.doesNotMatch(cleanedXss, /style=/i);
    assert.doesNotMatch(cleanedXss, /data-evil/i);
    assert.doesNotMatch(cleanedXss, /type="submit"/i);
  });

  it('preserves full data-umko-quiz JSON payloads larger than 500 chars through sanitizeRenderedHtml', async () => {
    const md = [
      '```quiz',
      'id: large-rudin-quiz',
      'cbm: true',
      "prompt: 'Consider $K = \\\\{q \\\\in \\\\mathbb{Q} : 2 < q^2 < 3\\\\}$ with Euclidean metric $d(x, y) = |x - y|$ inside $\\\\mathbb{Q}$ and test whether $K$ is compact or only closed and bounded.'",
      'options:',
      "  - text: '$K$ is closed and bounded in $\\\\mathbb{Q}$, yet NOT compact in $\\\\mathbb{Q}$.'",
      '    correct: true',
      "    feedback: 'Because $\\\\sqrt{2}, \\\\sqrt{3} \\\\notin \\\\mathbb{Q}$, $K$ has an open cover with no finite subcover even though it is closed and bounded.'",
      "  - text: '$K$ is compact by Heine-Borel inside $\\\\mathbb{Q}$.'",
      '    correct: false',
      "    feedback: 'Heine-Borel requires $\\\\mathbb{R}^k$, not $\\\\mathbb{Q}$.'",
      '```',
    ].join('\n');
    const { html } = await runUmkoPipeline(md);
    const match = html.match(/data-umko-quiz="([^"]+)"/);
    assert.ok(match, 'expected data-umko-quiz attribute on host');
    const decoded = match[1]
      .replace(/&#x22;|&quot;/g, '"')
      .replace(/&#x26;|&amp;/g, '&')
      .replace(/&#x3C;|&lt;/g, '<')
      .replace(/&#x3E;|&gt;/g, '>');
    assert.ok(decoded.length > 500, `expected payload > 500 chars, got ${decoded.length}`);
    const payload = JSON.parse(decoded);
    assert.equal(payload.id, 'large-rudin-quiz');
    assert.equal(payload.cbm, true);
    assert.equal(payload.options.length, 2);
  });
});

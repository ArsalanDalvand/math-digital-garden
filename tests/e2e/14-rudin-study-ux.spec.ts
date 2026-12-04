import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

test.describe('Baby Rudin standalone book, smart study UX & exam tools', () => {
  test('homepage features standalone Baby Rudin book and sidebar exposes Ch 8 sub-groups', async ({
    page,
  }) => {
    const res = await page.goto('/');
    expect(res?.status()).toBe(200);

    const rudinLink = page.locator('a[href="/notes/rudin-overview"]').first();
    await expect(rudinLink).toBeVisible();
    await rudinLink.click();
    await page.waitForURL('**/notes/rudin-overview');

    await expect(page.locator('article.note[data-ai-scope="canonical"]')).toBeVisible();
    const ch8Summary = page.locator('[data-library-tree] summary', {
      hasText: 'فصل ۲ رودین — توپولوژی مقدماتی',
    });
    await expect(ch8Summary).toBeVisible();
    await ch8Summary.click();
    await expect(page.locator('[data-library-tree]')).toContainText('۲.۳۱ تا ۲.۴۲ — فشردگی و هاینه–بورل');
    await expect(page.locator('[data-library-tree]')).toContainText('آمادگی امتحان — چکیده‌نامه و آزمون شبیه‌ساز');
    await assertNoHorizontalOverflow(page);
  });

  test('canonical badge has no draft clash and smart NotePager skips embedded proofs', async ({
    page,
  }) => {
    const res = await page.goto('/notes/theorem-heine-borel');
    expect(res?.status()).toBe(200);

    const propsCard = page.locator('.note-properties');
    await expect(propsCard).toBeVisible();
    await expect(propsCard.locator('.note-status')).toContainText('نسخهٔ رسمی');
    await expect(propsCard).not.toContainText('پیش‌نویس');

    // NotePager next link from Heine-Borel (2.41) should advance to 2.42 Weierstrass-Bolzano, NOT proof-heine-borel
    const nextLink = page.locator('a.note-pager-next');
    await expect(nextLink).toBeVisible();
    const nextHref = await nextLink.getAttribute('href');
    expect(nextHref).not.toContain('proof-heine-borel');
    expect(nextHref).toContain('theorem-weierstrass-bolzano');
  });

  test('digit-normalized scoped search finds 2.41 in Persian edition first', async ({ page }) => {
    const res = await page.goto('/search?q=2.41&lang=fa&book=baby-rudin');
    expect(res?.status()).toBe(200);
    await expect(page.locator('[data-od-id="search-results"]')).toContainText('قضیهٔ هاینه');

    const resultLinks = page.locator('[data-od-id="search-results"] .catalogue-list a[href^="/notes/"]');
    const count = await resultLinks.count();
    expect(count).toBeGreaterThan(0);
    const firstHref = await resultLinks.first().getAttribute('href');
    expect(firstHref).not.toContain('--en');
  });

  test('wikilink hover popover, sticky TOC, study bar, and sidebar progress indicators work', async ({
    page,
  }) => {
    const res = await page.goto('/notes/theorem-heine-borel');
    expect(res?.status()).toBe(200);

    // Sticky outline appears on desktop with clean section headings
    const outline = page.locator('[data-sticky-outline]');
    await expect(outline).toBeVisible();
    const tocItems = outline.locator('[data-sticky-outline-nav] a');
    expect(await tocItems.count()).toBeGreaterThanOrEqual(2);
    const firstTocText = (await tocItems.first().textContent()) ?? '';
    expect(firstTocText).not.toContain('kkk');

    // Wikilink hover popover triggers via restored data-note-preview attribute
    const wikiTarget = page
      .locator('article.note[data-ai-scope="canonical"] a[href^="/notes/"]:not(.note-heading-anchor)')
      .first();
    await expect(wikiTarget).toBeVisible();
    await wikiTarget.hover();
    const popover = page.locator('#inline-note-preview');
    await expect(popover).toBeVisible({ timeout: 5000 });
    expect(((await popover.textContent()) ?? '').trim().length).toBeGreaterThan(10);

    // Study action bar toggles read / bookmark / exam drill + updates sidebar indicators
    const readBtn = page.locator('[data-study-read]');
    const bmBtn = page.locator('[data-study-bookmark]');
    const drillBtn = page.locator('[data-study-drill]');

    await readBtn.click();
    await expect(readBtn).toHaveAttribute('aria-pressed', 'true');
    await bmBtn.click();
    await expect(bmBtn).toHaveAttribute('aria-pressed', 'true');

    await drillBtn.click();
    await expect(drillBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-exam-drill-banner]')).toBeVisible();

    const sidebarLink = page.locator('[data-library-tree] a[data-note-slug="theorem-heine-borel"]');
    await expect(sidebarLink).toHaveClass(/is-study-read/);
    await expect(sidebarLink).toHaveClass(/is-study-bookmarked/);
    await expect(page.locator('[data-library-tree] .tree-badge.has-progress').first()).toBeVisible();
  });

  test('Ch 8 mock midterm quizzes hydrate with CBM and /downloads PDFs serve HTTP 200', async ({
    page,
    request,
  }) => {
    const res = await page.goto('/notes/ch08-mock-midterm-exam');
    expect(res?.status()).toBe(200);

    const quizHosts = page.locator('.umko-quiz-host');
    await expect(quizHosts).toHaveCount(6);
    for (const host of await quizHosts.all()) {
      await host.scrollIntoViewIfNeeded();
    }

    const quizzes = page.locator('.umko-quiz-card[data-quiz-hydrated="true"]');
    await expect(quizzes).toHaveCount(6);

    const firstQuiz = quizzes.first();
    await firstQuiz.locator('.umko-quiz-cbm-btn').nth(1).click();
    await firstQuiz.locator('.umko-quiz-option').first().click();
    await expect(firstQuiz.locator('.umko-quiz-feedback')).toBeVisible();

    for (const pdfPath of [
      '/downloads/complete-course-fa-full.pdf',
      '/downloads/complete-course-fa-cheatsheet.pdf',
      '/downloads/complete-course-en-full.pdf',
      '/downloads/complete-course-en-cheatsheet.pdf',
    ]) {
      const pdfRes = await request.get(pdfPath);
      expect(pdfRes.status(), `Expected HTTP 200 for ${pdfPath}`).toBe(200);
      expect(pdfRes.headers()['content-type'] ?? '').toContain('pdf');
    }

    const labRes = await page.goto('/notes/open-cover-and-bisection-visual-lab');
    expect(labRes?.status()).toBe(200);
    await expect(page.locator('article.note[data-ai-scope="canonical"]')).toBeVisible();
    expect(
      await page.locator('article.note .geogebra-embed, [data-geogebra], .umko-geogebra, [data-ggb-id]').count(),
    ).toBeGreaterThan(0);
  });

  test('print mode auto-expands closed details boxes, UMKO preview blocks work, and Rudin handout titles align', async ({
    page,
    request,
  }) => {
    // 1. Handouts reflect Rudin Ch 1 & Ch 2 numbering cleanly
    const ch1Res = await page.goto('/notes/ch07-real-and-euclidean-spaces-handout');
    expect(ch1Res?.status()).toBe(200);
    await expect(page.locator('h1')).toContainText('درسنامهٔ فصل ۱ رودین');
    await expect(page.locator('article.note[data-ai-scope="canonical"]')).not.toContainText('فصل ۷ ۱۰۰٪');

    const ch2Res = await page.goto('/notes/ch08-rudin-basic-topology-handout');
    expect(ch2Res?.status()).toBe(200);
    await expect(page.locator('h1')).toContainText('درسنامهٔ فصل ۲ رودین');

    // 2. Closed details boxes open on beforeprint and close back on afterprint
    await page.goto('/notes/ch08-mock-midterm-exam');
    const firstDetails = page.locator('article.note[data-ai-scope="canonical"] details').first();
    await expect(firstDetails).not.toHaveAttribute('open', '');
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(firstDetails).toHaveAttribute('open', '');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(firstDetails).not.toHaveAttribute('open', '');

    // 3. Editor block-preview API enforces CSRF origin + auth cleanly on guest context
    const origin = new URL(page.url()).origin;
    const prevRes = await request.post('/api/preview', {
      headers: {
        Origin: origin,
        'X-Requested-With': 'MathGarden',
        'Content-Type': 'text/markdown',
        'x-preview-blocks': '1',
      },
      data: ':::pitfall[عنوان]\nمتن\n:::',
    });
    expect(prevRes.status()).toBe(401);
  });

  test('linear book UX: top trail, pager-first flow, complete-and-next, resume card, deduplicated footer & EN localization', async ({
    page,
  }) => {
    // 1. Breadcrumb trail, reading time, and DOM order (NotePager before SemanticConnections)
    await page.goto('/notes/theorem-heine-borel');
    const trail = page.locator('.note-book-trail');
    await expect(trail).toBeVisible();
    await expect(trail).toContainText('اصول آنالیز ریاضی');
    await expect(trail).toContainText('دقیقه مطالعه');

    const pagerBeforeSemantic = await page.evaluate(() => {
      const pager = document.querySelector('nav.note-pager');
      const semantic = document.querySelector('.semantic-connections');
      if (!pager || !semantic) return true;
      return Boolean(pager.compareDocumentPosition(semantic) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(pagerBeforeSemantic).toBe(true);

    // 2. Complete-and-next marks current section read and advances to Weierstrass-Bolzano (2.42)
    await page.locator('[data-complete-and-next]').click();
    await page.waitForURL('**/notes/theorem-weierstrass-bolzano');
    const storedRead = await page.evaluate(() => {
      const raw = localStorage.getItem('garden-study-progress-v1');
      return raw ? JSON.parse(raw).read : [];
    });
    expect(storedRead).toContain('theorem-heine-borel');
    await assertNoHorizontalOverflow(page);

    // 3. Homepage reveals Continue Reading resume card for last visited Rudin section
    await page.goto('/');
    const resumeCard = page.locator('[data-study-resume]');
    await expect(resumeCard).toBeVisible();
    await expect(resumeCard.locator('[data-resume-link]')).toHaveAttribute(
      'href',
      '/notes/theorem-weierstrass-bolzano',
    );
    await assertNoHorizontalOverflow(page);

    // 4. Deduplicated footer & collapsible backlinks drawer + read status badge sync
    await page.goto('/notes/pitfall-exclusive-vs-inclusive-or');
    await expect(page.locator('.semantic-connections')).toBeVisible();
    // Outgoing section is absent because all outgoing links are already in SemanticConnections
    await expect(page.locator('[data-connection-direction="outgoing"]')).toHaveCount(0);
    const drawer = page.locator('details.connection-drawer');
    if ((await drawer.count()) > 0) {
      await expect(drawer.first()).not.toHaveAttribute('open', '');
    }

    // Mark the first semantic relation target as read and verify live badge sync
    const firstSemSlug = await page
      .locator('.semantic-connections [data-study-link-slug]')
      .first()
      .getAttribute('data-study-link-slug');
    expect(firstSemSlug).toBeTruthy();
    await page.evaluate((slug) => {
      const raw = localStorage.getItem('garden-study-progress-v1');
      const cur = raw ? JSON.parse(raw) : { read: [], bookmarked: [] };
      if (!cur.read.includes(slug)) cur.read.push(slug);
      localStorage.setItem('garden-study-progress-v1', JSON.stringify(cur));
      window.dispatchEvent(new CustomEvent('garden:study-progress', { detail: cur }));
    }, firstSemSlug);
    await expect(
      page.locator(`.semantic-connections [data-study-link-slug="${firstSemSlug}"]`).first(),
    ).toHaveAttribute('data-study-read', 'true');

    // 5. English edition localizes SemanticConnections heading cleanly
    await page.goto('/notes/theorem-heine-borel--en');
    const enSem = page.locator('.semantic-connections');
    if ((await enSem.count()) > 0) {
      await expect(enSem).toContainText('Related Concepts & Proof Network');
      await expect(enSem).not.toContainText('روابط علمی این یادداشت');
    }
  });

  test('interactive RoadmapDashboard, ChapterStepper, ExerciseHubBar, ExamPrepBar & clean conventions', async ({
    page,
  }) => {
    // 1. Rudin overview hides note-study-bar, separates exercises, supports quick-check + instant search
    await page.goto('/notes/rudin-overview');
    await expect(page.locator('.note-study-bar')).toHaveCount(0);
    const dash = page.locator('[data-roadmap-dashboard]');
    await expect(dash).toBeVisible();
    await expect(dash.locator('[data-roadmap-chapter]')).toHaveCount(2);
    await expect(dash.locator('[data-track-pill="exercise"]')).toBeVisible();

    const totalItemsBefore = await dash.locator('[data-roadmap-item]:visible').count();
    expect(totalItemsBefore).toBeGreaterThan(20);

    // Direct quick-check toggle marks section read live without leaving page
    const firstToggle = dash.locator('[data-roadmap-toggle-read]').first();
    await expect(firstToggle).toHaveAttribute('aria-pressed', 'false');
    await firstToggle.click();
    await expect(firstToggle).toHaveAttribute('aria-pressed', 'true');

    // Instant search narrows down cleanly with Persian/Latin digits
    await dash.locator('[data-roadmap-search]').fill('2.41');
    const searchedCount = await dash.locator('[data-roadmap-item]:visible').count();
    expect(searchedCount).toBeGreaterThanOrEqual(1);
    expect(searchedCount).toBeLessThan(10);
    await dash.locator('[data-roadmap-search]').fill('');

    await dash.locator('[data-roadmap-filter="lab"]').click();
    const labItemsAfter = await dash.locator('[data-roadmap-item]:visible').count();
    expect(labItemsAfter).toBeGreaterThan(0);
    expect(labItemsAfter).toBeLessThan(totalItemsBefore);
    await dash.locator('[data-roadmap-filter="all"]').click();

    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 1280, height: 860 });

    // 2. Chapter Handout renders ChapterStepper with stages and continue button
    await page.goto('/notes/ch08-rudin-basic-topology-handout');
    const stepper = page.locator('[data-chapter-stepper]');
    await expect(stepper).toBeVisible();
    expect(await stepper.locator('[data-cs-stage]').count()).toBeGreaterThanOrEqual(2);
    await expect(stepper.locator('[data-chapter-continue]')).toBeVisible();

    // 3. Theory conventions page has zero internal schema keys leaked in prose
    await page.goto('/notes/theory-foundations-to-topology');
    const theoryArticle = page.locator('article.note[data-ai-scope="canonical"]');
    await expect(theoryArticle).toBeVisible();
    const theoryText = (await theoryArticle.textContent()) ?? '';
    expect(theoryText).not.toMatch(/conv_nat|positive_only|open_cover_only|right_to_left|conv_compact/);

    // 4. Exercise Hub renders ExerciseHubBar with difficulty filter, quick search & live checkbox
    await page.goto('/notes/ch07-rudin-ch1-exercises-hub');
    const exBar = page.locator('[data-exercise-hub-bar]');
    await expect(exBar).toBeVisible();
    const totalRows = await page.locator('article.note table tbody tr').count();
    expect(totalRows).toBe(20);

    await exBar.locator('[data-ex-diff="hard"]').click();
    const hardRows = await page.locator('article.note table tbody tr:visible').count();
    expect(hardRows).toBeGreaterThan(0);
    expect(hardRows).toBeLessThan(20);
    await exBar.locator('[data-ex-diff="all"]').click();

    await exBar.locator('[data-ex-search]').fill('۱۷');
    expect(await page.locator('article.note table tbody tr:visible').count()).toBeLessThanOrEqual(2);
    await exBar.locator('[data-ex-search]').fill('');

    const firstExCheck = page.locator('article.note table [data-ex-toggle-read]').first();
    await firstExCheck.click();
    await expect(firstExCheck).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('article.note table a[data-note-preview]').first()).toHaveAttribute(
      'data-study-read',
      'true',
    );

    // 5. Cheatsheet renders Flashcard Mode + Persian Mermaid; Mock Midterm renders Exam Timer
    await page.goto('/notes/ch08-exam-cheatsheet-and-counterexamples');
    const fcToggle = page.locator('[data-flashcard-toggle]');
    await expect(fcToggle).toBeVisible();
    await fcToggle.click();
    await expect(page.locator('article.note ol.is-flashcard-mode')).toBeVisible();

    await page.goto('/notes/ch08-mock-midterm-exam');
    await expect(page.locator('[data-exam-timer]')).toBeVisible();
    await expect(page.locator('[data-timer-display]')).toHaveText('45:00');
  });
});

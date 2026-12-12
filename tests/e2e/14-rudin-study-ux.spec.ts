import { test as baseTest } from '@playwright/test';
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
    await expect(page.locator('article.note ol.is-flashcard-mode').first()).toBeVisible();

    await page.goto('/notes/ch08-mock-midterm-exam');
    await expect(page.locator('[data-exam-timer]')).toBeVisible();
    await expect(page.locator('[data-timer-display]')).toHaveText('45:00');
  });

  test('unified single-row top bar, reading-progress fix, zen focus, sepia/presets & mobile sheet UX', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto('/notes/theorem-heine-borel');

    // 1. Unified single-row top header height <= 60px & progress starts at 0 (not stuck at 1)
    const headerBox = await page.locator('.workspace-header').boundingBox();
    expect(headerBox).toBeTruthy();
    if (headerBox) {
      expect(headerBox.height).toBeLessThanOrEqual(60);
    }
    const progressInitial = await page.evaluate(() =>
      Number(
        getComputedStyle(document.querySelector('[data-reading-progress]')!).getPropertyValue(
          '--reading-progress',
        ) || '0',
      ),
    );
    expect(progressInitial).toBeLessThanOrEqual(0.02);

    await page.evaluate(() => window.scrollTo(0, 900));
    await page.waitForTimeout(120);
    const progressScrolled = await page.evaluate(() =>
      Number(
        getComputedStyle(document.querySelector('[data-reading-progress]')!).getPropertyValue(
          '--reading-progress',
        ) || '0',
      ),
    );
    expect(progressScrolled).toBeGreaterThan(0.05);
    await expect(page.locator('[data-doc-location]')).toHaveAttribute('data-scrolled', 'true');
    await page.evaluate(() => window.scrollTo(0, 0));

    // 2. 1-click Zen Focus toggle hides both sidebars and updates aria-pressed
    const focusBtn = page.locator('[data-focus-toggle]');
    await expect(focusBtn).toBeVisible();
    await focusBtn.click();
    await expect(page.locator('html')).toHaveAttribute('data-reading-focus', 'true');
    await expect(focusBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#workspace-navigation')).toBeHidden();
    await expect(page.locator('#workspace-study-tools')).toBeHidden();
    const focusedDocBox = await page.locator('.workspace-document').boundingBox();
    expect(focusedDocBox).toBeTruthy();
    if (focusedDocBox) {
      const leftMargin = focusedDocBox.x;
      const rightMargin = 1280 - (focusedDocBox.x + focusedDocBox.width);
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(8);
    }
    await focusBtn.click();
    await expect(page.locator('html')).toHaveAttribute('data-reading-focus', 'false');

    // 3. ReadingSettings: Sepia warm paper swatch + Compact preset + Reset
    await page.locator('.reading-settings > summary').click();
    const rsPanel = page.locator('.reading-settings-panel');
    await expect(rsPanel).toBeVisible();

    await rsPanel.locator('[data-surface-choice="sepia"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-reading-surface', 'sepia');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await rsPanel.locator('[data-reading-preset="compact"]').click();
    const compactSize = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--reading-size').trim(),
    );
    expect(compactSize).toBe('17px');

    await rsPanel.locator('[data-reading-reset]').click();
    await expect(page.locator('html')).toHaveAttribute('data-reading-surface', 'default');
    await page.locator('[data-reading-close]').click();

    // 4. Mobile 390px: single-row compact top bar, bottom-sheet ReadingSettings, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    for (const url of [
      '/notes/theorem-heine-borel',
      '/notes/rudin-overview',
      '/notes/ch07-rudin-ch1-exercises-hub',
    ]) {
      const res = await page.goto(url);
      expect(res?.status()).toBe(200);
      const mobileHeader = await page.locator('.workspace-header').boundingBox();
      expect(mobileHeader).toBeTruthy();
      if (mobileHeader) {
        expect(mobileHeader.height).toBeLessThanOrEqual(60);
      }
      await assertNoHorizontalOverflow(page);
    }

    // Bottom sheet opens near bottom of viewport on mobile without overflowing
    await page.goto('/notes/theorem-heine-borel');
    await page.locator('.reading-settings > summary').click();
    await expect(rsPanel).toBeVisible();
    const sheetBox = await rsPanel.boundingBox();
    expect(sheetBox).toBeTruthy();
    if (sheetBox) {
      expect(sheetBox.width).toBeGreaterThanOrEqual(380);
      expect(sheetBox.y).toBeGreaterThan(200);
    }
    await assertNoHorizontalOverflow(page);
  });

  baseTest('write mode: zero-drift HeightMap clicks on ordered-field-and-order-props, source mode & visual table editor', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const locUrl = msg.location()?.url || '';
      const text = msg.text();
      if (text.includes('404') && locUrl.includes('/api/library/canonical/')) return;
      consoleErrors.push(`${text}${locUrl ? ` (${locUrl})` : ''}`);
    });

    await page.goto('/');
    const origin = new URL(page.url()).origin;
    const headers = { Origin: origin, 'X-Requested-With': 'MathGarden' };
    let authRes = await page.request.post('/api/auth/login', {
      headers,
      data: { email: 'ux-audit@audit-local.org', password: 'AuditPass123!' },
    });
    if (!authRes.ok()) {
      authRes = await page.request.post('/api/auth/register', {
        headers,
        data: {
          email: `e2e-write-${Date.now()}@audit-local.org`,
          password: 'AuditPass123!',
          full_name: 'کاربر آزمون نوشتن',
        },
      });
    }
    expect(authRes.ok()).toBe(true);

    const res = await page.goto('/notes/ordered-field-and-order-props');
    expect(res?.status()).toBe(200);

    await page.locator('[data-edit]').click();
    const editorContent = page.locator('[data-editor] .cm-content');
    await expect(editorContent).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('body')).toHaveClass(/is-note-editing/);
    await expect(page.locator('.note-properties')).toBeHidden();

    const blocks = page.locator('[data-editor] .live-rendered-block');
    await expect(blocks.first()).toBeVisible({ timeout: 15_000 });

    // 1. HeightMap Vertical Lock: .live-rendered-block never leaks collapsing margin outside
    const maxGap = await page.evaluate(() => {
      const rendered = Array.from(document.querySelectorAll<HTMLElement>('[data-editor] .live-rendered-block'));
      let worst = 0;
      for (const el of rendered) {
        const next = el.nextElementSibling as HTMLElement | null;
        if (!next) continue;
        const gap = next.getBoundingClientRect().top - el.getBoundingClientRect().bottom;
        if (gap > worst) worst = gap;
      }
      return worst;
    });
    expect(maxGap).toBeLessThanOrEqual(1.5);

    const scrollUntilVisible = async (target: ReturnType<typeof page.locator>) => {
      for (let y = 0; y <= 7500; y += 350) {
        await page.evaluate((pos) => window.scrollTo(0, pos), y);
        await page.waitForTimeout(60);
        if ((await target.count()) > 0 && (await target.isVisible())) {
          return;
        }
      }
      await expect(target).toBeVisible({ timeout: 10_000 });
    };

    // 2. Clicking *(ب)* inside rendered theorem block lands caret strictly on *(ب)*, not *(پ)*
    const theoremBlock = blocks.filter({ hasText: 'برقرارند' }).first();
    await scrollUntilVisible(theoremBlock);
    const itemB = theoremBlock.locator('li', { hasText: '(ب)' }).first();
    await itemB.scrollIntoViewIfNeeded();
    const boxB = await itemB.boundingBox();
    expect(boxB).toBeTruthy();
    await page.mouse.click(boxB!.x + boxB!.width * 0.5, boxB!.y + boxB!.height * 0.5);

    const activeAfterFirstClick = await page.evaluate(() => {
      const sel = document.getSelection();
      const el = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
      return el?.closest('.cm-line')?.textContent ?? '';
    });
    expect(activeAfterFirstClick).toContain('(ب)');
    expect(activeAfterFirstClick).not.toContain('(پ)');

    // Second click directly on the unwrapped .cm-line for *(ب)* still hits *(ب)* cleanly
    const rawLineB = page.locator('[data-editor] .cm-line', { hasText: '(ب)' }).first();
    const rawBoxB = await rawLineB.boundingBox();
    expect(rawBoxB).toBeTruthy();
    await page.mouse.click(rawBoxB!.x + rawBoxB!.width * 0.5, rawBoxB!.y + rawBoxB!.height * 0.5);

    const activeAfterSecondClick = await page.evaluate(() => {
      const sel = document.getSelection();
      const el = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
      return el?.closest('.cm-line')?.textContent ?? '';
    });
    expect(activeAfterSecondClick).toContain('(ب)');
    expect(activeAfterSecondClick).not.toContain('(پ)');

    // Plain prose line click (centered in viewport) lands accurately on the clicked line
    const plainLine = page.locator('[data-editor] .cm-line', { hasText: 'برای نمونه' }).first();
    await scrollUntilVisible(plainLine);
    await plainLine.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const plainBox = await plainLine.boundingBox();
    expect(plainBox).toBeTruthy();
    await page.mouse.click(plainBox!.x + plainBox!.width * 0.5, plainBox!.y + plainBox!.height * 0.5);

    const activePlainLine = await page.evaluate(() => {
      const sel = document.getSelection();
      const el = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
      return el?.closest('.cm-line')?.textContent ?? '';
    });
    expect(activePlainLine).toContain('برای نمونه');

    // 3. Toggle Source Mode (متن خام): keeps raw ::: / [[, LTR-isolated $...$, and visible lines
    const sourceBtn = page.locator('[data-toolbar-source-mode]');
    await sourceBtn.click();
    await expect(sourceBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-editor] .live-rendered-block')).toHaveCount(0);

    const firstMathSource = page.locator('[data-editor] .cm-math-source').first();
    await expect(firstMathSource).toBeAttached();
    const mathDir = await firstMathSource.evaluate((el) => getComputedStyle(el).direction);
    expect(mathDir).toBe('ltr');

    const viewportCheck = await page.evaluate(() => {
      const lines = Array.from(document.querySelectorAll<HTMLElement>('[data-editor] .cm-line'));
      const visible = lines.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight;
      });
      const rawText = document.querySelector('[data-editor] .cm-content')?.textContent ?? '';
      return { visibleCount: visible.length, hasDirective: rawText.includes(':::'), hasWiki: rawText.includes('[[') };
    });
    expect(viewportCheck.visibleCount).toBeGreaterThan(0);
    expect(viewportCheck.hasDirective).toBe(true);
    expect(viewportCheck.hasWiki).toBe(true);

    // 4. Contextual Table Bar & Visual Table Editor Dialog (jump to end so CM virtual viewport renders table)
    await page.locator('[data-editor] .cm-content').click();
    await page.keyboard.press('Control+End');
    const firstTableLine = page.locator('[data-editor] .cm-table-line').first();
    await expect(firstTableLine).toBeVisible({ timeout: 10_000 });
    await firstTableLine.scrollIntoViewIfNeeded();
    const tableLineBox = await firstTableLine.boundingBox();
    expect(tableLineBox).toBeTruthy();
    await page.mouse.click(tableLineBox!.x + tableLineBox!.width * 0.5, tableLineBox!.y + tableLineBox!.height * 0.5);

    const tableBar = page.locator('[data-toolbar-table-bar]');
    await expect(tableBar).toBeVisible();
    await page.locator('[data-table-visual-open]').click();

    const tableDialog = page.locator('[data-toolbar-table-dialog]');
    await expect(tableDialog).toHaveAttribute('open', '');
    const cellValues = await tableDialog
      .locator('input[type="text"]')
      .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
    expect(cellValues.some((v) => v.includes('$'))).toBe(true);

    await tableDialog.locator('[data-visual-cancel]').click();
    await expect(tableDialog).not.toHaveAttribute('open', '');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('cloze proof UX: hint badges, progress bar, bulk reveal, and self-test reset work on FA and EN notes', async ({
    page,
  }) => {
    const res = await page.goto('/notes/proof-heine-borel');
    expect(res?.status()).toBe(200);

    const article = page.locator('article.note[data-ai-scope="canonical"]');
    const clozeDetails = article.locator('details.umko-box', { has: page.locator('.umko-cloze') }).first();
    await expect(clozeDetails).toBeVisible();
    await clozeDetails.locator('summary').first().click();

    const bar = clozeDetails.locator('[data-cloze-bar]');
    await expect(bar).toBeVisible();
    await expect(bar.locator('[data-cloze-progress]')).toContainText('۰ /');

    const bulkBtn = bar.locator('[data-cloze-bulk]');
    await expect(bulkBtn).toHaveText('نمایش همه');
    await bulkBtn.click();

    await expect(bar).toHaveClass(/is-complete/);
    await expect(bulkBtn).toHaveText('مخفی‌سازی همه');
    const clozes = clozeDetails.locator('.umko-cloze');
    const clozeCount = await clozes.count();
    expect(clozeCount).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < clozeCount; i++) {
      await expect(clozes.nth(i)).toHaveAttribute('aria-pressed', 'true');
    }

    // Activating Self-Test Drill resets all revealed cloze blanks & hides boxes cleanly
    await page.locator('[data-study-drill]').click();
    for (let i = 0; i < clozeCount; i++) {
      await expect(clozes.nth(i)).toHaveAttribute('aria-pressed', 'false');
    }
    await expect(bar).not.toHaveClass(/is-complete/);
    await expect(bar.locator('[data-cloze-progress]')).toContainText('۰ /');

    // English peer uses localized English Cloze bar labels
    const enRes = await page.goto('/notes/proof-heine-borel--en');
    expect(enRes?.status()).toBe(200);
    const enDetails = page
      .locator('article.note[data-ai-scope="canonical"] details.umko-box', {
        has: page.locator('.umko-cloze'),
      })
      .first();
    await enDetails.locator('summary').first().click();
    await expect(enDetails.locator('[data-cloze-progress]')).toContainText('0 /');
    await expect(enDetails.locator('[data-cloze-bulk]')).toHaveText('Reveal all');
    await assertNoHorizontalOverflow(page);
  });

  test('all 7 new Ch 6-7 gateway, exam, and visual lab notes render cleanly without errors', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const locUrl = msg.location()?.url || '';
      const text = msg.text();
      if (text.includes('404') && locUrl.includes('/api/library/canonical/')) return;
      consoleErrors.push(`${text}${locUrl ? ` (${locUrl})` : ''}`);
    });

    // 1. Gateway: why-do-analysis-paradoxes (FA & EN)
    for (const url of ['/notes/why-do-analysis-paradoxes', '/notes/why-do-analysis-paradoxes--en']) {
      const res = await page.goto(url);
      expect(res?.status()).toBe(200);
      await expect(page.locator('article.note[data-ai-scope="canonical"] .katex').first()).toBeVisible();
      await assertNoHorizontalOverflow(page);
    }

    // 2. Gateway: how-to-read-rudin-proofs (sidenote toggle + cloze drills)
    {
      const res = await page.goto('/notes/how-to-read-rudin-proofs');
      expect(res?.status()).toBe(200);
      const article = page.locator('article.note[data-ai-scope="canonical"]');
      const toggle = article.locator('.umko-sidenote-toggle').first();
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(article.locator('.umko-sidenote-wrap.is-open').first()).toBeVisible();

      const clozes = article.locator('.umko-cloze');
      expect(await clozes.count()).toBeGreaterThanOrEqual(2);
      await clozes.first().click();
      await expect(clozes.first()).toHaveAttribute('aria-pressed', 'true');
      await assertNoHorizontalOverflow(page);
    }

    // 3. Ch 7 Exam Cheatsheet (>= 12 cloze blanks)
    {
      const res = await page.goto('/notes/ch07-exam-cheatsheet-and-counterexamples');
      expect(res?.status()).toBe(200);
      const clozes = page.locator('article.note[data-ai-scope="canonical"] .umko-cloze');
      expect(await clozes.count()).toBeGreaterThanOrEqual(12);
      await assertNoHorizontalOverflow(page);
    }

    // 4. Ch 7 Mock Midterm Exam (6 CBM quiz islands)
    {
      const res = await page.goto('/notes/ch07-mock-midterm-exam');
      expect(res?.status()).toBe(200);
      const quizHosts = page.locator('.umko-quiz-host');
      await expect(quizHosts).toHaveCount(6);
      for (const host of await quizHosts.all()) {
        await host.scrollIntoViewIfNeeded();
      }
      await expect(page.locator('.umko-quiz-card[data-quiz-hydrated="true"]')).toHaveCount(6);
      await assertNoHorizontalOverflow(page);
    }

    // 5. Three new GeoGebra visual labs
    for (const labSlug of [
      'complex-loci-visual-lab',
      'supremum-and-nth-root-visual-lab',
      'countability-and-hilbert-hotel-visual-lab',
    ]) {
      const res = await page.goto(`/notes/${labSlug}`);
      expect(res?.status()).toBe(200);
      const geoCount = await page
        .locator('article.note .geogebra-embed, [data-geogebra], .umko-geogebra, [data-ggb-id]')
        .count();
      expect(geoCount).toBeGreaterThan(0);
      await assertNoHorizontalOverflow(page);
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

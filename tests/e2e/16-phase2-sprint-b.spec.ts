import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

test.describe('Phase II Sprint B — IMS Glossary, Cmd+K Prefixes, Practice SRS & Arena, CBM Calibration', () => {
  test('Live IMS Glossary (/glossary) and Cmd+K prefix/glossary search work cleanly', async ({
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

    const res = await page.goto('/glossary');
    expect(res?.status()).toBe(200);
    await expect(page.locator('[data-glossary-results]')).toBeVisible();

    const searchInput = page.locator('[data-glossary-search]');
    await searchInput.fill('compact');
    await expect(page.locator('[data-glossary-tbody]')).toContainText('فشرده', {
      timeout: 5000,
    });

    // Letter filter updates table cleanly
    await page.locator('[data-glossary-letters] [data-letter="b"]').click();
    await expect(page.locator('[data-glossary-letters] [data-letter="b"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await assertNoHorizontalOverflow(page);

    // CommandPalette (Cmd+K) prefix + IMS glossary search
    await page.keyboard.press('Control+k');
    const cmdk = page.locator('[data-command-palette]');
    await expect(cmdk).toBeVisible();
    const cmdkInput = cmdk.locator('[data-command-input]');
    await cmdkInput.fill('ims:compact');
    await expect(cmdk.locator('[data-cmdk-glossary]')).toBeVisible({ timeout: 5000 });
    await expect(cmdk.locator('[data-cmdk-glossary]')).toContainText('فشرده');

    await cmdkInput.fill('thm:2.41');
    await expect(cmdk.locator('[data-command-results]')).toContainText('هاینه', {
      timeout: 5000,
    });
    await page.keyboard.press('Escape');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('/practice SRS Cloze deck & Steen-Seebach Counterexample Arena + QuizIsland CBM chart work', async ({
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

    // 1. /practice Spaced Repetition & Counterexample Arena
    const pRes = await page.goto('/practice');
    expect(pRes?.status()).toBe(200);
    await expect(page.locator('[data-srs-card]')).toBeVisible({ timeout: 10_000 });

    await page.locator('[data-srs-reveal]').click();
    await expect(page.locator('[data-srs-answer]')).toBeVisible();
    await page.locator('[data-srs-rate="3"]').click();

    const srsStored = await page.evaluate(() => localStorage.getItem('garden-srs-v1') || '');
    expect(srsStored.length).toBeGreaterThan(10);

    // Switch to Counterexample Arena
    await page.locator('[data-practice-tab="arena"]').click();
    await expect(page.locator('[data-practice-panel="arena"]')).toBeVisible();
    await page.locator('[data-arena-space="discrete-n"]').click();
    await expect(page.locator('[data-arena-feedback]')).toContainText('مثال نقض دقیق');
    await expect(page.locator('[data-arena-score]')).toContainText('۱');
    await assertNoHorizontalOverflow(page);

    // 2. CBM Confidence Calibration Chart in QuizIsland on mock midterm
    const qRes = await page.goto('/notes/ch07-mock-midterm-exam');
    expect(qRes?.status()).toBe(200);
    const firstQuiz = page.locator('.umko-quiz-host').first();
    await firstQuiz.scrollIntoViewIfNeeded();
    const card = page.locator('.umko-quiz-card[data-quiz-hydrated="true"]').first();
    await expect(card).toBeVisible();
    await card.locator('.umko-quiz-cbm-btn').nth(2).click();
    await card.locator('.umko-quiz-option').first().click();
    // If nudge appears on wrong first attempt, reveal full answer
    const showAllBtn = card.locator('.umko-quiz-feedback.is-nudge button');
    if ((await showAllBtn.count()) > 0 && (await showAllBtn.isVisible())) {
      await showAllBtn.click();
    }
    await expect(card.locator('[data-cbm-calibration]')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

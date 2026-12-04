import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

test.describe('UMKO v2.0 bilingual course rendering & interactivity', () => {
  test('homepage shows Persian & English editions and FA<->EN switcher works', async ({ page }) => {
    const res = await page.goto('/');
    expect(res?.status()).toBe(200);
    await expect(page.locator('main')).toContainText('مبانی منطق، برهان و نظریهٔ مجموعه‌ها');
    await expect(page.locator('main')).toContainText('اصول آنالیز ریاضی (والتر رودین)');

    const ovRes = await page.goto('/notes/overview');
    expect(ovRes?.status()).toBe(200);
    const faArticle = page.locator('article.note[data-ai-scope="canonical"]');
    await expect(faArticle).toBeVisible();
    await expect(faArticle).toHaveAttribute('dir', 'rtl');

    const toEn = page.locator('a[href="/notes/overview--en"]').first();
    await expect(toEn).toBeVisible();
    await toEn.click();
    await page.waitForURL('**/notes/overview--en');

    const enArticle = page.locator('article.note[data-ai-scope="canonical"]');
    await expect(enArticle).toBeVisible();
    await expect(enArticle).toHaveAttribute('dir', 'ltr');
    await assertNoHorizontalOverflow(page);
  });

  test('Heine-Borel FA & EN render transcluded proof, hyp/step highlights, and LTR KaTeX', async ({
    page,
  }) => {
    for (const [slug, dir] of [
      ['theorem-heine-borel', 'rtl'],
      ['theorem-heine-borel--en', 'ltr'],
    ] as const) {
      const res = await page.goto(`/notes/${slug}`);
      expect(res?.status()).toBe(200);

      const article = page.locator('article.note[data-ai-scope="canonical"]');
      await expect(article).toBeVisible();
      await expect(article).toHaveAttribute('dir', dir);

      const text = (await article.textContent()) ?? '';
      expect(text).not.toMatch(/:::[a-z]/i);
      expect(text).not.toMatch(/\[\[[^\]\n]+\]\]/);

      const firstKatex = article.locator('.katex').first();
      await expect(firstKatex).toBeVisible();
      expect(await firstKatex.evaluate((el) => getComputedStyle(el).direction)).toBe('ltr');
    }

    const firstHyp = page.locator('article.note[data-ai-scope="canonical"] .umko-hyp').first();
    await expect(firstHyp).toBeVisible();
    await firstHyp.click();
    await assertNoHorizontalOverflow(page);
  });

  test('pitfall quick-check/cloze and GeoGebra visual labs render cleanly on desktop and mobile', async ({
    page,
  }) => {
    const pitRes = await page.goto('/notes/pitfall-closed-bounded-not-compact');
    expect(pitRes?.status()).toBe(200);
    const pitArticle = page.locator('article.note[data-ai-scope="canonical"]');
    await expect(pitArticle).toBeVisible();

    const qcBtn = pitArticle.locator('.umko-quick-check button').first();
    if ((await qcBtn.count()) > 0) {
      await qcBtn.click();
    }
    const clozeBtn = pitArticle.locator('.umko-cloze').first();
    if ((await clozeBtn.count()) > 0) {
      await clozeBtn.click();
    }

    for (const labSlug of [
      'tromino-tiling-visual-lab',
      'lp-unit-balls-visual-lab',
      'cantor-set-ternary-visual-lab',
    ]) {
      const labRes = await page.goto(`/notes/${labSlug}`);
      expect(labRes?.status()).toBe(200);
      const art = page.locator('article.note[data-ai-scope="canonical"]');
      await expect(art).toBeVisible();
      expect((await art.textContent()) ?? '').not.toMatch(/:::[a-z]/i);
      const ggbCount = await art
        .locator('.geogebra-embed, [data-geogebra], .umko-geogebra, [data-ggb-id]')
        .count();
      expect(ggbCount).toBeGreaterThan(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/notes/theorem-heine-borel');
    await expect(page.locator('article.note[data-ai-scope="canonical"]')).toBeVisible();
    await assertNoHorizontalOverflow(page);
  });
});

import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

test.describe('Phase II Sprint A — Interactive Proof Lab, Forward Impact, Selection Bar & Smart Preview', () => {
  test('Proof Stepper, Parsons Scramble, and Dependency Mini-DAG work cleanly on Heine-Borel FA & EN', async ({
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

    const res = await page.goto('/notes/theorem-heine-borel');
    expect(res?.status()).toBe(200);

    // Expand outer foldable proof wrapper if closed, then interact with the single enhanced Proof Lab
    const outerDetails = page.locator('details.umko-proof').first();
    if ((await outerDetails.count()) > 0) {
      await outerDetails.locator('> summary').click();
    }

    await expect(page.locator('[data-proof-toolbar]')).toHaveCount(1);
    const proofBox = page.locator('.umko-proof[data-proof-enhanced="true"]').first();
    await proofBox.scrollIntoViewIfNeeded();
    await expect(proofBox.locator('[data-proof-toolbar]')).toBeVisible();

    // 1. Stepper mode opens foldable proof, steps incrementally with Next/Space, and shows counter
    const stepperBtn = proofBox.locator('[data-proof-mode="stepper"]');
    await stepperBtn.click();
    await expect(stepperBtn).toHaveAttribute('aria-pressed', 'true');
    const stepperBar = proofBox.locator('[data-proof-stepper-bar]');
    await expect(stepperBar).toBeVisible();
    await expect(stepperBar.locator('[data-stepper-counter]')).toContainText('۱ از');

    const realSteps = proofBox.locator('.umko-step:not([data-distractor="true"])');
    const hiddenAfterFirst = await proofBox.locator('.umko-step.is-stepper-hidden').count();
    expect(hiddenAfterFirst).toBeGreaterThanOrEqual(2);

    await stepperBar.locator('[data-stepper-next]').click();
    await expect(stepperBar.locator('[data-stepper-counter]')).toContainText('۲ از');
    await expect(realSteps.nth(1)).toHaveClass(/is-stepper-active/);

    // 2. Parsons Scramble mode renders shuffled deck, allows distractor toggle + validation feedback
    const scrambleBtn = proofBox.locator('[data-proof-mode="scramble"]');
    await scrambleBtn.click();
    await expect(scrambleBtn).toHaveAttribute('aria-pressed', 'true');
    const scramblePanel = proofBox.locator('[data-proof-scramble]');
    await expect(scramblePanel).toBeVisible();
    const cards = scramblePanel.locator('[data-scramble-card]');
    expect(await cards.count()).toBeGreaterThanOrEqual(4);

    // Check immediately while shuffled should report invalid
    await scramblePanel.locator('[data-scramble-check]').click();
    await expect(scramblePanel).toHaveAttribute('data-validation-state', 'invalid');
    const resultText = (await scramblePanel.locator('[data-scramble-result]').textContent()) ?? '';
    expect(resultText.trim().length).toBeGreaterThan(5);

    // 3. Dependency Mini-DAG mode renders SVG and highlights downstream broken steps when H1 clicked
    const dagBtn = proofBox.locator('[data-proof-mode="dag"]');
    await dagBtn.click();
    await expect(dagBtn).toHaveAttribute('aria-pressed', 'true');
    const dagPanel = proofBox.locator('[data-proof-dag-panel]');
    await expect(dagPanel).toBeVisible();
    const svg = dagPanel.locator('[data-proof-dag-svg]');
    await expect(svg).toBeVisible();

    const hypNode = dagPanel.locator('.umko-dag-node[data-node-kind="hyp"]').first();
    await expect(hypNode).toBeVisible();
    await hypNode.click();
    await expect(hypNode).toHaveClass(/is-dropped/);
    expect(await dagPanel.locator('.umko-dag-node.is-broken').count()).toBeGreaterThanOrEqual(1);
    await expect(dagPanel.locator('[data-proof-dag-status]')).toContainText('گام');

    // Clicking mode button again returns to normal proof display
    await dagBtn.click();
    await expect(dagPanel).toBeHidden();
    await assertNoHorizontalOverflow(page);

    // Verify EN peer renders localized Proof Lab labels cleanly
    const enRes = await page.goto('/notes/theorem-heine-borel--en');
    expect(enRes?.status()).toBe(200);
    await expect(page.locator('.umko-proof [data-proof-mode="stepper"]').first()).toContainText(
      'Step-by-Step',
    );
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('Forward Impact Strip, Text-Selection Bar & Smart Focused Hover Preview work cleanly', async ({
    page,
    request,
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

    // 1. Forward Impact Strip on ordered-field-and-order-props (FA & EN)
    const res = await page.goto('/notes/ordered-field-and-order-props');
    expect(res?.status()).toBe(200);
    const impact = page.locator('[data-forward-impact]');
    await expect(impact).toBeVisible();
    await expect(impact).toContainText('چرا این یادداشت مهم است؟');
    expect(await impact.locator('[data-note-preview]').count()).toBeGreaterThanOrEqual(1);

    // 2. Text-Selection Floating Bar appears when selecting prose + formula in article.note
    const selectedText = await page.evaluate(() => {
      const p = document.querySelector('article.note[data-ai-scope="canonical"] p');
      if (!p) return '';
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return p.textContent?.trim() ?? '';
    });
    expect(selectedText.length).toBeGreaterThan(5);
    const selBar = page.locator('[data-selection-bar]');
    await expect(selBar).toBeVisible({ timeout: 3000 });
    await expect(selBar.locator('[data-sel-copy]')).toBeVisible();
    await expect(selBar.locator('[data-sel-propose]')).toBeVisible();
    await expect(selBar.locator('[data-sel-comment]')).toBeVisible();
    await selBar.locator('[data-sel-copy]').click();
    await expect(selBar).toBeHidden();

    // 3. Smart Focused Hover Preview API (?focus=box) returns focused theorem box without full article
    const apiRes = await request.get('/api/note-preview/theorem-heine-borel?focus=box');
    expect(apiRes.status()).toBe(200);
    const json = (await apiRes.json()) as { focused?: boolean; html?: string };
    expect(json.focused).toBe(true);
    expect(json.html).toContain('umko-theorem');

    // Hovering a ForwardImpact chip (data-preview-focus="box") opens focused preview popover cleanly
    const chip = impact.locator('a[data-preview-focus="box"]').first();
    await chip.hover();
    const popover = page.locator('#inline-note-preview');
    await expect(popover).toBeVisible({ timeout: 5000 });
    expect(((await popover.textContent()) ?? '').trim().length).toBeGreaterThan(10);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

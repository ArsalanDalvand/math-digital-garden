import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

test.describe('Phase II Sprint C — Graph Learning Frontier & Path Reading-Time Estimate', () => {
  test('GraphWidget exposes bestNext frontier suggestion, frontier fog-of-war legend, and path reading-time estimate', async ({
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

    const graph = page.locator('[data-note-graph]');
    await expect(graph).toHaveAttribute('data-graph-ready', 'true', { timeout: 15_000 });

    // 1. Learning Frontier best-next suggestion pill appears
    const bestNext = graph.locator('[data-graph-best-next]');
    await expect(bestNext).toBeVisible();
    await expect(bestNext).toContainText('گام بعدی');
    const bestNextHref = (await bestNext.getAttribute('href')) || '';
    expect(bestNextHref).toMatch(/^\/notes\/[^/]+$/);
    expect(bestNextHref).not.toContain('notes%2F');

    // 2. Open Fullscreen Graph via Prerequisite Summary Pill -> check Path Reading-Time badge & Frontier lens
    await graph.locator('[data-summary-pill="prerequisites"]').click();
    const fsModal = page.locator('.slsg-is-fullscreen[role="dialog"]');
    await expect(fsModal).toBeVisible();

    const pathTime = fsModal.locator('[data-graph-path-time]');
    await expect(pathTime).toBeVisible({ timeout: 5000 });
    await expect(pathTime).toContainText('دقیقه');

    // Switch Color-By lens to frontier (مرز یادگیری) and verify legend updates cleanly
    const colorSelect = fsModal.locator('[data-color-by]');
    await colorSelect.selectOption('frontier');
    await expect(fsModal).toContainText('مرز یادگیری');
    await expect(fsModal).toContainText('خوانده‌شده');

    await fsModal.locator('[data-graph-close]').click();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

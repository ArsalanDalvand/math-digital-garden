import { test as baseTest } from '@playwright/test';
import { assertNoHorizontalOverflow, expect } from './fixtures.ts';

baseTest.describe('Phase II Sprint D — Slash Commands, Live UMKO Lint, Step Comments, Study Sync & Analytics', () => {
  baseTest('CodeMirror Slash Commands, live UMKO Linter, Step-Anchored Comments, Study Sync & /workspace Analytics work', async ({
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
          email: 'ux-audit@audit-local.org',
          password: 'AuditPass123!',
          full_name: 'UX Auditor',
        },
      });
    }
    expect(authRes.ok()).toBe(true);

    // 1. Cross-device Study Sync API (PUT + GET) in PostgreSQL
    const putSync = await page.request.put('/api/study/sync', {
      headers,
      data: {
        read_slugs: ['ordered-field-and-order-props'],
        activity_days: { '2026-12-06': 4 },
      },
    });
    expect(putSync.status()).toBe(200);
    const getSync = await page.request.get('/api/study/sync');
    expect(getSync.status()).toBe(200);
    const syncBody = (await getSync.json()) as { read_slugs: string[] };
    expect(syncBody.read_slugs).toContain('ordered-field-and-order-props');

    // 2. Write Mode: Live UMKO Linter + Slash Commands
    const editNoteRes = await page.goto('/notes/ordered-field-and-order-props');
    expect(editNoteRes?.status()).toBe(200);
    await page.locator('[data-edit]').click();
    const cmContent = page.locator('[data-editor] .cm-content');
    await expect(cmContent).toBeVisible({ timeout: 15_000 });

    const lintBar = page.locator('[data-editor-lint-bar]');
    await expect(lintBar).toBeVisible();

    await cmContent.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n:::theorem[Test Open]\n/the');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('/theorem', {
      timeout: 5000,
    });
    await expect(lintBar.locator('[data-lint-code="DIR-BAL"]').first()).toBeVisible({
      timeout: 5000,
    });

    // 3. Step-Anchored Comment button on Heine-Borel transcluded proof
    const hbRes = await page.goto('/notes/theorem-heine-borel');
    expect(hbRes?.status()).toBe(200);
    const outerDetails = page.locator('details.umko-proof').first();
    if ((await outerDetails.count()) > 0) {
      await outerDetails.locator('> summary').click();
    }
    const stepCommentBtn = page.locator('.umko-step [data-step-comment]').first();
    await expect(stepCommentBtn).toBeVisible();
    await stepCommentBtn.click();
    const commentDialog = page.locator('[data-library-dialog]');
    await expect(commentDialog).toBeVisible({ timeout: 5000 });
    const commentArea = commentDialog.locator('textarea');
    await expect(commentArea).toBeVisible({ timeout: 5000 });
    expect(await commentArea.inputValue()).toContain('[گام:');

    // 4. /workspace Study Analytics Dashboard & 84-day Activity Heatmap
    const wsRes = await page.goto('/workspace');
    expect(wsRes?.status()).toBe(200);
    const analytics = page.locator('[data-study-analytics]');
    await expect(analytics).toBeVisible();
    await expect(analytics.locator('[data-heatmap-cell]')).toHaveCount(84);
    await assertNoHorizontalOverflow(page);

    // Unauthenticated API guard check via fresh request context
    const unauthRes = await request.get('/api/study/sync');
    expect(unauthRes.status()).toBe(401);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

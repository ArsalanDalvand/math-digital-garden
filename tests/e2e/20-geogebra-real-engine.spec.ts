import { test as baseTest } from '@playwright/test';
import { expect } from './fixtures.ts';

interface LabCatalogItem {
  slug: string;
  lang: 'fa' | 'en';
  engines: string[];
}

baseTest.describe('Real GeoGebra HTML5 Engine Verification', () => {
  baseTest.skip(
    process.env.REAL_GGB !== '1',
    'Set REAL_GGB=1 to audit all labs with the live GeoGebra HTML5 engine',
  );

  baseTest('All FA & EN GeoGebra labs execute with 0 failedCommands, 0 raw $ labels, and full canvas width', async ({
    page,
  }) => {
    baseTest.setTimeout(240_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      (window as unknown as { __ggbAudit?: Array<{ failedCommands: string[] }> }).__ggbAudit = [];
      window.addEventListener('message', (ev) => {
        if (ev.data?.type === 'garden:geogebra' && ev.data?.status === 'ready') {
          (
            window as unknown as { __ggbAudit: Array<{ failedCommands: string[] }> }
          ).__ggbAudit.push({
            failedCommands: Array.isArray(ev.data.failedCommands) ? ev.data.failedCommands : [],
          });
        }
      });
    });

    const allSlugs: string[] = [];
    for (const lang of ['fa', 'en'] as const) {
      const apiRes = await page.request.get(`/api/labs.json?lang=${lang}`);
      expect(apiRes.status()).toBe(200);
      const data = (await apiRes.json()) as { labs: LabCatalogItem[] };
      for (const lab of data.labs) {
        if (lab.engines.includes('GeoGebra') && !allSlugs.includes(lab.slug)) {
          allSlugs.push(lab.slug);
        }
      }
    }
    expect(allSlugs.length).toBeGreaterThanOrEqual(10);

    for (const slug of allSlugs) {
      await page.evaluate(() => {
        (window as unknown as { __ggbAudit: Array<{ failedCommands: string[] }> }).__ggbAudit = [];
      }).catch(() => {});

      const res = await page.goto(`/notes/${slug}`);
      expect(res?.status(), `Failed loading /notes/${slug}`).toBe(200);

      const figures = page.locator('[data-geogebra]');
      const figCount = await figures.count();
      if (figCount === 0) continue;

      const fig = figures.first();
      await fig.scrollIntoViewIfNeeded();

      const skipBtn = fig.locator('.geogebra-poe-actions .geogebra-tool-btn');
      if (await skipBtn.isVisible().catch(() => false)) {
        await skipBtn.click();
      }

      await page.evaluate(() => {
        const f = document.querySelector('[data-geogebra]');
        const btn = f?.querySelector<HTMLButtonElement>(':scope > button');
        if (btn && !btn.hidden) btn.click();
      });

      await expect(fig).toHaveAttribute('data-geogebra-loaded', 'ready', { timeout: 30_000 });
      await expect(fig.locator('.geogebra-cmd-warn'), `Warning banner visible on ${slug}`).toBeHidden();

      const audit = await page.evaluate(() => {
        const logs =
          (window as unknown as { __ggbAudit?: Array<{ failedCommands: string[] }> }).__ggbAudit ?? [];
        const failed = logs.flatMap((l) => l.failedCommands || []);
        const rawJson = document.querySelector('[data-geogebra]')?.getAttribute('data-geogebra') || '{}';
        const cfg = JSON.parse(rawJson) as { appName?: string; showAlgebraInput?: boolean };
        const rawTexts: string[] = [];
        for (const sel of [
          '.geogebra-caption-label',
          '.geogebra-readout-label',
          '.geogebra-control-label',
          '.geogebra-explain-text',
        ]) {
          for (const el of document.querySelectorAll(`[data-geogebra] ${sel}`)) {
            const t = el.textContent || '';
            if (t.includes('$') || t.includes('`')) rawTexts.push(`${sel}: ${t}`);
          }
        }
        return { failed, cfg, rawTexts };
      });

      expect(audit.failed, `Real GeoGebra failedCommands on ${slug}`).toEqual([]);
      expect(audit.rawTexts, `Unrendered $ or backtick on ${slug}`).toEqual([]);

      // Ensure GeoGebra Geometry without Algebra panel occupies full iframe width (no empty left sidebar)
      if (audit.cfg.appName === 'geometry' && audit.cfg.showAlgebraInput === false) {
        const frameEl = fig.locator('[data-geogebra-host] iframe').first();
        const frameBox = await frameEl.boundingBox();
        const canvasEl = fig.frameLocator('[data-geogebra-host] iframe').first().locator('canvas').first();
        await expect(canvasEl).toBeVisible({ timeout: 10_000 });
        const canvasBox = await canvasEl.boundingBox();
        if (frameBox && canvasBox) {
          expect(
            canvasBox.width / frameBox.width,
            `Canvas collapsed by sidebar on ${slug} (${canvasBox.width}/${frameBox.width})`,
          ).toBeGreaterThanOrEqual(0.75);
        }
      }
    }

    expect(pageErrors, `Unexpected pageErrors: ${pageErrors.join('; ')}`).toEqual([]);
  });
});

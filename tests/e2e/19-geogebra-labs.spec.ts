import { test as baseTest } from '@playwright/test';
import { assertNoHorizontalOverflow, expect } from './fixtures.ts';

const MOCK_DEPLOY_GGB = `
window.GGBApplet = function(params) {
  this.params = params || {};
  this.inject = function(targetId) {
    var root = document.getElementById(targetId);
    if (root) {
      root.innerHTML = '<div data-mock-ggb style="width:100%;height:' + (this.params.height || 440) + 'px;display:flex;align-items:center;justify-content:center;font:13px monospace;background:#f8fafc;color:#0f172a">GeoGebra Stub Ready</div>';
    }
    var vars = {};
    var listeners = {};
    var notifyVar = function(name) {
      if (listeners[name]) { try { listeners[name](name); } catch {} }
    };
    var api = {
      evalCommand: function(cmd) {
        var s = String(cmd || '').trim();
        var assign = s.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\\s*=/);
        if (assign) {
          var lhs = assign[1];
          if (lhs === 'x' || lhs === 'y' || lhs === 'z') return true;
          vars[lhs] = 1;
          return true;
        }
        var sv = s.match(/^SetValue\\(\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*,\\s*([-0-9.]+)\\s*\\)/);
        if (sv) {
          vars[sv[1]] = Number(sv[2]);
          notifyVar(sv[1]);
          return false;
        }
        if (/^(?:Set[A-Z]|Show[A-Z]|ZoomIn)/.test(s)) return false;
        return true;
      },
      setValue: function(k, v) { vars[k] = Number(v); notifyVar(k); },
      getValue: function(k) { return k in vars ? vars[k] : 1; },
      exists: function(k) { return k in vars; },
      reset: function() { vars.mode = 1; vars.eps = 0.4; vars.y0 = 1.0; vars.n = 2; },
      setCoordSystem: function() {},
      setPerspective: function() {},
      setErrorDialogsActive: function() {},
      setSize: function() {},
      getPNGBase64: function() { return 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2S0AAAAASUVORK5CYII='; },
      exportSVG: function(cb) { if (typeof cb === 'function') cb('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'); },
      getXML: function() { return '<geogebra/>'; },
      setXML: function() {},
      registerObjectUpdateListener: function(name, cb) { listeners[name] = cb; }
    };
    if (typeof this.params.appletOnLoad === 'function') {
      var self = this;
      setTimeout(function() { self.params.appletOnLoad(api); }, 10);
    }
  };
};
`;

baseTest.describe('GeoGebra Interactive Labs — 28-feature Upgrade E2E', () => {
  baseTest('Hybrid Control Deck, KaTeX Readouts, :param RPC, POE, Missions, Snapshot, EN/FA, Mobile & /labs work', async ({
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

    await page.route('**/deployggb.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: MOCK_DEPLOY_GGB,
      });
    });

    // 1. Open Supremum & nth-Root Visual Lab (FA)
    const res = await page.goto('/notes/supremum-and-nth-root-visual-lab');
    expect(res?.status()).toBe(200);

    const figure = page.locator('[data-geogebra-id="supremum-nth-root-lab"]');
    await expect(figure).toBeVisible();
    await expect(figure.locator('.geogebra-toolbar')).toBeVisible();

    // Verify POE Soft-Lock Gate renders and can be answered
    const poe = figure.locator('[data-geogebra-poe="supremum-nth-root-lab"]');
    await expect(poe).toBeVisible();
    await poe.locator('.geogebra-poe-input').fill('7');
    await poe.locator('.geogebra-poe-submit').click();
    await expect(poe).toHaveClass(/is-unlocked/);
    await expect(poe.locator('.geogebra-poe-feedback')).toHaveClass(/is-correct/);

    // Verify iframe boots via RPC & stubbed deployggb.js with zero false-positive command warnings
    await expect(figure).toHaveAttribute('data-geogebra-loaded', 'ready', { timeout: 15_000 });
    await expect(figure.locator('.geogebra-cmd-warn')).toBeHidden();

    // Hybrid Control Deck, Metric Tiles, Live KaTeX Readouts & KaTeX inside :param
    const deck = figure.locator('.geogebra-deck');
    await expect(deck).toBeVisible();
    await expect(deck.locator('.geogebra-readouts .katex').first()).toBeVisible();
    await expect(deck.locator('.geogebra-presets-bar')).toHaveClass(/is-compact-split/);

    // Verify Tabbed Footer (Key Notes | Missions | Source Code) & State-Aware Legend
    const notesTab = figure.locator('[data-footer-tab="notes"]');
    const missionsTab = figure.locator('[data-footer-tab="missions"]');
    const sourceTab = figure.locator('[data-footer-tab="source"]');
    await expect(notesTab).toBeVisible();
    await expect(missionsTab).toBeVisible();
    await expect(sourceTab).toBeVisible();

    await notesTab.click();
    const explainList = figure.locator('.geogebra-explain-list');
    await expect(explainList).toBeVisible();
    await expect(explainList.locator('.geogebra-explain-item.is-active')).toHaveCount(1);
    await expect(explainList.locator('.geogebra-swatch').first()).toBeVisible();

    await sourceTab.click();
    await expect(figure.locator('[data-geogebra-copy-source]')).toBeVisible();
    await missionsTab.click();

    // Clicking :param button triggers bidirectional RPC & syncs Readout + Control Deck + KaTeX chip
    const paramBtn = page.locator('.umko-param-btn[data-lab="supremum-nth-root-lab"]').filter({
      hasText: '0.15',
    }).first();
    await expect(paramBtn.locator('.katex').first()).toBeVisible();
    await paramBtn.click();
    await expect(paramBtn).toHaveClass(/is-active/);
    await expect(deck.locator('[data-control-name="eps"] .geogebra-control-value')).toContainText('0.15');

    // Completing Missions via :param and UI state evaluation (using renamed `y0`)
    const paramBtnMode2 = page.locator('.umko-param-btn[data-lab="supremum-nth-root-lab"]').filter({
      hasText: '1.35',
    }).first();
    await paramBtnMode2.click();
    const missions = figure.locator('[data-geogebra-missions="supremum-nth-root-lab"]');
    await expect(missions.locator('.geogebra-mission-card[data-mission-id="binomial-tight"]')).toHaveClass(
      /is-completed/,
    );

    // Check zero raw `$` or backticks in rendered UI labels on FA supremum
    for (const sel of ['.geogebra-caption-label', '.geogebra-readout-label', '.geogebra-control-label']) {
      for (const txt of await figure.locator(sel).allTextContents()) {
        expect(txt, `Raw $ in ${sel}`).not.toContain('$');
      }
    }

    // Snapshot Ghost Compare
    await figure.locator('[data-geogebra-snapshot]').click();
    await expect(figure.locator('.geogebra-snapshot-layer')).toBeVisible();

    // Instant Reset keeps iframe alive while resetting state
    await figure.locator('[data-geogebra-reset]').click();
    await expect(figure).toHaveAttribute('data-geogebra-loaded', 'ready');

    // Copy Share Link & Reload with #ggb: hash restores mode/state automatically
    await figure.locator('.geogebra-export-menu > summary').click();
    await expect(figure.locator('[data-geogebra-share]')).toBeVisible();
    await expect(figure.locator('[data-geogebra-copy-param]')).toBeVisible();

    // Mobile 390px Touch Guard & overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page);

    // 2. Bilingual EN Localization Check + KaTeX caption check + no warning banner
    await page.setViewportSize({ width: 1280, height: 860 });
    const enRes = await page.goto('/notes/supremum-and-nth-root-visual-lab--en');
    expect(enRes?.status()).toBe(200);
    const enFig = page.locator('[data-geogebra-id="supremum-nth-root-lab"]');
    await expect(enFig.locator('[data-geogebra-reset]')).toHaveText('Reset');
    await expect(enFig.locator('[data-geogebra-fullscreen]')).toHaveText('Fullscreen');
    await expect(enFig).toHaveAttribute('data-geogebra-loaded', 'ready', { timeout: 15_000 });
    await expect(enFig.locator('.geogebra-cmd-warn')).toBeHidden();

    // 2b. Cantor Set Lab: Metric Tiles (no English `segments`), Ticks 0..4, Play button, Legend Swatches
    const cantorRes = await page.goto('/notes/cantor-set-ternary-visual-lab');
    expect(cantorRes?.status()).toBe(200);
    const cantorFig = page.locator('[data-geogebra-id="cantor-lab"]');
    await cantorFig.scrollIntoViewIfNeeded();
    await expect(cantorFig).toHaveAttribute('data-geogebra-loaded', 'ready', { timeout: 15_000 });
    await expect(cantorFig.locator('.geogebra-cmd-warn')).toBeHidden();
    await expect(cantorFig.locator('.geogebra-readout-tile')).toHaveCount(3);
    expect(await cantorFig.locator('.geogebra-readouts').textContent()).not.toContain('segments');
    await expect(cantorFig.locator('.geogebra-tick-btn')).toHaveCount(5);
    await expect(cantorFig.locator('.geogebra-play-btn')).toBeVisible();
    await expect(cantorFig.locator('.geogebra-explain-item')).toHaveCount(3);
    for (const sel of ['.geogebra-caption-label', '.geogebra-readout-label', '.geogebra-control-label', '.geogebra-explain-text']) {
      for (const txt of await cantorFig.locator(sel).allTextContents()) {
        expect(txt, `Raw $ or backtick in ${sel}`).not.toMatch(/[$`]/);
      }
    }

    // 3. /labs Catalog & /api/labs.json
    const apiRes = await page.request.get('/api/labs.json?lang=fa');
    expect(apiRes.status()).toBe(200);
    const apiData = (await apiRes.json()) as { total: number; labs: Array<{ slug: string }> };
    expect(apiData.total).toBeGreaterThanOrEqual(9);

    const labsRes = await page.goto('/labs');
    expect(labsRes?.status()).toBe(200);
    const catalog = page.locator('[data-labs-catalog]');
    await expect(catalog).toBeVisible();
    await expect(catalog.locator('[data-lab-card="supremum-and-nth-root-visual-lab"]')).toContainText(
      /(?:1 از 2|۱ از ۲) مأموریت/,
    );
    await assertNoHorizontalOverflow(page);

    // 4. Write Mode live GGB-005 linter diagnostic
    const origin = new URL(page.url()).origin;
    const authHeaders = { Origin: origin, 'X-Requested-With': 'MathGarden' };
    let authRes = await page.request.post('/api/auth/login', {
      headers: authHeaders,
      data: { email: 'ux-audit@audit-local.org', password: 'AuditPass123!' },
    });
    if (!authRes.ok()) {
      authRes = await page.request.post('/api/auth/register', {
        headers: authHeaders,
        data: {
          email: 'ux-audit@audit-local.org',
          password: 'AuditPass123!',
          full_name: 'UX Auditor',
        },
      });
    }
    expect(authRes.ok()).toBe(true);
    await page.goto('/notes/ordered-field-and-order-props');
    await page.locator('[data-edit]').click();
    const cmContent = page.locator('[data-editor] .cm-content');
    await expect(cmContent).toBeVisible({ timeout: 15_000 });
    await cmContent.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n:param[Test Missing]{lab="nonexistent-lab" set="x=1"}');
    await expect(
      page.locator('[data-editor-lint-bar] [data-lint-code="GGB-005"]').first(),
    ).toBeVisible({ timeout: 5000 });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

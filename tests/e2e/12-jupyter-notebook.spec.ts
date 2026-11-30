import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertNoHorizontalOverflow, expect, test } from './fixtures.ts';

async function renderViaMarkdownModule(raw: string): Promise<string> {
  const url = pathToFileURL(path.resolve('frontend/src/lib/markdown.mjs')).href;
  const mod = await new Function('u', 'return import(u)')(url);
  return mod.renderMarkdown(raw);
}

const SAMPLE_IPYNB_OBJ = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
    language_info: { name: 'python', version: '3.12.0' },
  },
  cells: [
    {
      cell_type: 'markdown',
      metadata: {},
      source: [
        '## آشنایی با حلقه‌ها در پایتون\n',
        '\n',
        'برای محاسبهٔ مجموع $\\sum_{i=1}^{n} i$ می‌توانیم از حلقهٔ `for` استفاده کنیم:\n',
      ],
    },
    {
      cell_type: 'code',
      execution_count: 1,
      metadata: {},
      source: [
        '# محاسبهٔ مجموع اعداد\n',
        'total = sum(range(1, 11))\n',
        'print("Sum =", total)\n',
      ],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['Sum = 55\n'] },
        {
          output_type: 'display_data',
          metadata: {},
          data: {
            'image/png':
              'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQIW2Nk+M/wn4GBgYGBkQEAQZgDA+2g5/oAAAAASUVORK5CYII=',
          },
        },
        {
          output_type: 'execute_result',
          execution_count: 1,
          metadata: {},
          data: {
            'text/html':
              '<table border="1" class="dataframe"><thead><tr><th>n</th><th>sum</th></tr></thead><tbody><tr><td>10</td><td>55</td></tr></tbody></table>',
          },
        },
      ],
    },
  ],
};

const SAMPLE_IPYNB = JSON.stringify(SAMPLE_IPYNB_OBJ);

test.describe('Jupyter Notebook (.ipynb) Support', () => {
  test('renders notebook cells in RTL/LTR with KaTeX, syntax tokens, copy, download, and zero overflow', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const renderedNotebookHtml = await renderViaMarkdownModule(SAMPLE_IPYNB);

    await page.route('**/api/notes/bp-ipynb-demo', (route) =>
      route.fulfill({
        json: {
          slug: 'bp-ipynb-demo',
          title: 'lesson-01-loops',
          current_content: SAMPLE_IPYNB,
          current_hash: 'e2e-nb-hash',
        },
      }),
    );

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto('/sample', { waitUntil: 'networkidle' });

    await page.evaluate((nbHtml) => {
      const article = document.querySelector('article.note');
      if (article) article.innerHTML = nbHtml;
      window.history.replaceState({}, '', '/notes/bp-ipynb-demo');
    }, renderedNotebookHtml);

    await expect(page.locator('.nb-notebook')).toBeVisible();
    await expect(page.locator('.nb-kernel-badge')).toHaveText('Python 3');
    await expect(page.locator('.nb-cell-md .katex').first()).toBeVisible();

    const codeDirection = await page.locator('.nb-cell-code').evaluate((el) => ({
      dir: getComputedStyle(el).direction,
      align: getComputedStyle(el).textAlign,
    }));
    expect(codeDirection.dir).toBe('ltr');
    expect(codeDirection.align).toBe('left');

    await expect(page.locator('.nb-code-pre .tok-cmt').first()).toBeVisible();
    await expect(page.locator('.nb-code-pre .tok-fn').first()).toBeVisible();
    await expect(page.locator('.nb-output-stream')).toContainText('Sum = 55');
    await expect(page.locator('.nb-output-image')).toBeVisible();
    await expect(page.locator('.nb-output-html table.dataframe')).toBeVisible();

    await page.locator('[data-copy-code]').click();
    await expect(page.locator('.nb-copy-btn')).toHaveClass(/is-copied/);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-ipynb-download]').click(),
    ]);
    expect(download.suggestedFilename()).toBe('lesson-01-loops.ipynb');

    await assertNoHorizontalOverflow(page);

    await page.locator('[data-theme-toggle]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await assertNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page);
  });

  test('/library import dialog explicitly advertises .ipynb notebook support', async ({ page }) => {
    await page.route('**/api/auth/session', (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          account: {
            id: '00000000-0000-4000-8000-000000000011',
            email: 'bp@example.org',
            full_name: 'دانشجو',
            role: 'student',
            avatar_url: null,
            preferences: {
              theme: 'light',
              size: 19,
              leading: 2,
              width: 760,
              focus: false,
              default_mode: 'read',
              fixed_toolbar: true,
            },
          },
        },
      }),
    );
    await page.route('**/api/library/**', (route) => route.fulfill({ json: [] }));

    await page.goto('/library', { waitUntil: 'networkidle' });
    await page.locator('[data-import-docs]').click();
    const dialog = page.locator('dialog[data-import-dialog]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('.ipynb');
  });
});

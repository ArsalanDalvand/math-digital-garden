import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractNotebookPlainText,
  highlightCodeTokens,
  isJupyterNotebook,
  parseJupyterNotebook,
  stripAnsiCodes,
} from '../../frontend/src/lib/jupyter.mjs';
import { buildKnowledgeIndex, renderMarkdown, renderSingleNote } from '../../frontend/src/lib/markdown.mjs';

const SAMPLE_IPYNB = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    kernelspec: { display_name: 'Python 3 (ipykernel)', language: 'python', name: 'python3' },
    language_info: { name: 'python', version: '3.12.0' },
  },
  cells: [
    {
      cell_type: 'markdown',
      metadata: {},
      source: [
        '# حلقهٔ `for` در پایتون\n',
        '\n',
        'برای جمع اعداد $1$ تا $n$ داریم:\n',
        '$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$\n',
        'همچنین ببینید: [[تابع بازگشتی]].\n',
      ],
    },
    {
      cell_type: 'code',
      execution_count: 1,
      metadata: {},
      source: [
        '# محاسبه مجموع\n',
        'def total(n: int) -> int:\n',
        '    return n * (n + 1) // 2\n',
        '\n',
        'print("Result:", total(10))\n',
      ],
      outputs: [
        {
          output_type: 'stream',
          name: 'stdout',
          text: ['Result: 55\n'],
        },
        {
          output_type: 'display_data',
          metadata: {},
          data: {
            'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          },
        },
        {
          output_type: 'display_data',
          metadata: {},
          data: {
            'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle r="5"/></svg>',
          },
        },
        {
          output_type: 'execute_result',
          execution_count: 1,
          metadata: {},
          data: {
            'text/html':
              '<table border="1" class="dataframe"><thead><tr><th>x</th></tr></thead><tbody><tr><td>55<script>evil()</script><img src=x onerror=alert(1)></td></tr></tbody></table>',
            'text/plain': ['   x\n0  55'],
          },
        },
      ],
    },
    {
      cell_type: 'code',
      execution_count: 2,
      metadata: {},
      source: '1 / 0',
      outputs: [
        {
          output_type: 'error',
          ename: 'ZeroDivisionError',
          evalue: 'division by zero',
          traceback: ['\u001b[0;31mZeroDivisionError\u001b[0m: division by zero'],
        },
      ],
    },
  ],
});

test('isJupyterNotebook accurately distinguishes .ipynb from Canvas, Excalidraw, and Markdown', () => {
  assert.equal(isJupyterNotebook(SAMPLE_IPYNB), true);
  assert.equal(isJupyterNotebook(JSON.stringify({ nodes: [], edges: [] })), false);
  assert.equal(isJupyterNotebook(JSON.stringify({ type: 'excalidraw', elements: [] })), false);
  assert.equal(isJupyterNotebook('# عنوان فارسی\nمتن عادی'), false);
  assert.equal(isJupyterNotebook('{bad json'), false);
});

test('parseJupyterNotebook normalizes cell sources, kernel info, and ANSI stripping', () => {
  const nb = parseJupyterNotebook(SAMPLE_IPYNB);
  assert.ok(nb);
  assert.equal(nb.language, 'python');
  assert.equal(nb.kernelName, 'Python 3 (ipykernel)');
  assert.equal(nb.cells.length, 3);
  assert.equal(nb.cells[0].cell_type, 'markdown');
  assert.match(nb.cells[0].source, /حلقهٔ/);
  assert.equal(stripAnsiCodes('\u001b[0;31mError\u001b[0m'), 'Error');
});

test('highlightCodeTokens safely escapes HTML and marks Python keywords/strings/comments', () => {
  const html = highlightCodeTokens('def f(x): # <script>\n    return "ok" if x > 0 else 42', 'python');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /class="tok-kw"/);
  assert.match(html, /class="tok-str"/);
  assert.match(html, /class="tok-cmt"/);
  assert.match(html, /class="tok-num"/);
});

test('renderMarkdown renders Jupyter cells with KaTeX, LTR code, sanitized outputs, and SVG-in-img safety', async () => {
  const html = await renderMarkdown(SAMPLE_IPYNB);
  assert.match(html, /class="nb-notebook"/);
  assert.match(html, /data-ipynb-download/);
  assert.match(html, /class="katex"/);
  assert.match(html, /In \[1\]:/);
  assert.match(html, /data-copy-code/);
  assert.match(html, /Result: 55/);
  assert.match(html, /data:image\/png;base64,iVBORw0KGgo/);
  // SVG output must be rendered safely via base64 <img>, never inline executable SVG script
  assert.match(html, /data:image\/svg\+xml;base64,/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /onerror=/i);
  assert.match(html, /class="dataframe"/);
  assert.match(html, /ZeroDivisionError: division by zero/);
  assert.doesNotMatch(html, /\u001b\[/);
});

test('renderSingleNote extracts TOC headings and outgoing wikilinks from .ipynb markdown cells', async () => {
  const targetNote = {
    slug: 'bp-recursion',
    title: 'تابع بازگشتی',
    current_content: '# تابع بازگشتی\nتوضیح',
    current_hash: 'h1',
  };
  const nbNote = {
    slug: 'bp-loops',
    title: 'حلقه for در پایتون',
    relative_path: 'python-basics/01-loops/loop.ipynb',
    current_content: SAMPLE_IPYNB,
    current_hash: 'h2',
  };
  const index = await buildKnowledgeIndex([targetNote, nbNote]);
  const rendered = await renderSingleNote(index.bySlug.get('bp-loops'), index);
  assert.ok(rendered.headings.some((h) => h.text.includes('حلقهٔ') && h.depth === 1));
  assert.ok(rendered.outgoing.includes('bp-recursion'));
  assert.match(rendered.html, /href="\/notes\/bp-recursion"/);
});

test('extractNotebookPlainText returns readable text without base64 payloads', () => {
  const plain = extractNotebookPlainText(SAMPLE_IPYNB);
  assert.match(plain, /حلقهٔ `for` در پایتون/);
  assert.match(plain, /def total/);
  assert.match(plain, /Result: 55/);
  assert.doesNotMatch(plain, /iVBORw0KGgo/);
});

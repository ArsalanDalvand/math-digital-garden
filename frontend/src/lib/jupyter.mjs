import { parseFrontmatter } from '@astrojs/markdown-remark';
import { escapeHtml } from './canvas-sanitize.mjs';
import { sanitizeRawHtml } from './html-sanitize.mjs';

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI terminal escape sequences from notebook outputs
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const MAX_OUTPUT_TEXT_CHARS = 40_000;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'match',
  'case',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);

const PYTHON_BUILTINS = new Set([
  'abs',
  'all',
  'any',
  'bool',
  'dict',
  'enumerate',
  'filter',
  'float',
  'input',
  'int',
  'isinstance',
  'len',
  'list',
  'map',
  'max',
  'min',
  'open',
  'print',
  'range',
  'reversed',
  'round',
  'set',
  'sorted',
  'str',
  'sum',
  'tuple',
  'type',
  'zip',
]);

const DOWNLOAD_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>';
const COPY_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const RUN_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>';

/** @param {unknown} source */
function normalizeSource(source) {
  if (typeof source === 'string') return source;
  if (Array.isArray(source)) {
    return source.filter((part) => typeof part === 'string').join('');
  }
  return '';
}

/** @param {string} text */
export function stripAnsiCodes(text) {
  if (typeof text !== 'string') return '';
  return text.replace(ANSI_ESCAPE_RE, '');
}

/**
 * @param {string} raw
 * @returns {{
 *   nbformat: number;
 *   language: string;
 *   kernelName: string;
 *   tags: string[];
 *   cells: Array<{
 *     cell_type: 'markdown' | 'code' | 'raw';
 *     source: string;
 *     execution_count: number | null;
 *     outputs: any[];
 *     metadata: Record<string, any>;
 *   }>;
 * } | null}
 */
export function parseJupyterNotebook(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw.trimStart().startsWith('{')) return null;
  /** @type {any} */
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.cells)) return null;
  const hasNbformat = typeof data.nbformat === 'number';
  const validCells = data.cells.every(
    (/** @type {any} */ cell) => cell && typeof cell === 'object' && typeof cell.cell_type === 'string',
  );
  if (!hasNbformat && !(data.cells.length > 0 && validCells)) return null;

  const meta = data.metadata && typeof data.metadata === 'object' ? data.metadata : {};
  const lang =
    String(meta.language_info?.name || meta.kernelspec?.language || 'python').trim() || 'python';
  const kernelName = String(meta.kernelspec?.display_name || lang).trim() || lang;
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map((/** @type {unknown} */ t) => String(t).trim()).filter(Boolean)
    : [];

  const cells = data.cells
    .filter((/** @type {any} */ cell) => cell && typeof cell === 'object')
    .map((/** @type {any} */ cell) => ({
      cell_type:
        cell.cell_type === 'markdown' || cell.cell_type === 'code' ? cell.cell_type : 'raw',
      source: normalizeSource(cell.source),
      execution_count:
        typeof cell.execution_count === 'number' && Number.isFinite(cell.execution_count)
          ? cell.execution_count
          : null,
      outputs: Array.isArray(cell.outputs) ? cell.outputs : [],
      metadata: cell.metadata && typeof cell.metadata === 'object' ? cell.metadata : {},
    }));

  return {
    nbformat: typeof data.nbformat === 'number' ? data.nbformat : 4,
    language: lang,
    kernelName,
    tags,
    cells,
  };
}

/** @param {string} raw */
export function isJupyterNotebook(raw) {
  return parseJupyterNotebook(raw) !== null;
}

/**
 * Lightweight, XSS-safe tokenizer for Python and C-family code cells.
 * Every raw substring is escaped via escapeHtml().
 * @param {string} code
 * @param {string} [language]
 */
export function highlightCodeTokens(code, language = 'python') {
  if (typeof code !== 'string' || !code) return '';
  const lang = String(language || 'python').toLowerCase();
  const isPython = lang.includes('py') || lang === 'sage';

  const tokenRegex = isPython
    ? /(#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let out = '';
  let lastIndex = 0;
  /** @type {RegExpExecArray | null} */
  let match;
  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(code.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('#') || token.startsWith('//') || token.startsWith('/*')) {
      out += `<span class="tok-cmt">${escapeHtml(token)}</span>`;
    } else if (token.startsWith('"') || token.startsWith("'")) {
      out += `<span class="tok-str">${escapeHtml(token)}</span>`;
    } else if (/^\d/.test(token)) {
      out += `<span class="tok-num">${escapeHtml(token)}</span>`;
    } else if (isPython && PYTHON_KEYWORDS.has(token)) {
      out += `<span class="tok-kw">${escapeHtml(token)}</span>`;
    } else if (isPython && PYTHON_BUILTINS.has(token)) {
      out += `<span class="tok-fn">${escapeHtml(token)}</span>`;
    } else {
      out += escapeHtml(token);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < code.length) {
    out += escapeHtml(code.slice(lastIndex));
  }
  return out;
}

/** @param {string} text */
function toBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** @param {string} rawText */
function boundedOutputText(rawText) {
  const clean = stripAnsiCodes(rawText);
  if (clean.length <= MAX_OUTPUT_TEXT_CHARS) return clean;
  return `${clean.slice(0, MAX_OUTPUT_TEXT_CHARS)}\n… (خروجی طولانی کوتاه شد)`;
}

/** @param {any} output */
function renderOutput(output) {
  if (!output || typeof output !== 'object') return '';
  const type = output.output_type;

  if (type === 'stream') {
    const streamName = output.name === 'stderr' ? 'stderr' : 'stdout';
    const text = boundedOutputText(normalizeSource(output.text));
    if (!text) return '';
    return `<pre class="nb-output-stream" data-stream="${streamName}" dir="ltr">${escapeHtml(text)}</pre>`;
  }

  if (type === 'error') {
    const trace = Array.isArray(output.traceback)
      ? output.traceback.map((/** @type {unknown} */ line) => String(line ?? '')).join('\n')
      : '';
    const fallback = `${output.ename || 'Error'}: ${output.evalue || ''}`.trim();
    const text = boundedOutputText(trace || fallback);
    return `<pre class="nb-output-error" dir="ltr">${escapeHtml(text)}</pre>`;
  }

  if (type === 'execute_result' || type === 'display_data') {
    const data = output.data && typeof output.data === 'object' ? output.data : null;
    if (!data) return '';

    for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      if (typeof data[mime] === 'string' || Array.isArray(data[mime])) {
        const cleaned = normalizeSource(data[mime]).replace(/\s+/g, '');
        if (cleaned && cleaned.length <= 8_000_000 && BASE64_RE.test(cleaned)) {
          return `<div class="nb-output-media"><img class="nb-output-image" loading="lazy" src="data:${mime};base64,${cleaned}" alt="خروجی تصویری سلول نوت‌بوک" /></div>`;
        }
      }
    }

    if (typeof data['image/svg+xml'] === 'string' || Array.isArray(data['image/svg+xml'])) {
      const svgRaw = normalizeSource(data['image/svg+xml']).trim();
      if (svgRaw && svgRaw.length <= 2_000_000) {
        // Render SVG strictly inside <img> data URI so embedded <script> or handlers can never execute
        const safeSvg = svgRaw.replace(/<script[\s\S]*?<\/script>/gi, '');
        const b64 = toBase64Utf8(safeSvg);
        return `<div class="nb-output-media"><img class="nb-output-image nb-output-svg" loading="lazy" src="data:image/svg+xml;base64,${b64}" alt="نمودار SVG سلول نوت‌بوک" /></div>`;
      }
    }

    if (typeof data['text/html'] === 'string' || Array.isArray(data['text/html'])) {
      const rawHtml = normalizeSource(data['text/html']);
      const sanitized = sanitizeRawHtml(rawHtml);
      if (sanitized) {
        return `<div class="nb-output-html" dir="ltr"><div class="table-scroll">${sanitized}</div></div>`;
      }
    }

    if (typeof data['text/plain'] === 'string' || Array.isArray(data['text/plain'])) {
      const plain = boundedOutputText(normalizeSource(data['text/plain']));
      if (plain) {
        return `<pre class="nb-output-text" dir="ltr">${escapeHtml(plain)}</pre>`;
      }
    }
  }

  return '';
}

/** @param {string} raw */
export function extractNotebookMeta(raw) {
  const nb = parseJupyterNotebook(raw);
  if (!nb) return { frontmatter: {}, tags: /** @type {string[]} */ ([]), language: '' };

  /** @type {Record<string, any>} */
  const frontmatter = {};
  const firstMd = nb.cells.find((c) => c.cell_type === 'markdown' && c.source.trim());
  if (firstMd) {
    const parsed = parseFrontmatter(firstMd.source);
    if (parsed.frontmatter && typeof parsed.frontmatter === 'object') {
      Object.assign(frontmatter, parsed.frontmatter);
    }
  }
  const fmTags = Array.isArray(frontmatter.tags)
    ? frontmatter.tags.map((/** @type {unknown} */ t) => String(t).trim()).filter(Boolean)
    : [];
  const mergedTags = [...new Set([...fmTags, ...nb.tags])];
  return {
    frontmatter,
    tags: mergedTags,
    language: nb.language,
  };
}

/** @param {string} raw */
export function extractNotebookPlainText(raw) {
  const nb = parseJupyterNotebook(raw);
  if (!nb) return '';
  /** @type {string[]} */
  const parts = [];
  for (const cell of nb.cells) {
    const src = cell.source.trim();
    if (src) {
      const body = cell.cell_type === 'markdown' ? parseFrontmatter(src).content.trim() : src;
      if (body) parts.push(body);
    }
    if (cell.cell_type === 'code') {
      for (const out of cell.outputs) {
        if (!out || typeof out !== 'object') continue;
        if (out.output_type === 'stream') {
          const txt = stripAnsiCodes(normalizeSource(out.text)).trim();
          if (txt) parts.push(txt.slice(0, 500));
        } else if (out.output_type === 'error') {
          const err = stripAnsiCodes(`${out.ename || ''}: ${out.evalue || ''}`).trim();
          if (err) parts.push(err.slice(0, 500));
        } else if (out.data && typeof out.data === 'object' && out.data['text/plain']) {
          const txt = stripAnsiCodes(normalizeSource(out.data['text/plain'])).trim();
          if (txt) parts.push(txt.slice(0, 500));
        }
      }
    }
  }
  return parts.join('\n');
}

/**
 * Render a full Jupyter Notebook JSON document into safe HTML + TOC headings + outgoing links.
 * @param {string} raw
 * @param {(md: string) => Promise<{ html: string; previewHtml: string; headings: import('astro').MarkdownHeading[]; outgoing: string[] }>} renderCellMarkdown
 */
export async function renderJupyterNotebook(raw, renderCellMarkdown) {
  const nb = parseJupyterNotebook(raw);
  if (!nb) return null;

  /** @type {string[]} */
  const parts = [];
  /** @type {string[]} */
  const previewParts = [];
  /** @type {import('astro').MarkdownHeading[]} */
  const headings = [];
  /** @type {Set<string>} */
  const outgoing = new Set();

  const langLabel = escapeHtml(nb.kernelName || nb.language || 'Python');
  const cellCountLabel = `${nb.cells.length.toLocaleString('fa-IR')} سلول`;

  parts.push(
    `<div class="nb-notebook" data-nb-language="${escapeHtml(nb.language)}">` +
      `<div class="nb-header">` +
      `<div class="nb-header-meta">` +
      `<span class="nb-kernel-badge" dir="ltr">${langLabel}</span>` +
      `<span class="nb-cell-count">${cellCountLabel}</span>` +
      `</div>` +
      (/py|sage/i.test(nb.language)
        ? `<button type="button" class="nb-run-btn nb-run-all-btn" data-nb-run-all>${RUN_ICON_SVG}<span>اجرای همه</span></button>`
        : '') +
      `<button type="button" class="nb-download-btn" data-ipynb-download>${DOWNLOAD_ICON_SVG}<span>دانلود فایل <bdi dir="ltr">.ipynb</bdi></span></button>` +
      `</div>`,
  );

  for (const cell of nb.cells) {
    if (cell.cell_type === 'markdown') {
      if (!cell.source.trim()) continue;
      const rendered = await renderCellMarkdown(cell.source);
      if (rendered.html) {
        parts.push(`<section class="nb-cell nb-cell-md">${rendered.html}</section>`);
        if (previewParts.length < 3 && rendered.previewHtml) {
          previewParts.push(rendered.previewHtml);
        }
      }
      for (const h of rendered.headings) headings.push(h);
      for (const slug of rendered.outgoing) outgoing.add(slug);
      continue;
    }

    if (cell.cell_type === 'code') {
      const execLabel = cell.execution_count === null ? ' ' : String(cell.execution_count);
      const highlighted = highlightCodeTokens(cell.source, nb.language);
      const outputsHtml = cell.outputs.map(renderOutput).filter(Boolean).join('');
      const hasOutputs = Boolean(outputsHtml);
      const safeCodeAttr = escapeHtml(cell.source);
      const safeLang = escapeHtml(nb.language);
      const isPython = nb.language.toLowerCase().includes('py') || nb.language.toLowerCase() === 'sage';

      parts.push(
        `<section class="nb-cell nb-cell-code" dir="ltr">` +
          `<div class="nb-code-header">` +
          `<span class="nb-exec-count" data-nb-exec-count>In [${execLabel}]:</span>` +
          `<span class="nb-code-lang">${safeLang}</span>` +
          (isPython
            ? `<button type="button" class="nb-run-btn" data-nb-run aria-label="اجرای کد سلول">${RUN_ICON_SVG}<span>اجرا</span></button>` +
              `<button type="button" class="nb-run-btn" data-nb-run-above aria-label="اجرای همهٔ سلول‌ها تا این سلول" title="اجرای سلول‌های بالا و این سلول">⤒<span>تا اینجا</span></button>`
            : '') +
          `<button type="button" class="nb-copy-btn" data-copy-code="${safeCodeAttr}" aria-label="کپی کد سلول">${COPY_ICON_SVG}<span>کپی کد</span></button>` +
          `</div>` +
          `<pre class="nb-code-pre"><code class="language-${safeLang}">${highlighted}</code></pre>` +
          `<div class="nb-outputs"${hasOutputs ? '' : ' hidden'}>` +
          `<span class="nb-out-label" data-nb-out-label>Out [${execLabel}]:</span>` +
          `<div class="nb-outputs-body">${outputsHtml}</div>` +
          `</div>` +
          `</section>`,
      );
      continue;
    }

    if (cell.source.trim()) {
      parts.push(
        `<section class="nb-cell nb-cell-raw" dir="ltr"><pre class="nb-raw-pre">${escapeHtml(cell.source)}</pre></section>`,
      );
    }
  }

  parts.push('</div>');

  const html = parts.join('');
  const previewHtml =
    previewParts.join('') ||
    `<p>${escapeHtml(extractNotebookPlainText(raw).slice(0, 260))}</p>`;

  return {
    html,
    previewHtml,
    referencePreviews: /** @type {Record<string, string>} */ ({}),
    blocks: /** @type {string[]} */ ([]),
    headings,
    outgoing: [...outgoing],
  };
}

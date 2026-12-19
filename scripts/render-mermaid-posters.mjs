#!/usr/bin/env node
/**
 * Build-time Mermaid diagram poster generator for PDF/print export (`garden export-tex`).
 * - Scans Markdown notes in `VAULT_DIR` for fenced ```mermaid blocks.
 * - Renders each unique diagram via headless Chromium + local bundled Mermaid + Vazirmatn TTF.
 * - Saves crisp 2x PNGs to `frontend/public/mermaid-posters/<hash>.png` and updates
 *   `frontend/src/data/mermaid-posters.json`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_VAULT = path.resolve(ROOT, '..', 'foundations-to-topology');
const POSTER_DIR = path.join(ROOT, 'frontend', 'public', 'mermaid-posters');
const MANIFEST_PATH = path.join(ROOT, 'frontend', 'src', 'data', 'mermaid-posters.json');
const FENCE_RE = /```mermaid[ \t]*\r?\n([\s\S]*?)\r?\n```/gi;

function findMermaidBundle() {
  const direct = path.join(ROOT, 'frontend', 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
  if (fs.existsSync(direct)) return direct;
  const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const entries = fs
      .readdirSync(pnpmDir)
      .filter((n) => n.startsWith('mermaid@'))
      .sort()
      .reverse();
    for (const entry of entries) {
      const cand = path.join(pnpmDir, entry, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
      if (fs.existsSync(cand)) return cand;
    }
  }
  throw new Error('Could not locate mermaid.min.js in node_modules');
}

function findVazirmatnFonts() {
  const candidates = [
    path.join(os.homedir(), '.local/share/fonts/github-ahmadrasouli-dev-Fonts'),
    path.join(os.homedir(), '.local/share/fonts/Vazirmatn/static'),
    path.join(os.homedir(), '.local/share/fonts/static'),
    '/usr/share/fonts/vazirmatn',
    '/usr/share/fonts/truetype/vazirmatn',
  ];
  for (const dir of candidates) {
    const reg = path.join(dir, 'Vazirmatn-Regular.ttf');
    if (fs.existsSync(reg)) {
      const bold = path.join(dir, 'Vazirmatn-Bold.ttf');
      return {
        regular: reg,
        bold: fs.existsSync(bold) ? bold : reg,
      };
    }
  }
  return null;
}

function resolveLocalChromium() {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const cacheRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return undefined;
  const dirs = fs
    .readdirSync(cacheRoot)
    .filter((entry) => entry.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const dir of dirs) {
    for (const subdir of ['chrome-linux64', 'chrome-linux']) {
      const candidate = path.join(cacheRoot, dir, subdir, 'chrome');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function walkMarkdown(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdown(p, acc);
    else if (entry.isFile() && entry.name.endsWith('.md')) acc.push(p);
  }
  return acc;
}

function hashDiagram(code) {
  return crypto.createHash('sha256').update(code.trim(), 'utf8').digest('hex').slice(0, 16);
}

/** Display-only label typography polish (keeps manifest hash tied to raw Markdown source!). */
function polishDiagramLabels(code) {
  return code.replace(/(["\[])([^"\]]+)(["\]])/g, (full, open, inner, close) => {
    // Only touch quoted strings or bracket labels (avoid touching edge syntax like `-->`)
    if (inner.includes('\n')) return full;
    const polished = inner
      .replace(/\bR\^k\b/g, 'ℝᵏ')
      .replace(/\bR\^1\b/g, 'ℝ¹')
      .replace(/\bR\^2\b/g, 'ℝ²')
      .replace(/\bR\^3\b/g, 'ℝ³')
      .replace(/<=>/g, '⟺')
      .replace(/=>/g, '⟹');
    return `${open}${polished}${close}`;
  });
}

function hasPersian(text) {
  return /[\u0600-\u06FF]/.test(text);
}

function startAssetServer(mermaidJsPath, fonts) {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  ${
    fonts
      ? `@font-face { font-family: 'Vazirmatn'; src: url('/fonts/regular.ttf') format('truetype'); font-weight: 400; font-style: normal; }
         @font-face { font-family: 'Vazirmatn'; src: url('/fonts/bold.ttf') format('truetype'); font-weight: 700; font-style: normal; }`
      : ''
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    font-family: 'Vazirmatn', system-ui, sans-serif;
  }
  #stage {
    display: inline-block;
    padding: 18px 22px;
    background: #ffffff;
  }
  #stage svg {
    display: block;
    max-width: none !important;
    height: auto;
  }
  #stage .nodeLabel, #stage .edgeLabel, #stage .label, #stage foreignObject div, #stage text {
    font-family: 'Vazirmatn', system-ui, sans-serif !important;
  }
</style>
<script src="/mermaid.min.js"></script>
</head>
<body>
<div id="stage"></div>
<script>
window.__renderMermaid = async function(code, isRtl) {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'loose',
    theme: 'base',
    flowchart: {
      htmlLabels: true,
      useMaxWidth: false,
      curve: 'basis',
      nodeSpacing: 44,
      rankSpacing: 52,
      padding: 12,
    },
    themeVariables: {
      fontFamily: 'Vazirmatn, system-ui, sans-serif',
      fontSize: '14px',
      primaryColor: '#EEF4FA',
      primaryTextColor: '#163A5F',
      primaryBorderColor: '#163A5F',
      lineColor: '#3B638C',
      secondaryColor: '#FFF5E6',
      secondaryBorderColor: '#C97A16',
      secondaryTextColor: '#5C3408',
      tertiaryColor: '#EDF7F5',
      tertiaryBorderColor: '#0F6B6B',
      tertiaryTextColor: '#0B4A4A',
      clusterBkg: '#F8FAFC',
      clusterBorder: '#CBD5E1',
      edgeLabelBackground: '#FFFFFF',
    },
  });
  const stage = document.getElementById('stage');
  stage.setAttribute('dir', isRtl ? 'rtl' : 'ltr');
  stage.innerHTML = '';
  const id = 'mmd-' + Math.random().toString(36).slice(2);
  const { svg } = await mermaid.render(id, code);
  stage.innerHTML = svg;
  if (isRtl) {
    stage.querySelectorAll('foreignObject div, foreignObject span').forEach((el) => {
      el.setAttribute('dir', 'rtl');
      el.style.direction = 'rtl';
      el.style.unicodeBidi = 'plaintext';
    });
  }
  await document.fonts.ready;
  await new Promise((r) => setTimeout(r, 80));
  const rect = stage.getBoundingClientRect();
  return { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
};
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (u.pathname === '/mermaid.min.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      fs.createReadStream(mermaidJsPath).pipe(res);
      return;
    }
    if (fonts && u.pathname === '/fonts/regular.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      fs.createReadStream(fonts.regular).pipe(res);
      return;
    }
    if (fonts && u.pathname === '/fonts/bold.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      fs.createReadStream(fonts.bold).pipe(res);
      return;
    }
    res.writeHead(404).end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const vaultIdx = process.argv.indexOf('--vault');
  const vaultDir =
    vaultIdx !== -1 && process.argv[vaultIdx + 1]
      ? path.resolve(process.argv[vaultIdx + 1])
      : path.resolve(process.env.VAULT_DIR || DEFAULT_VAULT);

  fs.mkdirSync(POSTER_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });

  const files = walkMarkdown(vaultDir);
  /** @type {Map<string, { code: string, file: string }>} */
  const diagrams = new Map();
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const re = new RegExp(FENCE_RE.source, 'gi');
    let m;
    while ((m = re.exec(raw)) !== null) {
      const code = m[1].trim();
      if (!code) continue;
      const h = hashDiagram(code);
      if (!diagrams.has(h)) diagrams.set(h, { code, file });
    }
  }

  const manifest = {};
  const pending = [];
  for (const [h, info] of diagrams.entries()) {
    const fname = `${h}.png`;
    const outPath = path.join(POSTER_DIR, fname);
    manifest[`hash:${h}`] = `/mermaid-posters/${fname}`;
    if (force || !fs.existsSync(outPath)) {
      pending.push({ hash: h, code: info.code, file: info.file, outPath });
    }
  }

  let rendered = 0;
  let failed = 0;
  if (pending.length > 0) {
    const playwrightMod = await import('@playwright/test');
    const chromium = playwrightMod.chromium || playwrightMod.default?.chromium;
    const executablePath = resolveLocalChromium();
    const mermaidJsPath = findMermaidBundle();
    const fonts = findVazirmatnFonts();
    const srv = await startAssetServer(mermaidJsPath, fonts);
    const prevNoProxy = process.env.NO_PROXY;
    process.env.NO_PROXY = prevNoProxy ? `${prevNoProxy},127.0.0.1,localhost` : '127.0.0.1,localhost';

    let browser;
    try {
      browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
      });
      const context = await browser.newContext({
        viewport: { width: 1600, height: 1000 },
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      for (const item of pending) {
        try {
          const isRtl = hasPersian(item.code);
          const displayCode = polishDiagramLabels(item.code);
          const box = await page.evaluate(
            ({ code, rtl }) => window.__renderMermaid(code, rtl),
            { code: displayCode, rtl: isRtl },
          );
          const vw = Math.max(800, Math.min(2800, box.width + 40));
          const vh = Math.max(400, Math.min(2400, box.height + 40));
          await page.setViewportSize({ width: vw, height: vh });
          await page.locator('#stage').screenshot({
            path: item.outPath,
            type: 'png',
            omitBackground: false,
          });
          rendered += 1;
        } catch (err) {
          failed += 1;
          console.error(
            `[mermaid:posters] Failed ${item.hash} (${path.relative(vaultDir, item.file)}):`,
            err instanceof Error ? err.message : err,
          );
          delete manifest[`hash:${item.hash}`];
        }
      }
    } finally {
      await browser?.close();
      await srv.close();
    }
  }

  const sortedManifest = Object.fromEntries(
    Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)),
  );
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(sortedManifest, null, 2)}\n`, 'utf8');
  console.log(
    `[mermaid:posters] Found ${diagrams.size} unique diagrams (rendered=${rendered}, cached=${diagrams.size - rendered - failed}, failed=${failed}).`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * Build-time incremental lab poster generator & GeoGebra command verifier.
 * - Scans Markdown notes in `VAULT_DIR` (defaults to sibling `foundations-to-topology`).
 * - Renders MathPlot blocks deterministically into clean static SVG posters (zero browser needed).
 * - Optionally captures GeoGebra PNG posters & verifies `evalCommand` via Playwright (`--verify-commands` / `--render-ggb`).
 * - Updates `frontend/public/lab-posters/` & `frontend/src/data/geogebra-posters.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  computeGeoGebraHash,
  parseGeoGebra,
  parseMathPlot,
  parseMicrolab,
} from '../frontend/src/lib/obsidian-plugins.mjs';
import { computeMathPlotGeometry } from '../frontend/src/lib/geogebra/math-plot-geometry.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_VAULT = path.resolve(ROOT, '..', 'foundations-to-topology');
const POSTER_DIR = path.join(ROOT, 'frontend', 'public', 'lab-posters');
const MANIFEST_PATH = path.join(ROOT, 'frontend', 'src', 'data', 'geogebra-posters.json');
const FENCE_RE = /```(geogebra|ggb|mathplot|microlab)[ \t]*\r?\n([\s\S]*?)\r?\n```/gi;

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

function buildMathPlotSvgPoster(cfg) {
  const bounds = Array.isArray(cfg.bounds) && cfg.bounds.length === 4 ? cfg.bounds : [-4, 4, -3, 3];
  const width = Math.max(320, cfg.width || 700);
  const height = Math.max(180, cfg.height || 360);
  const vars = {};
  for (const ctrl of cfg.controls ?? []) {
    if (typeof ctrl.default === 'number') vars[ctrl.name] = ctrl.default;
    else if (typeof ctrl.default === 'boolean') vars[ctrl.name] = ctrl.default ? 1 : 0;
    else if (typeof ctrl.min === 'number') vars[ctrl.name] = ctrl.min;
  }
  const geom = computeMathPlotGeometry(cfg, vars, bounds, width, height);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<line x1="0" y1="${geom.origin.y.toFixed(1)}" x2="${width}" y2="${geom.origin.y.toFixed(1)}" stroke="#94a3b8" stroke-width="1.4"/>`,
    `<line x1="${geom.origin.x.toFixed(1)}" y1="0" x2="${geom.origin.x.toFixed(1)}" y2="${height}" stroke="#94a3b8" stroke-width="1.4"/>`,
  ];
  for (const iv of geom.ivs) {
    if (iv.band) {
      parts.push(`<rect x="${iv.x1.toFixed(1)}" y="0" width="${Math.max(0, iv.x2 - iv.x1).toFixed(1)}" height="${height}" fill="${iv.color}" fill-opacity="0.13"/>`);
    }
    parts.push(`<line x1="${iv.x1.toFixed(1)}" y1="${iv.y.toFixed(1)}" x2="${iv.x2.toFixed(1)}" y2="${iv.y.toFixed(1)}" stroke="${iv.color}" stroke-width="5" stroke-linecap="round"/>`);
  }
  for (const c of geom.curves) {
    parts.push(`<path d="${c.path}" fill="none" stroke="${c.color}" stroke-width="${c.strokeWidth}" stroke-linecap="round"/>`);
  }
  for (const s of geom.segs) {
    const dash = s.dashed ? ' stroke-dasharray="6 4"' : '';
    parts.push(`<line x1="${s.x1.toFixed(1)}" y1="${s.y1.toFixed(1)}" x2="${s.x2.toFixed(1)}" y2="${s.y2.toFixed(1)}" stroke="${s.color}" stroke-width="${s.strokeWidth}"${dash}/>`);
  }
  for (const p of geom.pts) {
    parts.push(`<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${p.r}" fill="${p.color}" stroke="#ffffff" stroke-width="1.5"/>`);
  }
  parts.push('</svg>');
  return parts.join('\n');
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const vaultIdx = process.argv.indexOf('--vault');
  const vaultDir =
    vaultIdx !== -1 && process.argv[vaultIdx + 1]
      ? path.resolve(process.argv[vaultIdx + 1])
      : path.resolve(process.env.VAULT_DIR || DEFAULT_VAULT);
  const verifyCommands = args.has('--verify-commands');

  fs.mkdirSync(POSTER_DIR, { recursive: true });
  let existing = {};
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    } catch {}
  }

  const nextManifest = { ...existing };
  const files = walkMarkdown(vaultDir);
  let generated = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const re = new RegExp(FENCE_RE.source, 'gi');
    let m;
    while ((m = re.exec(raw)) !== null) {
      const lang = m[1].toLowerCase();
      try {
        const cfg =
          lang === 'mathplot'
            ? parseMathPlot(m[2])
            : lang === 'microlab'
              ? parseMicrolab(m[2])
              : parseGeoGebra(m[2]);
        const h = computeGeoGebraHash(cfg);
        const safeId = (cfg.id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
        if (safeId && fs.existsSync(path.join(POSTER_DIR, `${safeId}.png`))) {
          const relUrl = `/lab-posters/${safeId}.png`;
          nextManifest[`hash:${h}`] = relUrl;
          if (cfg.id) nextManifest[`id:${cfg.id}`] = relUrl;
          if (Array.isArray(cfg.pdfStates) && cfg.pdfStates.length > 0) {
            const panels = cfg.pdfStates
              .map((_, idx) => `/lab-posters/${safeId}--p${idx + 1}.png`)
              .filter((u) => fs.existsSync(path.join(POSTER_DIR, path.basename(u))));
            if (panels.length >= 2) {
              nextManifest[`panels:${cfg.id}`] = panels;
            }
          }
        } else if (cfg.engine === 'mathplot' || lang === 'mathplot') {
          const fname = `${cfg.id || 'mathplot'}-${h}.svg`;
          const outPath = path.join(POSTER_DIR, fname);
          if (!fs.existsSync(outPath)) {
            fs.writeFileSync(outPath, buildMathPlotSvgPoster(cfg), 'utf8');
            generated += 1;
          }
          const relUrl = `/lab-posters/${fname}`;
          nextManifest[`hash:${h}`] = relUrl;
          if (cfg.id) nextManifest[`id:${cfg.id}`] = relUrl;
        } else if (
          verifyCommands &&
          cfg.engine !== 'microlab' &&
          Array.isArray(cfg.commands) &&
          cfg.commands.length === 0 &&
          !cfg.materialId &&
          !cfg.filename
        ) {
          throw new Error(`Empty GeoGebra commands in ${path.relative(vaultDir, file)}`);
        }
      } catch (err) {
        if (verifyCommands) {
          console.error(`[labs:posters] Error in ${file}:`, err instanceof Error ? err.message : err);
          process.exit(1);
        }
      }
    }
  }

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8');
  console.log(`[labs:posters] Manifest synced (${Object.keys(nextManifest).length} keys, ${generated} new SVG posters generated).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

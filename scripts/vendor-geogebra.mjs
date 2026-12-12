#!/usr/bin/env node
/**
 * Self-hosted GeoGebra HTML5 bundle mirror (`web3d`, `webSimple`, `deployggb.js`).
 * Supports `--archive /path/to/geogebra-math-apps-bundle.zip` for air-gapped servers,
 * or fetches the official bundle URL (overridable via `--url` or GEOGEBRA_BUNDLE_URL).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'https://download.geogebra.org/package/geogebra-math-apps-bundle';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, 'frontend', 'public', 'vendor', 'geogebra');

function parseArgs(argv) {
  const opts = { archive: '', url: process.env.GEOGEBRA_BUNDLE_URL || DEFAULT_URL, clean: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--archive' && argv[i + 1]) opts.archive = path.resolve(argv[++i]);
    else if (argv[i] === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (argv[i] === '--clean') opts.clean = true;
  }
  return opts;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function findDirRecursive(base, targetName, depth = 0) {
  if (depth > 4) return null;
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const p = path.join(base, entry.name);
    if (entry.name === targetName) return p;
    const nested = findDirRecursive(p, targetName, depth + 1);
    if (nested) return nested;
  }
  return null;
}

async function downloadFile(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggb-vendor-'));
  try {
    let zipPath = opts.archive;
    if (!zipPath) {
      zipPath = path.join(tmpDir, 'geogebra-bundle.zip');
      console.log(`Downloading GeoGebra HTML5 bundle from ${opts.url}...`);
      await downloadFile(opts.url, zipPath);
    } else if (!fs.existsSync(zipPath)) {
      throw new Error(`Archive not found: ${zipPath}`);
    }

    const extractDir = path.join(tmpDir, 'extracted');
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('unzip', ['-q', zipPath, '-d', extractDir], { stdio: 'inherit' });

    const web3dDir = findDirRecursive(extractDir, 'web3d');
    const webSimpleDir = findDirRecursive(extractDir, 'webSimple');
    const cssDir = findDirRecursive(extractDir, 'css');
    if (!web3dDir && !webSimpleDir) {
      throw new Error('Could not find web3d/ or webSimple/ inside GeoGebra bundle');
    }

    if (opts.clean && fs.existsSync(OUT_DIR)) {
      fs.rmSync(OUT_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });

    if (web3dDir) copyTree(web3dDir, path.join(OUT_DIR, 'web3d'));
    if (webSimpleDir) copyTree(webSimpleDir, path.join(OUT_DIR, 'webSimple'));
    if (cssDir) copyTree(cssDir, path.join(OUT_DIR, 'css'));

    // Copy deployggb.js if bundled alongside HTML5 or in bundle root
    const html5Parent = path.dirname(web3dDir || webSimpleDir);
    for (const candidate of [
      path.join(html5Parent, 'deployggb.js'),
      path.resolve(html5Parent, '..', '..', 'deployggb.js'),
      path.join(extractDir, 'deployggb.js'),
    ]) {
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, path.join(OUT_DIR, 'deployggb.js'));
        break;
      }
    }

    const manifest = {
      version: 'bundle-5.4',
      generatedAt: new Date().toISOString(),
      source: opts.archive ? path.basename(opts.archive) : opts.url,
      archiveSha256: sha256File(zipPath),
      hasWeb3d: Boolean(web3dDir),
      hasWebSimple: Boolean(webSimpleDir),
      hasCss: Boolean(cssDir),
    };
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`GeoGebra vendor mirror ready at ${OUT_DIR}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[vendor-geogebra] Failed:', err instanceof Error ? err.message : err);
  console.error('Tip: Supply a downloaded bundle locally with `--archive /path/to/bundle.zip`.');
  process.exit(1);
});

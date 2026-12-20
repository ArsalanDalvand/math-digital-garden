#!/usr/bin/env node
/**
 * Standalone Pre-Publish GeoGebra Compiler (`garden compile-labs`).
 *
 * Compiles every ```geogebra / ```ggb block inside Markdown files against the REAL
 * GeoGebra HTML5 kernel inside headless Chromium—WITHOUT requiring a running Astro
 * server or PostgreSQL database.
 *
 * Performs 5 verification passes per lab:
 *   1. Command compilation (`evalCommand`, reserved coordinate traps, missing targets)
 *   2. Definedness checks (`api.isDefined(obj)` for constructed objects)
 *   3. Multi-state sweep (all `presets`, `:param` directives, control min/default/max edges,
 *      live `readouts` formula evaluation, and `missions[].check` expression sanity)
 *   4. Canvas geometry check (non-empty PNG + no empty left sidebar collapse in `geometry`)
 *   5. Incremental content-hash caching (`.garden-cache/ggb-compile.json`) + optional PNG posters
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  computeGeoGebraHash,
  parseGeoGebra,
  parseMathPlot,
  parseMicrolab,
} from '../../frontend/src/lib/obsidian-plugins.mjs';
import {
  evaluateExpression,
  formatReadoutFormula,
} from '../../frontend/src/lib/geogebra/expression-eval.mjs';
import { lintGeoGebraBlocks } from '../../frontend/src/lib/geogebra/geogebra-lint.mjs';
import {
  computeMathPlotGeometry,
  renderMathPlotSvgString,
} from '../../frontend/src/lib/geogebra/math-plot-geometry.mjs';
import { deriveMicrolabState } from '../../frontend/src/lib/geogebra/microlabs/math-core.mjs';
import { renderMicrolabSvgString } from '../../frontend/src/lib/geogebra/microlabs/svg-render.mjs';

const COMPILER_VERSION = 3;
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'frontend/public');
const KATEX_DIST_DIR = fs.existsSync(path.join(REPO_ROOT, 'frontend/node_modules/katex/dist'))
  ? path.join(REPO_ROOT, 'frontend/node_modules/katex/dist')
  : path.join(REPO_ROOT, 'node_modules/katex/dist');
const VAZIR_FONT_DIR = path.join(REPO_ROOT, 'frontend/node_modules/@fontsource/vazirmatn/files');
const POSTER_MANIFEST_PATH = path.join(REPO_ROOT, 'frontend/src/data/geogebra-posters.json');
const SKIP_DIRS = new Set(['node_modules', '.git', '.garden-cache', 'Templates', '_pipeline', 'dist']);

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([a-zA-Z0-9_-]*)/;

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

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

function parseCliArgs(argv) {
  const targets = [];
  let asJson = false;
  let noCache = false;
  let postersDir = '';
  let timeoutMs = 25_000;
  let cacheFile = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') asJson = true;
    else if (arg === '--no-cache') noCache = true;
    else if (arg === '--posters' && argv[i + 1]) postersDir = path.resolve(argv[++i]);
    else if (arg === '--timeout' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 2000) timeoutMs = n;
    } else if (arg === '--cache-file' && argv[i + 1]) cacheFile = path.resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: compile_labs.mjs <vault-or-md...> [--json] [--no-cache] [--posters <dir>] [--timeout <ms>] [--cache-file <path>]',
      );
      process.exit(0);
    } else if (!arg.startsWith('-')) {
      targets.push(path.resolve(arg));
    }
  }
  return { targets, asJson, noCache, postersDir, timeoutMs, cacheFile };
}

function collectMarkdownFiles(targets) {
  /** @type {string[]} */
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(path.join(dir, entry.name));
      }
    }
  };
  for (const t of targets) {
    if (!fs.existsSync(t)) continue;
    const st = fs.statSync(t);
    if (st.isDirectory()) walk(t);
    else if (st.isFile() && t.endsWith('.md')) files.push(t);
  }
  return files.sort();
}

function parseParamSetString(raw) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const seg of String(raw || '').split(',')) {
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim();
    const rawV = seg.slice(eq + 1).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k)) continue;
    if (rawV === 'true') out[k] = 1;
    else if (rawV === 'false') out[k] = 0;
    else {
      const n = Number(rawV);
      if (Number.isFinite(n)) out[k] = n;
    }
  }
  return out;
}

function parseAttrValue(attrs, key) {
  const m = new RegExp(`\\b${key}=(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? (m[1] ?? m[2] ?? '').trim() : '';
}

function extractParamDirectives(line) {
  const out = [];
  let idx = 0;
  while (idx < line.length) {
    const pos = line.indexOf(':param[', idx);
    if (pos === -1) break;
    const prev = pos > 0 ? line[pos - 1] : '';
    if (prev && /[a-zA-Z0-9_:]/.test(prev)) {
      idx = pos + 7;
      continue;
    }
    let depth = 1;
    let cur = pos + 7;
    let inDollar = false;
    while (cur < line.length && depth > 0) {
      const ch = line[cur];
      if (ch === '\\') {
        cur += 2;
        continue;
      }
      if (ch === '$') inDollar = !inDollar;
      if (!inDollar) {
        if (ch === '[') depth += 1;
        else if (ch === ']') depth -= 1;
      }
      cur += 1;
    }
    if (depth === 0 && line[cur] === '{') {
      const close = line.indexOf('}', cur + 1);
      if (close !== -1) {
        out.push(line.slice(cur + 1, close));
        idx = close + 1;
        continue;
      }
    }
    idx = pos + 7;
  }
  return out;
}

/**
 * Scan one markdown file for GeoGebra code blocks, `:param` triggers, and static lint issues.
 * @param {string} filePath
 */
function scanFileForLabs(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const staticIssues = lintGeoGebraBlocks(raw, { checkParamRefs: true });

  /** @type {Array<{ file: string, line: number, labId: string, config: any }>} */
  const labs = [];
  /** @type {Map<string, Array<{ line: number, setStr: string, values: Record<string, number> }>>} */
  const paramsByLab = new Map();

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceLang = '';
  let startLine = 0;
  let buf = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const line = lines[i];
    const openM = FENCE_OPEN_RE.exec(line);
    if (!inFence && openM) {
      inFence = true;
      fenceChar = openM[1][0];
      fenceLen = openM[1].length;
      const lang = (openM[2] || '').toLowerCase();
      fenceLang =
        lang === 'geogebra' || lang === 'ggb' || lang === 'mathplot' || lang === 'microlab'
          ? lang
          : '';
      startLine = lineNum;
      buf = [];
      continue;
    }
    if (inFence) {
      if (new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line)) {
        inFence = false;
        if (fenceLang) {
          try {
            const rawYaml = buf.join('\n');
            const cfg =
              fenceLang === 'mathplot'
                ? parseMathPlot(rawYaml)
                : fenceLang === 'microlab'
                  ? parseMicrolab(rawYaml)
                  : parseGeoGebra(rawYaml);
            const engineKind =
              cfg.engine === 'microlab' || fenceLang === 'microlab'
                ? 'microlab'
                : cfg.engine === 'mathplot' || fenceLang === 'mathplot'
                  ? 'mathplot'
                  : 'geogebra';
            const noteLang = filePath.includes('/en/') ? 'en' : 'fa';
            labs.push({
              file: filePath,
              line: startLine,
              labId: String(cfg.id || `lab-L${startLine}`),
              engineKind,
              noteLang,
              config: cfg,
            });
          } catch {
            // Static lint (GGB-001) already records YAML/config parse failures.
          }
        }
        fenceLang = '';
        buf = [];
        continue;
      }
      if (fenceLang) buf.push(line);
      continue;
    }
    if (line.includes(':param[')) {
      for (const attrs of extractParamDirectives(line)) {
        const lab = parseAttrValue(attrs, 'lab');
        const setStr = parseAttrValue(attrs, 'set');
        if (!lab) continue;
        const arr = paramsByLab.get(lab) || [];
        arr.push({ line: lineNum, setStr, values: parseParamSetString(setStr) });
        paramsByLab.set(lab, arr);
      }
    }
  }

  return { labs, paramsByLab, staticIssues };
}

function computeLabCompileKey(lab, params) {
  const payload = JSON.stringify({
    v: COMPILER_VERSION,
    id: lab.labId,
    cfg: lab.config,
    params,
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

const HARNESS_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>html,body{margin:0;padding:0;background:#fff}#stage-host{position:relative}</style>
</head>
<body>
<div id="stage-host"></div>
<script src="/deployggb.js" onerror="this.onerror=null;this.src='https://www.geogebra.org/apps/deployggb.js'"></script>
<script>
const SCRIPT_CMD_RE=/^(?:Set[A-Z][A-Za-z]*|Show[A-Z][A-Za-z]*|ZoomIn|ZoomOut|Pan|CenterView|StartAnimation|UpdateConstruction|SelectObjects|Rename|Delete|CopyFreeObject|RunClickScript|RunUpdateScript|PlaySound|Repeat)\\s*\\(/;
const OBJ_SCRIPT_RE=/^(?:SetValue|SetColor|SetLineThickness|SetLineStyle|SetPointSize|SetPointStyle|SetFilling|SetConditionToShowObject|SetCaption|SetVisibleInView|SetFixed|SetLabelMode|SetCoords|SetDynamicColor|SetLayer|ShowLabel)\\s*\\(\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*,/;
const ASSIGN_LHS_RE=/^\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*(?:\\([^)]*\\))?\\s*=/;
const RESERVED_COORDS=new Set(['x','y','z']);
const LOWER_FUNCS=/\\b(max|min|sequence|segment|circle|polygon|curve|element|slider|setvalue|setcolor)\\s*\\(/;
const LOWER_PT_TUPLE=/^\\s*([a-z][a-zA-Z0-9_]{0,63})\\s*=\\s*\\(\\s*[^,()]+\\s*,\\s*[^,()]+\\s*\\)\\s*$/;

function applyCoord(api, b, eq, w, h) {
  if (!api || !Array.isArray(b) || b.length !== 4 || typeof api.setCoordSystem !== 'function') return;
  let x0 = b[0], x1 = b[1], y0 = b[2], y1 = b[3];
  if (eq && w > 0 && h > 0) {
    const dx = x1 - x0, dy = y1 - y0, tr = w / h;
    if (dx > 0 && dy > 0) {
      const cr = dx / dy;
      if (cr < tr) {
        const cx = (x0 + x1) / 2, nd = (dy * tr) / 2;
        x0 = cx - nd; x1 = cx + nd;
      } else if (cr > tr) {
        const cy = (y0 + y1) / 2, nd = (dx / tr) / 2;
        y0 = cy - nd; y1 = cy + nd;
      }
    }
  }
  api.setCoordSystem(x0, x1, y0, y1);
}

function hideManagedSliders(api, config) {
  if (!api || !Array.isArray(config.controls) || config.showCanvasSliders === true || typeof api.setVisible !== 'function') return;
  for (const ctrl of config.controls) {
    if (!ctrl || !ctrl.name) continue;
    try {
      if (typeof api.exists === 'function' && !api.exists(ctrl.name)) continue;
      if (typeof api.getObjectType !== 'function' || api.getObjectType(ctrl.name) === 'numeric') {
        api.setVisible(ctrl.name, false);
      }
    } catch {}
  }
}

function runClassifiedCmd(api, cmd, idx) {
  const s = String(cmd || '').trim();
  if (!s) return { ok: true };
  let ret = true;
  try {
    ret = api.evalCommand(s);
  } catch (err) {
    return {
      ok: false,
      commandIndex: idx,
      command: s,
      errorKind: 'syntax',
      message: 'GeoGebra evalCommand threw: ' + String(err && err.message || err),
      suggestion: 'Check GeoGebra command name capitalization and arguments.'
    };
  }

  if (SCRIPT_CMD_RE.test(s)) {
    const om = OBJ_SCRIPT_RE.exec(s);
    if (om && typeof api.exists === 'function' && !api.exists(om[1])) {
      return {
        ok: false,
        commandIndex: idx,
        command: s,
        errorKind: 'missing_target',
        message: 'Scripting target object "' + om[1] + '" does not exist in construction.',
        suggestion: 'Define "' + om[1] + '" before this command, or fix the object name.'
      };
    }
    return { ok: true };
  }

  const am = ASSIGN_LHS_RE.exec(s);
  if (ret === false) {
    const withoutStrings = s.replace(/"(?:\\\\.|[^"\\\\])*"/g, '""');
    const lm = LOWER_FUNCS.exec(withoutStrings);
    const hint = lm
      ? 'GeoGebra functions are Case-Sensitive: capitalize "' + lm[1] + '" (e.g. Max, Min, Sequence).'
      : 'Check GeoGebra command spelling, capitalization, and argument count.';
    return {
      ok: false,
      commandIndex: idx,
      command: s,
      errorKind: 'syntax',
      message: 'GeoGebra rejected command.',
      suggestion: hint
    };
  }

  if (am) {
    const lhs = am[1];
    if (typeof api.exists === 'function' && !api.exists(lhs)) {
      const reserved = RESERVED_COORDS.has(lhs);
      return {
        ok: false,
        commandIndex: idx,
        command: s,
        errorKind: reserved ? 'reserved_var' : 'syntax',
        message: reserved
          ? 'Slider/variable "' + lhs + '" collides with built-in axis coordinate and was ignored.'
          : 'Assigned object "' + lhs + '" did not register in GeoGebra.',
        suggestion: reserved ? 'Rename "' + lhs + '" to "' + lhs + '0".' : 'Verify RHS syntax.'
      };
    }
    const rhs = s.slice(s.indexOf('=') + 1).trim();
    const isConditional = /^If\\s*\\(/i.test(rhs);
    if (!isConditional && typeof api.isDefined === 'function' && !api.isDefined(lhs)) {
      return {
        ok: false,
        commandIndex: idx,
        command: s,
        errorKind: 'undefined_object',
        message: 'Constructed object "' + lhs + '" is undefined (NaN or degenerate construction).',
        suggestion: 'Verify arguments/domain passed to "' + lhs + '" exist and are non-degenerate.'
      };
    }
    const pm = LOWER_PT_TUPLE.exec(s);
    if (pm && !/^(?:vec|v_)/.test(lhs) && typeof api.getObjectType === 'function' && api.getObjectType(lhs) === 'vector') {
      return {
        ok: false,
        commandIndex: idx,
        command: s,
        errorKind: 'vector_trap',
        message: 'Lowercase "' + lhs + ' = (x, y)" compiled as a vector from the origin instead of a point.',
        suggestion: 'Capitalize the first letter: "' + lhs[0].toUpperCase() + lhs.slice(1) + ' = ...".'
      };
    }
  }
  return { ok: true, lhs: am ? am[1] : null };
}

window.__waitDeployGgb = async function(timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 20000);
  while (typeof GGBApplet === 'undefined') {
    if (Date.now() > deadline) throw new Error('Timed out waiting for deployggb.js / GGBApplet');
    await new Promise(r => setTimeout(r, 80));
  }
};

window.__compileGeoGebraLab = async function(payload) {
  await window.__waitDeployGgb(payload.timeoutMs);
  const { config, states, codebase, capturePoster, timeoutMs } = payload;
  const host = document.getElementById('stage-host');
  const stage = document.createElement('div');
  const w = Number(config.width) || 700;
  const h = Number(config.height) || 450;
  stage.id = 'ggb-stage-' + Math.random().toString(36).slice(2);
  stage.style.width = w + 'px';
  stage.style.height = h + 'px';
  host.replaceChildren(stage);

  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('GeoGebra appletOnLoad timed out')), timeoutMs || 25000);
      const applet = new GGBApplet({
        ...config,
        width: w,
        height: h,
        preventFocus: true,
        disableAutoScale: true,
        playButton: false,
        material_id: config.materialId,
        showToolBar: Boolean(config.showToolBar),
        showAlgebraInput: Boolean(config.showAlgebraInput),
        showMenuBar: false,
        enableFileFeatures: false,
        disableJavaScript: true,
        useBrowserForJS: false,
        appletOnLoad(api) {
          clearTimeout(timer);
          (async () => {
            if (typeof api.setErrorDialogsActive === 'function') {
              try { api.setErrorDialogsActive(false); } catch {}
            }
            if (
              config.showAlgebraInput === false &&
              !config.perspective &&
              !['3d', 'evaluator', 'scientific', 'notes'].includes(config.appName) &&
              typeof api.setPerspective === 'function'
            ) {
              try { api.setPerspective('G'); } catch {}
            }

            const initErrors = [];
            const constructed = [];
            const cmds = Array.isArray(config.commands) ? config.commands : [];
            for (let idx = 0; idx < cmds.length; idx += 1) {
              const res = runClassifiedCmd(api, cmds[idx], idx);
              if (!res.ok) initErrors.push(res);
              else if (res.lhs) constructed.push(res.lhs);
            }
            hideManagedSliders(api, config);
            applyCoord(api, config.bounds, config.equalAxes, w, h);

            // State sweeps (presets / :param / edge values)
            const varNames = Array.from(new Set([
              ...(Array.isArray(config.watch) ? config.watch : []),
              ...(Array.isArray(config.controls) ? config.controls.map(c => c.name) : []),
            ]));

            const readVarMap = () => {
              const map = {};
              for (const name of varNames) {
                if (typeof api.exists === 'function' && !api.exists(name)) continue;
                try {
                  const v = api.getValue(name);
                  map[name] = v;
                } catch {}
              }
              return map;
            };

            const stateResults = [];
            for (const st of (Array.isArray(states) ? states : [])) {
              for (const [k, v] of Object.entries(st.values || {})) {
                const num = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
                if (Number.isFinite(num) && typeof api.setValue === 'function') {
                  try { api.setValue(k, num); } catch {}
                }
              }
              const vals = readVarMap();
              const nonFiniteVars = Object.entries(vals)
                .filter(([, v]) => typeof v !== 'number' || !Number.isFinite(v))
                .map(([k]) => k);
              const undefinedAfter = constructed.filter((obj) => {
                // Only flag objects that were defined at init and aren't conditional visibility/If
                return typeof api.isDefined === 'function' && !api.isDefined(obj) &&
                  !(cmds.some(c => c.trim().startsWith(obj) && /=\\s*If\\s*\\(/i.test(c)));
              });
              stateResults.push({
                phase: st.phase,
                label: st.label,
                line: st.line || null,
                values: vals,
                nonFiniteVars,
                undefinedAfter,
              });
            }

            // Restore showcase posterState (or defaults) before capturing PNG poster
            const posterVals = payload.posterValues || {};
            for (const [k, v] of Object.entries(posterVals)) {
              const num = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
              if (Number.isFinite(num) && typeof api.setValue === 'function') {
                try { api.setValue(k, num); } catch {}
              }
            }
            hideManagedSliders(api, config);
            applyCoord(api, config.bounds, config.equalAxes, w, h);

            await new Promise(r => setTimeout(r, 150));
            const canvas = stage.querySelector('canvas');
            const rect = canvas ? canvas.getBoundingClientRect() : null;
            const canvasRatio = rect && w > 0 ? rect.width / w : 0;

            let posterBase64 = '';
            if (capturePoster && typeof api.getPNGBase64 === 'function') {
              try { posterBase64 = api.getPNGBase64(2, false, 300) || ''; } catch {}
            } else if (typeof api.getPNGBase64 === 'function') {
              try { posterBase64 = api.getPNGBase64(1, false, 72) || ''; } catch {}
            }

            const panelBase64s = [];
            if (capturePoster && Array.isArray(payload.pdfStates) && payload.pdfStates.length > 0) {
              for (const ps of payload.pdfStates) {
                const pVals = { ...posterVals, ...(ps.set || {}) };
                for (const [k, v] of Object.entries(pVals)) {
                  const num = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
                  if (Number.isFinite(num) && typeof api.setValue === 'function') {
                    try { api.setValue(k, num); } catch {}
                  }
                }
                hideManagedSliders(api, config);
                applyCoord(api, config.bounds, config.equalAxes, w, h);
                await new Promise(r => setTimeout(r, 120));
                let pB64 = '';
                if (typeof api.getPNGBase64 === 'function') {
                  try { pB64 = api.getPNGBase64(2, false, 300) || ''; } catch {}
                }
                panelBase64s.push(pB64);
              }
            }

            resolve({
              initErrors,
              stateResults,
              canvasRatio,
              hasCanvas: Boolean(rect && rect.width > 0 && rect.height > 0),
              hasPng: Boolean(posterBase64 && posterBase64.length > 20),
              posterBytes: posterBase64 ? Math.floor((posterBase64.replace(/^data:image\\/png;base64,/, '').length * 3) / 4) : 0,
              posterBase64: capturePoster ? posterBase64 : '',
              panelBase64s,
            });
          })().catch(reject);
        },
      });
      if (codebase && typeof applet.setHTML5Codebase === 'function') {
        try { applet.setHTML5Codebase(codebase, true); } catch {}
      }
      applet.inject(stage.id);
    });
  } finally {
    host.replaceChildren();
  }
};
</script>
</body>
</html>
`;

const SVG_POSTER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/katex/katex.min.css">
<style>
  @font-face {
    font-family: 'Vazirmatn';
    src: url('/vazir/vazirmatn-arabic-400-normal.woff2') format('woff2'), local('Vazirmatn');
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: 'Vazirmatn';
    src: url('/vazir/vazirmatn-arabic-700-normal.woff2') format('woff2'), local('Vazirmatn Bold');
    font-weight: 700;
    font-display: swap;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #ffffff; font-family: 'Vazirmatn', ui-sans-serif, system-ui, sans-serif; }
  #svg-stage { position: relative; overflow: hidden; background: #ffffff; }
  #svg-stage svg { display: block; width: 100%; height: 100%; }
  #label-layer { position: absolute; inset: 0; pointer-events: none; }
  .mp-katex-label {
    position: absolute;
    line-height: 1.25;
    white-space: nowrap;
    font-weight: 600;
    color: #0f172a;
  }
  .mp-katex-label.has-bg {
    padding: 2px 6px;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.90);
  }
  .mp-katex-inline .katex { font-size: 0.98em; }
</style>
</head>
<body>
<div id="svg-stage"><div id="svg-host"></div><div id="label-layer"></div></div>
<script src="/katex/katex.min.js"></script>
<script>
  function escHtml(raw) {
    return String(raw).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function renderRich(raw) {
    return String(raw || '').split(/(\\$[^$\\n]+\\$)/g).map(function(part) {
      if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
        try {
          return '<span dir="ltr" class="mp-katex-inline">' + window.katex.renderToString(part.slice(1, -1), { throwOnError: false, trust: false }) + '</span>';
        } catch { return '<code dir="ltr">' + escHtml(part.slice(1, -1)) + '</code>'; }
      }
      return escHtml(part);
    }).join('');
  }
  window.__renderSvgStage = async function(payload) {
    const stage = document.getElementById('svg-stage');
    stage.style.width = payload.width + 'px';
    stage.style.height = payload.height + 'px';
    document.getElementById('svg-host').innerHTML = payload.svg;
    const layer = document.getElementById('label-layer');
    layer.innerHTML = '';
    for (const lbl of (payload.labels || [])) {
      const el = document.createElement('div');
      el.className = 'mp-katex-label' + (lbl.bg ? ' has-bg' : '');
      el.style.left = ((lbl.x / payload.width) * 100).toFixed(2) + '%';
      el.style.top = ((lbl.y / payload.height) * 100).toFixed(2) + '%';
      el.style.fontSize = (lbl.fontSize || 13) + 'px';
      if (lbl.color) el.style.color = lbl.color;
      const tx = lbl.align === 'left' ? '0%' : lbl.align === 'right' ? '-100%' : '-50%';
      const ty = lbl.valign === 'top' ? '0%' : lbl.valign === 'bottom' ? '-100%' : '-50%';
      el.style.transform = 'translate(' + tx + ',' + ty + ')';
      el.dir = /[\\u0600-\\u06FF]/.test(lbl.text || '') ? 'rtl' : 'ltr';
      el.innerHTML = renderRich(lbl.text);
      layer.appendChild(el);
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  };
</script>
</body>
</html>`;

function startHarnessServer() {
  const hasWeb3d = fs.existsSync(path.join(PUBLIC_DIR, 'vendor/geogebra/web3d'));
  const hasWebSimple = fs.existsSync(path.join(PUBLIC_DIR, 'vendor/geogebra/webSimple'));

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/harness.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(HARNESS_HTML);
      return;
    }
    if (reqUrl.pathname === '/svg-poster.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(SVG_POSTER_HTML);
      return;
    }
    if (reqUrl.pathname.startsWith('/vazir/')) {
      const rel = reqUrl.pathname.slice('/vazir/'.length);
      const full = path.resolve(VAZIR_FONT_DIR, rel);
      if (full.startsWith(VAZIR_FONT_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        res.writeHead(200, { 'Content-Type': 'font/woff2' });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    if (reqUrl.pathname.startsWith('/katex/')) {
      const rel = reqUrl.pathname.slice('/katex/'.length);
      const full = path.resolve(KATEX_DIST_DIR, rel);
      if (full.startsWith(KATEX_DIST_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    if (reqUrl.pathname.startsWith('/fonts/')) {
      const rel = reqUrl.pathname.replace(/^\/+/, '');
      const full = path.resolve(PUBLIC_DIR, rel);
      if (full.startsWith(PUBLIC_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    if (reqUrl.pathname === '/deployggb.js') {
      const p = path.join(PUBLIC_DIR, 'deployggb.js');
      if (fs.existsSync(p)) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        fs.createReadStream(p).pipe(res);
        return;
      }
    }
    if (reqUrl.pathname.startsWith('/vendor/geogebra/')) {
      const rel = reqUrl.pathname.replace(/^\/+/, '');
      const full = path.resolve(PUBLIC_DIR, rel);
      if (full.startsWith(PUBLIC_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    res.writeHead(404).end('Not Found');
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind harness server'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}/harness.html`,
        svgUrl: `http://127.0.0.1:${addr.port}/svg-poster.html`,
        codebase: hasWeb3d
          ? '/vendor/geogebra/web3d/'
          : hasWebSimple
            ? '/vendor/geogebra/webSimple/'
            : '',
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function buildTestStates(config, params) {
  /** @type {Record<string, number>} */
  const defaults = {};
  for (const ctrl of Array.isArray(config.controls) ? config.controls : []) {
    if (typeof ctrl.default === 'number') defaults[ctrl.name] = ctrl.default;
    else if (typeof ctrl.default === 'boolean') defaults[ctrl.name] = ctrl.default ? 1 : 0;
    else if (typeof ctrl.min === 'number') defaults[ctrl.name] = ctrl.min;
  }

  const states = [{ phase: 'init', label: 'default', line: null, values: { ...defaults } }];

  for (const preset of Array.isArray(config.presets) ? config.presets : []) {
    const merged = { ...defaults };
    for (const [k, v] of Object.entries(preset.set || {})) {
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) merged[k] = n;
    }
    states.push({ phase: 'preset', label: preset.id || preset.label || 'preset', line: null, values: merged });
  }

  for (const pm of params || []) {
    states.push({
      phase: 'param',
      label: pm.setStr,
      line: pm.line,
      values: { ...defaults, ...pm.values },
    });
  }

  for (const ctrl of Array.isArray(config.controls) ? config.controls : []) {
    if (typeof ctrl.min === 'number' && typeof ctrl.max === 'number') {
      states.push({
        phase: 'control',
        label: `${ctrl.name}=min(${ctrl.min})`,
        line: null,
        values: { ...defaults, [ctrl.name]: ctrl.min },
      });
      states.push({
        phase: 'control',
        label: `${ctrl.name}=max(${ctrl.max})`,
        line: null,
        values: { ...defaults, [ctrl.name]: ctrl.max },
      });
    }
  }
  for (const ps of Array.isArray(config.pdfStates) ? config.pdfStates : []) {
    const merged = { ...defaults };
    for (const [k, v] of Object.entries(ps.set || {})) {
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) merged[k] = n;
    }
    states.push({ phase: 'pdfState', label: ps.label || 'panel', line: null, values: merged });
  }
  return states;
}

function evaluateNodeSideChecks(lab, stateResults) {
  const errs = [];
  const cfg = lab.config;

  for (const st of stateResults) {
    for (const vName of st.nonFiniteVars || []) {
      errs.push({
        severity: 'error',
        code: 'GGB-RT-VAR',
        errorKind: 'undefined_object',
        file: lab.file,
        line: st.line || lab.line,
        labId: lab.labId,
        phase: st.phase,
        commandIndex: null,
        command: st.label,
        message: `Variable "${vName}" became non-finite after applying ${st.phase} "${st.label}".`,
        suggestion: `Adjust bounds or command definition for "${vName}".`,
      });
    }
    for (const obj of st.undefinedAfter || []) {
      errs.push({
        severity: 'error',
        code: 'GGB-RT-UNDEF',
        errorKind: 'undefined_object',
        file: lab.file,
        line: st.line || lab.line,
        labId: lab.labId,
        phase: st.phase,
        commandIndex: null,
        command: st.label,
        message: `Object "${obj}" became undefined under ${st.phase} "${st.label}".`,
        suggestion: `Check domain/division by zero for "${obj}" at ${st.label}.`,
      });
    }

    for (const ro of Array.isArray(cfg.readouts) ? cfg.readouts : []) {
      if (ro.visibleWhen) {
        try {
          if (!evaluateExpression(ro.visibleWhen, st.values)) continue;
        } catch {
          continue;
        }
      }
      if (ro.formula) {
        const rendered = formatReadoutFormula(ro.formula, st.values);
        if (rendered.includes('\\text{—}') || /\b(?:NaN|Infinity)\b/.test(rendered)) {
          errs.push({
            severity: 'error',
            code: 'GGB-RT-READOUT',
            errorKind: 'bad_readout',
            file: lab.file,
            line: st.line || lab.line,
            labId: lab.labId,
            phase: st.phase,
            commandIndex: null,
            command: ro.formula,
            message: `Readout "${ro.label || ro.formula}" evaluated to NaN/Infinity under ${st.phase} "${st.label}".`,
            suggestion: 'Ensure denominator/domain inside readout is safe for all control/preset values.',
          });
        }
      }
    }

    for (const m of Array.isArray(cfg.missions) ? cfg.missions : []) {
      if (m.check) {
        try {
          evaluateExpression(m.check, st.values);
        } catch (err) {
          errs.push({
            severity: 'error',
            code: 'GGB-RT-MISSION',
            errorKind: 'bad_mission',
            file: lab.file,
            line: lab.line,
            labId: lab.labId,
            phase: st.phase,
            commandIndex: null,
            command: m.check,
            message: `Mission "${m.id}" check threw: ${err instanceof Error ? err.message : String(err)}`,
            suggestion: 'Verify variable names in mission check match watched sliders.',
          });
        }
      }
    }
  }
  return errs;
}

async function main() {
  const { targets, asJson, noCache, postersDir, timeoutMs, cacheFile } = parseCliArgs(
    process.argv.slice(2),
  );
  if (targets.length === 0) {
    console.error('Error: at least one target directory or .md file is required.');
    process.exit(2);
  }

  const files = collectMarkdownFiles(targets);
  const firstRoot = fs.statSync(targets[0]).isDirectory()
    ? targets[0]
    : path.dirname(targets[0]);
  const resolvedCachePath =
    cacheFile || path.join(firstRoot, '.garden-cache', 'ggb-compile.json');

  /** @type {Record<string, { ok: boolean, at: string }>} */
  let cache = {};
  if (!noCache && fs.existsSync(resolvedCachePath)) {
    try {
      cache = JSON.parse(fs.readFileSync(resolvedCachePath, 'utf8'));
    } catch {
      cache = {};
    }
  }

  /** @type {any[]} */
  const diagnostics = [];
  /** @type {any[]} */
  const allLabs = [];

  for (const file of files) {
    const { labs, paramsByLab, staticIssues } = scanFileForLabs(file);
    for (const iss of staticIssues) {
      diagnostics.push({
        severity: iss.severity,
        code: iss.code,
        errorKind: 'lint',
        file,
        line: iss.line,
        labId: null,
        phase: 'lint',
        commandIndex: null,
        command: null,
        message: iss.message,
        suggestion: 'Fix static GeoGebra block/lint issue.',
      });
    }
    for (const lab of labs) {
      const params = paramsByLab.get(lab.labId) || [];
      const cacheKey = computeLabCompileKey(lab, params);
      const posterFile = postersDir
        ? path.join(postersDir, `${lab.labId.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`)
        : '';
      const cachedOk =
        !noCache &&
        cache[cacheKey]?.ok === true &&
        (!posterFile || fs.existsSync(posterFile));
      allLabs.push({ ...lab, params, cacheKey, cachedOk, posterFile });
    }
  }

  const pendingLabs = allLabs.filter((l) => !l.cachedOk);
  let labsCompiled = 0;

  if (pendingLabs.length > 0) {
    const playwrightMod = await import('@playwright/test');
    const chromium = playwrightMod.chromium || playwrightMod.default?.chromium;
    const executablePath = resolveLocalChromium();
    const harness = await startHarnessServer();
    let browser;

    try {
      // Bypass proxy only for localhost/127.0.0.1 while keeping system proxy for external GeoGebra CDN if offline mirror absent.
      const prevNoProxy = process.env.NO_PROXY;
      process.env.NO_PROXY = prevNoProxy ? `${prevNoProxy},127.0.0.1,localhost` : '127.0.0.1,localhost';

      browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
      });
      const ggbPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const svgContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
      const svgPage = await svgContext.newPage();
      const needsGgb = pendingLabs.some((l) => l.engineKind === 'geogebra');
      const needsSvg = pendingLabs.some((l) => l.engineKind !== 'geogebra');
      if (needsGgb) await ggbPage.goto(harness.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      if (needsSvg) await svgPage.goto(harness.svgUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      let manifestMap = {};
      if (postersDir && fs.existsSync(POSTER_MANIFEST_PATH)) {
        try {
          manifestMap = JSON.parse(fs.readFileSync(POSTER_MANIFEST_PATH, 'utf8'));
        } catch {}
      }
      let manifestChanged = false;

      const writePanelAndManifest = (lab, safeId, mainPosterB64, panelPaths) => {
        if (!postersDir) return;
        const hashKey = computeGeoGebraHash(lab.config);
        const relMain = `/lab-posters/${safeId}.png`;
        if (mainPosterB64) {
          fs.mkdirSync(path.dirname(lab.posterFile), { recursive: true });
          fs.writeFileSync(lab.posterFile, Buffer.from(mainPosterB64, 'base64'));
        }
        const normDir = (d) => {
          try {
            return fs.realpathSync(d);
          } catch {
            return path.resolve(d);
          }
        };
        const inPublicPosters = normDir(postersDir) === normDir(path.join(PUBLIC_DIR, 'lab-posters'));
        if (inPublicPosters) {
          manifestMap[`id:${lab.labId}`] = relMain;
          manifestMap[`hash:${hashKey}`] = relMain;
          if (panelPaths.length >= 2) {
            manifestMap[`panels:${lab.labId}`] = panelPaths;
          } else {
            delete manifestMap[`panels:${lab.labId}`];
          }
          manifestChanged = true;
        }
      };

      for (const lab of pendingLabs) {
        labsCompiled += 1;
        const safeId = lab.labId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const states = buildTestStates(lab.config, lab.params);
        const defaultState = states[0]?.values || {};
        const posterValues = {
          ...defaultState,
          ...(lab.config.posterState && typeof lab.config.posterState === 'object'
            ? lab.config.posterState
            : {}),
        };

        // Branch A: Native SVG + KaTeX engines (`mathplot` & `microlab`)
        if (lab.engineKind === 'mathplot' || lab.engineKind === 'microlab') {
          const stateResults = states.map((st) => ({
            phase: st.phase,
            label: st.label,
            line: st.line || null,
            values:
              lab.engineKind === 'microlab'
                ? deriveMicrolabState(lab.config.widget || 'venn', st.values)
                : st.values,
            nonFiniteVars: [],
            undefinedAfter: [],
          }));
          const labErrs = evaluateNodeSideChecks(lab, stateResults);

          const w = Math.max(320, Number(lab.config.width) || 800);
          const h = Math.max(200, Number(lab.config.height) || 480);

          const captureSvgState = async (vals) => {
            let svg = '';
            let labels = [];
            if (lab.engineKind === 'mathplot') {
              const bounds = Array.isArray(lab.config.bounds) && lab.config.bounds.length === 4 ? lab.config.bounds : [-4, 4, -3, 3];
              const geom = computeMathPlotGeometry(lab.config, vals, bounds, w, h);
              svg = renderMathPlotSvgString(lab.config, vals, { width: w, height: h, bounds, theme: 'light', includeLabels: false });
              labels = geom.labels;
            } else {
              svg = renderMicrolabSvgString(lab.config.widget || 'venn', vals, {
                width: w,
                height: h,
                theme: 'light',
                lang: lab.noteLang,
              });
            }
            await svgPage.evaluate((pl) => window.__renderSvgStage(pl), { width: w, height: h, svg, labels });
            const stageEl = svgPage.locator('#svg-stage');
            return await stageEl.screenshot({ type: 'png' });
          };

          const panelPaths = [];
          try {
            const mainBuf = await captureSvgState(posterValues);
            if (!mainBuf || mainBuf.length <= 4000) {
              labErrs.push({
                severity: 'error',
                code: 'GGB-RT-CANVAS',
                errorKind: 'empty_render',
                file: lab.file,
                line: lab.line,
                labId: lab.labId,
                phase: 'render',
                commandIndex: null,
                command: null,
                message: `${lab.engineKind} poster rendered blank/too small (${mainBuf?.length || 0}B).`,
                suggestion: 'Check widget/bounds/plots configuration.',
              });
            }
            if (labErrs.length === 0 && lab.posterFile) {
              fs.mkdirSync(path.dirname(lab.posterFile), { recursive: true });
              fs.writeFileSync(lab.posterFile, mainBuf);
              if (Array.isArray(lab.config.pdfStates) && lab.config.pdfStates.length > 0) {
                for (let idx = 0; idx < lab.config.pdfStates.length; idx += 1) {
                  const ps = lab.config.pdfStates[idx];
                  const pVals = { ...posterValues, ...(ps.set || {}) };
                  const pBuf = await captureSvgState(pVals);
                  const pName = `${safeId}--p${idx + 1}.png`;
                  fs.writeFileSync(path.join(postersDir, pName), pBuf);
                  panelPaths.push(`/lab-posters/${pName}`);
                }
              }
              writePanelAndManifest(lab, safeId, '', panelPaths);
            }
          } catch (err) {
            labErrs.push({
              severity: 'error',
              code: 'GGB-RT-BOOT',
              errorKind: 'svg_render_error',
              file: lab.file,
              line: lab.line,
              labId: lab.labId,
              phase: 'render',
              commandIndex: null,
              command: null,
              message: err instanceof Error ? err.message : String(err),
              suggestion: `Inspect ${lab.engineKind} configuration and KaTeX labels.`,
            });
          }

          diagnostics.push(...labErrs);
          if (labErrs.length === 0) {
            cache[lab.cacheKey] = { ok: true, at: new Date().toISOString() };
          }
          continue;
        }

        // Branch B: Real GeoGebra HTML5 kernel
        let result;
        try {
          result = await ggbPage.evaluate(
            (payload) => window.__compileGeoGebraLab(payload),
            {
              config: lab.config,
              states,
              posterValues,
              pdfStates: Array.isArray(lab.config.pdfStates) ? lab.config.pdfStates : [],
              codebase: harness.codebase,
              capturePoster: Boolean(lab.posterFile),
              timeoutMs,
            },
          );
        } catch (err) {
          diagnostics.push({
            severity: 'error',
            code: 'GGB-RT-BOOT',
            errorKind: 'boot_timeout',
            file: lab.file,
            line: lab.line,
            labId: lab.labId,
            phase: 'boot',
            commandIndex: null,
            command: null,
            message: err instanceof Error ? err.message : String(err),
            suggestion: 'Ensure GeoGebra runtime loaded cleanly and config parameters are valid.',
          });
          continue;
        }

        const labErrs = [];
        for (const err of result.initErrors || []) {
          labErrs.push({
            severity: 'error',
            code: 'GGB-RT-CMD',
            errorKind: err.errorKind,
            file: lab.file,
            line: lab.line,
            labId: lab.labId,
            phase: 'init',
            commandIndex: err.commandIndex,
            command: err.command,
            message: err.message,
            suggestion: err.suggestion,
          });
        }

        labErrs.push(...evaluateNodeSideChecks(lab, result.stateResults || []));

        if (!result.hasCanvas || !result.hasPng || (lab.posterFile && (result.posterBytes || 0) <= 4000)) {
          labErrs.push({
            severity: 'error',
            code: 'GGB-RT-CANVAS',
            errorKind: 'empty_render',
            file: lab.file,
            line: lab.line,
            labId: lab.labId,
            phase: 'render',
            commandIndex: null,
            command: null,
            message: 'GeoGebra canvas rendered empty or PNG export returned blank/too small.',
            suggestion: 'Check width, height, bounds, posterState, and appName.',
          });
        } else if (
          lab.config.appName === 'geometry' &&
          lab.config.showAlgebraInput === false &&
          result.canvasRatio < 0.75
        ) {
          labErrs.push({
            severity: 'error',
            code: 'GGB-RT-SIDEBAR',
            errorKind: 'sidebar_collapse',
            file: lab.file,
            line: lab.line,
            labId: lab.labId,
            phase: 'render',
            commandIndex: null,
            command: null,
            message: `Geometry canvas collapsed to ${Math.round(result.canvasRatio * 100)}% width (empty algebra sidebar left open).`,
            suggestion: 'Verify showAlgebraInput: false triggers setPerspective("G").',
          });
        }

        diagnostics.push(...labErrs);

        if (labErrs.length === 0) {
          cache[lab.cacheKey] = { ok: true, at: new Date().toISOString() };
          if (lab.posterFile && result.posterBase64) {
            const rawB64 = result.posterBase64.replace(/^data:image\/png;base64,/, '');
            const panelPaths = [];
            if (Array.isArray(result.panelBase64s) && result.panelBase64s.length > 0) {
              fs.mkdirSync(postersDir, { recursive: true });
              for (let idx = 0; idx < result.panelBase64s.length; idx += 1) {
                const pRaw = (result.panelBase64s[idx] || '').replace(/^data:image\/png;base64,/, '');
                if (!pRaw) continue;
                const pName = `${safeId}--p${idx + 1}.png`;
                fs.writeFileSync(path.join(postersDir, pName), Buffer.from(pRaw, 'base64'));
                panelPaths.push(`/lab-posters/${pName}`);
              }
            }
            writePanelAndManifest(lab, safeId, rawB64, panelPaths);
          }
        }
      }

      if (manifestChanged) {
        fs.mkdirSync(path.dirname(POSTER_MANIFEST_PATH), { recursive: true });
        fs.writeFileSync(POSTER_MANIFEST_PATH, `${JSON.stringify(manifestMap, null, 2)}\n`, 'utf8');
      }
    } finally {
      await browser?.close();
      await harness.close();
    }
  }

  if (pendingLabs.length > 0 && Object.keys(cache).length > 0) {
    try {
      fs.mkdirSync(path.dirname(resolvedCachePath), { recursive: true });
      fs.writeFileSync(resolvedCachePath, JSON.stringify(cache, null, 2) + '\n', 'utf8');
    } catch {
      // Cache write failure is non-fatal.
    }
  }

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const labsCached = allLabs.length - labsCompiled;

  const summary = {
    compilerVersion: COMPILER_VERSION,
    filesScanned: files.length,
    labsFound: allLabs.length,
    labsCompiled,
    labsCached,
    errorCount,
    warningCount,
    diagnostics,
    labs: allLabs.map((l) => ({
      file: l.file,
      line: l.line,
      labId: l.labId,
      cached: l.cachedOk,
      ok: !diagnostics.some((d) => d.severity === 'error' && d.file === l.file && d.labId === l.labId),
    })),
  };

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `garden compile-labs: files=${summary.filesScanned}, labs=${summary.labsFound} ` +
        `(compiled=${summary.labsCompiled}, cached=${summary.labsCached}), ` +
        `errors=${errorCount}, warnings=${warningCount}`,
    );
    for (const d of diagnostics) {
      const tag = d.severity === 'error' ? 'ERROR' : 'WARN ';
      const cmdPart = d.commandIndex !== null ? ` cmd #${d.commandIndex}` : '';
      const labPart = d.labId ? ` (${d.labId}${cmdPart})` : '';
      const sugPart = d.suggestion ? ` -> ${d.suggestion}` : '';
      console.log(`  [${tag}] ${d.code}/${d.errorKind} ${d.file}:${d.line}${labPart}: ${d.message}${sugPart}`);
    }
  }

  process.exit(errorCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

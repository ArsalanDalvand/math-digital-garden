#!/usr/bin/env node
/**
 * Math Digital Garden — Node.js Document Linter, AST Indexer & Surgical Persian Fixer.
 *
 * Implements the dual-engine Node/TS layer from Deep Research Reports #1, #4, #6, #7:
 *  - Reuses the exact frontend Unified/Remark/KaTeX/YAML/GeoGebra/Jupyter parsers (zero extra deps).
 *  - Validates Markdown AST, KaTeX (macros: {}, strict callback, mobile display width),
 *    YAML frontmatter control chars, single emoji-free H1, lowercase callouts, GFM table integrity,
 *    ::::tabs Generic Directives, quiz YAML, GeoGebra allowlist + .ggb ZIP/XML check, Mermaid syntax,
 *    and 7 deterministic domain-aware style rules (STY-001..STY-007).
 *  - Performs lossless `--fix` via surgical UTF-16 offset splicing (never `remark-stringify`!),
 *    protecting YAML, math, code, HTML, URLs, and the target half of `[[target|alias]]`.
 *  - Emits an incremental SHA-256 keyed `.garden-cache/ast-index.json` for Python graph linting.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const frontendRequire = createRequire(path.join(FRONTEND_DIR, 'package.json'));

async function loadFrontendPkg(name) {
  return import(pathToFileURL(frontendRequire.resolve(name)).href);
}

const [{ unified }, { default: remarkParse }, { default: remarkGfm }, { default: remarkMath }, { visit }, katexMod, yamlMod, obsidianPlugins, jupyterMod, ggbLintMod] =
  await Promise.all([
    loadFrontendPkg('unified'),
    loadFrontendPkg('remark-parse'),
    loadFrontendPkg('remark-gfm'),
    loadFrontendPkg('remark-math'),
    loadFrontendPkg('unist-util-visit'),
    loadFrontendPkg('katex'),
    loadFrontendPkg('yaml'),
    import(pathToFileURL(path.join(FRONTEND_DIR, 'src/lib/obsidian-plugins.mjs')).href),
    import(pathToFileURL(path.join(FRONTEND_DIR, 'src/lib/jupyter.mjs')).href),
    import(pathToFileURL(path.join(FRONTEND_DIR, 'src/lib/geogebra/geogebra-lint.mjs')).href),
  ]);

const katex = katexMod.default ?? katexMod;
const yaml = yamlMod.default ?? yamlMod;
const { parseGeoGebra, parseMathPlot, parseMicrolab } = obsidianPlugins;
const { parseJupyterNotebook, extractNotebookMeta } = jupyterMod;
const { lintGeoGebraBlocks } = ggbLintMod;

// ---------------------------------------------------------------------------
// Constants & Shared Regexes
// ---------------------------------------------------------------------------

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B50}-\u{2B55}]/u;
const MERMAID_VALID_START_RE =
  /^(?:%%\{[\s\S]*?\}%%\s*)?(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|mindmap|timeline|zenuml|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta|radar-beta|treemap-beta)\b/i;

const VALID_CALLOUT_TYPES = new Set([
  // 12 mathematical callouts
  'definition',
  'axiom',
  'property',
  'theorem',
  'lemma',
  'corollary',
  'proof',
  'algorithm',
  'pitfall',
  'solution',
  'answer',
  'remark',
  // 12 general callouts + official aliases
  'abstract',
  'summary',
  'tldr',
  'note',
  'seealso',
  'info',
  'todo',
  'tip',
  'hint',
  'important',
  'success',
  'check',
  'done',
  'question',
  'help',
  'faq',
  'warning',
  'caution',
  'attention',
  'failure',
  'fail',
  'missing',
  'danger',
  'error',
  'bug',
  'example',
  'quote',
  'cite',
]);

// ISIRI 6219 Persian normalization exceptions (Report #6)
const MI_EXCEPTIONS = new Set([
  'میانگین',
  'میانه',
  'مینیمم',
  'میدان',
  'میدانی',
  'میدانها',
  'میل',
  'میلیون',
  'میلیارد',
  'میلی',
  'میرا',
  'میز',
  'میزان',
  'میلاد',
  'میراث',
  'میوه',
  'میش',
  'میخ',
]);

const TAR_EXCEPTIONS = new Set([
  'بیشتر',
  'کمتر',
  'بهتر',
  'بدتر',
  'مهتر',
  'کهتر',
  'فراتر',
  'برتر',
  'دختر',
  'دفتر',
  'کبوتر',
  'بستر',
  'دکتر',
  'پارامتر',
  'قطر',
  'سطر',
  'فیلتر',
  'وکتور',
  'متر',
  'سانتیمتر',
  'میلیمتر',
  'کیلومتر',
  'لیتر',
  'ماتریس',
  'دترمینان',
  'فکتور',
  'فاکتور',
  'اپراتور',
  'کانتر',
  'کاراکتر',
  'موتور',
  'تئاتر',
  'تیتر',
  'چتر',
  'عطر',
  'شتر',
  'خاطر',
  'سایر',
]);

// Rate-based domain-aware style rules STY-001..STY-007 (Report #6)
const STY_HANDWAVE_RE =
  /(?:به‌وضوح|به\s+وضوح|بدیهی\s+است\s+که|واضح\s+است\s+که|به‌سادگی\s+نتیجه\s+می‌شود|به‌راحتی\s+دیده\s+می‌شود|به\s+راحتی\s+می‌توان\s+دید|به‌آسانی\s+ثابت\s+می‌شود)/g;
const STY_LINEAR_REF_RE =
  /(?:جلسهٔ?\s+قبل|جلسهٔ?\s+گذشته|صفحهٔ?\s+قبل|در\s+اسلاید\s+قبل|قضیهٔ?\s+\d+(?:\.\d+)?\s+جزوه|همان‌طور\s+که\s+در\s+جلسهٔ?\s+قبل)/g;
const STY_AI_CLICHE_RE =
  /(?:در\s+دنیای\s+(?:شگفت‌انگیز|پویای|گستردهٔ?)\s+ریاضیات|در\s+جمع‌بندی\s+می‌توان\s+گفت|به‌طور\s+خلاصه\s+می‌توان\s+نتیجه\s+گرفت|در\s+نتیجه،\s+درک\s+این\s+مفهوم\s+بسیار\s+حیاتی\s+است)/g;
const STY_PROMO_ADJ_RE =
  /(?:شاهکار\s+بی‌نظیر|هم‌افزایی\s+شگفت‌انگیز|دقت\s+مطلق|کاملاً\s+منحصر‌به‌فرد|به‌صورت\s+کاملاً\s+منحصربه‌فرد|قدرت\s+خارق‌العاده)/g;
const STY_BUREAUCRATIC_RE = /(?:می‌باشد|می‌باشند|می‌گردد|می‌گردند|اقدام\s+به\s+\S+\s+می‌نماید|اقدام\s+به\s+\S+\s+می‌نماییم)/g;
const STY_PASSIVE_TAVASSOT_RE = /(\S+)\s+توسط\s+/g;
const STY_VALID_MATH_PARTICIPLES = new Set([
  'تولیدشده',
  'القاشده',
  'پوشانده‌شده',
  'تصویرشده',
  'تعیین‌شده',
  'تعریف‌شده',
  'محصور‌شده',
  'محدودشده',
  'مشخص‌شده',
  'ساخته‌شده',
  'اثبات‌شده',
  'تاییدشده',
  'تأییدشده',
  'فراخوانی‌شده',
  'ارسال‌شده',
  'تزریق‌شده',
  'ذخیره‌شده',
  'پشتیبانیشده',
  'پشتیبانی‌شده',
]);

const ARABIC_PRESENTATION_RE = /[\uFB50-\uFDFF\uFE70-\uFEFF]+/g;
const PERSIAN_DIGITS_RE = /[۰-۹٠-٩]/g;

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function hasControlChars(val) {
  if (typeof val === 'string') return CONTROL_CHAR_RE.test(val);
  if (Array.isArray(val)) return val.some(hasControlChars);
  if (val && typeof val === 'object') return Object.values(val).some(hasControlChars);
  return false;
}

function persianToAsciiDigits(str) {
  return str.replace(PERSIAN_DIGITS_RE, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    return ch;
  });
}

function lineFromOffset(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Surgical UTF-16 offset patcher (exact magic-string overwrite semantics, zero deps).
 * Edits must be non-overlapping `{ start, end, replacement }`.
 */
export function applySurgicalEdits(raw, edits) {
  if (!edits.length) return raw;
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = raw;
  let lastStart = Infinity;
  for (const edit of sorted) {
    if (edit.end > lastStart) {
      throw new Error(`Overlapping surgical edit at [${edit.start}, ${edit.end}]`);
    }
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
    lastStart = edit.start;
  }
  return out;
}

/**
 * ISIRI 6219 Persian text normalizer for a single UNPROTECTED prose span.
 * Never touches math, code, URLs, YAML, or the target half of [[target|alias]].
 */
export function normalizePersianProseSpan(text, { prevIsInlineMath = false } = {}) {
  let s = text;

  // 1. Targeted NFKC strictly on Arabic Presentation Forms (never global NFKC!)
  s = s.replace(ARABIC_PRESENTATION_RE, (m) => m.normalize('NFKC'));

  // 2. ISIRI 6219 letter unification & destructive invisible char removal
  s = s
    .replace(/\u0643/g, '\u06A9') // ك -> ک
    .replace(/[\u064A\u0649]/g, '\u06CC') // ي/ى -> ی
    .replace(/\u06C0/g, '\u0647\u0654') // ۀ -> هٔ
    .replace(/\u0640/g, '') // strip tatweel
    .replace(/[\u200B\u200D\uFEFF]/g, ''); // strip ZWSP/ZWJ/BOM, preserve U+200C (ZWNJ)

  // 3. Collapse repeated ZWNJ
  s = s.replace(/\u200C{2,}/g, '\u200C');

  // 4. Verb prefix «می» / «نمی» + space -> ZWNJ (with math exception protection)
  s = s.replace(
    /(^|[\s،؛.؟!«(])(ن?می)[ ]+([\u0600-\u06FF]{2,})/g,
    (match, lead, prefix, stem) => {
      if (MI_EXCEPTIONS.has(prefix + stem)) return match;
      return `${lead}${prefix}\u200C${stem}`;
    }
  );

  // 5. Plural suffix «ها» / «های» / «هایی» / «هاست» with space -> ZWNJ
  s = s.replace(/([\u0600-\u06FF])[ ]+(ها(?:ی|یی|ست|یم|ید|ند)?)(?=[\s،؛.؟!»)\]]|$)/g, '$1\u200C$2');

  // 6. Comparative/superlative «تر» / «ترین» with space -> ZWNJ (protected against exceptions)
  s = s.replace(/([\u0600-\u06FF]{2,})[ ]+(ترین?)(?=[\s،؛.؟!»)\]]|$)/g, (match, base, suf) => {
    if (TAR_EXCEPTIONS.has(base + suf)) return match;
    return `${base}\u200C${suf}`;
  });

  // 7. Punctuation spacing: remove stray space before Persian/common punctuation (preserving leading math boundary)
  if (prevIsInlineMath) {
    s = s.replace(/^[ ]+([،؛؟!.])/, '$1');
  }
  s = s.replace(/([^\s])[ ]+([،؛؟!])(?=\s|$)/g, '$1$2');

  return s;
}

/**
 * Normalize an AST text node's raw slice while strictly protecting wikilink targets `[[target|alias]]`.
 * Only prose outside wikilinks and the Persian `alias` half after `|` are normalized.
 */
const VALID_CONTAINER_DIRECTIVES = new Set([
  ...VALID_CALLOUT_TYPES,
  'step',
  'warrant',
  'tabs',
  'tab',
  'split',
  'pane',
  'quick-check',
  'fade-step',
  'convention-note',
]);

const INLINE_DIRECTIVE_RE =
  /:(hyp|goal|param|cloze|sidenote)\[((?:[^\[\]\n]|\[\[[^\]\n]*\]\]|\[[^\[\]\n]*\])*)\](?:\{([^}\n]*)\})?/g;

function parseDirectiveAttrs(attrStr) {
  const attrs = { id: null, flags: [], kv: {} };
  if (!attrStr) return attrs;
  const trimmed = attrStr.trim();
  for (const m of trimmed.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (!attrs.id) attrs.id = m[1];
  }
  for (const m of trimmed.matchAll(/([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/g)) {
    attrs.kv[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  const stripped = trimmed
    .replace(/#[a-zA-Z0-9_-]+/g, '')
    .replace(/[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s}]+)/g, '');
  for (const tok of stripped.split(/\s+/).filter(Boolean)) {
    attrs.flags.push(tok);
  }
  return attrs;
}

function stripHtmlCommentsPreservingLines(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function normalizeTextSliceProtectingWikilinks(slice, { prevIsInlineMath = false } = {}) {
  // Split around wikilinks, inline-directive heads/attrs, and standalone {attrs} so syntax is NEVER mutated
  const protectRe = /(!?\[\[[^\]\n]+\]\](?:\{[^}\n]+\})?|:(?:hyp|goal|param|cloze|sidenote)\[|\{[^{}\n]*\})/g;
  const parts = slice.split(protectRe);
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 0) {
      out += normalizePersianProseSpan(part, { prevIsInlineMath: i === 0 && prevIsInlineMath });
    } else if (part.startsWith('![[') || part.startsWith('[[')) {
      // Wikilink token: only normalize alias half if `|` exists
      const m = part.match(/^(!?\[\[)([^\]\n|]+)(\|)((?:\\\|)?[^\]\n]+)(\]\](?:\{[^}\n]+\})?)$/);
      if (m) {
        const [, open, target, pipe, alias, close] = m;
        out += open + target + pipe + normalizePersianProseSpan(alias) + close;
      } else {
        out += part;
      }
    } else {
      // Inline directive prefix `:hyp[` or `{...}` attribute block — preserve verbatim
      out += part;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Core Markdown Parser + Protected AST Fingerprint
// ---------------------------------------------------------------------------

const mdProcessor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

export function parseFrontmatterSlice(raw) {
  const m = raw.match(FRONTMATTER_RE);
  if (!m) {
    return { hasFrontmatter: false, rawYaml: '', frontmatter: null, bodyStart: 0, body: raw, error: null };
  }
  const rawYaml = m[1];
  const bodyStart = m[0].length;
  const body = raw.slice(bodyStart);
  try {
    const parsed = yaml.parse(rawYaml);
    if (parsed !== null && typeof parsed !== 'object') {
      return { hasFrontmatter: true, rawYaml, frontmatter: null, bodyStart, body, error: 'Frontmatter YAML must be a mapping' };
    }
    return { hasFrontmatter: true, rawYaml, frontmatter: parsed || {}, bodyStart, body, error: null };
  } catch (err) {
    return { hasFrontmatter: true, rawYaml, frontmatter: null, bodyStart, body, error: String(err.message || err) };
  }
}

/**
 * Compute deterministic SHA-256 over all protected AST nodes (YAML, code, inlineCode, math, inlineMath, html, urls, wikilink targets).
 * Used to prove `--fix` never mutates protected spans!
 */
export function computeProtectedAstHash(raw) {
  const fm = parseFrontmatterSlice(raw);
  const tree = mdProcessor.parse(fm.body);
  const protectedPieces = [fm.rawYaml];

  visit(tree, (node) => {
    if (
      node.type === 'code' ||
      node.type === 'inlineCode' ||
      node.type === 'math' ||
      node.type === 'inlineMath' ||
      node.type === 'html'
    ) {
      protectedPieces.push(`${node.type}:${node.lang || ''}:${node.meta || ''}:${node.value || ''}`);
    } else if (node.type === 'link' || node.type === 'image' || node.type === 'definition') {
      protectedPieces.push(`${node.type}:url:${node.url || ''}`);
    } else if (node.type === 'text' && typeof node.value === 'string') {
      for (const m of node.value.matchAll(/!?\[\[([^\]\n|]+)/g)) {
        protectedPieces.push(`wikilink-target:${m[1]}`);
      }
      for (const m of node.value.matchAll(/(:(?:hyp|goal|param|cloze|sidenote)\[|\{[^{}\n]*\})/g)) {
        protectedPieces.push(`directive-tok:${m[1]}`);
      }
    }
  });

  for (const line of fm.body.split(/\r?\n/)) {
    if (/^\s*:{3,}/.test(line)) {
      protectedPieces.push(`directive-fence:${line}`);
    }
  }

  return sha256(protectedPieces.join('\n\0'));
}

// ---------------------------------------------------------------------------
// Document Fixer (Lossless Surgical UTF-16 Editing)
// ---------------------------------------------------------------------------

export function fixMarkdownDocument(raw) {
  const fm = parseFrontmatterSlice(raw);
  const tree = mdProcessor.parse(fm.body);
  const edits = [];

  // Track ranges of fenced `::::tabs` / `:::tab` lines and block IDs so directives are untouched
  visit(tree, (node, _index, parent) => {
    if (node.type !== 'text') return;
    if (!node.position?.start || !node.position?.end) return;
    // Never mutate inside links' raw URL or raw HTML
    if (parent && (parent.type === 'html' || parent.type === 'code' || parent.type === 'inlineCode')) return;

    const startOffset = fm.bodyStart + node.position.start.offset;
    const endOffset = fm.bodyStart + node.position.end.offset;
    const slice = raw.slice(startOffset, endOffset);

    // Skip lines that are pure directive markers (::::tabs, :::tab[...], ::::) or pure block-id (^id)
    if (/^\s*:{3,}(?:tabs|tab\[[^\]]*\])?\s*$/.test(slice) || /^\s*\^[a-zA-Z0-9-]+\s*$/.test(slice)) {
      return;
    }

    // Check if previous sibling in parent is inlineMath
    let prevIsInlineMath = false;
    if (parent && Array.isArray(parent.children)) {
      const idx = parent.children.indexOf(node);
      if (idx > 0 && parent.children[idx - 1]?.type === 'inlineMath') {
        prevIsInlineMath = true;
      }
    }

    // Split around directive lines if a text node spans multiple lines
    const lines = slice.split(/(\r?\n)/);
    let cursor = startOffset;
    for (let i = 0; i < lines.length; i++) {
      const seg = lines[i];
      const segLen = seg.length;
      if (i % 2 === 0 && seg.length > 0) {
        const isDirectiveLine = /^\s*:{3,}/.test(seg);
        const isCalloutHeader = /^\s*\[![A-Za-z0-9_-]+\][+-]?/.test(seg);
        const isBlockIdOnly = /^\s*\^[a-zA-Z0-9-]+\s*$/.test(seg);
        if (!isDirectiveLine && !isBlockIdOnly) {
          let fixed;
          if (isCalloutHeader) {
            // Preserve [!type]- prefix verbatim, normalize only Persian title after it
            fixed = seg.replace(/^(\s*\[![A-Za-z0-9_-]+\][+-]?\s*)(.*)$/, (_m, head, rest) => {
              return head + normalizeTextSliceProtectingWikilinks(rest);
            });
          } else {
            fixed = normalizeTextSliceProtectingWikilinks(seg, {
              prevIsInlineMath: i === 0 && prevIsInlineMath,
            });
          }
          if (fixed !== seg) {
            edits.push({ start: cursor, end: cursor + segLen, replacement: fixed });
          }
        }
      }
      cursor += segLen;
    }
  });

  const fixed = applySurgicalEdits(raw, edits);
  return { fixed, editCount: edits.length };
}

// ---------------------------------------------------------------------------
// Document Validator & AST Index Extractor
// ---------------------------------------------------------------------------

function renderKatexCheck(expr, displayMode) {
  let strictError = null;
  try {
    katex.renderToString(expr, {
      displayMode,
      macros: {},
      throwOnError: true,
      trust: false,
      strict(errorCode, errorMsg) {
        if (errorCode === 'unicodeTextInMathMode' || errorCode === 'symbolNotInFont') {
          return 'ignore';
        }
        if (errorCode === 'newLineInDisplayMode') {
          strictError = `KaTeX strict warning (${errorCode}): ${errorMsg}`;
          return 'ignore';
        }
        return 'error';
      },
    });
    return { ok: true, warning: strictError };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

function checkGgbZipArchive(assetPath) {
  if (!fs.existsSync(assetPath)) return { ok: false, error: `Missing .ggb asset: ${assetPath}` };
  const buf = fs.readFileSync(assetPath);
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    return { ok: false, error: 'Invalid .ggb file: missing ZIP PK header' };
  }
  if (!buf.includes(Buffer.from('geogebra.xml'))) {
    return { ok: false, error: 'Invalid .ggb archive: geogebra.xml entry not found' };
  }
  return { ok: true };
}

function checkMermaidBlock(code, baseLine, issues) {
  const trimmed = code.trim();
  if (!trimmed) {
    issues.push({ rule: 'MMD-001', severity: 'error', line: baseLine, message: 'Empty mermaid diagram block' });
    return;
  }
  if (!MERMAID_VALID_START_RE.test(trimmed)) {
    issues.push({
      rule: 'MMD-002',
      severity: 'error',
      line: baseLine,
      message: `Unrecognized Mermaid diagram header: "${trimmed.split('\n')[0].slice(0, 40)}"`,
    });
  }
  if (/^\s*style\s+\S+\s+.*\bfill\s*:/im.test(trimmed)) {
    issues.push({
      rule: 'MMD-003',
      severity: 'error',
      line: baseLine,
      message: 'Hardcoded `style ... fill:#...` breaks light/dark theme adaptation in Mermaid',
    });
  }
  if (/^\s*click\s+/im.test(trimmed)) {
    issues.push({
      rule: 'MMD-004',
      severity: 'warning',
      line: baseLine,
      message: 'Mermaid `click` directive is disabled under strict security mode on website',
    });
  }
  // Check Persian node labels inside [] without quotes
  const unquotedPersianNode = trimmed.match(/\b[A-Za-z0-9_]+\[[^"\]]*[\u0600-\u06FF][^"\]]*\]/);
  if (unquotedPersianNode) {
    issues.push({
      rule: 'MMD-005',
      severity: 'warning',
      line: baseLine,
      message: `Persian Mermaid node label should be double-quoted: ${unquotedPersianNode[0].slice(0, 40)}`,
    });
  }
  // Count approximate declared node IDs (cap 15 per doc 05)
  const nodeIds = new Set();
  for (const m of trimmed.matchAll(/^\s*([A-Za-z][A-Za-z0-9_]*)\s*(?:\[|\(|\{)/gm)) {
    if (!['subgraph', 'end', 'style', 'classDef', 'class'].includes(m[1])) nodeIds.add(m[1]);
  }
  if (nodeIds.size > 15) {
    issues.push({
      rule: 'MMD-006',
      severity: 'warning',
      line: baseLine,
      message: `Mermaid diagram has ${nodeIds.size} nodes (recommended max 15 for mobile readability)`,
    });
  }
}

function scanDirectivesAndInlineSemantics(body, bodyLineOffset, issues) {
  const cleaned = stripHtmlCommentsPreservingLines(body);
  const lines = cleaned.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const stack = []; // { name, colons, line }
  const directiveIds = [];
  const hypotheses = [];
  const proofSteps = [];
  const paramBindings = [];
  let clozeCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = bodyLineOffset + i;
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    // 1. Forbid MyST braced directives `:::{statement}`
    if (/^\s*:{3,}\{[a-zA-Z0-9_-]+\}/.test(line)) {
      issues.push({
        rule: 'DIR-001',
        severity: 'error',
        line: lineNo,
        message: 'MyST braced directive syntax `:::{...}` is incompatible with remark-directive; use Generic Directives (`:::theorem[...]{#statement}` / `::::tabs`)',
      });
      continue;
    }

    // 2. Container directive opening: `:::name[optional title]{#id key="val"}`
    const openMatch = line.match(/^\s*(:{3,})([a-zA-Z][a-zA-Z0-9_-]*)(?:\[(.*)\])?(?:\{([^}]*)\})?\s*$/);
    if (openMatch) {
      const colons = openMatch[1].length;
      const name = openMatch[2].toLowerCase();
      const attrStr = openMatch[4] || '';
      const attrs = parseDirectiveAttrs(attrStr);

      if (name === 'tabs' && colons < 4) {
        issues.push({
          rule: 'DIR-002',
          severity: 'error',
          line: lineNo,
          message: 'Outer tabs container must use 4+ colons (`::::tabs`), not 3 (`:::tabs`), so inner `:::tab` closings do not prematurely close tabs',
        });
      }
      if (!VALID_CONTAINER_DIRECTIVES.has(name)) {
        issues.push({
          rule: 'DIR-005',
          severity: 'warning',
          line: lineNo,
          message: `Unrecognized container directive ":::${name}"`,
        });
      }
      // Enforce strict outer > inner colon nesting rule
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        if (colons >= parent.colons) {
          issues.push({
            rule: 'DIR-004',
            severity: 'error',
            line: lineNo,
            message: `Nested directive "${':'.repeat(colons)}${name}" must have fewer colons than enclosing "${':'.repeat(parent.colons)}${parent.name}" (opened at line ${parent.line})`,
          });
        }
      }
      stack.push({ name, colons, line: lineNo });

      if (attrs.id) {
        directiveIds.push({ id: attrs.id, line: lineNo });
      }
      if (name === 'step') {
        const uses = (attrs.kv.uses || '')
          .split(',')
          .map((s) => s.trim().replace(/^#/, ''))
          .filter(Boolean);
        const cites = (attrs.kv.cites || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        proofSteps.push({
          line: lineNo,
          uses,
          cites,
          proves: (attrs.kv.proves || '').trim().replace(/^#/, '') || null,
          distractor: attrs.flags.includes('distractor') || attrs.kv.distractor === 'true',
        });
      }
      continue;
    }

    // 3. Container directive closing: `:::` (pop matching colon depth)
    const closeMatch = line.match(/^\s*(:{3,})\s*$/);
    if (closeMatch) {
      const colons = closeMatch[1].length;
      if (stack.length > 0) {
        // Match innermost container with <= colons (remark-directive closes matching fence)
        const top = stack[stack.length - 1];
        if (colons === top.colons) {
          stack.pop();
        } else {
          const idx = stack.findLastIndex((item) => item.colons === colons);
          if (idx >= 0) {
            for (let k = stack.length - 1; k > idx; k--) {
              issues.push({
                rule: 'DIR-003',
                severity: 'error',
                line: stack[k].line,
                message: `Unclosed inner directive ":::${stack[k].name}" before closing "${':'.repeat(colons)}" at line ${lineNo}`,
              });
            }
            stack.splice(idx);
          }
        }
      }
      continue;
    }

    // 4. Inline directives outside inline code (`:hyp`, `:goal`, `:param`, `:cloze`, `:sidenote`)
    const lineNoInlineCode = line.replace(/`[^`\n]+`/g, '');
    for (const m of lineNoInlineCode.matchAll(INLINE_DIRECTIVE_RE)) {
      const dName = m[1];
      const attrs = parseDirectiveAttrs(m[3] || '');
      if (dName === 'hyp') {
        if (attrs.id) {
          hypotheses.push({
            id: attrs.id,
            ce: (attrs.kv.ce || '').trim() || null,
            line: lineNo,
          });
        }
      } else if (dName === 'param') {
        paramBindings.push({
          lab: (attrs.kv.lab || '').trim() || null,
          set: (attrs.kv.set || '').trim() || null,
          line: lineNo,
        });
      } else if (dName === 'cloze') {
        clozeCount++;
      }
    }
  }

  for (const unclosed of stack) {
    issues.push({
      rule: 'DIR-003',
      severity: 'error',
      line: unclosed.line,
      message: `Unclosed directive block "${':'.repeat(unclosed.colons)}${unclosed.name}"`,
    });
  }

  return { directiveIds, hypotheses, proofSteps, paramBindings, clozeCount };
}

export function lintMarkdownDocument(raw, { relPath = '<memory>', vaultRoot = null, isTemplate = false, skipStyle = false } = {}) {
  const issues = [];
  const fm = parseFrontmatterSlice(raw);
  const bodyLineOffset = fm.hasFrontmatter ? lineFromOffset(raw, fm.bodyStart) : 1;

  if (fm.error) {
    issues.push({ rule: 'YAML-001', severity: 'error', line: 1, message: `YAML parse error: ${fm.error}` });
  } else if (!fm.hasFrontmatter && !relPath.includes('SC-05')) {
    issues.push({ rule: 'YAML-002', severity: 'error', line: 1, message: 'Missing YAML frontmatter block' });
  } else if (fm.frontmatter && hasControlChars(fm.frontmatter)) {
    issues.push({
      rule: 'YAML-003',
      severity: 'error',
      line: 1,
      message: 'Control character detected in YAML frontmatter (likely LaTeX backslash inside double quotes instead of single quotes)',
    });
  }

  const kind = fm.frontmatter?.kind || '';
  const tree = mdProcessor.parse(fm.body);

  let h1Count = 0;
  const headings = [];
  const blockIds = [];
  const wikilinks = [];
  const transclusions = [];
  const typedEdges = [];
  const pythonRunnableBlocks = [];
  const mathErrors = [];
  const proseParagraphs = [];
  const labIds = new Set();

  // Track headings inside blockquotes (proof steps > ### گام ۱:) vs top-level headings
  visit(tree, (node, _idx, parent) => {
    const line = (node.position?.start?.line ?? 1) + bodyLineOffset - 1;

    if (node.type === 'heading') {
      const headingText = extractPlainText(node);
      if (node.depth === 1 && parent?.type === 'root') {
        h1Count++;
        if (EMOJI_RE.test(headingText)) {
          issues.push({ rule: 'HDG-002', severity: 'error', line, message: `Emoji forbidden in H1 heading: "${headingText}"` });
        }
      }
      if (parent?.type === 'root') {
        headings.push({ depth: node.depth, text: headingText, line });
      }
    }

    // Validate math (inline & display) via KaTeX
    if (node.type === 'inlineMath' || node.type === 'math') {
      const startOff = node.position?.start?.offset;
      const isSingleLineDoubleDollar =
        node.type === 'inlineMath' &&
        parent?.type === 'paragraph' &&
        parent.children?.length === 1 &&
        typeof startOff === 'number' &&
        fm.body.slice(startOff, startOff + 2) === '$$';
      const displayMode = node.type === 'math' || isSingleLineDoubleDollar;
      const expr = node.value || '';

      // Report #1: Check Persian digits leaked inside math
      if (PERSIAN_DIGITS_RE.test(expr)) {
        issues.push({
          rule: 'MATH-002',
          severity: 'error',
          line,
          message: 'Persian/Arabic digits detected inside LaTeX math; use ASCII digits 0-9 inside $...$',
        });
      }
      // Report #7: Check stretchy accents over Persian \text{...}
      if (/\\(?:widetilde|widehat|overline|underline)\s*\{[^}]*\\text\{[^}]*[\u0600-\u06FF]/.test(expr)) {
        issues.push({
          rule: 'MATH-004',
          severity: 'warning',
          line,
          message: 'Avoid width-dependent stretchy accents (e.g. \\widetilde) over Persian \\text{...} in KaTeX',
        });
      }
      // Report #7: Mobile 360px single-line display equation width warning
      if (displayMode && !expr.includes('\n') && !/\\begin\{(?:aligned|multline|cases|pmatrix|vmatrix|bmatrix|array|CD)\}/.test(expr) && expr.length > 110) {
        issues.push({
          rule: 'MATH-005',
          severity: 'warning',
          line,
          message: `Single-line display equation is ${expr.length} chars (>110); consider breaking with aligned/multline for 360px mobile screens`,
        });
      }

      const res = renderKatexCheck(expr, displayMode);
      if (!res.ok) {
        mathErrors.push(res.error);
        issues.push({ rule: 'MATH-001', severity: 'error', line, message: `KaTeX error: ${res.error}` });
      } else if (res.warning) {
        issues.push({ rule: 'MATH-003', severity: 'warning', line, message: res.warning });
      }
    }

    // Validate blockquotes / callouts
    if (node.type === 'blockquote' && Array.isArray(node.children) && node.children.length > 0) {
      const first = node.children[0];
      if (first?.type === 'paragraph') {
        const firstText = extractPlainText(first).trimStart();
        const calloutMatch = firstText.match(/^\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+([^\n]*))?/);
        if (calloutMatch) {
          const [, rawType] = calloutMatch;
          if (rawType !== rawType.toLowerCase()) {
            issues.push({
              rule: 'CALL-001',
              severity: 'error',
              line,
              message: `Callout type "[!${rawType}]" must be lowercase ("[!${rawType.toLowerCase()}]")`,
            });
          } else if (!VALID_CALLOUT_TYPES.has(rawType)) {
            issues.push({
              rule: 'CALL-002',
              severity: 'warning',
              line,
              message: `Non-standard callout type "[!${rawType}]"`,
            });
          }
        }
      }
    }

    // Validate GFM tables
    if (node.type === 'table' && Array.isArray(node.children) && node.children.length > 0) {
      const expectedCols = node.children[0].children?.length ?? 0;
      for (let r = 1; r < node.children.length; r++) {
        const cols = node.children[r].children?.length ?? 0;
        if (cols !== expectedCols) {
          issues.push({
            rule: 'TBL-001',
            severity: 'error',
            line: (node.children[r].position?.start?.line ?? 1) + bodyLineOffset - 1,
            message: `GFM table row has ${cols} columns, expected ${expectedCols} (likely unescaped | inside LaTeX/wikilink)`,
          });
        }
      }
    }

    // Validate fenced code blocks (geogebra, quiz, mermaid, python runnable, fletcher)
    if (node.type === 'code') {
      const lang = (node.lang || '').toLowerCase();
      const meta = (node.meta || '').toLowerCase();
      const code = node.value || '';

      if (!lang) {
        issues.push({ rule: 'CODE-001', severity: 'warning', line, message: 'Code fence missing explicit language identifier' });
      } else if (lang === 'query' || lang === 'dataview') {
        issues.push({
          rule: 'OBS-001',
          severity: 'error',
          line,
          message: `Obsidian-only block \`\`\`${lang}\`\`\` is forbidden on website`,
        });
      } else if (lang === 'geogebra' || lang === 'ggb' || lang === 'mathplot' || lang === 'microlab') {
        try {
          const parsed =
            lang === 'mathplot'
              ? parseMathPlot(code)
              : lang === 'microlab'
                ? parseMicrolab(code)
                : parseGeoGebra(code);
          if (parsed?.id) labIds.add(String(parsed.id));
          if (parsed?.filename && vaultRoot && !isTemplate) {
            const cleanFilename = path.basename(parsed.filename);
            const assetPath = path.join(vaultRoot, 'assets', 'ggb', cleanFilename);
            const zipCheck = checkGgbZipArchive(assetPath);
            if (!zipCheck.ok) {
              issues.push({ rule: 'GGB-002', severity: 'error', line, message: zipCheck.error });
            }
          }
        } catch (err) {
          issues.push({
            rule: 'GGB-001',
            severity: 'error',
            line,
            message: `GeoGebra validation failed: ${err.message || err}`,
          });
        }
      } else if (lang === 'mafs' || lang === 'jsxgraph') {
        const idMatch = code.match(/^\s*id\s*:\s*["']?([a-zA-Z0-9_-]+)["']?/m);
        if (idMatch) labIds.add(idMatch[1]);
      } else if (lang === 'quiz') {
        try {
          const q = yaml.parse(code);
          if (!q || typeof q !== 'object' || !q.prompt || !Array.isArray(q.options) || q.options.length < 2) {
            issues.push({ rule: 'QUIZ-001', severity: 'error', line, message: 'Quiz YAML must define prompt and at least 2 options' });
          } else {
            if (hasControlChars(q)) {
              issues.push({
                rule: 'QUIZ-002',
                severity: 'error',
                line,
                message: 'Control char detected in quiz YAML (use single quotes for LaTeX strings)',
              });
            }
            const correctCount = q.options.filter((o) => o && o.correct === true).length;
            if (correctCount !== 1) {
              issues.push({
                rule: 'QUIZ-003',
                severity: 'error',
                line,
                message: `Quiz must have exactly 1 option with correct: true (found ${correctCount})`,
              });
            }
          }
        } catch (err) {
          issues.push({ rule: 'QUIZ-001', severity: 'error', line, message: `Quiz YAML parse error: ${err.message}` });
        }
      } else if (lang === 'mermaid') {
        checkMermaidBlock(code, line, issues);
      } else if (lang === 'python' && meta.includes('runnable')) {
        pythonRunnableBlocks.push({ line, code });
      }
    }

    // Extract wikilinks, transclusions, typed inline links, and block IDs strictly from text nodes (safe from code/math!)
    if (node.type === 'text' && typeof node.value === 'string') {
      const val = node.value;

      // Wikilinks & transclusions with optional `{rel=..., key="val"}`
      for (const m of val.matchAll(/(!?)\[\[([^\]\n]+)\]\](?:\{([^}\n]+)\})?/g)) {
        const isEmbed = m[1] === '!';
        const inner = m[2].trim();
        const attrsRaw = m[3] || '';
        const [rawTargetAndAnchor] = inner.split('|');
        const [rawTarget, rawAnchor] = rawTargetAndAnchor.split('#');
        const target = (rawTarget || '').replace(/\\$/, '').trim();
        const anchor = (rawAnchor || '').trim();
        const entry = { target, anchor, isEmbed, line };
        if (isEmbed) transclusions.push(entry);
        else wikilinks.push(entry);

        if (attrsRaw) {
          const relMatch = attrsRaw.match(/\brel\s*=\s*([a-zA-Z0-9_-]+)/);
          if (relMatch) {
            typedEdges.push({
              target,
              rel: relMatch[1].startsWith('rel_') ? relMatch[1] : `rel_${relMatch[1]}`,
              attrs: attrsRaw,
              line,
            });
          }
        }
      }

      // Standalone block-id paragraph or trailing block-id
      const standaloneBlockId = val.match(/^\s*\^([a-zA-Z0-9-]+)\s*$/);
      if (standaloneBlockId && parent?.type === 'paragraph' && parent.children.length === 1) {
        blockIds.push({ id: standaloneBlockId[1], line });
      } else {
        const trailingBlockId = val.match(/\s+\^([a-zA-Z0-9-]+)\s*$/);
        if (trailingBlockId && parent && (parent.type === 'paragraph' || parent.type === 'listItem')) {
          blockIds.push({ id: trailingBlockId[1], line });
        }
      }
    }

    // Collect prose paragraphs for STY-001..STY-007
    if (node.type === 'paragraph' && parent?.type === 'root') {
      const txt = extractProseOnlyText(node).trim();
      if (txt) proseParagraphs.push({ text: txt, line });
    }
  });

  // Check H1 rule: UMKO v2.0 forbids duplicate # H1 in body (title renders from title_fa); legacy v1.x requires exactly 1 H1
  const schemaVer = String(fm.frontmatter?.schema_version || '');
  const isV2 = schemaVer.startsWith('2.');
  if (isV2) {
    if (h1Count > 0) {
      issues.push({
        rule: 'HDG-001',
        severity: 'error',
        line: bodyLineOffset,
        message: `UMKO v2.0 note body must not contain a duplicate # H1 heading (page title renders from title_fa; found ${h1Count})`,
      });
    }
  } else if (fm.hasFrontmatter && h1Count !== 1) {
    issues.push({
      rule: 'HDG-001',
      severity: 'error',
      line: bodyLineOffset,
      message: `Document must have exactly 1 top-level H1 heading (found ${h1Count})`,
    });
  }

  // Check Generic Directives (:::theorem, :::::proof, ::::step, :::warrant, ::::tabs, ::::split, :hyp, :param, :cloze)
  const dirInfo = scanDirectivesAndInlineSemantics(fm.body, bodyLineOffset, issues);
  for (const d of dirInfo.directiveIds) {
    blockIds.push(d);
  }

  // Check :param{lab="..."} references match a lab id on the same page
  if (!isTemplate) {
    for (const pb of dirInfo.paramBindings) {
      if (pb.lab && labIds.size > 0 && !labIds.has(pb.lab)) {
        issues.push({
          rule: 'LAB-001',
          severity: 'warning',
          line: pb.line,
          message: `Inline :param references unknown lab id "${pb.lab}" (declared labs: ${[...labIds].join(', ')})`,
        });
      }
    }
    for (const ggbExtra of lintGeoGebraBlocks(fm.body, {
      baseLine: bodyLineOffset,
      checkParamRefs: true,
    })) {
      if (ggbExtra.code === 'GGB-001' || (ggbExtra.code === 'GGB-005' && ggbExtra.message.includes('ناموجود') && labIds.size > 0)) {
        // Avoid duplicating GGB-001 (handled above) and LAB-001 (missing lab)
        continue;
      }
      issues.push({
        rule: ggbExtra.code,
        severity: ggbExtra.severity,
        line: ggbExtra.line,
        message: ggbExtra.message,
      });
    }
  }

  // Check duplicate block IDs
  const seenBlockIds = new Set();
  for (const b of blockIds) {
    if (seenBlockIds.has(b.id)) {
      issues.push({ rule: 'BLK-001', severity: 'error', line: b.line, message: `Duplicate block ID "#${b.id}"` });
    }
    seenBlockIds.add(b.id);
  }

  // Check 7 domain-aware style rules STY-001..STY-007 (skip on templates/styleguide meta docs)
  if (!isTemplate && !skipStyle) {
    runStyleRules(fm.body, proseParagraphs, kind, bodyLineOffset, issues);
  }

  return {
    relPath,
    sha256: sha256(raw),
    frontmatter: fm.frontmatter || {},
    hasFrontmatter: fm.hasFrontmatter,
    h1Count,
    headings,
    blockIds: blockIds.map((b) => b.id),
    hypotheses: dirInfo.hypotheses,
    proofSteps: dirInfo.proofSteps,
    paramBindings: dirInfo.paramBindings,
    clozeCount: dirInfo.clozeCount,
    labIds: [...labIds],
    wikilinks,
    transclusions,
    typedEdges,
    pythonRunnableBlocks,
    issues,
  };
}

function extractPlainText(node) {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(extractPlainText).join('');
  return '';
}

function extractProseOnlyText(node) {
  if (!node) return '';
  if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'inlineMath' || node.type === 'math' || node.type === 'html') {
    return ' ';
  }
  if (node.type === 'text') return node.value || '';
  if (Array.isArray(node.children)) return node.children.map(extractProseOnlyText).join('');
  return '';
}

function runStyleRules(body, proseParagraphs, kind, bodyLineOffset, issues) {
  // Strip fenced code blocks and inline code for prose-wide regex checks
  const cleanProse = body
    .replace(/^(`{3,}|~{3,})[\s\S]*?^\1\s*$/gm, '')
    .replace(/`[^`\n]+`/g, '')
    .replace(/\$\$[\s\S]*?\$\$/g, '')
    .replace(/\$[^\n$]+\$/g, '');

  // STY-001: Proof handwaving (Error in proof/solution, Warning elsewhere)
  for (const m of cleanProse.matchAll(STY_HANDWAVE_RE)) {
    issues.push({
      rule: 'STY-001',
      severity: kind === 'proof' || kind === 'solution' ? 'error' : 'warning',
      line: bodyLineOffset,
      message: `Proof handwaving phrase detected ("${m[0]}"); replace with explicit justification or theorem citation`,
    });
  }

  // STY-002: Linear lecture references (Error in atomic notes, allowed in collection)
  if (kind && kind !== 'collection' && kind !== 'remark') {
    for (const m of cleanProse.matchAll(STY_LINEAR_REF_RE)) {
      issues.push({
        rule: 'STY-002',
        severity: 'error',
        line: bodyLineOffset,
        message: `Linear non-atomic reference detected ("${m[0]}"); use explicit wikilink or frontmatter sources`,
      });
    }
  }

  // STY-003: AI opening/closing clichés
  for (const m of cleanProse.matchAll(STY_AI_CLICHE_RE)) {
    issues.push({ rule: 'STY-003', severity: 'warning', line: bodyLineOffset, message: `AI cliché phrase detected: "${m[0]}"` });
  }

  // STY-004: Promotional adjectives
  for (const m of cleanProse.matchAll(STY_PROMO_ADJ_RE)) {
    issues.push({ rule: 'STY-004', severity: 'warning', line: bodyLineOffset, message: `Promotional non-scholarly phrase: "${m[0]}"` });
  }

  // STY-005: Bureaucratic verbs rate check (hits >= 2 && rate > 6.0 / 1k words)
  const words = cleanProse.split(/\s+/).filter(Boolean);
  const wordCount = Math.max(words.length, 1);
  const burMatches = [...cleanProse.matchAll(STY_BUREAUCRATIC_RE)];
  if (burMatches.length >= 2 && (burMatches.length * 1000) / wordCount > 6.0) {
    issues.push({
      rule: 'STY-005',
      severity: 'warning',
      line: bodyLineOffset,
      message: `High bureaucratic verb rate (${burMatches.length} hits of می‌باشد/می‌گردد); prefer است/می‌شود`,
    });
  }

  // STY-006: Calqued passive «توسط» (exempting valid mathematical participles!)
  let badTavassot = 0;
  for (const m of cleanProse.matchAll(STY_PASSIVE_TAVASSOT_RE)) {
    const prevWord = (m[1] || '').replace(/[،؛.:«»()]/g, '');
    if (!STY_VALID_MATH_PARTICIPLES.has(prevWord)) {
      badTavassot++;
    }
  }
  if (badTavassot >= 2) {
    issues.push({
      rule: 'STY-006',
      severity: 'warning',
      line: bodyLineOffset,
      message: `Calqued passive "توسط" detected ${badTavassot} times; prefer active Persian voice`,
    });
  }

  // STY-007: Paragraph length > 90 words
  for (const p of proseParagraphs) {
    const pWords = p.text.split(/\s+/).filter(Boolean).length;
    if (pWords > 90) {
      issues.push({
        rule: 'STY-007',
        severity: 'warning',
        line: p.line,
        message: `Long prose paragraph (${pWords} words > 90); split for readability`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Vault Walker & Incremental Cache CLI
// ---------------------------------------------------------------------------

function walkVault(rootDir, { includeTemplates = false } = {}) {
  const results = [];
  function rec(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
        if (entry.name === 'node_modules') continue;
        if (!includeTemplates && entry.name === 'Templates') continue;
        rec(full);
      } else {
        if (entry.name.startsWith('.') || (entry.name.startsWith('_') && entry.name !== '_order.yaml')) continue;
        results.push({ full, rel });
      }
    }
  }
  rec(rootDir);
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function lintNotebookFile(raw, relPath) {
  const issues = [];
  const nb = parseJupyterNotebook(raw);
  if (!nb) {
    issues.push({ rule: 'NB-001', severity: 'error', line: 1, message: 'Invalid Jupyter notebook JSON' });
    return { relPath, sha256: sha256(raw), isNotebook: true, frontmatter: {}, issues, codeCells: [] };
  }
  const meta = extractNotebookMeta(raw);
  let rawCells = [];
  try {
    const parsedRaw = JSON.parse(raw);
    if (Array.isArray(parsedRaw?.cells)) rawCells = parsedRaw.cells;
  } catch {
    rawCells = [];
  }
  const codeCells = [];
  const cellIds = new Set();
  for (let i = 0; i < nb.cells.length; i++) {
    const cell = nb.cells[i];
    const cellId = rawCells[i]?.id ?? cell.id ?? null;
    if (cellId) {
      if (cellIds.has(cellId)) {
        issues.push({ rule: 'NB-003', severity: 'error', line: i + 1, message: `Duplicate notebook cell.id "${cellId}"` });
      }
      cellIds.add(cellId);
    }
    if (cell.cell_type === 'code') {
      codeCells.push({ index: i, id: cellId, source: cell.source || '', hasOutputs: Array.isArray(cell.outputs) && cell.outputs.length > 0 });
    }
  }
  return {
    relPath,
    sha256: sha256(raw),
    isNotebook: true,
    nbformat: nb.nbformat,
    frontmatter: meta?.frontmatter || {},
    hasFrontmatter: Object.keys(meta?.frontmatter || {}).length > 0,
    h1Count: 1,
    headings: [],
    blockIds: [],
    wikilinks: [],
    transclusions: [],
    typedEdges: [],
    pythonRunnableBlocks: codeCells.map((c) => ({ line: c.index + 1, code: c.source })),
    codeCells,
    issues,
  };
}

async function runCli() {
  const args = process.argv.slice(2);
  let targetDir = null;
  let doFix = false;
  let cacheOut = null;
  let includeTemplates = false;
  let skipStyle = false;
  let checkKatexExpr = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--fix') doFix = true;
    else if (a === '--include-templates') includeTemplates = true;
    else if (a === '--skip-style') skipStyle = true;
    else if (a === '--cache-out' && args[i + 1]) cacheOut = args[++i];
    else if (a === '--check-katex' && args[i + 1]) checkKatexExpr = args[++i];
    else if (!a.startsWith('-')) targetDir = a;
  }

  // Fast helper mode for garden-ingest-tex KaTeX hard gate (reads JSON array of {expr, displayMode} from stdin or arg)
  if (checkKatexExpr !== null) {
    const payload = checkKatexExpr === '-' ? fs.readFileSync(0, 'utf8') : checkKatexExpr;
    const items = JSON.parse(payload);
    const results = items.map((it) => ({
      expr: it.expr,
      displayMode: Boolean(it.displayMode),
      ...renderKatexCheck(it.expr, Boolean(it.displayMode)),
    }));
    process.stdout.write(JSON.stringify(results));
    return;
  }

  if (!targetDir) {
    console.error('Usage: doc_linter.mjs <vault-dir> [--fix] [--cache-out <path>] [--include-templates] [--skip-style]');
    process.exit(2);
  }

  const rootDir = path.resolve(targetDir);
  const cachePath = cacheOut ? path.resolve(cacheOut) : path.join(rootDir, '.garden-cache', 'ast-index.json');
  let prevCache = {};
  if (!doFix && fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (parsed && parsed.version === '2.0' && parsed.files) {
        prevCache = parsed.files;
      }
    } catch {
      prevCache = {};
    }
  }

  const entries = walkVault(rootDir, { includeTemplates });
  const indexFiles = {};
  let fixedFiles = 0;
  let totalErrors = 0;
  let totalWarnings = 0;

  for (const { full, rel } of entries) {
    const isTemplate = rel.startsWith('Templates/') || rel.startsWith('Templates\\');
    if (rel.endsWith('.md')) {
      let raw = fs.readFileSync(full, 'utf8');
      if (doFix && !isTemplate) {
        const beforeHash = computeProtectedAstHash(raw);
        const { fixed, editCount } = fixMarkdownDocument(raw);
        if (editCount > 0 && fixed !== raw) {
          const afterHash = computeProtectedAstHash(fixed);
          if (beforeHash !== afterHash) {
            throw new Error(`ABORTED --fix on ${rel}: protected AST hash changed!`);
          }
          fs.writeFileSync(full, fixed, 'utf8');
          raw = fixed;
          fixedFiles++;
        }
      }

      const fileHash = sha256(raw);
      let record;
      if (!doFix && prevCache[rel] && prevCache[rel].sha256 === fileHash && prevCache[rel].skipStyle === skipStyle) {
        record = prevCache[rel];
      } else {
        record = {
          ...lintMarkdownDocument(raw, { relPath: rel, vaultRoot: rootDir, isTemplate, skipStyle }),
          skipStyle,
        };
      }
      indexFiles[rel] = record;
      for (const iss of record.issues) {
        if (iss.severity === 'error') totalErrors++;
        else totalWarnings++;
      }
    } else if (rel.endsWith('.ipynb')) {
      const raw = fs.readFileSync(full, 'utf8');
      const record = lintNotebookFile(raw, rel);
      indexFiles[rel] = record;
      for (const iss of record.issues) {
        if (iss.severity === 'error') totalErrors++;
        else totalWarnings++;
      }
    }
  }

  const output = {
    version: '2.0',
    rootDir,
    fixedFiles,
    summary: {
      filesScanned: Object.keys(indexFiles).length,
      errors: totalErrors,
      warnings: totalWarnings,
    },
    files: indexFiles,
  };

  if (cacheOut) {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(output, null, 2), 'utf8');
  }
  process.stdout.write(JSON.stringify(output));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

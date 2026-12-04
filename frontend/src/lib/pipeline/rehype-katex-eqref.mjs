import { visit } from 'unist-util-visit';

const ENV_BLOCK_RE = /^\\begin\{(equation|align|gather)\}([\s\S]*?)\\end\{\1\}\s*$/;
const STARRED_ENV_RE = /^\\begin\{(?:equation|align|gather)\*\}/;
const LABEL_RE = /\\label\{([^}]+)\}/g;
const TAG_RE = /\\tag\*?\{([^}]+)\}/;
const NOTAG_RE = /\\(?:notag|nonumber)\b/;
const REF_RE = /\\(eq)?ref\{([^}]+)\}/g;

/** @param {string} rawKey */
export function sanitizeEquationId(rawKey) {
  const cleaned = rawKey
    .trim()
    .replace(/^eq[:-]?/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `eq-${cleaned || 'item'}`;
}

/**
 * Split an `align` or `gather` body on top-level `\\` row breaks (never splitting inner
 * `pmatrix`, `cases`, `aligned`, etc.).
 * @param {string} body
 * @returns {string[]}
 */
function splitTopLevelRows(body) {
  /** @type {string[]} */
  const rows = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < body.length) {
    if (body.startsWith('\\begin{', i)) {
      depth += 1;
      i += 7;
      continue;
    }
    if (body.startsWith('\\end{', i)) {
      depth = Math.max(0, depth - 1);
      i += 5;
      continue;
    }
    if (depth === 0 && body[i] === '\\' && body[i + 1] === '\\') {
      let endBreak = i + 2;
      // Consume optional vertical spacing `\\[4pt]`
      if (body[endBreak] === '[') {
        const closeBracket = body.indexOf(']', endBreak);
        if (closeBracket !== -1) endBreak = closeBracket + 1;
      }
      rows.push(body.slice(start, i));
      start = endBreak;
      i = endBreak;
      continue;
    }
    i += 1;
  }
  rows.push(body.slice(start));
  return rows;
}

/** @param {any} node @returns {string} */
function getElementText(node) {
  if (!node) return '';
  if (node.type === 'text') return String(node.value || '');
  if (Array.isArray(node.children)) return node.children.map(getElementText).join('');
  return '';
}

/** @param {any} node @param {string} value */
function setElementText(node, value) {
  node.children = [{ type: 'text', value }];
}

/** @param {any} node @returns {boolean} */
function isDisplayMathElement(node) {
  if (!node || node.type !== 'element') return false;
  const classes = Array.isArray(node.properties?.className) ? node.properties.className : [];
  return classes.includes('math-display');
}

/** @param {any} node @returns {boolean} */
function isInlineMathElement(node) {
  if (!node || node.type !== 'element') return false;
  const classes = Array.isArray(node.properties?.className) ? node.properties.className : [];
  return classes.includes('math-inline');
}

/**
 * 2-Pass SSR Equation Auto-Numbering & `\eqref` / `\ref` Linker (0 KB client JS).
 * Runs in Rehype AFTER `rehypeHeadingIds` and BEFORE `rehypeIsolatedKatex`.
 */
export function rehypeKatexEqref() {
  return (/** @type {import('hast').Root} */ tree, /** @type {any} */ file) => {
    file.data.umko ??= {};
    /** @type {Map<string, { num: string; id: string }>} */
    const labels = new Map();
    /** @type {Array<{ key: string; id: string; num: string }>} */
    const equations = [];
    let eqCounter = 0;

    /** @param {string} rawKey @param {string} num */
    function registerLabel(rawKey, num) {
      const id = sanitizeEquationId(rawKey);
      labels.set(rawKey.trim(), { num, id });
      equations.push({ key: rawKey.trim(), id, num });
      return id;
    }

    /**
     * Rewrite display math LaTeX: strip `\label`, inject `\tag{N}`, collect anchor IDs.
     * @param {string} tex
     * @returns {{ tex: string; ids: string[] }}
     */
    function transformDisplayTex(tex) {
      const trimmed = tex.trim();
      if (!trimmed || STARRED_ENV_RE.test(trimmed)) {
        // Never auto-number starred environments, but strip stray \label if present
        return { tex: tex.replace(LABEL_RE, ''), ids: [] };
      }

      /** @type {string[]} */
      const ids = [];

      const envMatch = trimmed.match(ENV_BLOCK_RE);
      if (envMatch) {
        const envName = envMatch[1];
        const envBody = envMatch[2];

        if (envName === 'align' || envName === 'gather') {
          const rows = splitTopLevelRows(envBody);
          const nextRows = rows.map((row) => {
            /** @type {string[]} */
            const rowKeys = [];
            let nextRow = row.replace(LABEL_RE, (_m, k) => {
              rowKeys.push(k);
              return '';
            });
            const hasNotag = NOTAG_RE.test(nextRow);
            const explicitTag = nextRow.match(TAG_RE);

            if (hasNotag) {
              return nextRow;
            }
            if (!nextRow.trim()) {
              return nextRow;
            }
            let num;
            if (explicitTag) {
              num = explicitTag[1];
            } else {
              eqCounter += 1;
              num = String(eqCounter);
              nextRow = `${nextRow.trimEnd()} \\tag{${num}}`;
            }
            for (const key of rowKeys) {
              ids.push(registerLabel(key, num));
            }
            return nextRow;
          });
          return {
            tex: `\\begin{${envName}}\n${nextRows.join(' \\\\\n')}\n\\end{${envName}}`,
            ids,
          };
        }

        // Unstarred `equation` environment
        /** @type {string[]} */
        const eqKeys = [];
        let nextBody = envBody.replace(LABEL_RE, (_m, k) => {
          eqKeys.push(k);
          return '';
        });
        if (NOTAG_RE.test(nextBody)) {
          nextBody = nextBody.replace(NOTAG_RE, '');
          return { tex: `\\begin{equation}${nextBody}\\end{equation}`, ids };
        }
        const explicitTag = nextBody.match(TAG_RE);
        let num;
        if (explicitTag) {
          num = explicitTag[1];
        } else {
          eqCounter += 1;
          num = String(eqCounter);
          nextBody = `${nextBody.trimEnd()} \\tag{${num}} `;
        }
        for (const key of eqKeys) {
          ids.push(registerLabel(key, num));
        }
        return { tex: `\\begin{equation}${nextBody}\\end{equation}`, ids };
      }

      // Plain `$$ ... $$` containing `\label{...}`
      if (!LABEL_RE.test(trimmed)) {
        LABEL_RE.lastIndex = 0;
        return { tex, ids };
      }
      LABEL_RE.lastIndex = 0;
      /** @type {string[]} */
      const plainKeys = [];
      let nextPlain = trimmed.replace(LABEL_RE, (_m, k) => {
        plainKeys.push(k);
        return '';
      });
      if (NOTAG_RE.test(nextPlain)) {
        nextPlain = nextPlain.replace(NOTAG_RE, '');
        return { tex: nextPlain, ids };
      }
      const explicitTag = nextPlain.match(TAG_RE);
      let num;
      if (explicitTag) {
        num = explicitTag[1];
      } else {
        eqCounter += 1;
        num = String(eqCounter);
        nextPlain = `${nextPlain.trimEnd()} \\tag{${num}}`;
      }
      for (const key of plainKeys) {
        ids.push(registerLabel(key, num));
      }
      return { tex: nextPlain, ids };
    }

    // Pass 1: auto-number & collect equation labels (defer extra-anchor splices until after traversal)
    /** @type {Array<{ container: any; extraIds: string[] }>} */
    const pendingExtraAnchors = [];

    visit(tree, 'element', (node, _index, parent) => {
      if (!isDisplayMathElement(node)) return;
      const rawTex = getElementText(node);
      const { tex: updatedTex, ids } = transformDisplayTex(rawTex);
      if (updatedTex !== rawTex) {
        setElementText(node, updatedTex);
      }
      if (ids.length > 0) {
        const container =
          parent?.type === 'element' && parent.tagName === 'pre' ? parent : node;
        container.properties ??= {};
        container.properties.id = ids[0];
        const cls = Array.isArray(container.properties.className)
          ? [...container.properties.className]
          : [];
        if (!cls.includes('umko-equation')) cls.push('umko-equation');
        container.properties.className = cls;

        if (ids.length > 1) {
          pendingExtraAnchors.push({ container, extraIds: ids.slice(1) });
        }
      }
    });

    for (const { container, extraIds } of pendingExtraAnchors) {
      visit(tree, (/** @type {any} */ candidateParent) => {
        if (!candidateParent || !Array.isArray(candidateParent.children)) return;
        const pos = candidateParent.children.indexOf(container);
        if (pos === -1) return;
        const extraAnchors = extraIds.map((extraId) => ({
          type: 'element',
          tagName: 'span',
          properties: { id: extraId, className: ['umko-eq-anchor'], ariaHidden: 'true' },
          children: [],
        }));
        candidateParent.children.splice(pos, 0, ...extraAnchors);
        return false;
      });
    }

    file.data.umko.equations = equations;

    if (labels.size === 0 && !getElementText(tree).includes('\\eqref') && !getElementText(tree).includes('\\ref')) {
      return;
    }

    /**
     * Build a clickable `<a href="#eq-...">` node (or missing-ref span).
     * @param {boolean} isEqref
     * @param {string} rawKey
     * @returns {import('hast').Element}
     */
    function buildRefNode(isEqref, rawKey) {
      const entry = labels.get(rawKey.trim());
      if (!entry) {
        return {
          type: 'element',
          tagName: 'span',
          properties: {
            className: ['umko-eqref-missing'],
            dir: 'ltr',
            title: `ارجاع معادله یافت نشد: ${rawKey.trim()}`,
          },
          children: [{ type: 'text', value: isEqref ? '(??)' : '??' }],
        };
      }
      return {
        type: 'element',
        tagName: 'a',
        properties: {
          href: `#${entry.id}`,
          className: [isEqref ? 'umko-eqref' : 'umko-ref'],
          dir: 'ltr',
        },
        children: [{ type: 'text', value: isEqref ? `(${entry.num})` : entry.num }],
      };
    }

    // Pass 2: resolve `\eqref{key}` / `\ref{key}` in prose and inline math
    visit(tree, 'element', (node, index, parent) => {
      if (isInlineMathElement(node)) {
        const raw = getElementText(node);
        const soleMatch = raw.match(/^\s*\\(eq)?ref\{([^}]+)\}\s*$/);
        if (soleMatch && parent && index !== undefined) {
          parent.children[index] = buildRefNode(Boolean(soleMatch[1]), soleMatch[2]);
          return index + 1;
        }
        if (raw.includes('\\eqref{') || raw.includes('\\ref{')) {
          const replaced = raw.replace(REF_RE, (_m, eqPrefix, key) => {
            const entry = labels.get(key.trim());
            if (!entry) return eqPrefix ? '\\text{(??)}' : '\\text{??}';
            return eqPrefix ? `\\text{(${entry.num})}` : `\\text{${entry.num}}`;
          });
          setElementText(node, replaced);
        }
        return;
      }

      // Replace `\eqref{...}` / `\ref{...}` inside ordinary prose text children
      if (['pre', 'code', 'script', 'style', 'a'].includes(node.tagName) || isDisplayMathElement(node)) {
        return 'skip';
      }
      if (!Array.isArray(node.children)) return;

      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i];
        if (child.type !== 'text' || (!child.value.includes('\\eqref{') && !child.value.includes('\\ref{'))) {
          continue;
        }
        const text = child.value;
        /** @type {any[]} */
        const parts = [];
        let lastIdx = 0;
        REF_RE.lastIndex = 0;
        /** @type {RegExpExecArray | null} */
        let m;
        while ((m = REF_RE.exec(text)) !== null) {
          if (m.index > lastIdx) {
            parts.push({ type: 'text', value: text.slice(lastIdx, m.index) });
          }
          parts.push(buildRefNode(Boolean(m[1]), m[2]));
          lastIdx = m.index + m[0].length;
        }
        if (parts.length > 0) {
          if (lastIdx < text.length) {
            parts.push({ type: 'text', value: text.slice(lastIdx) });
          }
          node.children.splice(i, 1, ...parts);
          i += parts.length - 1;
        }
      }
    });
  };
}

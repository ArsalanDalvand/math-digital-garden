/**
 * Pure, deterministic recursive-descent mathematical & boolean expression evaluator
 * for GeoGebra Hybrid Control Deck, Missions, Readouts, and MathPlot.
 * Zero `eval` / `new Function` usage.
 */

/** @type {Record<string, (...args: number[]) => number>} */
const SAFE_FUNCS = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  ceil: Math.ceil,
  floor: Math.floor,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  log: Math.log,
  ln: Math.log,
  sign: Math.sign,
  pow: Math.pow,
};

/** @type {Record<string, number>} */
const SAFE_CONSTS = {
  pi: Math.PI,
  PI: Math.PI,
  e: Math.E,
  true: 1,
  false: 0,
};

const MAX_EXPR_LEN = 400;
const MAX_TOKENS = 200;

/**
 * @typedef {{ type: 'num' | 'ident' | 'op' | 'punct', value: string | number }} Token
 */

/**
 * Tokenize a mathematical/logical expression string.
 * @param {string} expr
 * @returns {Token[]}
 */
export function tokenizeExpression(expr) {
  if (typeof expr !== 'string' || !expr.trim()) {
    throw new Error('Empty expression');
  }
  if (expr.length > MAX_EXPR_LEN) {
    throw new Error(`Expression exceeds ${MAX_EXPR_LEN} characters`);
  }
  /** @type {Token[]} */
  const tokens = [];
  let i = 0;
  const n = expr.length;

  while (i < n) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    const two = expr.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }

    if ('+-*/^<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    if ('(),'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i += 1;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(expr[i + 1]))) {
      const start = i;
      while (i < n && /[0-9.]/.test(expr[i])) i += 1;
      if (i < n && (expr[i] === 'e' || expr[i] === 'E')) {
        let j = i + 1;
        if (j < n && (expr[j] === '+' || expr[j] === '-')) j += 1;
        if (j < n && /[0-9]/.test(expr[j])) {
          i = j;
          while (i < n && /[0-9]/.test(expr[i])) i += 1;
        }
      }
      const num = Number(expr.slice(start, i));
      if (!Number.isFinite(num)) {
        throw new Error(`Invalid number literal near ${expr.slice(start, i)}`);
      }
      tokens.push({ type: 'num', value: num });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < n && /[a-zA-Z0-9_]/.test(expr[i])) i += 1;
      tokens.push({ type: 'ident', value: expr.slice(start, i) });
      continue;
    }

    throw new Error(`Unexpected character "${ch}" in expression`);
  }

  if (tokens.length === 0) throw new Error('Empty expression');
  if (tokens.length > MAX_TOKENS) throw new Error('Expression too complex');
  return tokens;
}

/** @param {number | boolean} v @returns {number} */
function toNum(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  return Number(v);
}

/** @param {number | boolean} v @returns {boolean} */
function toBool(v) {
  if (typeof v === 'boolean') return v;
  return Number(v) !== 0 && !Number.isNaN(Number(v));
}

/**
 * Evaluate a mathematical/boolean expression against a dictionary of numeric/boolean variables.
 * @param {string} expr
 * @param {Record<string, number | boolean>} [vars]
 * @returns {number | boolean}
 */
export function evaluateExpression(expr, vars = {}) {
  const tokens = tokenizeExpression(expr);
  let pos = 0;

  /** @returns {Token | undefined} */
  function peek() {
    return tokens[pos];
  }
  /** @returns {Token} */
  function consume() {
    const t = tokens[pos];
    pos += 1;
    return t;
  }

  /** @returns {number | boolean} */
  function parseOr() {
    /** @type {number | boolean} */
    let left = parseAnd();
    while (peek()?.type === 'op' && peek()?.value === '||') {
      consume();
      const right = parseAnd();
      left = toBool(left) || toBool(right);
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parseAnd() {
    /** @type {number | boolean} */
    let left = parseEquality();
    while (peek()?.type === 'op' && peek()?.value === '&&') {
      consume();
      const right = parseEquality();
      left = toBool(left) && toBool(right);
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parseEquality() {
    /** @type {number | boolean} */
    let left = parseComparison();
    while (peek()?.type === 'op' && (peek()?.value === '==' || peek()?.value === '!=')) {
      const op = String(consume().value);
      const right = parseComparison();
      const a = toNum(left);
      const b = toNum(right);
      left = op === '==' ? Math.abs(a - b) <= 1e-12 : Math.abs(a - b) > 1e-12;
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parseComparison() {
    /** @type {number | boolean} */
    let left = parseAddSub();
    while (peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(String(peek()?.value))) {
      const op = String(consume().value);
      const right = parseAddSub();
      const a = toNum(left);
      const b = toNum(right);
      if (op === '<') left = a < b;
      else if (op === '<=') left = a <= b;
      else if (op === '>') left = a > b;
      else left = a >= b;
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parseAddSub() {
    /** @type {number | boolean} */
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek()?.value === '+' || peek()?.value === '-')) {
      const op = String(consume().value);
      const right = parseMulDiv();
      left = op === '+' ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parseMulDiv() {
    /** @type {number | boolean} */
    let left = parsePower();
    while (peek()?.type === 'op' && (peek()?.value === '*' || peek()?.value === '/')) {
      const op = String(consume().value);
      const right = parsePower();
      if (op === '*') left = toNum(left) * toNum(right);
      else left = toNum(left) / toNum(right);
    }
    return left;
  }

  /** @returns {number | boolean} */
  function parsePower() {
    const base = parseUnary();
    if (peek()?.type === 'op' && peek()?.value === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(toNum(base), toNum(exp));
    }
    return base;
  }

  /** @returns {number | boolean} */
  function parseUnary() {
    if (peek()?.type === 'op' && peek()?.value === '-') {
      consume();
      return -toNum(parseUnary());
    }
    if (peek()?.type === 'op' && peek()?.value === '+') {
      consume();
      return +toNum(parseUnary());
    }
    if (peek()?.type === 'op' && peek()?.value === '!') {
      consume();
      return !toBool(parseUnary());
    }
    return parsePrimary();
  }

  /** @returns {number | boolean} */
  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error('Unexpected end of expression');

    if (tok.type === 'num') {
      consume();
      return Number(tok.value);
    }

    if (tok.type === 'punct' && tok.value === '(') {
      consume();
      const val = parseOr();
      const close = consume();
      if (!close || close.type !== 'punct' || close.value !== ')') {
        throw new Error('Expected closing parenthesis ")"');
      }
      return val;
    }

    if (tok.type === 'ident') {
      consume();
      const name = String(tok.value);

      if (peek()?.type === 'punct' && peek()?.value === '(') {
        consume();
        const fn = SAFE_FUNCS[name];
        if (!fn) throw new Error(`Unknown function "${name}"`);
        /** @type {number[]} */
        const args = [];
        if (!(peek()?.type === 'punct' && peek()?.value === ')')) {
          while (true) {
            args.push(toNum(parseOr()));
            if (peek()?.type === 'punct' && peek()?.value === ',') {
              consume();
              continue;
            }
            break;
          }
        }
        const close = consume();
        if (!close || close.type !== 'punct' || close.value !== ')') {
          throw new Error(`Expected ")" after arguments to "${name}"`);
        }
        if (args.length === 0) throw new Error(`Function "${name}" requires at least 1 argument`);
        return fn(...args);
      }

      if (Object.prototype.hasOwnProperty.call(vars, name)) {
        const val = vars[name];
        if (typeof val === 'boolean') return val ? 1 : 0;
        const num = Number(val);
        return Number.isFinite(num) ? num : Number.NaN;
      }

      if (Object.prototype.hasOwnProperty.call(SAFE_CONSTS, name)) {
        return SAFE_CONSTS[name];
      }

      return Number.NaN;
    }

    throw new Error(`Unexpected token "${String(tok.value)}"`);
  }

  const result = parseOr();
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token "${String(tokens[pos].value)}"`);
  }
  return result;
}

/**
 * Validate expression syntax and identifiers statically (for CLI & live editor linters).
 * @param {string} expr
 * @returns {{ ok: boolean, error?: string, identifiers?: string[] }}
 */
export function validateExpression(expr) {
  try {
    const tokens = tokenizeExpression(expr);
    /** @type {Record<string, number>} */
    const stubVars = {};
    /** @type {string[]} */
    const identifiers = [];

    for (let i = 0; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t.type !== 'ident') continue;
      const name = String(t.value);
      const isCall = tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(';
      if (isCall) {
        if (!SAFE_FUNCS[name]) {
          return { ok: false, error: `Unknown function "${name}"` };
        }
      } else if (!Object.prototype.hasOwnProperty.call(SAFE_CONSTS, name)) {
        if (!identifiers.includes(name)) identifiers.push(name);
        stubVars[name] = 1;
      }
    }

    evaluateExpression(expr, stubVars);
    return { ok: true, identifiers };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Format a KaTeX readout template containing `{expr}` or `{expr:.2f}` / `{expr:d}` placeholders.
 * @param {string} template
 * @param {Record<string, number | boolean>} [vars]
 * @returns {string}
 */
export function formatReadoutFormula(template, vars = {}) {
  if (typeof template !== 'string') return '';
  return template.replace(/\{([^{}]+?)(?::(\.\d+f|d))?\}/g, (full, exprRaw, fmt) => {
    const expr = String(exprRaw).trim();
    if (!expr) return full;
    const hasVar = Object.keys(vars).some((k) => new RegExp(`\\b${k}\\b`).test(expr));
    if (!fmt && !hasVar) {
      return full;
    }
    try {
      const val = toNum(evaluateExpression(expr, vars));
      if (!Number.isFinite(val)) return '\\text{—}';
      if (fmt === 'd') return String(Math.round(val));
      if (fmt && fmt.endsWith('f')) {
        const digits = Number(fmt.slice(1, -1));
        return val.toFixed(Number.isFinite(digits) ? Math.min(8, Math.max(0, digits)) : 2);
      }
      if (Number.isInteger(val)) return String(val);
      return Number(val.toFixed(3)).toString();
    } catch {
      return full;
    }
  });
}

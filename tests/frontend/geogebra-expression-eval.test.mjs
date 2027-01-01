import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  formatPlainMathText,
  formatReadoutFormula,
  validateExpression,
} from '../../frontend/src/lib/geogebra/expression-eval.mjs';

test('evaluateExpression handles arithmetic, comparisons, boolean ops, and safe math functions', () => {
  assert.equal(evaluateExpression('mode == 1 && eps <= 0.1001', { mode: 1, eps: 0.1 }), true);
  assert.equal(evaluateExpression('mode == 2 && (2 - y*y) < 0.20', { mode: 2, y: 1.35 }), true);
  assert.equal(evaluateExpression('mode == 2 && (2 - y*y) < 0.20', { mode: 2, y: 1.0 }), false);
  assert.equal(evaluateExpression('floor(1 / eps) + 1', { eps: 0.15 }), 7);
  assert.equal(evaluateExpression('abs(k - 1) <= 0.05', { k: 1.02 }), true);
  assert.equal(evaluateExpression('2^(-k)', { k: 4 }), 0.0625);
});

test('validateExpression rejects dangerous or malformed expressions without eval', () => {
  assert.equal(validateExpression('x + y > 0').ok, true);
  assert.equal(validateExpression('process.exit(1)').ok, false);
  assert.equal(validateExpression('alert(1)').ok, false);
  assert.equal(validateExpression('((1 + 2)').ok, false);
  assert.equal(validateExpression('').ok, false);
});

test('formatReadoutFormula interpolates slots cleanly while leaving plain LaTeX braces intact', () => {
  const out = formatReadoutFormula(
    '\\varepsilon = {eps:.2f} \\implies m_0 = {floor(1/eps)+1:d},\\; \\frac{1}{2N}',
    { eps: 0.15 },
  );
  assert.equal(out, '\\varepsilon = 0.15 \\implies m_0 = 7,\\; \\frac{1}{2N}');
});

test('formatPlainMathText strips raw $ delimiters and formats common LaTeX to Unicode', () => {
  assert.equal(formatPlainMathText('بستن راه فرار در $0$'), 'بستن راه فرار در 0');
  assert.equal(formatPlainMathText('به دام انداختن $I_k$ در همسایگی تنگ'), 'به دام انداختن Iₖ در همسایگی تنگ');
  assert.equal(formatPlainMathText('گوی‌های واحد $\\ell^p$'), 'گوی‌های واحد ℓᵖ');
  assert.equal(formatPlainMathText('پنجرهٔ $(2 - \\varepsilon, 2)$'), 'پنجرهٔ (2 - ε, 2)');
  assert.equal(formatPlainMathText('$G_{\\alpha_0}$ و $I_4 \\subseteq G_0$'), 'Gα₀ و I₄ ⊆ G₀');
});

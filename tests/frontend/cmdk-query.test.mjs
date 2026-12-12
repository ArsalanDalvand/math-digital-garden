import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCmdkQuery } from '../../frontend/src/lib/cmdk-query.ts';

test('parseCmdkQuery handles kind prefixes, ims: glossary mode, and symbol shortcuts', () => {
  const thm = parseCmdkQuery('thm:2.41');
  assert.equal(thm.prefix, 'thm');
  assert.equal(thm.effectiveKind, 'assertion');
  assert.equal(thm.cleanQuery, '2.41');
  assert.equal(thm.glossaryOnly, false);

  const ims = parseCmdkQuery('ims:compact');
  assert.equal(ims.prefix, 'ims');
  assert.equal(ims.glossaryOnly, true);
  assert.equal(ims.cleanQuery, 'compact');

  const sym = parseCmdkQuery('sup');
  assert.equal(sym.cleanQuery, 'sup');
  assert.ok(sym.effectiveQuery.includes('سوپرمم'));
});

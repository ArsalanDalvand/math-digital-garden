import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchSlashCommands,
  UMKO_SLASH_COMMANDS,
  umkoSlashCompletion,
} from '../../frontend/src/lib/editor-slash-commands.ts';

test('matchSlashCommands matches UMKO block and inline templates by prefix', () => {
  assert.ok(UMKO_SLASH_COMMANDS.length >= 8);
  const thm = matchSlashCommands('/thm');
  assert.equal(thm.some((c) => c.label === '/theorem'), false);
  const theorem = matchSlashCommands('/the');
  assert.ok(theorem.some((c) => c.label === '/theorem'));
  const quiz = matchSlashCommands('/qui');
  assert.ok(quiz.some((c) => c.label === '/quiz'));
});

test('umkoSlashCompletion returns CodeMirror completion items on /prefix', () => {
  const result = umkoSlashCompletion({
    explicit: false,
    matchBefore: (re) => {
      const m = re.exec('/the');
      return m ? { from: 0, to: 4, text: '/the' } : null;
    },
  });
  assert.ok(result);
  assert.equal(result.from, 0);
  assert.ok(result.options.some((o) => o.label === '/theorem'));
});

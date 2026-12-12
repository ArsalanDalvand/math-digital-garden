import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findOffsetInBlock,
  previewBlocks,
  stripMarkdownForMatch,
} from '../../frontend/src/lib/preview-blocks.mjs';

test('findOffsetInBlock maps theorem list items and directive headers without vertical drift', () => {
  const theoremBlock = [
    ':::theorem[نامساوی‌های ترتیبی در هر میدان مرتب (گزاره ۱.۱۸ رودین)]{#prop-1-18}',
    'گزاره‌های زیر در هر میدان مرتب $F$ برقرارند:',
    '* **(الف)** اگر $x > 0$، آنگاه $-x < 0$ و برعکس.',
    '* **(ب)** اگر $x > 0$ و $y < z$، آنگاه $xy < xz$.',
    '* **(پ)** اگر $x < 0$ و $y < z$، آنگاه $xy > xz$.',
    '::::',
  ].join('\n');

  const baseFrom = 420;
  const lineBOffset = baseFrom + theoremBlock.indexOf('* **(ب)**');
  const linePOffset = baseFrom + theoremBlock.indexOf('* **(پ)**');

  assert.equal(
    findOffsetInBlock(theoremBlock, baseFrom, '(ب) اگر x > 0 و y < z، آنگاه xy < xz.'),
    lineBOffset,
  );
  assert.equal(
    findOffsetInBlock(theoremBlock, baseFrom, '(پ) اگر x < 0 و y < z، آنگاه xy > xz.'),
    linePOffset,
  );
  assert.equal(
    findOffsetInBlock(theoremBlock, baseFrom, 'نامساوی‌های ترتیبی در هر میدان مرتب (گزاره ۱.۱۸ رودین)'),
    baseFrom,
  );
  assert.equal(stripMarkdownForMatch('* **(ب)** اگر $x > 0$'), '(ب) اگر x > 0');
});

test('findOffsetInBlock uses proportional fallbackFraction safely when text does not match', () => {
  const block = ':::pitfall[عنوان]\nخط اول\nخط دوم\nخط سوم\n:::';
  const baseFrom = 100;
  const offset = findOffsetInBlock(block, baseFrom, '', 0.5);
  assert.ok(offset !== null);
  assert.ok(offset > baseFrom && offset < baseFrom + block.length);

  const blocks = previewBlocks(`${block}\n\nمتن بعدی`);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].raw, block);
});

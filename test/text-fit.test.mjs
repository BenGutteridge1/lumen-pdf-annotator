import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/text-fit.ts'], bundle: true, write: false, platform: 'node', format: 'esm', target: 'es2022' });
const { textFitSegments, fitLetterSpacing } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const extents = pairs => pairs.flat();

test('words and gaps tile the whole run in order, using measured glyph edges', () => {
  // "ab cd": inserted space has no glyph (NaN); real gap is between .4 and .6.
  const segments = textFitSegments('ab cd', extents([[0, .2], [.2, .4], [NaN, NaN], [.6, .8], [.8, 1]]));
  assert.deepEqual(segments.map(({ start, end }) => [start, end]), [[0, 2], [2, 3], [3, 5]]);
  assert.deepEqual(segments.map(({ from, to }) => [+from.toFixed(3), +to.toFixed(3)]), [[0, .4], [.4, .6], [.6, 1]]);
});

test('missing, mismatched or unmeasured glyph data keeps the PDF.js layout', () => {
  assert.equal(textFitSegments('ab', undefined), null);
  assert.equal(textFitSegments('ab', [0, .5]), null);
  assert.equal(textFitSegments('a', [0, 1]), null);
  assert.equal(textFitSegments('ab cd', extents([[0, .2], [.2, .4], [NaN, NaN], [NaN, NaN], [NaN, NaN]])), null);
  assert.equal(textFitSegments('  ', extents([[NaN, NaN], [NaN, NaN]])), null);
});

test('overlapping or out-of-range glyph edges never produce negative or reversed segments', () => {
  const segments = textFitSegments('ab cd', extents([[0, .5], [.5, .7], [NaN, NaN], [.55, .9], [.9, 1.2]]));
  let previous = 0;
  for (const segment of segments) {
    assert.ok(segment.from >= previous && segment.to >= segment.from && segment.to <= 1);
    previous = segment.to;
  }
  assert.equal(segments.at(-1).to, 1);
});

test('letter spacing converts the width difference into em per character', () => {
  assert.equal(fitLetterSpacing(100, 140, 4, 100), .1);
  assert.equal(fitLetterSpacing(100, 60, 4, 100), -.1);
  assert.equal(fitLetterSpacing(100, 140, 0, 100), 0);
  assert.equal(fitLetterSpacing(Number.NaN, 140, 4, 100), 0);
});

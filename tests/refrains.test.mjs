// Checks which music counts as the same refrain and where it is heard. Run with: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const R = new Function(readFileSync(new URL('../lib/refrains.js', import.meta.url), 'utf8') + ';return Refrains;')();

// One letter for each sung measure: the same letter is the same music, and "." is a rest. at gives the printed measures.
function song(text, at = [...text].map((_, i) => i)) {
  const measures = [...text].map((_, i) => ({ start: i * 4, end: i * 4 + 4, at: at[i] }));
  const events = [...text].flatMap((c, i) => c === '.' ? [{ beat: i * 4, duration: 4, midi: null, lyric: '' }] : [{ beat: i * 4, duration: 4, midi: 60, lyric: c }]);
  return { measures, voice: { events } };
}
const borrow = ({ measures, voice }, ...own) => R.borrow(voice, measures, i => own.some(([a, b]) => a <= i && i <= b)).map(x => [x.a, x.b, x.from]);

const verses = song('abRSTUcdRSTUxRSTU', [0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
test('a refrain is heard each time it returns, after a repeat sign or printed again', () => {
  assert.deepEqual(borrow(verses, [0, 5]), [[8, 11, 2], [13, 16, 2]]);
  assert.deepEqual(borrow(verses, [13, 16]), [[2, 5, 13], [8, 11, 13]], 'also backwards');
  assert.deepEqual(borrow(verses), []);
});
test('recording it again for one verse changes that verse alone', () => {
  assert.deepEqual(borrow(verses, [0, 5], [6, 11]), [[13, 16, 2]]);
  assert.deepEqual(borrow(verses, [0, 5], [9, 9]), [[8, 8, 2], [10, 11, 4], [13, 16, 2]]);
});
test('a refrain that is only partly recorded is heard as far as it goes', () => {
  assert.deepEqual(borrow(verses, [2, 3]), [[8, 9, 2], [13, 14, 2]]);
  assert.deepEqual(borrow(verses, [2, 3], [6, 11]), [[4, 5, 10], [13, 16, 8]], 'the longest one is used');
});
test('short phrases printed twice are not a refrain, but short repeats are', () => {
  assert.deepEqual(borrow(song('aRSTbRST'), [0, 3]), []);
  assert.deepEqual(borrow(song('RSxRS', [0, 1, 2, 0, 1]), [0, 2]), [[3, 4, 0]]);
  assert.deepEqual(borrow(song('aaaaaa'), [0, 0]), [], 'one measure does not fill a row of equal ones');
});
test('rests at either end are left alone, and other words, notes, lengths or ties are other music', () => {
  assert.deepEqual(borrow(song('.RSTU.x.RSTU.'), [0, 5]), [[8, 11, 1]]);
  const change = (key, value) => { const s = song('RSTUxRSTU'); s.voice.events[6][key] = value; return borrow(s, [0, 3]); };
  assert.deepEqual(change('lyric', 'S,'), [[5, 8, 0]]);
  for (const [key, value] of [['lyric', 'other'], ['midi', 62], ['duration', 3], ['tieStart', true]]) assert.deepEqual(change(key, value), [], key);
});

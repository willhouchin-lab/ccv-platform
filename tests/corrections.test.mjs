// Checks how two versions of a score are compared. Run with: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const C = new Function(readFileSync(new URL('../lib/corrections.js', import.meta.url), 'utf8') + ';return Corrections;')();

// A score of one or more parts. Each measure is written "60 62 64 65 la", four notes of one beat and perhaps a word. A measure with fewer notes is shorter.
function score(parts, order = null) {
  const names = Object.keys(parts), bars = parts[names[0]], sung = order ? order.flatMap(r => Array.from({ length: r.b - r.a + 1 }, (_, i) => r.a + i)) : bars.map((_, i) => i);
  const split = text => ({ notes: text.split(' ').filter(x => /^\d+$/.test(x)).map(Number), word: text.split(' ').find(x => /^\D+$/.test(x)) || '' });
  let at = 0; const measures = sung.map(i => { const start = at; at += split(bars[i]).notes.length; return { start, end: at }; });
  const voices = names.map((plain, p) => { const events = sung.flatMap((i, n) => { const { notes, word } = split(parts[plain][i]); return notes.map((midi, k) => ({ beat: measures[n].start + k, duration: 1, midi, lyric: k ? '' : word })); }); return { id: p + ':1', plain, events, notes: events }; });
  return { order, voices, played: [], measures, printed: bars.map((_, i) => String(i + 1)) };
}
const bars = ['60 62 64 65 row', '60 60 60 60 boat', '67 65 64 62 gently', '72 72 67 67 down', '64 64 60 60 the', '55 57 59 60 stream', '60 64 67 72 life', '62 62 62 62 dream'];
const compare = (old, neu) => C.compare(old, neu, C.align(old, neu)), edit = (...changes) => { const out = [...bars]; for (const [i, n, ...put] of changes) out.splice(i, n, ...put); return out; };
const run = (c, a, b, keep = () => false) => C.pieces(c, '0:1', a, b, keep).map(p => [p.from, p.to, p.a, p.b]);

test('the same music carries over whole', () => {
  const c = compare(score({ S: bars }), score({ S: bars }));
  assert.deepEqual(run(c, 0, 7), [[0, 7, 0, 7]]);
});
test('changed words, notes and lengths are told apart', () => {
  const c = compare(score({ S: bars, A: bars }), score({ S: edit([1, 1, '60 60 60 60 ship'], [3, 1, '72 71 67 67 down'], [5, 1, '55 57 59 stream']), A: edit([5, 1, '55 57 59 stream']) }));
  assert.deepEqual(bars.map((_, i) => c.change('0:1', i)), ['', 'words', '', 'notes', '', 'length', '', '']);
  assert.deepEqual(bars.map((_, i) => c.change('1:1', i)), ['', '', '', '', '', 'length', '', '']);
  assert.deepEqual(run(c, 0, 7), [[0, 0, 0, 0], [2, 2, 2, 2], [4, 4, 4, 4], [6, 7, 6, 7]]);
  // A new length can never keep its old recording.
  assert.deepEqual(run(c, 0, 7, () => true), [[0, 4, 0, 4], [6, 7, 6, 7]]);
});
test('capitals and punctuation are not a change', () => {
  assert.equal(compare(score({ S: bars }), score({ S: edit([1, 1, '60 60 60 60 Boat,']) })).change('0:1', 1), '');
});
test('added and removed measures cut a recording in two', () => {
  const added = compare(score({ S: bars }), score({ S: edit([3, 0, '50 52 53 55 new', '57 58 57 58 bars']) }));
  assert.deepEqual(run(added, 1, 6), [[1, 2, 1, 2], [3, 6, 5, 8]]);
  assert.deepEqual(C.range(added, 1, 6), { a: 1, b: 8 });
  const removed = compare(score({ S: bars }), score({ S: edit([2, 1]) }));
  assert.deepEqual(run(removed, 0, 7), [[0, 1, 0, 1], [3, 7, 2, 6]]);
  assert.equal(C.range(removed, 2, 2), null);
});
test('a part keeps its recordings when another part is put before it', () => {
  const c = compare(score({ S: bars, A: bars.map(x => x.replace(/6/g, '5')) }), score({ Solo: bars.map(() => '40 40 40 40'), S: bars, A: bars.map(x => x.replace(/6/g, '5')) }));
  assert.equal(c.voices.get('0:1'), '1:1');
  assert.deepEqual(C.pieces(c, '0:1', 0, 7, () => false).map(p => [p.voice, p.a, p.b]), [['1:1', 0, 7]]);
});
test('in a song with verses, both verses follow', () => {
  const verses = [{ a: 0, b: 3, words: 1, name: 'Verse 1' }, { a: 0, b: 3, words: 2, name: 'Verse 2' }, { a: 4, b: 7, words: 1, name: '' }], old = score({ S: bars }, verses), first = score({ S: edit([2, 0, '50 52 53 55 new']) }), lines = C.align(old, first);
  const order = C.moveOrder(verses, lines, 9);
  assert.deepEqual(order.map(r => [r.a, r.b, r.words]), [[0, 4, 1], [0, 4, 2], [5, 8, 1]]);
  const c = C.compare(old, score({ S: edit([2, 0, '50 52 53 55 new']) }, order), lines);
  assert.deepEqual(run(c, 4, 11), [[4, 5, 5, 6], [6, 11, 8, 13]]);
});
test('pieces get the same id on every device', () => {
  assert.equal(C.pieceId('abc', 'v', 4), C.pieceId('abc', 'v', 4)); assert.notEqual(C.pieceId('abc', 'v', 4), C.pieceId('abc', 'v', 5)); assert.match(C.pieceId('abc', 'v', 4), /^[a-z0-9]{1,40}$/);
});

// Checks how news is dated, what becomes a link and what counts as new. Run with: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = name => readFileSync(new URL('../lib/' + name + '.js', import.meta.url), 'utf8');
const N = new Function(read('rehearsals') + read('news') + ';return News;')();

test('a post says on which day it was made', () => {
  const now = new Date(2027, 0, 2, 9), at = (...day) => new Date(...day).toISOString();
  assert.equal(N.when(at(2027, 0, 2, 0, 5), now), 'Today');
  assert.equal(N.when(at(2027, 0, 1, 23, 55), now), 'Yesterday');
  assert.equal(N.when(at(2026, 11, 30, 12), now), 'Wednesday, December 30th, 2026');
  assert.equal(N.when(at(2027, 0, 2, 12), new Date(2027, 5, 1)), 'Saturday, January 2nd');
});

test('web and mail addresses become links, and nothing else does', () => {
  const links = text => { const all = N.pieces(text); assert.equal(all.map(x => x.text).join(''), text); return all.filter(x => x.href).map(x => x.href); };
  assert.deepEqual(links('See https://a.example/x?y=1, or (www.b.example). Write to ana@c.example.'), ['https://a.example/x?y=1', 'https://www.b.example', 'mailto:ana@c.example']);
  assert.deepEqual(links('https://a.example/x_(y)'), ['https://a.example/x_(y)']);
  assert.deepEqual(links('At 7:30 p.m. javascript:alert(1) <b>no</b>'), []);
});

test('only what is unread and recent counts as new', () => {
  const now = Date.parse('2027-01-20T00:00:00Z'), post = { postedAt: '2027-01-15T00:00:00.000Z' };
  assert.equal(N.isNew(post, '', now), true);
  assert.equal(N.isNew(post, post.postedAt, now), false);
  assert.equal(N.isNew({ postedAt: '2026-12-15T00:00:00.000Z' }, '', now), false);
});

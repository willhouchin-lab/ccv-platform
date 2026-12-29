// Checks how assignments are grouped by rehearsal and what the headings say. Run with: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const R = new Function(readFileSync(new URL('../lib/rehearsals.js', import.meta.url), 'utf8') + ';return Rehearsals;')();
const said = (day, now) => R.name(day, now).join('');

test('headings say how far away a rehearsal is', () => {
  const now = '2027-01-26'; // a Tuesday
  assert.equal(said('2027-01-26', now), 'For Today (Jan 26th)');
  assert.equal(said('2027-01-27', now), 'For Tomorrow (Jan 27th)');
  assert.equal(said('2027-01-30', now), 'For This Week (Jan 30th)');
  assert.equal(said('2027-01-31', now), 'For Next Week (Jan 31st)');
  assert.equal(said('2027-02-02', now), 'For Next Week (Feb 2nd)');
  assert.equal(said('2027-02-06', now), 'For Next Week (Feb 6th)');
  assert.equal(said('2027-02-07', now), 'For Feb 7th');
  assert.equal(said('2027-01-19', now), 'For Jan 19th');
  assert.equal(said('', now), 'For Any Time');
  assert.equal(said('2027-01-03', '2026-12-29'), 'For Next Week (Jan 3rd)');
  assert.deepEqual(['2027-03-11', '2027-03-12', '2027-03-13', '2027-03-21', '2027-03-22', '2027-03-23'].map(R.date), ['Mar 11th', 'Mar 12th', 'Mar 13th', 'Mar 21st', 'Mar 22nd', 'Mar 23rd']);
});

test('the nearest rehearsal comes first, and past ones come apart', () => {
  const x = (id, rehearsal) => ({ id, rehearsal }), { ahead, over } = R.groups([x(1, '2027-02-09'), x(2), x(3, '2027-02-02'), x(4, '2027-01-19'), x(5, '2027-02-02'), x(6, '2027-01-25'), x(7, '2027-01-26')], '2027-01-26');
  assert.deepEqual(ahead.map(g => [g.day, g.list.map(x => x.id)]), [['2027-01-26', [7]], ['2027-02-02', [3, 5]], ['2027-02-09', [1]], ['', [2]]]);
  assert.deepEqual(over.map(g => g.list.map(x => x.id)), [[6], [4]]);
  assert.equal(R.today(new Date(2027, 0, 5, 23, 59)), '2027-01-05');
});

test('performances: the next one first, those without a day last, and past ones apart', () => {
  const S = new Function('Rehearsals', readFileSync(new URL('../lib/setlists.js', import.meta.url), 'utf8') + ';return Setlists;')(R), now = '2027-01-26';
  const { ahead, over } = S.sorted([{ id: 1, day: '' }, { id: 2, day: '2027-05-01' }, { id: 3, day: '2027-01-26' }, { id: 4, day: '2027-01-25' }], now);
  assert.deepEqual([ahead.map(x => x.id), over.map(x => x.id)], [[3, 2, 1], [4]]);
  assert.deepEqual(['2027-01-26', '2027-01-27', '2027-03-14', '2027-05-02'].map(d => S.when(d, now)), ['Today', 'Tomorrow', 'Sunday, March 14th', 'Sunday, May 2nd']);
});

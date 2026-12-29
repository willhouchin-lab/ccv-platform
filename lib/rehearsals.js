'use strict';
/* Assignments grouped by the rehearsal they are for. A rehearsal is a day written as 2027-02-02, always read in the calendar of the phone or computer that shows it. */
const Rehearsals = (() => {
  // Whole days since 1970, so that a change to summer time never moves a day.
  const count = day => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) / 864e5 : null; };
  const today = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  // Weeks begin on Sunday. 1 January 1970 was a Thursday.
  const week = n => Math.floor((n + 4) / 7);
  const ending = n => n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  const date = day => { const d = new Date(count(day) * 864e5); return d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }) + ' ' + d.getUTCDate() + ending(d.getUTCDate()); };
  // "Sunday, March 14th"
  const full = day => { const d = new Date(count(day) * 864e5); return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', timeZone: 'UTC' }).replace(/^(\S+) (\S+)$/, (all, a, b) => /day$/.test(a) ? a + ', ' + b : b + ', ' + a) + ' ' + d.getUTCDate() + ending(d.getUTCDate()); };
  const past = (day, now = today()) => count(day) !== null && count(day) < count(now);
  // "For Next Week (Feb 2nd)", in three pieces, because the middle one is shown in colour.
  function name(day, now = today()) {
    if (count(day) === null) return ['For ', 'Any Time', ''];
    const n = count(day), t = count(now), key = n < t ? '' : n === t ? 'Today' : n === t + 1 ? 'Tomorrow' : week(n) === week(t) ? 'This Week' : week(n) === week(t) + 1 ? 'Next Week' : '';
    return key ? ['For ', key, ' (' + date(day) + ')'] : ['For ', date(day), ''];
  }
  // The nearest rehearsal first, then whatever has no rehearsal. Those that are over come apart from the rest, the latest first.
  function groups(list, now = today()) {
    const days = new Map(); for (const x of list) { const day = count(x.rehearsal) === null ? '' : x.rehearsal; if (!days.has(day)) days.set(day, []); days.get(day).push(x); }
    const all = [...days].map(([day, list]) => ({ day, list })).sort((a, b) => (count(a.day) ?? Infinity) - (count(b.day) ?? Infinity) || 0);
    return { ahead: all.filter(g => !past(g.day, now)), over: all.filter(g => past(g.day, now)).reverse() };
  }
  return { today, date, full, past, name, groups };
})();

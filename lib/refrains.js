'use strict';
/* Music that comes back with the same notes and the same words, such as a refrain after every verse. It is recorded once and heard each time. Nothing about this is stored: it is worked out from the score and the recordings whenever they are used, so it is always up to date. */
const Refrains = (() => {
  // Printed a second time, four measures in a row have to match, so that a short phrase that happens to come twice keeps its own recording. The same printed measures, sung again after a repeat sign, only need two.
  const PRINTED_AGAIN = 4, SUNG_AGAIN = 2;
  const word = text => (text || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');

  // What a voice sings in each measure. Capitals and punctuation make no difference. How rests are written makes none either.
  function contents(voice, measures) {
    const bars = measures.map(() => []); let i = 0;
    for (const e of [...voice.events].sort((x, y) => x.beat - y.beat)) {
      while (i < measures.length - 1 && e.beat >= measures[i].end - 1e-6) i++;
      if (e.midi !== null) bars[i].push([(e.beat - measures[i].start).toFixed(3), e.duration.toFixed(3), e.midi, e.tieStart ? 1 : 0, e.tieStop ? 1 : 0, word(e.lyric)].join(' '));
    }
    return bars.map((notes, k) => ({ sung: notes.length > 0, key: (measures[k].end - measures[k].start).toFixed(3) + '|' + notes.sort().join('|') }));
  }

  // Every stretch a to b that is the same as the one that starts by measures later.
  function find(voice, measures) {
    const bars = contents(voice, measures), out = [];
    for (let by = 1; by < bars.length; by++) for (let a = 0; a + by < bars.length; a++) {
      let b = a; while (b + by < bars.length && bars[b].key === bars[b + by].key) b++;
      const next = b; b--; let from = a;
      while (b >= from && !bars[b].sung) b--; while (from <= b && !bars[from].sung) from++;
      if (b >= from) {
        const again = Array.from({ length: b - from + 1 }, (_, k) => from + k).every(i => measures[i].at === measures[i + by].at), least = again ? SUNG_AGAIN : PRINTED_AGAIN;
        if (b - from + 1 >= least && by >= least) out.push({ a: from, b, by });
      }
      if (next > a) a = next;
    }
    return out;
  }
  const known = new WeakMap();
  function runs(voice, measures) { if (!known.has(voice)) known.set(voice, find(voice, measures)); return known.get(voice); }

  // has says which measures have a recording of their own. The answer is a list of stretches a to b without one, and the measure from where the same music is recorded. The longest recording is used, and of equals the one that is sung first, so that recording one verse again changes that verse alone.
  function borrow(voice, measures, has) {
    const list = runs(voice, measures), out = [];
    const reach = (i, r, to) => { let n = 0; while (i + n < measures.length && !has(i + n) && i + n >= r.a + (to > 0 ? 0 : r.by) && i + n <= r.b + (to > 0 ? 0 : r.by) && has(i + n + to)) n++; return n; };
    for (let i = 0; i < measures.length; i++) {
      if (has(i)) continue;
      let best = null;
      for (const r of list) for (const to of [-r.by, r.by]) { const n = reach(i, r, to); if (n && (!best || n > best.n || n === best.n && i + to < best.from)) best = { n, from: i + to }; }
      if (best) { out.push({ a: i, b: i + best.n - 1, from: best.from }); i += best.n - 1; }
    }
    return out;
  }
  // The same, for a voice in which these stretches are recorded: whether a measure is heard at all.
  function heard(voice, measures, has) { const also = borrow(voice, measures, has); return i => has(i) || also.some(x => x.a <= i && x.b >= i); }
  return { borrow, heard };
})();

'use strict';
/* Corrected scores. Compares two versions of one song and finds out where every measure went, so that recordings and assignments can follow.

Both scores are given as the app reads them (see parse in index.html): written out in the order they are sung. order is a list of rows of printed measures, or null for straight through. A measure of the new version can be the same as before, or differ for one part: "words" (only the words), "notes", or "length" (the measure is longer or shorter, so an old recording cannot fit). */
const Corrections = (() => {
  const flat = (order, count) => order ? order.flatMap(r => Array.from({ length: r.b - r.a + 1 }, (_, i) => ({ at: r.a + i, words: r.words }))) : Array.from({ length: count }, (_, i) => ({ at: i, words: 1 }));
  // Every sung measure is known by its printed measure, its words, and how many times that has come before.
  function keys(score) { const seen = new Map(); return flat(score.order, score.measures.length).map(m => { const key = m.at + ' ' + m.words, n = (seen.get(key) || 0) + 1; seen.set(key, n); return { ...m, key: key + ' ' + n }; }); }
  const everyVoice = score => [...score.voices, ...score.played], round = x => Math.round(x * 1000) / 1000;

  // The same line of music in the new version, also if parts were added, moved or renamed.
  function matchVoices(old, neu) {
    const left = new Set(everyVoice(neu)), found = new Map(), take = same => { for (const v of everyVoice(old)) if (!found.has(v.id)) for (const w of left) if (same(v, w)) { found.set(v.id, w.id); left.delete(w); break; } };
    take((v, w) => v.id === w.id && v.plain === w.plain); take((v, w) => v.plain === w.plain); take((v, w) => v.id === w.id);
    return found;
  }
  // What a voice sings in each measure: notes, and words without capitals and punctuation.
  function sung(score, voice) {
    const bars = score.measures.map(() => ({ notes: [], words: [] })); let from = 0;
    const each = (e, use) => { while (from && score.measures[from].start > e.beat + 1e-6) from--; while (from < bars.length - 1 && score.measures[from].end <= e.beat + 1e-6) from++; use(from); };
    for (const n of voice.notes) each(n, i => { for (; i < bars.length && score.measures[i].start < n.beat + n.duration - 1e-6; i++) { const m = score.measures[i]; bars[i].notes.push([round(Math.max(n.beat, m.start) - m.start), round(Math.min(n.beat + n.duration, m.end) - m.start), n.midi, n.beat < m.start - 1e-6 ? 'held' : ''].join(' ')); } });
    for (const e of voice.events) { const word = (e.lyric || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); if (word) each(e, i => bars[i].words.push(round(e.beat - score.measures[i].start) + ' ' + word)); }
    for (const b of bars) b.notes.sort();
    return bars;
  }
  const lengthOf = m => round(m.end - m.start);

  // For each printed measure of the old version, its place in the new one, or -1 if it is gone. Lines the two up so that as much as possible stays the same.
  function align(old, neu) {
    const voices = matchVoices(old, neu), content = (score, name) => {
      const lines = everyVoice(score).map(v => [name(v), sung(score, v)]), out = score.printed.map(() => null);
      flat(score.order, score.measures.length).forEach((m, i) => { out[m.at] ||= new Set(['length ' + lengthOf(score.measures[i]), ...lines.flatMap(([id, bars]) => [...bars[i].notes.map(x => id + ' ' + x), ...bars[i].words.map(x => id + ' w ' + x)])]); });
      return out;
    }, before = content(old, v => voices.get(v.id) || 'gone ' + v.id), after = content(neu, v => v.id);
    const like = (x, y) => { if (!x || !y) return x === y ? .5 : 0; let same = 0; for (const t of x) if (y.has(t)) same++; return 2 * same / (x.size + y.size); };
    const n = before.length, m = after.length, best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), GAP = -.2, likes = [];
    const pair = (i, j) => 2 * likes[i][j] - .35 + (old.printed[i] === neu.printed[j] ? .02 : 0);
    for (let i = n; i >= 0; i--) { likes[i] = new Float64Array(m); for (let j = m; j >= 0; j--) { if (i < n && j < m) likes[i][j] = like(before[i], after[j]); best[i][j] = i === n ? (m - j) * GAP : j === m ? (n - i) * GAP : Math.max(pair(i, j) + best[i + 1][j + 1], GAP + best[i + 1][j], GAP + best[i][j + 1]); } }
    const to = Array(n).fill(-1); let alike = 0;
    for (let i = 0, j = 0; i < n && j < m;) { if (Math.abs(best[i][j] - pair(i, j) - best[i + 1][j + 1]) < 1e-9) { to[i] = j; alike += likes[i][j]; i++; j++; } else if (Math.abs(best[i][j] - GAP - best[i + 1][j]) < 1e-9) i++; else j++; }
    return { to, voices, alike: alike / Math.max(1, Math.min(n, m)) };
  }

  // An order that somebody set by hand, in the measures of the new version. Measures that were added go with the ones before them.
  function moveOrder(rows, { to }, count) {
    return rows.map(r => {
      const inside = to.slice(r.a, r.b + 1).filter(x => x >= 0); if (!inside.length) return null;
      const next = to.slice(r.b + 1).find(x => x >= 0);
      return { ...r, a: r.a === 0 ? 0 : inside[0], b: (next ?? count) - 1 };
    }).filter(r => r && r.b >= r.a);
  }

  // toNew and toOld translate positions along the sung order (-1: not there). change(voice, i) says how measure i of the new version differs for a voice of the new version.
  function compare(old, neu, { to, voices }) {
    const a = keys(old), b = keys(neu), places = new Map(b.map((m, i) => [m.key, i])), toOld = Array(b.length).fill(-1), turns = new Map(), times = new Map();
    b.forEach((m, i) => { if (!turns.has(m.at)) turns.set(m.at, []); turns.get(m.at).push(i); });
    const toNew = a.map((m, i) => {
      const turn = times.get(m.at) || 0; times.set(m.at, turn + 1); if (to[m.at] < 0) return -1;
      const j = places.get(m.key.replace(/^\d+/, to[m.at])) ?? turns.get(to[m.at])?.[turn] ?? -1;
      if (j < 0 || toOld[j] >= 0) return -1; toOld[j] = i; return j;
    });
    const back = new Map([...voices].map(([x, y]) => [y, x])), changes = new Map();
    for (const w of everyVoice(neu)) {
      const v = everyVoice(old).find(x => x.id === back.get(w.id)); if (!v) continue;
      const was = sung(old, v), now = sung(neu, w);
      changes.set(w.id, toOld.map((i, j) => i < 0 ? 'new' : lengthOf(old.measures[i]) !== lengthOf(neu.measures[j]) ? 'length' : was[i].notes.join() !== now[j].notes.join() ? 'notes' : was[i].words.join() !== now[j].words.join() ? 'words' : ''));
    }
    return { toNew, toOld, voices, back, change: (voice, j) => changes.get(voice)?.[j] ?? 'new', keys: b.map(m => m.key) };
  }

  // The parts of a recording of old measures a to b that can still be heard. keep(voice, i) says whether a changed measure may keep its old recording.
  function pieces(c, voice, a, b, keep) {
    const id = c.voices.get(voice), out = []; if (!id) return out;
    for (let i = a; i <= b; i++) {
      const j = c.toNew[i], kind = j < 0 ? 'new' : c.change(id, j), last = out.at(-1);
      if (kind === 'new' || kind === 'length' || kind && !keep(id, j)) continue;
      if (last && last.to === i - 1 && last.b === j - 1) { last.to = i; last.b = j; } else out.push({ voice: id, from: i, to: i, a: j, b: j });
    }
    return out;
  }
  // An assignment keeps everything between its first and last measure, also what was added there. null: all its measures are gone.
  function range(c, a, b) { const there = c.toNew.slice(a, b + 1).filter(j => j >= 0); return there.length ? { a: Math.min(...there), b: Math.max(...there) } : null; }

  // The first piece of a recording keeps its id. The others get one that comes out the same on every device.
  function pieceId(id, version, from) {
    let x = 0xdeadbeef, y = 0x41c6ce57; for (const ch of [id, version, from].join(' ')) { const c = ch.charCodeAt(0); x = Math.imul(x ^ c, 2654435761); y = Math.imul(y ^ c, 1597334677); }
    return 'p' + (x >>> 0).toString(36) + (y >>> 0).toString(36);
  }
  return { align, compare, pieces, range, moveOrder, pieceId };
})();

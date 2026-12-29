'use strict';
/* The order a song is sung in. A printed score saves paper: a repeat sign plays the same measures twice, and several verses share the same notes. Here a score is written out in full, in the order it is sung, so that the rest of the app only ever moves forward.

An order is a list of rows, each a stretch of the printed score: { a, b, words, name }. a and b are the first and last measure, counted from 0. words is the line of words to sing. name is what people call it, such as "Verse 2", and may be empty. An order of null means straight through, as printed. */
const SungOrder = (() => {
  const kids = (e, tag) => Array.from(e.children).filter(x => x.localName === tag);
  const flat = rows => rows.flatMap(r => Array.from({ length: r.b - r.a + 1 }, (_, i) => ({ at: r.a + i, words: r.words, name: r.name })));
  const ordinal = n => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

  // Programs number lines of words as "2" or, for example, "part1verse2". Words marked as a chorus belong to every verse: line 0.
  function lineOf(lyric) {
    if (/chorus|refrain/i.test(lyric.getAttribute('name') || '')) return 0;
    return Number(/(\d+)\D*$/.exec(lyric.getAttribute('number') || '')?.[1]) || 1;
  }
  const voiceOf = note => kids(note, 'voice')[0]?.textContent.trim() || '1';

  // For each part and measure: which lines of words each voice has there.
  function readLines(parts) {
    return parts.map(p => kids(p, 'measure').map(m => {
      const voices = new Map();
      for (const n of kids(m, 'note')) for (const l of kids(n, 'lyric')) {
        if (!voices.has(voiceOf(n))) voices.set(voiceOf(n), new Set());
        voices.get(voiceOf(n)).add(lineOf(l));
      }
      return voices;
    }));
  }
  // The lines of words that share the same notes between two measures. A second voice whose own words are numbered 2 is not a second verse.
  function sharedLines(lines, a, b) {
    const found = new Set();
    for (const part of lines) for (const m of part.slice(a, b + 1)) for (const set of m.values()) if (set.size > 1) for (const n of set) if (n) found.add(n);
    return found.size > 1 ? [...found].sort((x, y) => x - y) : [];
  }

  const WORDS = { ds: /^\W*(d\.?\s*s\b|dal\s+segno)/i, dc: /^\W*(d\.?\s*c\b|da\s+capo)/i, toCoda: /^\W*to\s+coda/i, fine: /^\W*fine\W*$/i };
  function readMarks(parts, count) {
    const marks = { forward: [], back: [], endings: [], stops: [], segno: null, coda: [], toCoda: null, fine: null, ds: null, dc: null };
    const first = (key, i) => { if (marks[key] === null || i < marks[key]) marks[key] = i; };
    for (const p of parts) kids(p, 'measure').slice(0, count).forEach((m, i) => {
      for (const b of kids(m, 'barline')) {
        for (const r of kids(b, 'repeat')) if (r.getAttribute('direction') === 'forward') marks.forward[i] = true; else marks.back[i] = Math.max(marks.back[i] || 2, Number(r.getAttribute('times')) || 2);
        for (const e of kids(b, 'ending')) if (e.getAttribute('type') === 'start') marks.endings[i] = (e.getAttribute('number') || '1').match(/\d+/g)?.map(Number) || [1]; else marks.stops[i] = true;
      }
      for (const s of m.querySelectorAll('sound')) {
        for (const [attribute, key] of [['dalsegno', 'ds'], ['dacapo', 'dc'], ['tocoda', 'toCoda'], ['fine', 'fine'], ['segno', 'segno']]) if (s.hasAttribute(attribute) && s.getAttribute(attribute) !== 'no') first(key, i);
        if (s.hasAttribute('coda')) marks.coda.push(i);
      }
      for (const type of m.querySelectorAll('direction-type')) for (const el of type.children) {
        if (el.localName === 'segno') first('segno', i);
        if (el.localName === 'coda') marks.coda.push(i);
        if (el.localName === 'words') for (const key in WORDS) if (WORDS[key].test(el.textContent)) first(key, i);
      }
    });
    const codas = [...new Set(marks.coda)].sort((x, y) => x - y);
    if (marks.toCoda === null && codas.length > 1) marks.toCoda = codas[0];
    marks.coda = codas.at(-1) ?? null;
    return marks;
  }

  // Works out the order from repeat signs, numbered endings, D.S., D.C., Coda and Fine, and lines of words. null: straight through.
  function suggest(root) {
    const parts = kids(root, 'part'), count = Math.max(0, ...parts.map(p => kids(p, 'measure').length)), lines = readLines(parts), marks = readMarks(parts, count);
    const jump = marks.ds ?? marks.dc, all = sharedLines(lines, 0, count - 1);
    if (!marks.back.some(Boolean) && jump === null) return all.length ? all.map((words, i) => ({ a: 0, b: count - 1, words, name: 'Verse ' + (i + 1) })) : null;

    // Each block: the passes through it, each a list of stretches. Music outside repeats has one pass.
    const blocks = [], plain = (a, b) => { if (b >= a) blocks.push([{ words: 1, name: '', runs: [[a, b]] }]); };
    const repeated = (a, bodyEnd, endings, times) => {
      const end = endings.at(-1)?.b ?? bodyEnd, verses = sharedLines(lines, a, end), most = Math.max(times, verses.length, ...endings.flatMap(e => e.nums)), passes = [];
      for (let k = 1; k <= most; k++) {
        const ending = endings.find(e => e.nums.includes(k)) || (k === most ? endings.at(-1) : endings[0]), runs = bodyEnd >= a ? [[a, bodyEnd]] : [];
        if (ending) runs.push([ending.a, ending.b]);
        passes.push({ words: verses[k - 1] ?? k, name: verses.length ? 'Verse ' + k : ordinal(k) + ' time', runs });
      }
      blocks.push(passes);
    };
    let from = 0;
    for (let i = 0; i < count; i++) {
      if (marks.forward[i] && i > from) { plain(from, i - 1); from = i; }
      if (marks.endings[i]) {
        const endings = []; let next = i;
        while (next < count && marks.endings[next]) { let b = next; while (!marks.stops[b] && !marks.back[b] && b + 1 < count && !marks.endings[b + 1]) b++; endings.push({ nums: marks.endings[next], a: next, b }); next = b + 1; }
        const signs = marks.back.slice(i, next).filter(Boolean);
        if (signs.length) { repeated(from, i - 1, endings, Math.max(...signs)); from = next; i = next - 1; continue; }
      }
      if (marks.back[i]) { repeated(from, i, [], marks.back[i]); from = i + 1; }
    }
    plain(from, count - 1);
    const walk = passes => passes.flatMap(p => p.runs.flatMap(([a, b]) => flat([{ a, b, words: p.words, name: p.name }])));
    let sung = blocks.flatMap(walk);

    if (jump !== null) {
      sung = sung.slice(0, sung.findLastIndex(m => m.at === jump) + 1);
      const target = marks.ds !== null ? Math.min(marks.segno ?? 0, jump) : 0, turn = Math.max(0, ...sung.filter(m => m.at === target).map((m, i) => i + 1)) + 1;
      const verses = sharedLines(lines, target, jump), again = { words: verses[turn - 1] ?? turn, name: verses[turn - 1] ? 'Verse ' + turn : ordinal(turn) + ' time' };
      const leave = marks.toCoda !== null && marks.coda !== null && marks.coda > marks.toCoda ? marks.toCoda : null, before = new Set(sung.map(m => m.at));
      // After the jump, repeats are not taken again.
      for (const m of blocks.flatMap(passes => walk(passes.slice(-1)))) {
        if (m.at < target || leave !== null && m.at > leave && m.at < marks.coda) continue;
        sung.push(before.has(m.at) ? { ...m, ...again } : { ...m, words: 1, name: '' });
        if (leave === null && marks.fine === m.at) break;
      }
    }
    const rows = [];
    for (const m of sung) { const last = rows.at(-1); if (last && last.b === m.at - 1 && last.words === m.words && last.name === m.name) last.b = m.at; else rows.push({ a: m.at, b: m.at, words: m.words, name: m.name }); }
    return tidy(rows, count);
  }

  // Straight through with nothing to choose is the same as no order at all. With several lines of words, one was chosen.
  const isStraight = (rows, count) => !rows || rows.length === 1 && rows[0].a === 0 && rows[0].b === count - 1 && rows[0].words === 1 && !rows[0].name;
  const tidy = (rows, count, lines = []) => lines.length < 2 && isStraight(rows, count) ? null : rows;
  const fits = (rows, count) => rows === null || Array.isArray(rows) && rows.length > 0 && rows.every(r => r.a >= 0 && r.a <= r.b && r.b < count);
  // The same measure number may only come twice if the names tell them apart.
  function clash(rows) { const seen = new Set(); for (const m of flat(rows)) { const key = m.at + ' ' + m.name.toLowerCase(); if (seen.has(key)) return m; seen.add(key); } return null; }

  // Every sung measure is known by its printed measure, its words, and how many times that has come before.
  function keys(rows) { const seen = new Map(); return flat(rows).map(m => { const key = m.at + ' ' + m.words, n = (seen.get(key) || 0) + 1; seen.set(key, n); return key + ' ' + n; }); }
  // Finds measures a to b of one order in another. A recording has to stay in one piece, so where the new order leaves it, the rest is cut off. null: its first measure is not in the new order.
  function place(from, to, a, b) {
    const source = from ? keys(from).slice(a, b + 1) : Array.from({ length: b - a + 1 }, (_, i) => a + i + ' 1 1'), target = to ? keys(to) : null;
    const find = key => { if (target) return target.indexOf(key); const [at, words, n] = key.split(' ').map(Number); return words === 1 && n === 1 ? at : -1; };
    if (!source.length) return null;
    const start = find(source[0]); if (start < 0) return null;
    let end = start; while (end - start + 1 < source.length && find(source[end - start + 1]) === end + 1) end++;
    return { a: start, b: end, whole: end - start === b - a };
  }

  // Keeps the words of one line. Where a line has no words of its own, as in a refrain printed once, the words that are there are for everyone.
  function chooseWords(copy, lines, at, words) {
    const own = lines[at] || new Map(), byVoice = new Map();
    for (const n of kids(copy, 'note')) if (kids(n, 'lyric').length) { const v = voiceOf(n); if (!byVoice.has(v)) byVoice.set(v, []); byVoice.get(v).push(n); }
    for (const [voice, notes] of byVoice) {
      const set = own.get(voice) || new Set(), has = n => kids(n, 'lyric').some(l => lineOf(l) === words), shared = Math.min(...[...set].filter(Boolean));
      const everyone = near => { const s = lines[near]?.get(voice); return !!s && !s.has(words); }, first = notes.findIndex(has), last = notes.findLastIndex(has);
      notes.forEach((n, i) => {
        const keep = first < 0 || i > last && everyone(at + 1) || i < first && everyone(at - 1) ? shared : words;
        for (const l of kids(n, 'lyric')) if (lineOf(l) !== keep && lineOf(l) !== 0) l.remove();
      });
    }
  }

  const ATTRIBUTES = ['divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose'], STATE = ['divisions', 'key', 'time', 'staves', 'clef', 'transpose'];
  const nameOf = e => e.localName + ' ' + (e.getAttribute('number') || (e.localName === 'clef' ? '1' : '')), sameAs = (x, y) => !!x && !!y && x.textContent.replace(/\s+/g, '') === y.textContent.replace(/\s+/g, '');
  // Slurs, ties and hairpins with both ends, so that one that loses an end at a jump can be left out.
  function pairs(measures) {
    const ends = new Map(), open = new Map(); let id = 0;
    measures.forEach((m, at) => { for (const e of m.querySelectorAll('slur, tied, wedge, octave-shift')) {
      const type = e.getAttribute('type'), pitch = e.localName === 'tied' ? e.closest('note')?.querySelector('pitch')?.textContent.replace(/\s+/g, '') : '', key = [e.localName, e.getAttribute('number') || '1', pitch].join(' ');
      if (type === 'stop') { const start = open.get(key); if (start) { start.to = at; ends.set(e, { ...start, stop: true }); open.delete(key); } }
      else if (type !== 'continue') { const start = { id: id++, from: at, to: null }; open.set(key, start); ends.set(e, start); }
    } });
    return ends;
  }

  // Writes the score out in the sung order. Repeat signs and jumps are gone, because they have been followed.
  function writeOut(doc, rows) {
    const out = doc.cloneNode(true), parts = kids(out.documentElement, 'part'), lines = readLines(parts), sung = flat(rows);
    parts.forEach((part, pi) => {
      const measures = kids(part, 'measure'), ends = pairs(measures), states = []; let state = new Map();
      for (const m of measures) { states.push(state); state = new Map(state); for (const at of kids(m, 'attributes')) for (const e of at.children) if (STATE.includes(e.localName)) state.set(nameOf(e), e); }
      states.push(state);
      const kept = new Set(), whole = new Map();
      for (const { id, from, to, stop } of ends.values()) if (!stop && to !== null) whole.set(id, { from, to });
      sung.forEach((m, i) => { for (const [id, p] of whole) if (p.from === m.at) { for (let j = i; j <= i + p.to - p.from && j < sung.length; j++) if (sung[j].at === p.to) { kept.add(i + ' ' + id + ' start'); kept.add(j + ' ' + id + ' stop'); break; } } });
      let now = new Map();
      const copies = sung.map((m, i) => {
        const original = measures[m.at]; if (!original) return null;
        const copy = original.cloneNode(true), marked = 'slur, tied, wedge, octave-shift', olds = original.querySelectorAll(marked);
        copy.querySelectorAll(marked).forEach((e, k) => { const end = ends.get(olds[k]); if (!end || end.to === null && !end.stop) return; if (!kept.has(i + ' ' + end.id + (end.stop ? ' stop' : ' start'))) e.remove(); });
        for (const n of copy.querySelectorAll('[id]')) n.removeAttribute('id');
        chooseWords(copy, lines[pi], m.at, m.words);
        for (const b of kids(copy, 'barline')) { const repeat = kids(b, 'repeat'); for (const e of [...repeat, ...kids(b, 'ending')]) e.remove(); if (repeat.length && !(i === sung.length - 1 && b.getAttribute('location') !== 'left')) b.remove(); }
        for (const s of copy.querySelectorAll('sound')) for (const a of ['dalsegno', 'dacapo', 'tocoda', 'fine', 'segno', 'coda']) s.removeAttribute(a);
        for (const d of kids(copy, 'direction')) if (d.querySelector('segno, coda') || Array.from(d.querySelectorAll('words')).some(w => Object.values(WORDS).some(x => x.test(w.textContent)))) d.remove();
        if (i > 0 && sung[i - 1].at !== m.at - 1) {
          /* After a jump, the clef, key and time that belong here are written again only if they differ from what was just sung. */
          const early = []; for (const e of copy.children) { if (e.localName === 'note') break; if (e.localName === 'attributes') early.push(e); }
          const said = new Set(); for (const at of early) { for (const e of [...at.children]) { said.add(nameOf(e)); if (sameAs(e, now.get(nameOf(e)))) e.remove(); } if (!at.children.length) at.remove(); }
          const missing = [...states[m.at]].filter(([k, e]) => !said.has(k) && !sameAs(e, now.get(k))).map(([, e]) => e).sort((x, y) => ATTRIBUTES.indexOf(x.localName) - ATTRIBUTES.indexOf(y.localName));
          if (missing.length) { const at = out.createElementNS(copy.namespaceURI, 'attributes'); at.append(...missing.map(e => e.cloneNode(true))); copy.prepend(at); }
        }
        now = states[m.at + 1];
        if (i < sung.length - 1 && sung[i + 1].name !== m.name && !kids(copy, 'barline').some(b => b.getAttribute('location') !== 'left')) {
          const bar = out.createElementNS(copy.namespaceURI, 'barline'), style = out.createElementNS(copy.namespaceURI, 'bar-style'); bar.setAttribute('location', 'right'); style.textContent = 'light-light'; bar.append(style); copy.append(bar);
        }
        return copy;
      });
      part.replaceChildren(...copies.filter(Boolean));
    });
    return out;
  }
  function print(doc) { const xml = new XMLSerializer().serializeToString(doc); return xml.startsWith('<?xml') ? xml : '<?xml version="1.0" encoding="UTF-8"?>\n' + xml; }

  return { suggest, flat, place, writeOut, print, tidy, fits, clash, ordinal,
    lines: root => sharedLines(readLines(kids(root, 'part')), 0, Infinity) };
})();

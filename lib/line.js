'use strict';
/* The recording screen's music: only the part that is being recorded, sliding past in one line, with about four measures in view. Where one line would be too small to read, on a phone or tablet held upright, the measures are stacked instead, with the row being sung on top. The full score is one tap away.

   Everything is drawn once at its natural size and then scaled. Places are kept in the units of that drawing: ten for each staff space. */
const Line = (() => {
  const AHEAD = 4, SMALLEST = .65, UPRIGHT = .56, LARGEST = 1.9; // Scales. At 1, the words are 22 pixels tall.
  const MEMORY = 'ccv-score-view';
  let sheet = null, loaded = null, ready = false, drawn = '', line = null, bars = [], natural = [], points = [], shift = Infinity, head = 0, view = { rows: false, scale: 1 }, last = 0;
  let full = false; try { full = localStorage.getItem(MEMORY) === 'full'; } catch {}
  const on = () => ready && !full && !choirView, box = () => $('slide');

  /* Drawing */

  async function load(next) {
    ready = false; drawn = ''; line = null; if (!window.opensheetmusicdisplay) return;
    try {
      if (!sheet) sheet = new opensheetmusicdisplay.OpenSheetMusicDisplay('own', { autoResize: false, drawTitle: false, drawComposer: false, followCursor: false, ...ONE_LINE });
      await sheet.load(plainMusic(next.drawn)); loaded = next; ready = true;
    } catch (e) { console.error(e); } // The full score is shown instead.
    turn();
  }
  // Draws the chosen part, in one line or in rows that are wide units wide. starts holds the measures that begin a row.
  function render(wide, starts = new Set(), wider = []) {
    const part = Number(voice.id.split(':')[0]), rules = sheet.EngravingRules, own = $('own');
    sheet.Sheet.Instruments.forEach((x, i) => { x.Visible = i === part; });
    // The library spreads measures with many notes very wide. Closer notes leave room for more measures, and words never touch.
    Object.assign(rules, { VoiceSpacingMultiplierVexflow: .5, VoiceSpacingAddendVexflow: 1.4, HorizontalBetweenLyricsDistance: .6, LyricsHeight: 2.2, PageTopMargin: 3, PageBottomMargin: 1, PageLeftMargin: 1, PageRightMargin: 1, RenderSingleHorizontalStaffline: !wide, NewSystemAtXMLNewSystemAttribute: !!wide });
    sheet.Sheet.SourceMeasures.forEach((m, i) => { m.printNewSystemXml = starts.has(i); m.WidthFactor = wider[i] || 1; });
    own.style.width = (wide || 1000) + 'px'; sheet.render();
    const staves = sheet.Sheet.Instruments[part].Staves.map(x => x.idInMusicSheet), svg = own.querySelector('svg'), found = new Map(), rows = new Map();
    bars = sheet.GraphicSheet.MeasureList.map((staffs, i) => {
      const own = staves.map(n => staffs[n]).filter(Boolean), m = own[0]; if (!m || !loaded.measures[i]) return null;
      const lines = own.map(x => x.ParentStaffLine), at = m.PositionAndShape, key = lines[0];
      if (!rows.has(key)) rows.set(key, { y: Math.min(...lines.map(l => l.PositionAndShape.AbsolutePosition.y + Math.min(-1, ...l.SkyLine))) * 10 - 26, end: Math.max(...lines.map(l => l.PositionAndShape.AbsolutePosition.y + Math.max(5, ...l.BottomLine))) * 10 + 10 });
      const row = rows.get(key);
      for (const e of own.flatMap(x => x.staffEntries)) { const beat = loaded.measures[i].start + e.relInMeasureTimestamp.RealValue * 4, x = e.PositionAndShape.AbsolutePosition.x * 10 + 6; if (!found.has(beat) || x < found.get(beat).x) found.set(beat, { beat, x, row }); }
      return { x: at.AbsolutePosition.x * 10, w: at.Size.width * 10, row };
    });
    points = [...found.values()].sort((a, b) => a.beat - b.beat);
    bars.forEach((b, i) => { if (!b) return; const t = document.createElementNS('http://www.w3.org/2000/svg', 'text'); t.setAttribute('x', b.x + 3); t.setAttribute('y', b.row.y + 17); t.setAttribute('class', 'number'); t.textContent = loaded.measures[i].number; svg.append(t); });
  }
  // The library packs its rows too tightly for the words, so the rows are chosen here, from how wide the measures are in one line.
  function pack(wide) { const starts = new Set(); let used = 0; natural.forEach((b, i) => { const w = b?.w || 0; if (i && used + w > wide - 2) { starts.add(i); used = head; } used += w; }); return starts; }
  const middle = list => [...list].sort((a, b) => a - b)[list.length >> 1] || 1;
  // Measures with few notes are drawn wider, so that the number of measures in view stays about the same through the song.
  function even() { const w = bars.slice(1).map(b => b?.w || 0), usual = middle(w); return [1, ...w.map(x => x && x < usual ? Math.min(2.5, usual / x) : 1)]; }
  // How wide n measures in a row usually are.
  const usually = n => { const out = []; for (let i = 1; i + n <= bars.length; i++) { const a = bars[i], b = bars[i + n - 1]; if (a && b) out.push(b.x + b.w - a.x); } return out.length ? middle(out) : bars.at(-1).x + bars.at(-1).w; };
  // Where the part first changes its clef or key. From there on, the ones that stay at the left would be wrong.
  function firstChange() {
    const doc = typeof loaded.drawn === 'string' ? new DOMParser().parseFromString(loaded.drawn, 'application/xml') : loaded.drawn, part = kids(doc.documentElement, 'part')[Number(voice.id.split(':')[0])], now = {}; let at = Infinity;
    kids(part, 'measure').forEach((m, i) => { for (const el of m.querySelectorAll('attributes > clef, attributes > key')) { const id = el.localName + (el.getAttribute('number') || ''), is = el.textContent.replace(/\s/g, ''); if (id in now && now[id] !== is || i && !(id in now)) at = Math.min(at, i); now[id] = is; } });
    return loaded.measures[at]?.start ?? Infinity;
  }
  function draw() {
    const wide = box().clientWidth; if (!wide || !voice) return;
    const id = voice.id + ' ' + wide + ' ' + innerWidth + ' ' + (innerHeight > innerWidth); if (drawn === id) return;
    try {
      if (line !== voice.id || view.rows) { render(0); natural = bars; render(0, undefined, even()); line = voice.id; const first = points[0]?.x || 100; head = Math.max(60, first - 40); shift = firstChange(); view.four = usually(AHEAD); view.one = Math.max(...natural.map(b => b?.w || 0)); }
      const one = wide / (head + view.four); view.rows = one < UPRIGHT && innerHeight > innerWidth;
      if (view.rows) { view.scale = Math.min(.8, Math.max(SMALLEST, wide / (view.one + head))); render(wide / view.scale, pack(wide / view.scale)); }
      else view.scale = Math.min(LARGEST, Math.max(SMALLEST, one));
      fit(); drawn = id;
    } catch (e) { console.error(e); ready = false; turn(); return; }
    mark(); place(last, true);
  }
  // From the left edge to the usual place of the marker: the clef, and some room for the marker to move in.
  const margin = (scale, wide) => head * scale + Math.max(wide * .055, 42) + 12;
  function fit() {
    const svg = $('own').querySelector('svg'), s = view.scale, whole = svg.viewBox.baseVal, end = bars.filter(Boolean).at(-1), top = view.rows ? 0 : end.row.y, wide = view.rows ? whole.width || svg.clientWidth : end.x + end.w + 12, high = end.row.end - top;
    svg.setAttribute('viewBox', [0, top, wide, high].join(' ')); svg.setAttribute('width', wide * s); svg.setAttribute('height', high * s); svg.style.width = wide * s + 'px'; svg.style.height = high * s + 'px'; $('own').style.width = wide * s + 'px';
    view.top = top; view.high = high * s; view.wide = wide * s;
    box().classList.toggle('rows', view.rows); box().parentNode.style.height = view.rows ? '' : view.high + 'px';
    const pin = $('pin'); pin.replaceChildren(); pin.hidden = true;
    if (!view.rows) { const copy = svg.cloneNode(true); for (const t of copy.querySelectorAll('.number')) t.remove(); copy.setAttribute('viewBox', [0, top, head, high].join(' ')); copy.setAttribute('width', head * s); copy.style.width = head * s + 'px'; pin.append(copy); }
  }

  /* Following */

  function pointAt(beat) { let a = 0, b = points.length - 1; while (a < b) { const m = a + b + 1 >> 1; if (points[m].beat <= beat + 1e-6) a = m; else b = m - 1; } return a; }
  // Where the marker is, between one note and the next, in units.
  function spot(beat) {
    const i = pointAt(beat), p = points[i], q = points[i + 1], end = q && q.row === p.row ? q : { beat: q ? q.beat : loaded.measures.at(-1).end, x: Math.max(...bars.filter(b => b && b.row === p.row).map(b => b.x + b.w)) };
    return { x: beat <= p.beat ? p.x : p.x + (end.x - p.x) * Math.min(1, (beat - p.beat) / (end.beat - p.beat || 1)), row: p.row };
  }
  // Quick notes take more room than long ones, so music that followed the marker exactly would rush through them. The line slides at the average pace of the measures around the marker, and the marker makes up the difference.
  function glide(beat) { const m = barAt(beat, loaded.measures), reach = m.end - m.start || 4, end = loaded.measures.at(-1).end, n = 48; let sum = 0; for (let k = 0; k <= n; k++) sum += spot(Math.max(0, Math.min(end, beat - reach + 2 * reach * k / n))).x; return sum / (n + 1); }
  function place(beat, redrawn = false) {
    last = beat; if (!points.length || !drawn) return;
    const s = view.scale, b = box(), m = spot(beat), x = m.x * s, idle = mode === 'idle', marker = $('now');
    marker.style.transform = 'translateX(' + (x - 13) + 'px)'; marker.style.top = (m.row.y - view.top) * s + 'px'; marker.style.height = (m.row.end - m.row.y) * s + 'px';
    if (view.rows) {
      const top = (m.row.y - view.top) * s, seen = top >= b.scrollTop - 1 && top + (m.row.end - m.row.y) * s <= b.scrollTop + b.clientHeight + 1;
      if (idle && !redrawn ? !seen : Math.abs(b.scrollTop - top) > 1 && view.to !== top || redrawn) { view.to = top; b.scrollTo({ top, behavior: idle || redrawn || calm.matches ? 'instant' : 'smooth' }); }
      return;
    }
    const left = margin(s, b.clientWidth), pinned = head * s;
    // While nothing plays, the music stays where somebody has moved it, as long as the marker is in view.
    if (idle && !redrawn && x > b.scrollLeft + pinned + 10 && x < b.scrollLeft + b.clientWidth - 40) { pin(); return; }
    let to = calm.matches || idle ? spot(barAt(beat, loaded.measures).start).x * s - left : glide(beat) * s - left;
    if (!calm.matches) to = Math.min(to, x - pinned - 20);
    b.scrollLeft = Math.max(0, to); pin();
  }
  function pin() { $('pin').hidden = view.rows || box().scrollLeft < 2 || last >= shift - 1e-6; }
  function follow(beat) { if (!on()) return; draw(); place(beat); }

  /* The chosen measures are lit up. While recording, the others are pale: they are only there to read on. */
  function mark() {
    if (!on() || !score || score !== loaded || !drawn) return;
    const r = range(), s = view.scale, out = [], add = (i, name) => { const b = bars[i], open = out.at(-1); if (!b) return; if (open && open.row === b.row && open.name === name) open.w = b.x + b.w - open.x; else out.push({ x: b.x, w: b.w, row: b.row, name }); };
    bars.forEach((b, i) => { if (i >= r.a && i <= r.b) add(i, 'lit'); else if (mode === 'record') add(i, 'pale'); });
    if (mode === 'record') out.forEach((o, i) => { if (o.name === 'pale' && out[i + 1]?.row !== o.row) o.w += 14; }); // Up to the edge, where a tie or a hyphen can stick out.
    $('spots').replaceChildren(...out.map(o => { const el = element('i', '', { className: o.name }); Object.assign(el.style, { left: o.x * s + 'px', width: o.w * s + 'px', top: (o.row.y - view.top) * s + 'px', height: (o.row.end - o.row.y) * s + 'px' }); return el; }));
  }
  function measureAt(e) { const b = $('own').getBoundingClientRect(), x = (e.clientX - b.left) / view.scale, y = (e.clientY - b.top) / view.scale + view.top; return bars.findIndex(p => p && x >= p.x && x <= p.x + p.w && y >= p.row.y && y <= p.row.end); }

  /* One line or the full score */

  // Shows the chosen one of the two. The full score is only drawn while it is shown.
  function turn() {
    const own = on(); $('line').hidden = !own; $('sheet').hidden = own; $('score').classList.toggle('one', own);
    $('scoreView').hidden = !ready; $('scoreView').textContent = full ? 'Show one line' : 'Show full score';
    if (own) { draw(); mark(); } else drawFull();
  }
  function controls() {
    const recording = mode === 'record'; $('scoreView').disabled = mode !== 'idle' || busy;
    // On a phone, everything but the music and the Stop button steps aside while somebody sings.
    const taking = recording && on(); if ($('workspace').classList.toggle('taking', taking) !== document.body.classList.contains('taking')) { document.body.classList.toggle('taking', taking); if (on()) { draw(); if (!taking) place(last, true); } }
    mark();
  }
  function wire() {
    $('scoreView').onclick = () => { full = !full; try { localStorage.setItem(MEMORY, full ? 'full' : 'line'); } catch {} turn(); show(shownBeat); };
    box().onscroll = () => { if (on() && !view.rows) pin(); };
    new ResizeObserver(() => { if (on()) draw(); }).observe(box());
  }
  return { on, load, follow, mark, controls, wire, measureAt };
})();

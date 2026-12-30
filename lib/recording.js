'use strict';
/* The recording screen: the parts, the strip of measures, listening, and the list of recordings.

   The strip has one box for every measure in the order the song is sung. The first and last measure are chosen by tapping them, on the strip or in the score. The two menus behind it (from, to) hold the choice, and appear for people who use the keyboard. */
const Desk = (() => {
  const LONGEST = 8; // How many measures "Next" suggests at once.
  let first = null, cells = [], drawn = null, places = [], now = -1;
  const idle = () => !!score && !busy && mode === 'idle', last = () => score.measures.length - 1;
  const inside = (r, i) => r.a <= i && i <= r.b;

  /* What is recorded */

  // For each measure of a part: rec (recorded), same (heard, because the same refrain is recorded elsewhere), rest (nothing to sing) or nothing. For one of two voices, other says that only somebody else is recorded there.
  function states(v, line = '') {
    const all = heard(v), silent = m => !v.notes.some(n => n.beat < m.end - 1e-6 && n.beat + n.duration > m.start + 1e-6);
    return score.measures.map((m, i) => recordedAt(i, all, line) || (silent(m) ? 'rest' : ''));
  }
  function drawParts() {
    for (const b of $('voices').children) {
      const v = score.voices.find(v => v.id === b.dataset.voice), { done, of } = measuresDone(v), bar = element('i'), all = states(v), stops = [];
      b.querySelector('small').dataset.icon = 'check'; if (done < of || !done) delete b.querySelector('small').dataset.icon; b.querySelector('small').textContent = !done ? 'Not recorded yet' : (done >= of ? 'All recorded' : done + ' of ' + of + ' measures') + (hasTwo(v, heard(v)) ? ' · 2 voices' : '');
      all.forEach((s, i) => { const colour = s === 'rec' || s === 'same' ? 'var(--done)' : 'var(--left)'; stops.push(colour + ' ' + i / all.length * 100 + '% ' + (i + 1) / all.length * 100 + '%'); });
      bar.style.background = 'linear-gradient(90deg,' + stops.join() + ')'; b.querySelector('i')?.remove(); b.append(bar);
    }
  }
  // One voice, or the lower or upper one of two. A part without recordings has nothing yet that a second singer could join.
  // Most parts have one voice, so the choice stays away until somebody asks for it or a second voice is there.
  const joined = new Set(), partKey = () => scoreKey + ':' + voice.id;
  function drawLines() {
    const line = lineNow(), any = takesOf(voice).length > 0, open = any && (joined.has(partKey()) || !!line || takesOf(voice).some(t => t.line)); $('lines').hidden = !open; $('twoVoices').hidden = !any || open || mode !== 'idle';
    for (const b of $('lines').children) b.setAttribute('aria-pressed', String(b.dataset.line === line));
  }
  function addVoice() { if (!idle()) return; joined.add(partKey()); drawLines(); $('lines').lastElementChild.previousElementSibling.focus({ preventScroll: true }); say('Choose who sings next: the lower or the upper voice.'); }
  function pickLine(line) { if (!idle()) return; linePicks.set(scoreKey + ':' + voice.id, line); say(!line ? 'The next recording is of one voice.' : 'The next recording is of the ' + LINE_NAMES[line] + '. The other voice stays.'); draw(); renderMonitor(); controls(); }
  function drawStrip() {
    const box = $('measures'), r = range();
    if (drawn !== score) {
      drawn = score; now = -1; cells = []; box.replaceChildren(); let group = null;
      score.measures.forEach((m, i) => {
        if (!group || m.verse !== group.verse) { group = { verse: m.verse, el: element('div', '', { className: 'verse' }), row: element('div', '', { className: 'cells' }), size: 0 }; if (score.order) group.el.append(element('span', m.verse || ' ')); group.el.append(group.row); box.append(group.el); }
        const cell = element('b'); cell.append(element('i', m.number)); cell.dataset.i = i; cells.push(cell); group.row.append(cell); group.el.style.flexGrow = ++group.size;
      });
    }
    const all = states(voice, lineNow());
    cells.forEach((cell, i) => { cell.className = [all[i], inside(r, i) && 'on', i === now && 'now', i === r.a && 'start', i === r.b && 'end'].filter(Boolean).join(' '); });
    const waiting = first !== null, name = score.measures[r.a];
    $('measureHint').textContent = waiting ? capital(measuresText([{ a: first, b: first }])) + ' is chosen. Now tap the last one.' : 'Tap the first and last measure to record.';
    if (!waiting) $('measureHint').append(element('span', (all.includes('rec') ? ' Blue is recorded.' : '') + (all.includes('same') ? ' Light blue is the same refrain.' : '') + (all.includes('other') ? ' Underlined has only the other voice.' : '')));
    const n = next(); $('nextGap').hidden = !n; if (n) { const say = n.voice ? 'Next part: ' + partName(n.voice) : 'Next: ' + measuresText([n]); $('nextGap').textContent = n.voice ? say : 'Next: ' + (name.verse === score.measures[n.a].verse ? '' : score.measures[n.a].verse && score.measures[n.a].verse + ', ') + score.measures[n.a].number + (n.a === n.b ? '' : '–' + score.measures[n.b].number); $('nextGap').setAttribute('aria-label', say); }
  }
  function reveal(i, smooth = true) {
    const box = $('measures'), cell = cells[i]; if (!cell || box.scrollWidth <= box.clientWidth) return;
    const c = cell.getBoundingClientRect(), b = box.getBoundingClientRect(); if (c.left < b.left + 10 || c.right > b.right - 10) box.scrollBy({ left: c.left - b.left - b.width * .25, behavior: smooth && !calm.matches ? 'smooth' : 'instant' });
  }
  // Follows the music while it plays.
  function follow(beat) {
    if (drawn !== score) return;
    const i = mode === 'idle' ? -1 : score.measures.findIndex(m => beat < m.end - 1e-7); if (i === now) return;
    cells[now]?.classList.remove('now'); now = i; if (i >= 0) { cells[i].classList.add('now'); reveal(i); }
  }

  /* Choosing measures */

  function set(a, b) { $('from').value = a; $('to').value = b; rangeChanged(); }
  function tap(i) {
    if (!idle() || !(i >= 0)) return;
    if (first === null) { first = i; set(i, i); } else { const a = Math.min(first, i), b = Math.max(first, i); first = null; set(a, b); }
  }
  // Chosen in another way, so the next tap starts again.
  function picked() { first = null; }
  // What to record next: the first measures after the chosen ones that nobody has recorded, or else another part.
  function gap(v, after = -1) {
    const all = states(v, v === voice ? lineNow() : ''), has = i => all[i] === 'rec' || all[i] === 'same', open = unrecorded(v, score.measures, 0, last(), has);
    const later = open.filter(x => x.b > after).map(x => ({ a: Math.max(x.a, after + 1), b: x.b })).filter(x => unrecorded(v, score.measures, x.a, x.b, has).length), x = later[0] || open[0]; if (!x) return null;
    let a = x.a, b = x.b; while (all[a] === 'rest') a++;
    for (let i = a; i < b; i++) if (score.measures[i + 1].verse !== score.measures[a].verse) b = i;
    if (b - a + 1 > LONGEST + 2) b = a + LONGEST - 1; while (all[b] === 'rest' && b > a) b--;
    return { a, b };
  }
  function next() {
    const r = range(), mine = gap(voice, r.b); if (!takesOf(voice).length) return null;
    if (mine) return mine.a === r.a && mine.b === r.b ? null : mine;
    const other = score.voices.find(v => v !== voice && gap(v)); return other ? { voice: other } : null;
  }
  function goNext() { const n = idle() && next(); if (!n) return; first = null; if (n.voice) { select(n.voice); const g = gap(voice); set(g.a, g.b); } else set(n.a, n.b); say(''); $('record').focus({ preventScroll: true }); }
  // A song opens where its recording left off.
  function begin() { first = null; undo = null; if (where !== 'chosen') setWhere('chosen'); const g = gap(score.voices[0]); $('from').value = g ? g.a : 0; $('to').value = g ? g.b : Math.min(LONGEST - 1, last()); }

  /* The chosen measures in the score */

  // Where each measure is on the page, in pixels. The notation library measures in tenths of a staff space.
  function measure() {
    places = []; if (choirView) return;
    try {
      const unit = 10 * osmd.zoom;
      places = osmd.GraphicSheet.MeasureList.map(row => {
        const m = row.find(Boolean), lines = m?.ParentMusicSystem?.StaffLines; if (!lines?.length) return null;
        const at = m.PositionAndShape, top = lines[0].PositionAndShape.AbsolutePosition.y, bottom = lines.at(-1).PositionAndShape.AbsolutePosition.y + 4;
        return { x: at.AbsolutePosition.x * unit, w: at.Size.width * unit, y: (top - 2.5) * unit, h: (bottom - top + 5) * unit };
      });
    } catch (e) { console.warn(e); }
    mark();
  }
  function mark() {
    if (Line.on()) { Line.mark(); return; }
    const r = score && range(), out = [];
    if (r) for (let i = r.a; i <= r.b; i++) { const p = places[i], line = out.at(-1); if (!p) continue; if (line && line.y === p.y) line.w = p.x + p.w - line.x; else out.push({ ...p }); }
    $('marks').replaceChildren(...out.map(p => { const el = element('i'); Object.assign(el.style, { left: p.x + 'px', top: p.y + 'px', width: p.w + 'px', height: p.h + 'px' }); return el; }));
  }
  function measureAt(e) { const box = $('sheet').getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top; return places.findIndex(p => p && x >= p.x && x <= p.x + p.w && y >= p.y - 12 && y <= p.y + p.h + 12); }

  /* Listening: one button, and a choice of the notes, the chosen part or everyone */

  let listen = 'part', where = 'chosen';
  const PLAYING = ['reference', 'guide', 'mix'], playing = () => PLAYING.includes(mode);
  function scope() { const r = range(); return where === 'chosen' ? r : span(where === 'on' ? r.a : 0, last()); }
  function plan(who) {
    const s = scope(), p = mixPlan(who === 'part' ? voice : null, s); if (p.error) return p;
    const z = where === 'chosen' ? s.b : p.z; return { ...p, a: s.a, z, start: s.start, end: score.measures[z].end };
  }
  const able = who => who === 'notes' || (who === 'part' ? [voice] : score.voices).filter(v => clipped(heard(v), scope()).length).length > (who === 'part' ? 0 : 1);
  // The last choice, wherever there is something recorded to hear. Otherwise the notes.
  const choice = () => able(listen) ? listen : listen === 'all' && able('part') ? 'part' : 'notes';
  function hearIt() {
    if (playing()) { stop(); say('Stopped.'); return; }
    if (!idle()) return;
    const who = choice(); if (who === 'notes') { void playNotes(); return; }
    const p = plan(who); if (p.error) { say(p.error); return; }
    void playBack(who === 'part' ? 'guide' : 'mix', p, say, 'Playing ' + (who === 'part' ? partName(voice) : 'everyone') + ', ' + measuresText([{ a: p.a, b: p.z }]) + '.');
  }
  async function playNotes() {
    try { $('audio').pause(); busy = true; controls(); await context(); if (volume(PIANO)) await pianoWithin(4000); mode = 'reference'; busy = false; controls(); startNotes(); say('Playing the notes of ' + partName(voice) + '.'); }
    catch (e) { busy = false; stop(); say(e.message); }
  }
  function startNotes() { silence(); const r = scope(); show(r.start, true); schedule(r, bpm() * mixRate, null, true, [], volume(PIANO)); tick(); }
  function choose(who) { const on = playing(); if (on) stop(); listen = who; controls(); if (on) hearIt(); }
  function setWhere(value) { where = $('listenWhere').value = value; controls(); }
  function drawListen() {
    const ready = idle(), on = playing(), who = score ? choice() : 'notes';
    $('mixPlay').textContent = on ? 'Stop' : 'Listen'; $('mixPlay').dataset.icon = on ? 'stop' : 'play'; $('mixPlay').disabled = !on && !ready;
    for (const b of $('listenTo').children) { const k = b.dataset.who; b.setAttribute('aria-pressed', String(k === who)); b.disabled = !score || !able(k) || !(ready || on); if (k === 'part' && voice) b.textContent = partName(voice); if (k === 'all') b.hidden = !score || score.voices.length < 2; }
    $('mixSpeed').disabled = $('mixLoop').disabled = $('mixHear').disabled = !(ready || on); $('listenWhere').disabled = !ready;
    const two = !!voice && hasTwo(voice, heard(voice)); $('blendBox').hidden = !two; $('blend').value = blend; $('blend').disabled = !(ready || on);
    $('mixHearBox').hidden = who !== 'all' || new Set(allTakes().map(t => t.v)).size < 2;
    const tone = score ? toneNow() : {}; for (const id of ['tune', 'echo']) { $(id).value = tone[id] || 'off'; $(id).disabled = !(ready || on); }
    const text = [$('listenWhere').selectedOptions[0].text, ...(mixRate === 1 ? [] : [Math.round(mixRate * 100) + '%']), ...(mixLoop ? ['repeating'] : []), ...(two && blend !== 'both' ? [BLENDS.find(([way]) => way === blend)[1].toLowerCase()] : []), ...(tone.tune in Sound.TUNING ? ['pitch'] : []), ...(tone.echo in ECHO ? ['echo'] : [])].join(', '); $('listenSummary').textContent = text;
  }

  /* After a recording: the one before it can come back, so that both can be compared */

  let undo = null;
  const fresh = t => ({ ...t, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), changed: Date.now() });
  const find = t => takesOf(score.voices.find(v => v.id === t.v.id)).find(x => (x.id || '') === (t.id || ''));
  // Stores a new recording, and remembers what it covers.
  function recorded(t, key) {
    const before = takesOf(t.v), all = [...before, t], was = pieces(before), now = pieces(all), on = new Set(now.map(p => p.take)), at = (list, i) => list.filter(p => inside(p.r, i)).map(p => p.take);
    // A second voice joins the first one, and covers nothing.
    let over = false; for (let i = t.r.a; i <= t.r.b; i++) if (at(was, i).some(x => !at(now, i).includes(x))) over = true;
    if (listen === 'notes') listen = 'part';
    undo = { key, order: score.order, take: t, older: before.filter(x => !on.has(x)), over, back: false, ready: addTake(t, key) };
  }
  function drawUndo() { const u = undo && undo.key === scoreKey && undo.take.v.id === voice?.id && range().a <= undo.take.r.b && range().b >= undo.take.r.a && sameOrder(undo.order, score.order) && (undo.back || find(undo.take)) ? undo : null; $('swapTake').hidden = !u; if (u) $('swapTake').textContent = !u.over ? 'Remove this recording' : u.back ? 'Use the new one' : 'Bring back the earlier one'; $('swapTake').disabled = !idle(); }
  async function swap() {
    const u = undo; if (!u || !idle()) return;
    if (!u.over) { const t = find(u.take); if (t) await removeTake(t); if (!find(u.take)) undo = null; controls(); return; }
    busy = true; controls(); await u.ready; const v = score.voices.find(v => v.id === u.take.v.id);
    if (!u.back) {
      const t = find(u.take), back = u.older.map(x => fresh({ ...x, v }));
      setTakes(v, [...takesOf(v).filter(x => x !== t), ...back].sort((a, b) => (a.made || 0) - (b.made || 0)));
      let kept = true; for (const x of back) kept = await saveLocally(x, u.key) && kept;
      if (kept) { Team.forget(u.key, [t]); await forgetTake(t, u.key); }
      u.back = true; say('The earlier recording is back.');
    } else { u.take = fresh({ ...u.take, v, made: Date.now() }); await addTake(u.take, u.key); u.back = false; say('The new recording is in place.'); }
    busy = false; Team.soon(); loadTake(); controls();
  }

  /* The list of recordings: timing, copies and removing */

  const NUDGE = 10; let checking = null;
  const tell = text => { $('timingStatus').textContent = text; };
  function check(t) {
    if (mode === 'alignment') { const same = checking === t; stop(); tell('Stopped.'); if (same) return; }
    if (!idle()) return;
    const p = mixPlan(null, t.r); if (p.error) { tell(p.error); return; }
    checking = t; void playBack('alignment', { ...p, a: t.r.a, z: t.r.b, start: t.r.start, end: t.r.end }, tell, 'Playing ' + measuresText([t.r]) + ' with every part, at full speed.');
  }
  // A recording that was made for one voice, and now has a second one beside it.
  function stands(t) { if (t.line) return ''; const all = pieces(takesOf(t.v)), p = all.find(p => p.take === t); if (p) for (let i = p.r.a; i <= p.r.b; i++) { const line = lineAt(p, i, all); if (line) return line; } return ''; }
  // For a recording that was made with the wrong choice.
  function relabel(t, line) { if (!idle()) return; if (line) t.line = line; else delete t.line; t.changed = Date.now(); undo = null; void saveLocally(t, scoreKey).then(() => Team.soon()); loadTake(); controls(); tell(takeName(t) + ', ' + measuresText([t.r]) + ': changed.'); }
  function card(t) {
    const name = takeName(t), own = measuresText([t.r]), title = name + ', ' + own, parts = pieces(takesOf(t.v)).filter(p => p.take === t), whole = parts.length === 1 && parts[0].r.a === t.r.a && parts[0].r.b === t.r.b;
    const box = element('div', '', { className: 'take-card' }), bar = element('div', '', { className: 'bar' }), text = element('div'), play = iconed(element('button', 'Listen'), 'play');
    text.append(element('strong', title), element('p', (t.made ? day(t.made) + ' · ' : '') + t.b + ' BPM' + (whole ? '' : parts.length ? '. Heard in ' + measuresText(parts.map(p => p.r)) + ' only, because a newer recording covers the rest' : '. Not heard, because newer recordings cover it') + (stands(t) ? '. Heard as the ' + LINE_NAMES[stands(t)] + ' beside the other singer' : '') + (borrowed(t.v, t).length ? '. Also heard where the same refrain returns: ' + measuresText(borrowed(t.v, t)) : ''), { className: 'hint' }));
    play.setAttribute('aria-label', 'Listen: ' + title); play.onclick = () => check(t); play.take = t; bar.append(text, play);

    // The slider shows how far the recording is moved: to the left is earlier.
    const out = element('output'), slide = element('input', '', { type: 'range', step: NUDGE }), row = element('div', '', { className: 'nudge' }), most = Math.max(800, Math.ceil(Math.abs(t.offset || 0) * 100) * 10);
    slide.min = -most; slide.max = most; slide.setAttribute('aria-label', 'Timing of ' + title);
    const describe = ms => !ms ? clapNote(t) || 'Timing as recorded' : 'Moved ' + Math.abs(ms) / 1000 + ' seconds ' + (ms < 0 ? 'earlier' : 'later'), refresh = () => { const ms = -Math.round((t.offset || 0) * 1000); slide.value = ms; out.textContent = describe(ms); slide.setAttribute('aria-valuetext', out.textContent); };
    const move = ms => { const on = mode === 'alignment'; if (busy && !on) return; if (on) stop(); if (mode !== 'idle') return; setAlignment(t, -ms / 1000); refresh(); if (on) check(t); else tell('Moved. Press Listen to check it.'); };
    slide.oninput = () => { out.textContent = describe(Number(slide.value)); }; slide.onchange = () => move(Number(slide.value));
    for (const [word, by] of [['Earlier', -NUDGE], ['Later', NUDGE]]) { const b = element('button', word); b.setAttribute('aria-label', 'A little ' + word.toLowerCase() + ': ' + title); b.onclick = () => move(-Math.round((t.offset || 0) * 1000) + by); row.append(b); }
    row.lastChild.before(slide); refresh();

    const more = element('details'), actions = element('div', '', { className: 'row' }), summary = element('summary', 'More'); summary.setAttribute('aria-label', 'More for ' + title);
    for (const [word, icon, act] of [['Go to these measures', 'target', () => { $('timingDialog').close(); if (!idle()) return; first = null; select(t.v); set(t.r.a, t.r.b); }], ['Reset timing', 'reset', () => move(0)], ['Download', 'download', () => downloadTake(t)], ['Play with claps', 'clap', () => { if (mode === 'alignment') stop(); if (!idle()) return; showWhole(t); $('whole').hidden = false; $('whole').scrollIntoView({ block: 'nearest' }); void $('audio').play().catch(e => tell(e.message)); }], ['Remove', 'trash', () => { if (mode === 'alignment') stop(); void removeTake(t); }]]) { const b = iconed(element('button', word), icon); if (word === 'Remove') b.className = 'danger'; b.setAttribute('aria-label', word + ': ' + title); b.onclick = act; actions.append(b); }
    const pick = element('select'), label = element('label', 'Who is singing'); pick.append(new Option('One voice', ''), new Option('Lower voice', 'low'), new Option('Upper voice', 'high')); pick.value = t.line || ''; pick.setAttribute('aria-label', 'Who is singing: ' + title); pick.onchange = () => { if (mode === 'alignment') stop(); if (!idle()) { pick.value = t.line || ''; return; } relabel(t, pick.value); }; label.append(' ', pick);
    more.append(summary, label, actions); box.append(bar, row, out, more); return box;
  }
  function drawCards() {
    const list = score ? [voice, ...score.voices.filter(v => v !== voice)].flatMap(v => [...takesOf(v)].sort((a, b) => a.r.a - b.r.a)) : [];
    $('timingTracks').replaceChildren(...list.map(card)); $('timingCount').textContent = list.length === 1 ? '1 saved' : list.length + ' saved';
  }
  function cardControls() {
    const on = mode === 'alignment'; $('timingOpen').disabled = !on && (!idle() || !allTakes().length);
    for (const b of $('timingTracks').querySelectorAll('.bar button')) { const mine = on && b.take === checking; b.textContent = mine ? 'Stop' : 'Listen'; b.dataset.icon = mine ? 'stop' : 'play'; b.disabled = !on && !idle(); }
  }

  /* All together */

  function draw() { if (choirView || !score || !voice) return; drawParts(); drawLines(); drawStrip(); mark(); }
  function drawControls() {
    if (choirView) return;
    drawListen(); cardControls(); drawUndo(); if (voice) drawLines(); $('position').hidden = mode === 'idle'; $('record').dataset.icon = mode === 'record' ? 'stop' : 'record'; $('nextGap').disabled = !idle(); for (const b of $('lines').children) b.disabled = !idle(); $('desk').classList.toggle('working', mode === 'record'); Line.controls();
    if (mode === 'idle' && now >= 0) { cells[now]?.classList.remove('now'); now = -1; }
  }
  function wire() {
    const strip = $('measures'), cellOf = e => { const c = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('#measures [data-i]'); return c ? Number(c.dataset.i) : -1; }; let from = -1, moved = false;
    strip.onclick = e => { if (moved) { moved = false; return; } tap(cellOf(e)); };
    // With a mouse the measures can also be dragged over. On a phone, a drag scrolls the strip.
    strip.onpointerdown = e => { moved = false; from = e.pointerType === 'mouse' && e.button === 0 && idle() ? cellOf(e) : -1; };
    strip.onpointermove = e => { if (from < 0) return; if (!e.buttons) { from = -1; return; } const i = cellOf(e); if (i < 0 || i === from && !moved) return; moved = true; first = null; const a = Math.min(from, i), b = Math.max(from, i), r = range(); if (a !== r.a || b !== r.b) set(a, b); };
    $('sheet').onclick = e => tap(measureAt(e)); $('slide').onclick = e => tap(Line.measureAt(e));
    for (const b of $('lines').children) b.onclick = () => pickLine(b.dataset.line);
    $('twoVoices').onclick = addVoice; $('nextGap').onclick = goNext; $('swapTake').onclick = () => void swap();
    for (const b of $('listenTo').children) b.onclick = () => choose(b.dataset.who);
    $('listenWhere').onchange = () => setWhere($('listenWhere').value);
    $('listenMore').onclick = () => { const open = $('listenPanel').hidden; $('listenPanel').hidden = !open; $('listenMore').setAttribute('aria-expanded', String(open)); };
  }
  return { wire, draw, drawControls, drawCards, measure, follow, picked, begin, reveal, recorded, listen: hearIt, again: startNotes };
})();

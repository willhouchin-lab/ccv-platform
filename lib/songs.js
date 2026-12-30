'use strict';
/* The Songs page, and the team's own copy of every song.

   A device keeps scores and recordings in its own browser, so that recording works without a connection. While somebody is signed in, the open song is also kept in step with the choir's private storage (/api/drafts), where the rest of the team finds it. Singers never see that copy: they hear what is published.

   Nothing is decided on the server. This file brings two copies together: every recording that either side has is kept, unless one side has removed it (retired), and the newest change of timing or settings wins. */
const Team = (() => {
  const keyOf = g => g.voiceId + ' ' + (g.id || ''), changedAt = t => t.changed ?? t.made ?? 0;
  const newer = (a, b) => (a?.at || 0) > (b?.at || 0);

  /* What this device remembers */

  // The scores that were opened here, so that a song can be opened again without its file.
  let shelfPromise = null;
  function scoreShelf() {
    return shelfPromise ||= new Promise((resolve, reject) => { const ask = indexedDB.open('ccv-songs', 1); ask.onupgradeneeded = () => ask.result.createObjectStore('scores', { keyPath: 'key' }); ask.onsuccess = () => resolve(ask.result); ask.onerror = () => reject(ask.error); });
  }
  const run = (db, store, kind, work) => new Promise((resolve, reject) => { const tx = db.transaction(store, kind), ask = work(tx.objectStore(store)); tx.oncomplete = () => resolve(ask?.result); tx.onabort = tx.onerror = () => reject(tx.error || Error('Storage failed')); });
  const localSongs = async () => { try { return await run(await scoreShelf(), 'scores', 'readonly', s => s.getAll()); } catch { return []; } };
  const localSong = async key => { try { return await run(await scoreShelf(), 'scores', 'readonly', s => s.get(key)); } catch { return null; } };
  async function remember(change = {}) {
    if (!score || !scoreKey) return;
    const about = { key: scoreKey, xml: score.xml, title: score.title, parts: partsDone(), song: songId() };
    try { await run(await scoreShelf(), 'scores', 'readwrite', s => s.put({ shared: false, openedAt: Date.now(), ...current, ...about, ...change })); if (current?.key === about.key || change.openedAt) current = { ...current, ...about, ...change }; } catch (e) { console.warn(e); }
  }
  let current = null; // What is remembered about the open score.

  // Recordings as they are stored, also those that do not fit the order of the song at the moment.
  const storedTakes = async key => (await run(await database(), 'guides', 'readonly', s => s.getAll())).filter(t => t.scoreKey === key && t.blob);
  const storeTake = async t => run(await database(), 'guides', 'readwrite', s => s.put(t));
  const dropTake = async key => run(await database(), 'guides', 'readwrite', s => s.delete(key));
  const fromTeam = (key, g, blob, sung) => ({ key: key + ':' + g.voiceId + (g.id ? ':' + g.id : ''), scoreKey: key, voiceId: g.voiceId, id: g.id, line: g.line, made: g.made, changed: g.changed ?? g.made, r: { a: g.a, b: g.b }, sung, cutIn: g.cutIn, cutOut: g.cutOut, b: g.bpm, leadTime: g.leadTime, offset: g.offset, clapDelay: g.clapDelay, clapCheck: g.clapCheck ?? 2, blob });

  // Recordings that were removed here. Unlike the list for publishing, this one is never emptied, or they would come back from the team's copy.
  const GONE = key => 'ccv-gone-' + key;
  function gone(key) { let list = []; try { list = JSON.parse(localStorage.getItem(GONE(key))) || []; } catch { /* None are known. */ } return [...list, ...retired(key)]; }
  // Goes with a corrected score. voices says what each part is called in it.
  function carry(from, to, voices) { const list = [...gone(from), ...(copy?.version === from ? copy.retired : [])].filter(x => x.id).map(x => ({ id: x.id, voiceId: voices.get(x.voiceId) || x.voiceId })); try { localStorage.setItem(GONE(to), JSON.stringify([...gone(to), ...list])); } catch { /* They may come back. */ } }
  function forget(key, takes) {
    const list = takes.map(t => ({ voiceId: t.v.id, id: t.id || '' }));
    setRetired(key, [...retired(key), ...list.filter(x => x.id)]);
    try { localStorage.setItem(GONE(key), JSON.stringify([...gone(key), ...list])); } catch { /* It can come back, and be removed again. */ }
  }

  /* Keeping the open song in step */

  let copy = null, behindOf = null, timer = 0, running = null, again = false;
  const isOn = () => !choirView && storageReady && director;
  const note = (text, state = '') => { $('draftNote').textContent = text; $('draftNote').dataset.state = state; };
  // wait is only given for a look at what others did. Without it, something has changed here.
  function soon(wait) {
    clearTimeout(timer);
    if (choirView || !score) return;
    if (wait === undefined) { note('Saving for your team…'); if (current) void remember(); }
    if (!isOn()) { note(storageReady ? 'Saved on this device only. Sign in to save it for your team.' : 'Saved on this device only.'); return; }
    timer = setTimeout(sync, wait ?? 700);
  }
  function sync() {
    if (running) { again = true; return running; }
    return running = (async () => { do { again = false; await step(); } while (again); })()
      .catch(e => { console.warn(e); if (e.status === 401) signedOut(e); note('Saved on this device. It could not be saved for your team yet. ' + e.message, 'problem'); if (e.status !== 401) soon(20000); })
      .finally(() => { running = null; });
  }
  const free = () => !busy && mode === 'idle' && !document.querySelector('dialog[open]');
  // The versions that the open score was corrected from.
  function ancestors(key) { const out = []; for (let from = songLink(key)?.from; from && !out.includes(from); from = songLink(from)?.from) out.push(from); return out; }

  async function step(attempt = 0) {
    if (!isOn() || !scoreKey) return;
    if (!free()) { soon(2500); return; }
    const key = scoreKey, moved = () => key !== scoreKey;
    note('Saving for your team…');
    const answer = await (await api('drafts/' + songId(key))).json(); let team = answer.song;
    if (moved()) return;
    if (team && team.id !== songId(key)) saveLink(key, { ...songLink(key), song: team.id });
    behindOf = null;
    // Somebody else has renamed what singers have.
    if (published && answer.publishedTitle) published.title = answer.publishedTitle;
    if (!team) {
      // Singers may already have recordings from other devices. They belong to the team's copy too.
      const live = await fetchMine(key); if (moved()) return;
      if (outdated(live)) { note('Not saved for your team, because singers have a corrected version of this score.', 'problem'); return; }
      if (live && versionOf(live) === key && !current?.shared && [await collect(live, key), nameFrom(live, key)].some(Boolean)) { if (moved()) return; if (!free()) { soon(1500); return; } await refresh(); if (moved()) return; }
    }
    if (!team && current?.shared) { copy = null; note('Somebody deleted this song from the team’s list. It is still on this device.', 'problem'); return; }
    const correcting = !!team && team.version !== key;
    if (correcting) {
      if (!ancestors(key).includes(team.version)) { behindOf = copy = team; describePublished(); note('Your team has a corrected version of this score.', 'problem'); return; }
      const known = new Set([...await storedTakes(team.version), ...gone(team.version), ...team.retired].map(keyOf));
      if (team.guides.some(g => !known.has(keyOf(g)))) { note('Somebody recorded in the earlier score just before you corrected it. Open the song from Songs, then bring in the corrected score again.', 'problem'); return; }
    } else if (team) {
      const out = new Set(team.retired.map(keyOf)), news = [await pull(team), adopt(team), allTakes().some(t => out.has(t.v.id + ' ' + (t.id || '')))].some(Boolean);
      copy = team;
      if (moved()) return;
      if (news) { if (!free()) { soon(1500); return; } await refresh(); if (moved()) return; }
    }
    // Somebody else has published in the meantime.
    if (team && answer.publishedAt !== (published?.publishedAt || '')) { await lookUpPublished(); if (moved()) return; }
    describePublished();
    const removed = [...new Map([...(correcting ? [] : team?.retired || []), ...gone(key)].map(x => [keyOf(x), { voiceId: x.voiceId, id: x.id || '' }])).values()], out = new Set(removed.map(keyOf));
    let list = []; try { list = await storedTakes(key); } catch { /* This browser keeps nothing, so the team's copy is all the more useful. */ }
    const there = new Set(list.map(keyOf));
    for (const t of allTakes()) if (!there.has(t.v.id + ' ' + (t.id || ''))) list.push({ ...t, voiceId: t.v.id, r: t.first?.r || t.r, sung: t.first ? t.first.sung : score.order, cutIn: t.first?.cutIn, cutOut: t.first?.cutOut });
    list = list.filter(t => !out.has(keyOf(t)));
    const setup = setupHere(key), parts = partsDone(), covered = new Set(unheard().map(t => t.v.id + ' ' + (t.id || ''))), files = new Map((team?.guides || []).map(g => [keyOf(g), g]));
    const same = team && !correcting && !newer(setup, team.setup) && team.title === score.title && list.length === team.guides.length && removed.length === team.retired.length && JSON.stringify(parts) === JSON.stringify(team.parts)
      && list.every(t => { const g = files.get(keyOf(t)); return g && g.changed >= changedAt(t) && !!g.unheard === covered.has(keyOf(t)); });
    if (!same) {
      const send = async (blob, ext) => { const name = crypto.randomUUID() + '.' + ext; await api('drafts/' + songId(key) + '/' + name, { method: 'PUT', body: blob }); return name; };
      const { xml, title } = score, link = songLink(key), guides = [];
      const scoreFile = team && !correcting ? team.score : await send(new Blob([xml]), 'musicxml');
      for (const t of list) {
        const g = { voiceId: t.voiceId, label: t.voiceId, id: t.id || '', line: t.line || '', file: files.get(keyOf(t))?.file || await send(t.blob, extension(t.blob)), a: t.r.a, b: t.r.b, sung: t.sung ?? null, bpm: t.b, leadTime: t.leadTime, offset: Number(t.offset || 0), made: t.made || 0, changed: changedAt(t) };
        if (t.cutIn) g.cutIn = true; if (t.cutOut) g.cutOut = true; if (covered.has(keyOf(t))) g.unheard = true;
        if (Number.isFinite(t.clapDelay)) g.clapDelay = t.clapDelay; if (Number.isFinite(t.clapCheck)) g.clapCheck = t.clapCheck;
        guides.push(g);
      }
      if (moved()) return;
      try { team = (await post('drafts/' + songId(key), { rev: team?.rev || 0, version: key, title, printedTitle: titleOf(xml) || current?.was || '', score: scoreFile, guides, retired: removed, kept: link?.kept || team?.kept || [], setup: team && !correcting && !newer(setup, team.setup) ? team.setup : setup, parts })).song; }
      catch (e) { if (e.status === 409 && attempt < 4) return step(attempt + 1); throw e; }
    }
    if (moved()) return;
    copy = team; await remember({ shared: true });
    note('Saved for your team.', 'saved'); controls();
  }

  // Brings what others did into this browser. Says whether anything was new.
  async function pull(team) {
    const key = team.version, have = new Map((await storedTakes(key)).map(t => [keyOf(t), t])), removed = new Set(team.retired.map(keyOf)), here = new Set(gone(key).map(keyOf));
    let news = false;
    for (const [id, t] of have) if (removed.has(id)) { await dropTake(t.key); have.delete(id); news = true; }
    for (const g of team.guides) {
      const id = keyOf(g), t = have.get(id);
      if (removed.has(id) || here.has(id)) continue;
      if (!t) { await storeTake(fromTeam(key, g, await (await api('drafts/' + team.id + '/' + g.file)).blob(), g.sung)); news = true; }
      /* A page from before two voices existed stored its copy without saying which one it is. */ else if (g.changed > changedAt(t) || g.changed === changedAt(t) && (g.line || '') !== (t.line || '')) { Object.assign(t, { line: g.line, offset: g.offset, leadTime: g.leadTime, clapDelay: g.clapDelay, clapCheck: g.clapCheck, changed: g.changed }); await storeTake(t); news = true; }
    }
    return news;
  }
  // The same for recordings that singers have, of a song that the team has no copy of yet.
  async function collect(song, key) {
    const here = new Set([...await storedTakes(key), ...gone(key)].map(keyOf)); let news = false;
    for (const g of song.guides) if (!here.has(keyOf(g))) { await storeTake(fromTeam(key, g, await (await api('songs/' + song.id + '/' + g.file)).blob(), song.order ?? null)); news = true; }
    return news;
  }
  // The name that singers see, if it is not the one in the score file.
  function nameFrom(song, key) {
    if (savedParts(key)?.title || song.title === score.title) return false;
    saveParts(key, { ...savedParts(key), title: song.title }); return true;
  }
  // Settings: the name if somebody changed it, which parts are recorded, their names, the order, the tempo, the pitch and echo, and the piano. at is when somebody last changed them.
  function setupHere(key) {
    const own = savedParts(key) || {}, setup = { at: own.at || 0 };
    for (const name of ['title', 'play', 'names', 'order', 'bpm', 'tune', 'echo']) if (own[name] !== undefined) setup[name] = own[name];
    try { const level = localStorage.getItem('ccv-piano-' + key); if (level !== null) setup.piano = Number(level); } catch { /* It stays at its starting level. */ }
    return setup;
  }
  function adopt(team) {
    const key = team.version, own = savedParts(key), { piano, ...setup } = team.setup;
    if (team.id !== key || team.kept.length) saveLink(key, { ...songLink(key), song: team.id, kept: team.kept });
    if (own && !newer(setup, own)) { if (own.title || !setup.title) return false; saveParts(key, { ...own, title: setup.title }); return true; }
    if (piano !== undefined) try { localStorage.setItem('ccv-piano-' + key, piano); } catch { /* It stays at its starting level. */ }
    if (!own && ['title', 'play', 'names', 'order', 'bpm', 'tune', 'echo'].every(x => setup[x] === undefined)) return false;
    saveParts(key, setup); return true;
  }
  // Shows the open score again with what has just come in. Anything that this browser could not store stays in memory.
  async function refresh() {
    if (await settle()) { mixVolumes.delete(PIANO); await reopen(true); }
  }
  async function settle() {
    let stored = []; try { stored = (await storedTakes(scoreKey)).map(keyOf); } catch { return false; }
    const away = new Set([...stored, ...(copy?.retired || []).map(keyOf), ...gone(scoreKey).map(keyOf)]);
    for (const v of score.voices) setTakes(v, takesOf(v).filter(t => !away.has(v.id + ' ' + (t.id || ''))));
    return true;
  }
  // A change of the settings on this device.
  function setUp(change) { if (!scoreKey || choirView) return; saveParts(scoreKey, { ...savedParts(scoreKey), ...change, at: Date.now() }); soon(); }

  /* What is recorded */

  function partsDone() { return score.voices.map(v => { const { done, of } = measuresDone(v); return { name: partName(v), done, of }; }); }
  // Recordings that newer ones cover completely, for example when two people recorded the same measures.
  function unheard() { return score.voices.flatMap(v => { const list = takesOf(v), on = new Set(pieces(list).map(p => p.take)); return list.filter(t => !on.has(t)); }); }
  // What singers do not have yet of the open song: the number of new recordings, and whether anything else is different.
  function pending() {
    const covered = unheard(), list = allTakes().filter(t => !covered.includes(t)), there = t => published.guides.find(g => g.voiceId === t.v.id && (g.id || '') === (t.id || ''));
    if (!published) return { fresh: list.length, changed: false };
    const removed = new Set([...gone(scoreKey), ...(copy?.version === scoreKey ? copy.retired : [])].map(keyOf)), setup = setupHere(scoreKey), level = setup.piano;
    return {
      fresh: list.filter(t => !there(t)).length,
      changed: versionOf(published) !== scoreKey || !sameOrder(published.order, score.order) || published.title !== score.title || published.guides.some(g => removed.has(keyOf(g)) || score.played.some(v => v.id === g.voiceId))
        || list.some(t => { const g = there(t); return g && (Math.abs(g.offset - Number(t.offset || 0)) > .0005 || Math.abs(g.leadTime - t.leadTime) > .0005 || g.label !== t.v.label || (g.line || '') !== (t.line || '')); })
        || level !== undefined && score.piano.length > 0 && level !== (published.piano ?? PIANO_BEFORE)
        || ['tune', 'echo'].some(x => setup[x] !== undefined && setup[x] !== (published[x] || 'off')),
    };
  }

  /* The pages: Songs, a song, Assignments, Setlists, News and Choir */

  const PAGES = { songs: 'songsTitle', song: 'title', assignments: 'assignTitle', setlists: 'setTitle', news: 'newsTitle', choir: 'choirPageTitle' };
  const page = () => document.body.dataset.page, saySongs = text => { $('songsStatus').textContent = text; };
  function show(name, how = 'push') {
    if (page() === 'song' && name !== 'song' && mode !== 'idle') stop();
    document.body.dataset.page = name;
    for (const b of document.querySelectorAll('#pages button')) { const on = b.dataset.page === name || name === 'song' && b.dataset.page === 'songs'; if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    const state = { page: name, key: name === 'song' ? scoreKey : null };
    if (how === 'push' && JSON.stringify(history.state) !== JSON.stringify(state)) history.pushState(state, ''); else if (how !== 'stay') history.replaceState(state, '');
    document.title = { songs: 'Songs', song: 'Recording', assignments: 'Assignments', setlists: 'Setlists', news: 'News', choir: 'Settings' }[name] + ' | CCV Studio';
    placeSignIn(); window.scrollTo(0, 0);
    if (name === 'song') { fitScore(); soon(100); } else $(PAGES[name]).focus({ preventScroll: true });
    if (name === 'songs') void list(); if (name === 'assignments') void openAssignments(); if (name === 'setlists') void Setlists.open(); if (name === 'news') void News.open(); if (name === 'choir') void openChoirPage();
  }
  // The box for the code stands wherever it is needed.
  function placeSignIn() { const slot = document.querySelector('.signIn[data-page="' + page() + '"]'); if (slot && $('signIn').parentElement !== slot) slot.append($('signIn')); }

  // Everything the team has, then what is only here.
  let known = [];
  const rows = async () => known = (await (await api('drafts')).json()).songs;
  let listing = 0;
  async function list(message = '') {
    const visit = ++listing; saySongs(message || (isOn() ? 'Loading…' : ''));
    let team = [], problem = '';
    if (isOn()) try { team = await rows(); } catch (e) { problem = e.message; if (e.status === 401) signedOut(e); }
    const ours = new Set(team.flatMap(s => [s.id, s.version, ...s.earlier])), newest = new Map();
    for (const s of (await localSongs()).sort((a, b) => a.openedAt - b.openedAt)) if (!ours.has(s.key) && !ours.has(s.song)) newest.set(s.song, s);
    if (visit !== listing) return;
    const away = !isOn() || !!problem, items = [...team.map(teamRow), ...[...newest.values()].sort((a, b) => a.title.localeCompare(b.title)).map(s => deviceRow(s, away))];
    if (![...team, ...newest.values()].some(s => [s.id, s.version, s.key, s.song].includes(Object.values(SAME_SCORE)[0]))) items.push(exampleRow());
    $('songList').replaceChildren(...items); saySongs(problem || message);
  }
// Each part, and how much of it is recorded.
  function describeParts(parts) {
    const p = element('p', '', { className: 'hint parts' });
    p.append(...parts.map(({ name, done, of }) => { const all = !of || done >= of, el = element('span', name + (all ? '' : done ? ': ' + done + ' of ' + of + ' measures' : ': not recorded')); if (all) { iconed(el, 'check'); el.append(element('span', ', all recorded', { className: 'sr' })); } return el; })); return p;
  }
  function row(title, about, tag, open) {
    const li = element('li', '', { className: 'song' }), text = element('div', '', { className: 'about' }), go = element('button', 'Open');
    text.append(element('h3', title)); if (about) text.append(typeof about === 'string' ? element('p', about, { className: 'hint' }) : about);
    go.setAttribute('aria-label', 'Open ' + title); go.onclick = open;
    li.append(text, ...(tag ? [iconed(element('span', tag[0], { className: 'tag ' + (tag[1] || '') }), tag[2])] : []), go); return li;
  }
  function more(li, title, lines, buttons) {
    const box = element('details'), summary = element('summary', 'More'); summary.setAttribute('aria-label', 'More about ' + title);
    const actions = element('div', '', { className: 'row' }); actions.append(...buttons); box.append(summary, ...lines, actions); li.append(box); return box;
  }
  function action(text, icon, title, question, work, done) {
    const b = iconed(element('button', text, { className: 'danger' }), icon); b.setAttribute('aria-label', text + ': ' + title);
    b.onclick = async () => { if (busy || !confirm(question)) return; b.disabled = true; saySongs('Saving…'); try { await work(); await list(done); $('songsTitle').focus(); } catch (e) { b.disabled = false; signedOut(e, saySongs); } };
    return b;
  }
  /* Another name for a song. The team and singers see it at once. Without a connection to the team it is kept here, and follows later. */
  let renaming = null;
  // what: the title now, id of the team's or the published song, key of a score on this device, and whether singers have it.
  function askName(what) {
    renaming = what; $('renameTo').value = what.title; $('renameProblem').textContent = ''; $('renameSave').disabled = false;
    $('renameHint').textContent = !what.id ? 'The name is saved on this device' + (what.shared ? ', and reaches your team once you sign in.' : '.') : what.live ? 'Your team and singers see the new name straight away.' : 'Your team sees the new name straight away.';
    $('renameDialog').showModal(); $('renameTo').select();
  }
  async function rename() {
    const what = renaming, title = $('renameTo').value.trim(), tell = text => { $('renameProblem').textContent = text; };
    if (!what || $('renameSave').disabled) return;
    if (!title) { tell('Please type a name.'); $('renameTo').focus(); return; }
    if (title === what.title) { $('renameDialog').close(); return; }
    $('renameSave').disabled = true; tell('Saving…');
    try {
      if (what.id) await api('drafts/' + what.id + '/title', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
      else {
        saveParts(what.key, { ...savedParts(what.key), title, at: Date.now() });
        /* was: a score without a name inside is called after its file, and a corrected file is recognized by that. */
        const s = await localSong(what.key), was = s?.was || what.title; if (s) await run(await scoreShelf(), 'scores', 'readwrite', x => x.put({ ...s, title, was }));
        if (current?.key === what.key) current.was = was;
      }
      // The open score takes the name over. Its settings follow from the team's copy.
      if (score && (what.id ? songId() === what.id : scoreKey === what.key)) {
        if (what.id) saveParts(scoreKey, { ...savedParts(scoreKey), title });
        score.title = title; $('title').textContent = title; if (published && what.id) published.title = title;
        await remember(); if (page() === 'song') soon(what.id ? 100 : undefined);
      }
      $('renameDialog').close(); controls();
      if (page() === 'song') say('The song is now called ' + title + '.'); else { await list('The song is now called ' + title + '.'); $('songsTitle').focus(); }
    } catch (e) { $('renameSave').disabled = false; if (e.status === 401) { $('renameDialog').close(); signedOut(e, page() === 'song' ? say : saySongs); } else tell('Not renamed. ' + e.message); }
  }
  // From the song's own page. What was just changed there is saved first, so that it is not lost under the name.
  async function renameOpen() {
    if (!score || busy || mode !== 'idle') return;
    $('songDialog').close(); if (isOn()) await sync();
    if (!score || busy || mode !== 'idle' || document.querySelector('dialog[open]')) return;
    const team = isOn() && (copy?.version === scoreKey || published);
    askName({ title: score.title, key: scoreKey, id: team ? songId() : '', live: !!published, shared: storageReady });
  }
  function renameButton(what) { const b = iconed(element('button', 'Rename'), 'edit'); b.setAttribute('aria-label', 'Rename ' + what.title); b.onclick = () => { if (!busy) askName(what); }; return b; }

  function teamRow(s) {
    const recorded = s.parts?.some(p => p.done), tag = !s.publishedAt ? ['Not published', '', 'hide'] : s.fresh ? [s.fresh + (s.fresh === 1 ? ' new recording' : ' new recordings') + ' to publish', 'new', 'publish'] : s.changed ? ['Changes to publish', 'new', 'publish'] : ['Published', 'good', 'check'];
    const li = row(s.title, s.unsaved ? 'Published ' + day(s.publishedAt) : recorded ? describeParts(s.parts) : 'Nothing recorded yet', tag, () => open(s)), who = element('ul'), buttons = [renameButton({ title: s.title, id: s.id, live: !!s.publishedAt })];
    if (s.publishedAt) buttons.push(action('Unpublish', 'hide', s.title, 'Unpublish “' + s.title + '”?\n\nSingers can no longer open it, and its assignments are removed.' + (s.unsaved ? ' Its published recordings are deleted for good. To keep them, press Cancel and open the song once. That saves it for your team.' : ' Your team keeps the song and its recordings here, so you can publish it again.'), () => api('songs/' + s.id, { method: 'DELETE' }), 'Singers can no longer open ' + s.title + '.'));
    if (!s.unsaved) buttons.push(action('Delete song', 'trash', s.title, 'Delete “' + s.title + '” and its recordings for your whole team?\n\nThis cannot be undone.' + (s.publishedAt ? ' Singers lose it too, with its assignments.' : '') + ' It also leaves your setlists.', async () => { if (s.publishedAt) await api('songs/' + s.id, { method: 'DELETE' }); await api('drafts/' + s.id, { method: 'DELETE' }); await clear([s.id, s.version, ...s.earlier]); }, s.title + ' is deleted.'));
    const box = more(li, s.title, [element('p', s.unsaved ? '' : 'Added by ' + publisher(s.addedBy) + '. Last changed ' + day(s.updatedAt) + '.', { className: 'hint' }), who], buttons);
    box.ontoggle = async () => { if (!box.open || !s.publishedAt || who.childElementCount) return; try { const { guides } = await (await api('songs/' + s.id)).json(); who.replaceChildren(...guides.sort((a, b) => a.voiceId.localeCompare(b.voiceId, undefined, { numeric: true }) || a.a - b.a).map(g => element('li', g.label.split(' · ')[0] + (g.line ? ', ' + LINE_NAMES[g.line] : '') + (g.measures ? ', ' + g.measures : '') + ', published by ' + publisher(g.publishedBy) + ', ' + day(g.publishedAt)))); } catch (e) { signedOut(e, saySongs); } };
    return li;
  }
  function deviceRow(s, away) {
    const li = row(s.title, s.parts?.some(p => p.done) ? describeParts(s.parts) : 'Nothing recorded yet', away && s.shared ? null : ['Only on this device', '', 'device'], () => open({ key: s.key }));
    more(li, s.title, [], [renameButton({ title: s.title, key: s.key, shared: s.shared }), action('Delete song', 'trash', s.title, 'Delete “' + s.title + '” and its recordings from this device?\n\nThis cannot be undone.', () => clear([s.key, s.song]), s.title + ' is deleted.')]); return li;
  }
  const exampleRow = () => row('Row Your Boat', 'An example song, for trying things out', null, () => open({ example: true }));
  // Takes a song, in all its versions, out of this browser.
  async function clear(keys) {
    const every = new Set(keys); for (const s of await localSongs()) if (every.has(s.key) || every.has(s.song)) every.add(s.key);
    if (every.has(scoreKey)) { clearTimeout(timer); detachTake(); takes.clear(); score = voice = scoreKey = current = copy = published = null; }
    for (const key of every) { try { for (const t of await storedTakes(key)) await dropTake(t.key); await run(await scoreShelf(), 'scores', 'readwrite', s => s.delete(key)); } catch (e) { console.warn(e); } for (const name of ['parts', 'song', 'piano', 'retired', 'gone']) try { localStorage.removeItem('ccv-' + name + '-' + key); } catch { /* Nothing was kept. */ } partsMemory.delete(key); linksMemory.delete(key); for (const id of [...shelf.keys()]) if (id.startsWith(key + ':')) shelf.delete(id); }
  }

  // A song that is already here, the team's first. Gives what open() needs.
  async function find(test) {
    if (isOn()) { const s = (await rows()).find(s => test(s, [s.id, s.version, ...s.earlier])); if (s) return s; }
    return (await localSongs()).sort((a, b) => b.openedAt - a.openedAt).find(s => test(s, [s.key]));
  }

  // Opens a song from the list. what: a song of the team, a key of this device ({key}) or the example. how: as for show().
  async function open(what, how = 'push') {
    if (busy || mode !== 'idle') return false;
    const from = page(); let done = false; busy = true; controls(); document.body.classList.add('opening');
    show('song', 'stay'); $('title').textContent = 'Opening ' + (what.title || 'the song') + '…'; say('Opening…'); note('');
    try {
      let read, name = what.title;
      if (what.key) { const s = await localSong(what.key); if (!s) throw Error('This song is no longer on this device.'); read = s.xml; name = s.title; }
      else if (what.example) { read = await defaultScore(); name = DEFAULT_SCORE.name; }
      else if (what.unsaved) {
        const song = await fetchPublished(what.id); if (!song) throw Error('This song is no longer published.');
        read = await (await api('songs/' + song.id + '/' + song.score)).text(); const key = await guideKey(read); await collect(song, key);
        if (key !== song.id) saveLink(key, { ...songLink(key), song: song.id, kept: song.kept || [] });
        if (!savedParts(key)) { const { title, ...setup } = setupOf(song); saveParts(key, setup); }
        if (song.title !== titleOf(read)) saveParts(key, { ...savedParts(key), title: song.title });
        if (song.piano !== undefined) try { if (localStorage.getItem('ccv-piano-' + key) === null) localStorage.setItem('ccv-piano-' + key, song.piano); } catch { /* It stays at its starting level. */ }
      } else {
        const team = (await (await api('drafts/' + what.id)).json()).song; if (!team) throw Error('Somebody has just deleted this song.');
        adopt(team); await pull(team); if (team.version === scoreKey) { copy = team; await settle(); } read = await (await api('drafts/' + team.id + '/' + team.score)).text();
      }
      document.body.classList.remove('opening');
      busy = false; done = await openScore(async () => read, name);
      if (!done) throw Error($('status').textContent);
      if (how !== 'resume') await remember({ shared: false, openedAt: Date.now() });
      history[how === 'push' ? 'pushState' : 'replaceState']({ page: 'song', key: scoreKey }, ''); soon(100);
    } catch (e) { busy = false; controls(); show(from && from !== 'song' ? from : 'songs', 'replace'); if (e.status === 401) signedOut(e); void list(e.message); }
    document.body.classList.remove('opening'); return done;
  }

  async function start() {
    const state = history.state;
    if (state?.page === 'song' && state.key && await localSong(state.key)) { await open({ key: state.key }, 'resume'); return; }
    show(PAGES[state?.page] && state.page !== 'song' ? state.page : 'songs', 'replace');
  }
  function leave(name) { if (busy || mode === 'record') { say(mode === 'record' ? 'Stop recording first.' : 'One moment, please.'); return; } show(name); }
  function wire() {
    for (const b of document.querySelectorAll('#pages button')) b.onclick = () => leave(b.dataset.page);
    $('songsBack').onclick = () => leave('songs'); $('addSong').onclick = () => $('file').click();
    $('renameOpen').onclick = renameOpen; $('renameCancel').onclick = () => $('renameDialog').close(); $('renameForm').onsubmit = e => { e.preventDefault(); void rename(); };
    addEventListener('popstate', e => {
      if (choirView || !e.state?.page) return;
      if (busy || mode === 'record') { history.pushState({ page: page(), key: page() === 'song' ? scoreKey : null }, ''); say('Stop recording first.'); return; }
      if (e.state.page === 'song' && e.state.key !== scoreKey) void open({ key: e.state.key }, 'resume'); else show(e.state.page, 'stay');
    });
    addEventListener('online', () => soon(0)); document.addEventListener('visibilitychange', () => { if (!document.hidden && page() === 'song') soon(0); });
  }
  return {
    wire, start, show, open, find, sync, soon, setUp, forget, pending, unheard, page, gone, carry,
    // Called when a score has just been opened.
    async opened() { copy = behindOf = null; current = await localSong(scoreKey) || { shared: false, openedAt: Date.now() }; await remember({ openedAt: Date.now() }); soon(); },
    signedIn() { if (page() === 'song') soon(100); else if (page()) show(page(), 'stay'); },
    // The team's corrected version, if the open score is an older one.
    behind: () => behindOf,
    removed: () => [...gone(scoreKey), ...(copy?.version === scoreKey ? copy.retired : [])].filter(x => x.id),
  };
})();

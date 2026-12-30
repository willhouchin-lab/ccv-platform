'use strict';
/* Setlists: performances and the songs that are sung there. The Setlists page of the studio, and the little that the singers' screens share with it.
   A setlist holds only the ids of songs, in order, so it always leads to what is published now. It can also have files, such as a PDF with the details of the performance. */
const Setlists = (() => {
  const fetch = () => api('setlists').then(r => r.json()).then(x => x.setlists.map(s => ({ files: [], ...s })));
  // The next performance first, then those without a day. Those that are over come apart, the latest first.
  function sorted(list, now = Rehearsals.today()) {
    const { ahead, over } = Rehearsals.groups(list.map(x => ({ ...x, rehearsal: x.day })), now), plain = groups => groups.flatMap(g => g.list.map(({ rehearsal, ...x }) => x));
    return { ahead: plain(ahead), over: plain(over) };
  }
  // "Today", "Tomorrow" or "Sunday, March 14th"
  const when = (day, now = Rehearsals.today()) => { const near = Rehearsals.name(day, now)[1]; return near === 'Today' || near === 'Tomorrow' ? near : Rehearsals.full(day); };

  const KINDS = { pdf: 'PDF', jpg: 'Picture', png: 'Picture', doc: 'Word', docx: 'Word' }, MOST_FILES = 10, MOST_MB = 25;
  const ending = name => (/\.([^.]+)$/.exec(name)?.[1] || '').toLowerCase().replace('jpeg', 'jpg'), kind = f => KINDS[ending(f.file)], address = f => '/api/attachments/' + f.file;
  // "3 songs · 1 file"
  const holds = x => [...(x.songs.length ? [count(x.songs.length)] : []), ...(x.files.length ? [x.files.length + (x.files.length === 1 ? ' file' : ' files')] : [])].join(' · ');

  let library = [], made = [], chosen = [], files = [], editing = null; // chosen: the ids in the form, in order. files: those in the form, with blob until they are sent. editing: the performance that is being changed.
  const say = text => { $('setStatus').textContent = text; }, tell = text => { $('setSaid').textContent = text; };
  const song = id => library.find(s => s.id === id), count = n => n + (n === 1 ? ' song' : ' songs');

  async function open() { $('setList').replaceChildren(); close(); $('setNew').hidden = true; say(''); if (director) await load(); }
  // The form is only there while somebody makes or changes a setlist.
  function edit(x = null) { say(''); fill(x); $('setForm').hidden = false; $('setNew').hidden = true; $('setHeading').focus({ preventScroll: true }); $('setPage').scrollIntoView({ block: 'start' }); }
  function close() { fill(); $('setForm').hidden = true; $('setNew').hidden = false; }
  async function load(note = '') {
    say(note || 'Loading…');
    try {
      const [songs, list] = await Promise.all([api('drafts').then(r => r.json()), fetch()]);
      library = songs.songs; made = list.map(x => ({ ...x, songs: x.songs.filter(song) })); chosen = chosen.filter(song);
      if (editing) editing = made.find(x => x.id === editing.id) || editing; $('setNew').hidden = !$('setForm').hidden; draw(); say(note || (made.length ? '' : 'No setlists yet. Make one for your next performance, and singers find its songs in one place.')); return true;
    } catch (e) { $('setForm').hidden = $('setNew').hidden = true; $('setList').replaceChildren(); signedOut(e, say); return false; }
  }

  /* The performances */

  function draw() {
    const { ahead, over } = sorted(made), items = ahead.map(row);
    if (over.length) {
      const li = element('li'), box = element('details'), past = element('ul', '', { className: 'people' }); past.setAttribute('role', 'list'); past.append(...over.map(row));
      box.append(element('summary', 'Past performances (' + over.length + ')'), element('p', 'Singers no longer see these. To use one again, choose Change and pick a new day.', { className: 'hint' }), past); li.append(box); items.push(li);
    }
    $('setList').replaceChildren(...items);
  }
  function row(x) {
    const songs = x.songs.map(song), waiting = songs.filter(s => !s.publishedAt), change = iconed(element('button', 'Change'), 'edit'), remove = iconed(element('button', 'Remove', { className: 'danger' }), 'trash'), buttons = element('div', '', { className: 'row' });
    const li = listRow(x.name, (x.day ? Rehearsals.full(x.day) + ', ' + x.day.slice(0, 4) : 'No date yet') + ' · ' + (songs.length ? count(songs.length) + ': ' + songs.map(s => s.title).join(', ') : 'no songs yet'));
    if (x.files.length) { const p = iconed(element('p', '', { className: 'hint files' }), 'attach'); x.files.forEach((f, i) => p.append(i ? ', ' : '', link(f))); li.firstChild.firstChild.append(p); }
    if (!Rehearsals.past(x.day) && (!songs.length && !x.files.length || waiting.length)) li.firstChild.firstChild.append(element('p', !songs.length ? 'Singers see this setlist once it has a published song or a file.' : 'Not published yet: ' + waiting.map(s => s.title).join(', ') + '. ' + (waiting.length === songs.length ? x.files.length ? 'Singers see only the ' + (x.files.length === 1 ? 'file' : 'files') + ' for now.' : 'Singers see this setlist once one of its songs is published.' : 'Singers see the other songs.'), { className: 'hint' }));
    change.setAttribute('aria-label', 'Change ' + x.name); remove.setAttribute('aria-label', 'Remove ' + x.name);
    change.onclick = () => edit(x);
    remove.onclick = async () => {
      if (!confirm('Remove the setlist “' + x.name + '”?\n\nSingers no longer see it. Its songs and their recordings stay.')) return;
      remove.disabled = change.disabled = true; say('Removing…');
      try { await api('setlists/' + x.id, { method: 'DELETE' }); if (editing?.id === x.id) close(); await load(x.name + ' is removed.'); $('setTitle').focus(); } catch (e) { remove.disabled = change.disabled = false; signedOut(e, say); }
    };
    buttons.append(change, remove); li.firstChild.append(buttons); return li;
  }

  /* The form */

  function fill(x = null) {
    editing = x; chosen = x ? [...x.songs] : []; files = x ? x.files.map(f => ({ ...f })) : [];
    $('setHeading').textContent = x ? 'Change this setlist' : 'New setlist'; $('setSave').textContent = x ? 'Save changes' : 'Save setlist';
    $('setName').value = x?.name || ''; $('setDay').value = x?.day || ''; describeDay(); drawSongs(); drawFiles(); tell('');
  }
  function describeDay() { const day = $('setDay').value; $('setDayHint').textContent = !day ? 'With a date, the next performance comes first for singers.' : Rehearsals.past(day) ? 'This day is over, so singers will not see the setlist.' : 'Singers see “' + when(day) + '”. It leaves their list after that day.'; }
  function drawSongs() {
    $('setNone').hidden = !!chosen.length; $('setNone').textContent = library.length ? 'No songs yet. Press a song below to add it.' : 'Your library is empty. Add a song on the Songs page first.';
    $('setSongs').replaceChildren(...chosen.map((id, i) => {
      const s = song(id), li = element('li'), name = element('span', (i + 1) + '. ' + s.title); if (!s.publishedAt) name.append(element('small', 'Not published yet'));
      const button = (icon, label, off, act) => { const b = iconed(element('button', '', { type: 'button', disabled: off, className: 'only' }), icon); b.setAttribute('aria-label', label + ' ' + s.title); b.onclick = act; return b; };
      const move = by => () => { chosen.splice(i, 1); chosen.splice(i + by, 0, id); drawSongs(); const [up, down] = $('setSongs').children[i + by].querySelectorAll('button'), used = by < 0 ? up : down; (used.disabled ? by < 0 ? down : up : used).focus(); tell(s.title + ' is now number ' + (i + by + 1) + '.'); };
      li.append(name, button('up', 'Move up', !i, move(-1)), button('down', 'Move down', i === chosen.length - 1, move(1)), button('close', 'Take off', false, () => { chosen.splice(i, 1); drawSongs(); ($('setSongs').children[Math.min(i, chosen.length - 1)]?.querySelector('button:last-child') || $('setLibraryTitle')).focus(); tell(s.title + ' is taken off.'); })); return li;
    }));
    const rest = library.filter(s => !chosen.includes(s.id)); $('setLibraryTitle').hidden = $('setLibrary').hidden = !rest.length;
    $('setLibrary').replaceChildren(...rest.map((s, i) => {
      const li = element('li'), b = element('button', '', { type: 'button' }); b.append(s.title); iconed(b, 'plus'); b.setAttribute('aria-label', 'Add ' + s.title);
      b.onclick = () => { const at = $('setLibrary').scrollTop; chosen.push(s.id); drawSongs(); $('setLibrary').scrollTop = at; ($('setLibrary').children[Math.min(i, rest.length - 2)]?.firstChild || $('setSave')).focus({ preventScroll: true }); tell(s.title + ' is added as number ' + chosen.length + '.'); };
      li.append(b); return li;
    }));
  }
  const link = f => { const a = element('a', f.name, { href: address(f), target: '_blank', rel: 'noopener' }); a.append(element('span', ' (opens in a new tab)', { className: 'sr' })); return a; };
  const size = bytes => bytes < 1e6 ? Math.max(1, Math.round(bytes / 1e3)) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB';
  function drawFiles(problem = '') {
    $('setFileProblem').textContent = problem; $('setAttach').disabled = files.length >= MOST_FILES;
    $('setFiles').replaceChildren(...files.map((f, i) => {
      const li = element('li'), box = element('div'), name = element('input', '', { type: 'text', maxLength: 80, value: f.name, autocomplete: 'off' }), about = element('small', KINDS[f.blob ? f.kind : ending(f.file)] + (f.blob ? ', ' + size(f.blob.size) : '')), off = iconed(element('button', '', { type: 'button', className: 'only' }), 'close');
      name.setAttribute('aria-label', 'Name of file ' + (i + 1) + ', as singers see it'); name.oninput = () => { f.name = name.value; };
      if (!f.blob) { const open = element('a', 'Open', { href: address(f), target: '_blank', rel: 'noopener' }); open.setAttribute('aria-label', 'Open ' + f.name + ' in a new tab'); about.append(' · ', open); }
      off.setAttribute('aria-label', 'Take off ' + f.name); off.onclick = () => { files.splice(i, 1); drawFiles(); ($('setFiles').children[Math.min(i, files.length - 1)]?.querySelector('button') || $('setAttach')).focus(); tell(f.name + ' is taken off.'); };
      box.append(name, about); li.append(box, off); return li;
    }));
  }
  function attach(picked) {
    const problems = [], before = files.length;
    for (const blob of picked) {
      const type = ending(blob.name);
      if (!KINDS[type]) problems.push('“' + blob.name + '” cannot be added. Please choose a PDF, a picture (JPG or PNG) or a Word file.');
      else if (!blob.size) problems.push('“' + blob.name + '” is empty.');
      else if (blob.size > MOST_MB * 1024 * 1024) problems.push('“' + blob.name + '” is too large. Files can have up to ' + MOST_MB + ' MB.');
      else if (files.length >= MOST_FILES) { problems.push('A setlist can have up to ' + MOST_FILES + ' files.'); break; }
      else files.push({ blob, kind: type, name: blob.name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim().slice(0, 80) || KINDS[type] });
    }
    drawFiles(problems.join(' ')); const added = files.length - before;
    if (added) { tell(added === 1 ? files[before].name + ' is added.' : added + ' files are added.'); $('setFiles').children[before].querySelector('input').focus(); }
  }
  // Files are sent when the setlist is saved. One that has arrived is not sent again if saving has to be repeated.
  async function send(list) {
    for (const f of list) if (f.blob) { say('Sending “' + f.name + '”…'); const file = crypto.randomUUID() + '.' + f.kind; await api('attachments/' + file, { method: 'PUT', body: f.blob }); f.file = file; delete f.blob; }
    return list.map(({ file, name }) => ({ file, name: name.trim() }));
  }
  function wire() {
    $('setAttach').onclick = () => $('setPicker').click();
    $('setPicker').onchange = () => { const picked = [...$('setPicker').files]; $('setPicker').value = ''; attach(picked); };
    $('setDay').oninput = $('setDay').onchange = describeDay;
    $('setNew').onclick = () => edit(); $('setCancel').onclick = () => { say(''); close(); $('setNew').focus(); };
    $('setForm').onsubmit = async e => {
      e.preventDefault(); const edit = editing, name = $('setName').value.trim(), day = $('setDay').value;
      if (!name) { say('Type a name first.'); $('setName').focus(); return; }
      const unnamed = files.findIndex(f => !f.name.trim());
      if (unnamed >= 0) { drawFiles('Type a name for this file first.'); $('setFiles').children[unnamed].querySelector('input').focus(); return; }
      // Sending files can take a while, and nothing should change under it.
      const songs = [...chosen], lock = on => { $('setForm').inert = $('setList').inert = on; };
      $('setSave').disabled = true; lock(true); say('Saving…');
      try {
        const sent = await send(files); say('Saving…');
        await api('setlists' + (edit ? '/' + edit.id : ''), { method: edit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, day, songs, files: sent }) });
        const seen = !Rehearsals.past(day) && (sent.length || songs.some(id => song(id)?.publishedAt));
        close(); lock(false); $('setSave').disabled = false; $('setNew').focus({ preventScroll: true }); // Before the list is read again, so that nothing typed meanwhile is lost.
        if (await load('Saved: ' + name + '.' + (seen ? ' Singers find it under Setlists.' : ''))) $('setStatus').scrollIntoView({ block: 'center' });
      } catch (e) { lock(false); drawFiles(); signedOut(e, say); $('setSave').disabled = false; $('setSave').focus(); }
      $('setSave').disabled = false;
    };
  }
  return { fetch, sorted, when, holds, kind, address, open, wire };
})();

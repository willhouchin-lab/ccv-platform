'use strict';
/* Setlists: performances and the songs that are sung there. The Setlists page of the studio, and the little that the singers' screens share with it.
   A setlist holds only the ids of songs, in order, so it always leads to what is published now. */
const Setlists = (() => {
  const fetch = () => api('setlists').then(r => r.json()).then(x => x.setlists);
  // The next performance first, then those without a day. Those that are over come apart, the latest first.
  function sorted(list, now = Rehearsals.today()) {
    const { ahead, over } = Rehearsals.groups(list.map(x => ({ ...x, rehearsal: x.day })), now), plain = groups => groups.flatMap(g => g.list.map(({ rehearsal, ...x }) => x));
    return { ahead: plain(ahead), over: plain(over) };
  }
  // "Today", "Tomorrow" or "Sunday, March 14th"
  const when = (day, now = Rehearsals.today()) => { const near = Rehearsals.name(day, now)[1]; return near === 'Today' || near === 'Tomorrow' ? near : Rehearsals.full(day); };

  let library = [], made = [], chosen = [], editing = null; // chosen: the ids in the form, in order. editing: the performance that is being changed.
  const say = text => { $('setStatus').textContent = text; }, tell = text => { $('setSaid').textContent = text; };
  const song = id => library.find(s => s.id === id), count = n => n + (n === 1 ? ' song' : ' songs');

  async function open() { $('setList').replaceChildren(); $('setForm').hidden = true; say(''); if (director && await load()) fill(); }
  async function load(note = '') {
    say(note || 'Loading…');
    try {
      const [songs, list] = await Promise.all([api('drafts').then(r => r.json()), fetch()]);
      library = songs.songs; made = list.map(x => ({ ...x, songs: x.songs.filter(song) })); chosen = chosen.filter(song);
      $('setForm').hidden = false; draw(); say(note || (made.length ? '' : 'There are no performances yet.')); return true;
    } catch (e) { $('setForm').hidden = true; $('setList').replaceChildren(); signedOut(e, say); return false; }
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
    const songs = x.songs.map(song), waiting = songs.filter(s => !s.publishedAt), change = element('button', 'Change'), remove = element('button', 'Remove', { className: 'danger' }), buttons = element('div', '', { className: 'row' });
    const li = listRow(x.name, (x.day ? Rehearsals.full(x.day) + ', ' + x.day.slice(0, 4) : 'No day yet') + ' · ' + (songs.length ? count(songs.length) + ': ' + songs.map(s => s.title).join(', ') : 'no songs yet'));
    if (!Rehearsals.past(x.day) && (!songs.length || waiting.length)) li.append(element('p', !songs.length ? 'Singers see this performance once it has a published song.' : 'Not published yet: ' + waiting.map(s => s.title).join(', ') + '. ' + (waiting.length === songs.length ? 'Singers see this performance once one of its songs is published.' : 'Singers see the other songs.'), { className: 'hint' }));
    change.setAttribute('aria-label', 'Change ' + x.name); remove.setAttribute('aria-label', 'Remove ' + x.name);
    change.onclick = () => { say(''); fill(x); $('setHeading').focus(); $('setHeading').scrollIntoView({ block: 'start' }); };
    remove.onclick = async () => {
      if (!confirm('Remove the performance “' + x.name + '”?\n\nSingers no longer see it. Its songs and their recordings stay.')) return;
      remove.disabled = change.disabled = true; say('Removing…');
      try { await api('setlists/' + x.id, { method: 'DELETE' }); if (editing?.id === x.id) fill(); await load(x.name + ' is removed.'); $('setHeading').focus(); } catch (e) { remove.disabled = change.disabled = false; signedOut(e, say); }
    };
    buttons.append(change, remove); li.append(buttons); return li;
  }

  /* The form */

  function fill(x = null) {
    editing = x; chosen = x ? [...x.songs] : [];
    $('setHeading').textContent = x ? 'Change this performance' : 'New performance'; $('setSave').textContent = x ? 'Save changes' : 'Save performance'; $('setCancel').hidden = !x;
    $('setName').value = x?.name || ''; $('setDay').value = x?.day || ''; describeDay(); drawSongs(); tell('');
  }
  function describeDay() { const day = $('setDay').value; $('setDayHint').textContent = !day ? 'With a day, the next performance comes first in the singers’ list.' : Rehearsals.past(day) ? 'This day is over, so singers will not see the performance.' : 'Singers see “' + when(day) + '”. It leaves their list after that day.'; }
  function drawSongs() {
    $('setNone').hidden = !!chosen.length; $('setNone').textContent = library.length ? 'No songs yet. Press a song below to add it.' : 'Your library is empty. Add a song on the Songs page first.';
    $('setSongs').replaceChildren(...chosen.map((id, i) => {
      const s = song(id), li = element('li'), name = element('span', (i + 1) + '. ' + s.title); if (!s.publishedAt) name.append(element('small', 'Not published yet'));
      const button = (text, label, off, act) => { const b = element('button', text, { type: 'button', disabled: off }); b.setAttribute('aria-label', label + ' ' + s.title); b.onclick = act; return b; };
      const move = by => () => { chosen.splice(i, 1); chosen.splice(i + by, 0, id); drawSongs(); const [up, down] = $('setSongs').children[i + by].querySelectorAll('button'), used = by < 0 ? up : down; (used.disabled ? by < 0 ? down : up : used).focus(); tell(s.title + ' is now number ' + (i + by + 1) + '.'); };
      li.append(name, button('↑', 'Move up', !i, move(-1)), button('↓', 'Move down', i === chosen.length - 1, move(1)), button('✕', 'Take off', false, () => { chosen.splice(i, 1); drawSongs(); ($('setSongs').children[Math.min(i, chosen.length - 1)]?.querySelector('button:last-child') || $('setLibraryTitle')).focus(); tell(s.title + ' is taken off.'); })); return li;
    }));
    const rest = library.filter(s => !chosen.includes(s.id)); $('setLibraryTitle').hidden = $('setLibrary').hidden = !rest.length;
    $('setLibrary').replaceChildren(...rest.map((s, i) => {
      const li = element('li'), b = element('button', '', { type: 'button' }); b.append(element('b', '+ '), s.title); b.setAttribute('aria-label', 'Add ' + s.title);
      b.onclick = () => { const at = $('setLibrary').scrollTop; chosen.push(s.id); drawSongs(); $('setLibrary').scrollTop = at; ($('setLibrary').children[Math.min(i, rest.length - 2)]?.firstChild || $('setSave')).focus({ preventScroll: true }); tell(s.title + ' is added as number ' + chosen.length + '.'); };
      li.append(b); return li;
    }));
  }
  function wire() {
    $('setDay').oninput = $('setDay').onchange = describeDay;
    $('setCancel').onclick = () => { say(''); fill(); $('setHeading').focus(); };
    $('setForm').onsubmit = async e => {
      e.preventDefault(); const edit = editing, name = $('setName').value.trim(), day = $('setDay').value;
      if (!name) { say('Type a name first.'); $('setName').focus(); return; }
      $('setSave').disabled = true; say('Saving…');
      try {
        await api('setlists' + (edit ? '/' + edit.id : ''), { method: edit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, day, songs: chosen }) });
        const seen = !Rehearsals.past(day) && chosen.some(id => song(id)?.publishedAt);
        fill(); $('setSave').disabled = false; $('setHeading').focus({ preventScroll: true }); // Before the list is read again, so that nothing typed meanwhile is lost.
        if (await load('Saved: ' + name + '.' + (seen ? ' Singers find it under Setlists.' : ''))) $('setStatus').scrollIntoView({ block: 'center' });
      } catch (e) { signedOut(e, say); }
      $('setSave').disabled = false;
    };
  }
  return { fetch, sorted, when, open, wire };
})();

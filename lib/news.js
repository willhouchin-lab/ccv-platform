'use strict';
/* News: messages from the team to the members, the newest first. The News page of the studio, and how a message looks on the members' screens. */
const News = (() => {
  const fetch = () => api('news').then(r => r.json()).then(x => x.news);
  const SEEN = 'ccv-news-seen', FRESH_DAYS = 14;

  /* What members see */

  // "Today", "Yesterday", "Sunday, March 14th", and with the year once that is another one. The day is the one on the reader's own calendar.
  function when(iso, now = new Date()) {
    const day = Rehearsals.today(new Date(iso)), before = new Date(now); before.setDate(before.getDate() - 1);
    return day === Rehearsals.today(now) ? 'Today' : day === Rehearsals.today(before) ? 'Yesterday' : Rehearsals.full(day) + (day.slice(0, 4) === String(now.getFullYear()) ? '' : ', ' + day.slice(0, 4));
  }
  // This phone remembers how far its owner has read. Old messages are never announced as new, so that somebody who has just joined is not told about a whole year.
  const seen = () => { try { return localStorage.getItem(SEEN) || ''; } catch { return ''; } };
  const isNew = (x, last = seen(), now = Date.now()) => x.postedAt > last && now - Date.parse(x.postedAt) < FRESH_DAYS * 864e5;
  function markSeen(list) { try { if (list[0]?.postedAt > seen()) localStorage.setItem(SEEN, list[0].postedAt); } catch { /* Then they stay new. */ } }
  function article(x) {
    const li = element('li'), box = element('article'), head = element('div', '', { className: 'postHead' }), date = element('time', when(x.postedAt), { dateTime: x.postedAt });
    head.append(date); if (isNew(x)) head.append(element('span', 'New', { className: 'tag new' }));
    box.append(element('h2', x.title), head, ...Writing.show(Writing.blocksOf(x))); li.append(box); return li;
  }
  // The latest ones first, and the rest behind a button.
  function posts(list, box, first = 10) {
    const items = list.map(article); markSeen(list); box.append(...items.slice(0, first));
    if (items.length <= first) return;
    const li = element('li'), more = element('button', 'Older news', { className: 'older' }); li.append(more); box.append(li);
    more.onclick = () => { li.replaceWith(...items.slice(first)); const h = items[first].querySelector('h2'); h.tabIndex = -1; h.focus({ preventScroll: true }); };
  }

  /* The studio's page */

  let made = [], editing = null, box = null; // editing: the message that is being changed. box: where the text is written, see lib/writing.js.
  const say = text => { $('newsStatus').textContent = text; };
  const changed = () => $('newsHead').value.trim() !== (editing?.title || '') || box.changed();

  // Whatever somebody was writing is still there after a look at another page or after signing in again.
  async function open() { $('newsList').replaceChildren(); if ($('newsForm').hidden || !changed()) close(); $('newsNew').hidden = true; say(''); if (director) await load(); }
  function edit(x = null) { say(''); fill(x); $('newsForm').hidden = false; $('newsNew').hidden = true; $('newsHeading').focus({ preventScroll: true }); $('newsPage').scrollIntoView({ block: 'start' }); }
  function close() { fill(); $('newsForm').hidden = true; $('newsNew').hidden = false; }
  const leave = () => $('newsForm').hidden || !changed() || confirm('Discard what you have written?');
  async function load(note = '') {
    say(note || 'Loading…');
    try { made = await fetch(); $('newsNew').hidden = !$('newsForm').hidden; $('newsList').replaceChildren(...made.map(row)); say(note || (made.length ? '' : 'No news yet. What you post here is on the members’ first screen.')); return true; }
    catch (e) { $('newsNew').hidden = true; $('newsList').replaceChildren(); signedOut(e, say); return false; }
  }
  function row(x) {
    const li = listRow(x.title, when(x.postedAt) + (x.createdBy ? ' · ' + (x.createdBy === 'owner' ? 'Owner' : x.createdBy) : '')), change = iconed(element('button', 'Change'), 'edit'), remove = iconed(element('button', 'Remove', { className: 'danger' }), 'trash'), buttons = element('div', '', { className: 'row' }), text = element('div', '', { className: 'postText' });
    change.setAttribute('aria-label', 'Change ' + x.title); remove.setAttribute('aria-label', 'Remove ' + x.title);
    change.onclick = () => { if (leave()) edit(x); };
    remove.onclick = async () => {
      if (!confirm('Remove “' + x.title + '”?\n\nMembers no longer see it. This cannot be undone.')) return;
      remove.disabled = change.disabled = true; say('Removing…');
      try { await api('news/' + x.id, { method: 'DELETE' }); if (editing?.id === x.id) close(); await load(x.title + ' is removed.'); $('newsTitle').focus(); } catch (e) { remove.disabled = change.disabled = false; signedOut(e, say); }
    };
    buttons.append(change, remove); li.firstChild.append(buttons); text.append(...Writing.show(Writing.blocksOf(x))); li.append(text); return li;
  }
  function fill(x = null) {
    editing = x; $('newsHeading').textContent = x ? 'Change this post' : 'New post'; $('newsSave').textContent = x ? 'Save changes' : 'Post to members';
    $('newsHead').value = x?.title || ''; box.fill(x ? Writing.blocksOf(x) : []); $('newsHint').textContent = x ? 'It keeps its date and place, and is not marked as new again.' : 'Select words, then press a button to change how they look.';
  }
  function wire() {
    box = Writing.editor($('newsBody'), $('newsTools'), say); $('newsBodyName').onclick = () => box.focus();
    $('newsNew').onclick = () => edit(); $('newsCancel').onclick = () => { if (!leave()) return; say(''); close(); $('newsNew').focus(); };
    $('newsForm').onsubmit = async e => {
      e.preventDefault(); const edit = editing, title = $('newsHead').value.trim(), content = box.value();
      if (!title || !content.length) { say(title ? 'Type a message first.' : 'Type a title first.'); if (title) box.focus(); else $('newsHead').focus(); return; }
      // Sending pictures can take a while, and nothing should change under it.
      const lock = on => { box.lock(on); $('newsHead').disabled = $('newsCancel').disabled = $('newsSave').disabled = on; }; lock(true); say(edit ? 'Saving…' : 'Posting…');
      try {
        await box.send(content);
        await api('news' + (edit ? '/' + edit.id : ''), { method: edit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, content }) });
        lock(false); close(); $('newsNew').focus({ preventScroll: true });
        if (await load(edit ? 'Saved: ' + title + '.' : 'Posted. Members find it under News.')) $('newsStatus').scrollIntoView({ block: 'center' });
      } catch (e) { lock(false); signedOut(e, say); }
    };
  }
  return { fetch, when, isNew, posts, open, wire };
})();

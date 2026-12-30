'use strict';
/* Text with formatting, for News: how it is written in the studio and how it is shown.
   It is kept as a list of blocks, never as HTML, so that nothing but these few things can ever reach a member's phone:
     { kind: 'p' or 'h', align, text: runs }   a paragraph or a heading
     { kind: 'ul' or 'ol', items: [runs] }     a list with bullets or numbers
     { kind: 'img', file, alt, width, height } a picture, and what it shows in words
   A run is { text, b, i, u, href }: words that look the same. align is 'center', 'right' or 'justify', or missing for the left. */
const Writing = (() => {
  /* Showing it */

  // Cuts a message into plain text and web or mail addresses, which become links. A full stop or bracket after an address is not part of it.
  function pieces(text) {
    const out = []; let from = 0;
    for (const m of text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"“”]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi)) {
      let found = m[0].replace(/[.,;:!?'’]+$/, ''); if (found.endsWith(')') && !found.includes('(')) found = found.slice(0, -1).replace(/[.,;:!?'’]+$/, '');
      if (m.index > from) out.push({ text: text.slice(from, m.index) });
      out.push({ text: found, href: address(found) }); from = m.index + found.length;
    }
    if (from < text.length) out.push({ text: text.slice(from) });
    return out;
  }
  // What somebody typed as an address, as a link: web and mail only. Empty if it is neither.
  function address(typed) {
    const s = typed.trim(); if (/^mailto:[^\s@]+@[^\s@]+$/i.test(s)) return s; if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(s)) return 'mailto:' + s;
    try { const url = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); return /^https?:$/.test(url.protocol) && /\.[^.]/.test(url.hostname) && !/\s/.test(s) && (/^https?:\/\//i.test(s) || !/^[a-z][a-z\d+.-]*:(?!\d)/i.test(s)) ? /^https?:\/\//i.test(s) ? s : 'https://' + s : ''; } catch { return ''; }
  }
  const lines = text => text.split('\n').flatMap((s, i) => i ? [element('br'), s] : [s]);
  function words(runs, editing) {
    return runs.flatMap(r => (r.href || editing ? [{ text: r.text, href: r.href }] : pieces(r.text)).map(x => {
      let el = document.createDocumentFragment(); el.append(...lines(x.text));
      for (const tag of ['u', 'i', 'b']) if (r[tag]) { const outer = element(tag); outer.append(el); el = outer; }
      if (x.href) { const a = element('a', '', { href: x.href, ...(x.href.startsWith('mailto:') ? {} : { target: '_blank', rel: 'noopener noreferrer' }) }); a.append(el); el = a; }
      return el;
    }));
  }
  // editing: for the box where it is written, where addresses stay plain and pictures can be pressed. source: where a picture is, for one that has not been sent yet.
  function show(blocks, { editing = false, source = file => '/api/pictures/' + file } = {}) {
    return blocks.map(b => {
      if (b.kind === 'img') return figure(b, source(b.file), editing);
      const el = element({ p: 'p', h: 'h3', ul: 'ul', ol: 'ol' }[b.kind]);
      if (b.items) el.append(...b.items.map(runs => { const li = element('li'); li.append(...words(runs, editing)); return li; })); else el.append(...words(b.text, editing));
      if (b.align) el.style.textAlign = b.align; return el;
    });
  }
  function figure({ file, alt, width, height }, src, editing) {
    const el = element('figure'), img = element('img', '', { alt, width, height, src }); if (!editing) img.loading = 'lazy'; el.append(img);
    if (editing) { el.contentEditable = 'false'; el.dataset.file = file; img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', 'Picture: ' + alt + '. Change or remove'); }
    return el;
  }
  // Messages from before there was formatting: an empty line begins a new paragraph.
  const plain = text => text.split(/\n\s*\n/).filter(s => s.trim()).map(s => ({ kind: 'p', text: [{ text: s.trim() }] }));
  const blocksOf = x => x.content || plain(x.body);

  /* Reading what is in the box, or what was pasted from somewhere else. Everything that is not known here is left out, and only its words stay. */

  const BLOCK = /^(P|DIV|H[1-6]|BLOCKQUOTE|PRE|TR|TABLE|TBODY|SECTION|ARTICLE|HEADER|FOOTER|FIGCAPTION|DL|DT|DD)$/, SKIP = /^(STYLE|SCRIPT|HEAD|META|TITLE|TEMPLATE|NOSCRIPT|BUTTON|SELECT|TEXTAREA|SVG|IFRAME|OBJECT)$/i;
  function read(root) {
    const out = []; let open = null; // open: the runs that text goes to
    const close = () => { open = null; };
    const into = how => {
      if (open) return open;
      if (how.list) { let list = out.at(-1); if (list?.from !== how.list.from) out.push(list = { kind: how.list.kind, from: how.list.from, items: [], align: how.align }); list.items.push(open = []); }
      else { const b = { kind: how.heading ? 'h' : 'p', align: how.align, text: open = [] }; out.push(b); }
      return open;
    };
    const put = (text, how) => { const runs = into(how); runs.push({ text, ...(how.b && !(how.heading && !how.list) ? { b: true } : {}), ...(how.i ? { i: true } : {}), ...(how.u && !how.href ? { u: true } : {}), ...(how.href ? { href: how.href } : {}) }); };
    (function walk(node, how) {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { const text = n.data.replace(/[\u200b\ufeff]/g, '').replace(/[ \t\r\n]+/g, ' ').replace(/\u00a0/g, ' '); if (text && (open || text.trim())) put(text, how); continue; }
        if (n.nodeType !== 1 || SKIP.test(n.tagName)) continue;
        const tag = n.tagName, css = n.style || {}, raw = n.getAttribute('style') || '';
        if (/mso-list:\s*ignore/i.test(raw) || css.display === 'none') continue; // The bullet that Word draws itself.
        if (tag === 'BR') { if (open) put('\n', how); continue; }
        if (tag === 'FIGURE' && n.dataset.file) { close(); const img = n.querySelector('img'); out.push({ kind: 'img', file: n.dataset.file, alt: img.alt, width: Number(img.getAttribute('width')), height: Number(img.getAttribute('height')) }); continue; }
        const next = { ...how }, align = css.textAlign || n.getAttribute('align') || '';
        if (align) next.align = { center: 'center', right: 'right', end: 'right', justify: 'justify' }[align.toLowerCase().replace('-webkit-', '')];
        if (tag === 'B' || tag === 'STRONG') next.b = true; if (tag === 'I' || tag === 'EM') next.i = true; if (tag === 'U' || tag === 'INS') next.u = true;
        if (css.fontWeight) next.b = css.fontWeight === 'bold' || css.fontWeight === 'bolder' || Number(css.fontWeight) >= 600;
        if (css.fontStyle) next.i = css.fontStyle !== 'normal'; const line = css.textDecorationLine || css.textDecoration || ''; if (line) next.u = /underline/.test(line) || next.u && !/none/.test(line);
        if (tag === 'A') { const href = address(n.getAttribute('href') || ''); if (href) next.href = href; }
        const word = /mso-list:/i.test(raw) && /MsoListParagraph/i.test(n.className);
        if (word) { const last = out.at(-1), mark = n.textContent.trim(); const kind = /^\(?\w{1,3}[.)]/.test(mark) ? 'ol' : 'ul'; next.list = last?.word === kind ? last.key : { kind, from: {} }; }
        if (tag === 'UL' || tag === 'OL') { close(); next.list = { kind: tag.toLowerCase(), from: how.list && how.list.from || n }; if (how.list) next.list.kind = how.list.kind; next.heading = false; walk(n, next); close(); continue; }
        if (tag === 'LI') { close(); if (!next.list) next.list = { kind: 'ul', from: n.parentNode }; walk(n, next); close(); continue; }
        if (BLOCK.test(tag)) {
          if (/^H[1-6]$/.test(tag)) next.heading = true; else if (tag === 'P') next.heading = false;
          // Paragraphs inside one point of a list stay in it.
          if (how.list && open) { if (open.length) put('\n', how); walk(n, next); continue; }
          close(); walk(n, next); close(); if (word && out.at(-1)?.items) Object.assign(out.at(-1), { word: next.list.kind, key: next.list }); continue;
        }
        if (tag === 'TD' || tag === 'TH') { if (open) put(' ', how); }
        walk(n, next);
      }
    })(root, {});
    return out.map(tidy).filter(Boolean);
  }
  // Joins runs that look the same, and takes away spaces and empty lines at both ends. Nothing is left of an empty block.
  function join(runs) {
    const out = [];
    for (const r of runs) { const last = out.at(-1); if (last && ['b', 'i', 'u', 'href'].every(k => last[k] === r[k])) last.text += r.text; else out.push({ ...r }); }
    for (const [at, ends] of [[0, /^\s+/], [-1, /\s+$/]]) while (out.length) { const r = out.at(at); r.text = r.text.replace(ends, ''); if (r.text) break; at ? out.pop() : out.shift(); }
    return out;
  }
  function tidy({ kind, align, text, items, file, alt, width, height }) {
    if (kind === 'img') return { kind, file, alt, width, height };
    const more = align ? { align } : {};
    if (items) { const full = items.map(join).filter(r => r.length); return full.length ? { kind, ...more, items: full } : null; }
    const runs = join(text); return runs.length ? { kind, ...more, text: runs } : null;
  }

  /* Pictures */

  // Every picture is drawn again before it is sent, at a size that phones load quickly. That also leaves out the place where a photo was taken.
  async function shrink(blob, most = 1600) {
    const url = URL.createObjectURL(blob), img = new Image(); img.src = url;
    try {
      await img.decode(); const by = Math.min(1, most / Math.max(img.naturalWidth, img.naturalHeight)), canvas = element('canvas', '', { width: Math.max(1, Math.round(img.naturalWidth * by)), height: Math.max(1, Math.round(img.naturalHeight * by)) }), g = canvas.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height); g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const small = await new Promise(done => canvas.toBlob(done, 'image/jpeg', .86)); if (!small) throw Error();
      return { blob: small, width: canvas.width, height: canvas.height };
    } catch { throw Error('“' + (blob.name || 'This picture') + '” could not be opened. Please choose a JPG or PNG picture.'); } finally { URL.revokeObjectURL(url); }
  }

  /* The box where it is written, with its buttons. box: the element people type in. bar: where the buttons go. say: tells about problems. */

  const TOOLS = [['bold', 'Bold', 'bold'], ['italic', 'Italic', 'italic'], ['underline', 'Underline', 'underline'], ['heading', 'Heading'], ['left', 'Align left', 'justifyLeft'], ['center', 'Center', 'justifyCenter'], ['right', 'Align right', 'justifyRight'], ['justify', 'Justify', 'justifyFull'], ['bullets', 'Bullet list', 'insertUnorderedList'], ['order', 'Numbered list', 'insertOrderedList'], ['link', 'Link'], ['picture', 'Picture']], MOST_PICTURES = 10;
  function editor(box, bar, say) {
    const waiting = new Map(), buttons = {}, run = (what, value) => document.execCommand(what, false, value); // waiting: pictures that have not been sent yet, by the name they will have.
    let place = null, start = '';
    const inside = () => { const s = getSelection(); return s.rangeCount && box.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : null; };
    const keep = () => { place = inside()?.cloneRange() || place; };
    // Goes back to where the cursor was before a window opened or a button was pressed.
    function back() { box.focus({ preventScroll: true }); if (place && box.contains(place.commonAncestorContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(place); } else getSelection().selectAllChildren(box), getSelection().collapseToEnd(); }
    const above = tags => { const range = inside(); let n = range?.commonAncestorContainer; if (n === box) n = box.childNodes[range.startOffset]; while (n && n !== box) { if (tags.test(n.nodeName)) return n; n = n.parentNode; } return null; };
    // There is always a line to type in before and after a picture.
    function room() { const line = () => { const p = element('p'); p.append(element('br')); return p; }; if (!box.firstChild) box.append(line()); if (box.firstChild.nodeName === 'FIGURE') box.prepend(line()); if (box.lastChild.nodeName === 'FIGURE') box.append(line()); for (const f of box.querySelectorAll('figure+figure')) f.before(line()); }
    function light() {
      if (!inside()) return; const on = what => { try { return document.queryCommandState(what); } catch { return false; } }, heading = !!above(/^H[1-6]$/);
      for (const [name, , what] of TOOLS) if (name !== 'picture') buttons[name].setAttribute('aria-pressed', String(name === 'heading' ? heading : name === 'link' ? !!above(/^A$/) : name === 'bold' ? !heading && on(what) : name === 'left' ? !['justifyCenter', 'justifyRight', 'justifyFull'].some(on) : on(what)));
    }
    function press(name, what) {
      keep(); if (name === 'picture') { $('newsPicker').click(); return; } if (name === 'link') { linkOpen(); return; }
      back(); if (name === 'heading') { if (above(/^LI$/)) { say('A heading cannot be inside a list.'); return; } run('formatBlock', above(/^H[1-6]$/) ? '<p>' : '<h3>'); } else run(what); room(); light();
    }
    for (const [name, label, what] of TOOLS) {
      const b = iconed(element('button', name === 'picture' ? 'Add picture' : '', { type: 'button', title: label, className: name === 'picture' ? '' : 'only' }), 'text-' + name); if (name !== 'picture') { b.setAttribute('aria-label', label); b.setAttribute('aria-pressed', 'false'); }
      b.onmousedown = e => e.preventDefault(); /* The words stay selected. */ b.onclick = () => press(name, what); buttons[name] = b; bar.append(b);
    }
    document.addEventListener('selectionchange', light);
    box.addEventListener('focus', () => { run('defaultParagraphSeparator', 'p'); run('styleWithCSS', false); room(); });
    box.addEventListener('input', () => { room(); light(); }); box.addEventListener('blur', keep);
    box.addEventListener('paste', e => {
      e.preventDefault(); const data = e.clipboardData, html = data.getData('text/html'), pictures = [...data.files].filter(f => f.type.startsWith('image/'));
      const blocks = html ? read(new DOMParser().parseFromString(html, 'text/html').body).filter(b => b.kind !== 'img') : plain(data.getData('text/plain').replace(/\r\n?/g, '\n'));
      if (!blocks.length) { if (pictures.length) { keep(); void pictureOpen(pictures[0]); } return; }
      const holder = element('div'); if (blocks.length === 1 && blocks[0].text) holder.append(...words(blocks[0].text, true)); else holder.append(...show(blocks, { editing: true })); run('insertHTML', holder.innerHTML); room();
    });
    box.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    box.addEventListener('drop', e => { e.preventDefault(); const picture = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (picture) { place = null; void pictureOpen(picture); } });

    // A window tells that it is closed a moment later. By then somebody may be typing again, so the cursor is only moved there after Escape.
    let settled = false; const shut = dialog => { settled = true; dialog.close(); back(); };
    for (const dialog of [$('linkDialog'), $('pictureDialog')]) dialog.addEventListener('close', () => { if (!settled) back(); settled = false; });

    /* A link */

    let link = null;
    function linkOpen() { back(); link = above(/^A$/); const range = inside(); $('linkWords').value = link ? link.textContent : range ? String(range).replace(/\s+/g, ' ') : ''; $('linkTo').value = (link?.getAttribute('href') || '').replace(/^mailto:/i, ''); $('linkRemove').hidden = !link; $('linkProblem').textContent = ''; $('linkDialog').showModal(); $($('linkWords').value ? 'linkTo' : 'linkWords').focus(); }
    $('linkCancel').onclick = () => shut($('linkDialog'));
    $('linkRemove').onclick = () => { link.replaceWith(...link.childNodes); shut($('linkDialog')); };
    $('linkForm').onsubmit = e => {
      e.preventDefault(); const href = address($('linkTo').value), label = $('linkWords').value.trim() || $('linkTo').value.trim();
      if (!href) { $('linkProblem').textContent = 'Type a web address such as example.org, or an email address.'; $('linkTo').focus(); return; }
      shut($('linkDialog'));
      if (link) { link.href = href; if (link.textContent !== label) link.textContent = label; }
      else { if (String(inside() || '').replace(/\s+/g, ' ').trim() === label) run('createLink', href); else { const holder = element('div'); holder.append(...words([{ text: label, href }], true)); run('insertHTML', holder.innerHTML); } }
      light();
    };

    /* A picture: chosen, described, then put after the paragraph with the cursor. Pressing one that is there opens the same window. */

    let picked = null, changing = null, preview = '';
    async function pictureOpen(blob, figure = null) {
      if (!figure && box.querySelectorAll('figure').length >= MOST_PICTURES) { say('A post can have up to ' + MOST_PICTURES + ' pictures.'); return; }
      try { picked = blob && await shrink(blob); } catch (e) { say(e.message); return; }
      say(''); changing = figure; const img = figure?.querySelector('img'); if (preview) URL.revokeObjectURL(preview); preview = picked ? URL.createObjectURL(picked.blob) : '';
      $('pictureTitle').textContent = figure ? 'Change this picture' : 'Add a picture'; $('pictureSave').textContent = figure ? 'Save' : 'Add picture'; $('pictureSeen').src = preview || img.src; $('pictureAlt').value = img?.alt || ''; $('pictureRemove').hidden = !figure; $('pictureProblem').textContent = ''; $('pictureDialog').showModal(); $('pictureAlt').focus();
    }
    $('newsPicker').onchange = () => { const [blob] = $('newsPicker').files; $('newsPicker').value = ''; if (blob) void pictureOpen(blob); };
    $('pictureCancel').onclick = () => shut($('pictureDialog'));
    $('pictureRemove').onclick = () => { const next = changing.nextElementSibling; changing.remove(); room(); if (next?.isConnected) { place = document.createRange(); place.setStart(next, 0); } shut($('pictureDialog')); };
    $('pictureForm').onsubmit = e => {
      e.preventDefault(); const alt = $('pictureAlt').value.replace(/\s+/g, ' ').trim();
      if (!alt) { $('pictureProblem').textContent = 'Say in a few words what the picture shows.'; $('pictureAlt').focus(); return; }
      if (changing) { const img = changing.querySelector('img'); img.alt = alt; img.setAttribute('aria-label', 'Picture: ' + alt + '. Change or remove'); }
      else {
        const file = crypto.randomUUID() + '.jpg', el = figure({ file, alt, width: picked.width, height: picked.height }, URL.createObjectURL(picked.blob), true); waiting.set(file, picked.blob);
        let at = place && box.contains(place.startContainer) ? place.startContainer : null; while (at && at.parentNode !== box) at = at === box ? null : at.parentNode;
        if (at) at.after(el); else box.append(el); if (at && !at.textContent.trim() && !at.querySelector('img') && at.nodeName === 'P' && at.previousSibling) at.remove();
        room(); const next = el.nextElementSibling; place = document.createRange(); place.setStart(next, 0); place.collapse(true);
      }
      shut($('pictureDialog'));
    };
    const pressed = e => { const f = e.target.closest?.('figure'); if (f && box.contains(f)) { e.preventDefault(); void pictureOpen(null, f); } };
    box.addEventListener('click', pressed); box.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target !== box) pressed(e); });

    const value = () => read(box);
    return {
      value, focus: () => box.focus(), changed: () => JSON.stringify(value()) !== start,
      fill(blocks) { waiting.clear(); place = null; box.replaceChildren(...show(blocks, { editing: true })); room(); start = JSON.stringify(value()); for (const b of Object.values(buttons)) if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', 'false'); },
      // Sends the pictures that are still in the text. One that has arrived is not sent again if saving has to be repeated.
      async send(blocks) { for (const b of blocks) if (waiting.has(b.file)) { await api('pictures/' + b.file, { method: 'PUT', body: waiting.get(b.file) }); waiting.delete(b.file); } },
      lock(on) { box.contentEditable = String(!on); for (const b of Object.values(buttons)) b.disabled = on; },
    };
  }
  return { pieces, address, show, blocksOf, read, editor };
})();

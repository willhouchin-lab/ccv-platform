// Server side of guide sharing. Runs on Cloudflare Pages for every address under /api/.
//
// Settings made in the Cloudflare dashboard, separately for Production and Preview:
//   GUIDES          R2 bucket that holds published songs
//   OWNER_PASSCODE  secret passcode of the owner, who alone can add people and choose the members' passcode
//
// What is stored in the bucket:
//   config/choir.json        the token inside the choir link, which let members in before there was a passcode
//   config/member.json       the passcode that members type once on each device, and what their devices keep to show that they did. Without this file, only phones that opened a choir link get in
//   config/team.json         the people who may publish: a name and a scrambled copy of their personal code
//   config/assignments.json  what singers are asked to practice: a song, a range of measures, and perhaps a rehearsal day and a note
//   config/setlists.json     performances: a name, perhaps a day, and songs in the order they are sung, and files such as a PDF with the details
//   attachments/<name>       those files
//   config/news.json         messages from the team to the members: a title, a text with its formatting and when it was posted
//   pictures/<name>          the pictures in those messages
//   manifests/<song>.json    what a published song consists of
//   versions/<score>.json    which song a corrected score belongs to
//   files/<song>/<name>      its score and the recordings, one or more per voice
//   work/<song>.json         the team's own copy of a song: its score, settings and every recording, published or not
//   drafts/<song>/<name>     the score and recordings of that copy. Only people with a code can reach these two
// <song> is the fingerprint of the score that was published first, so publishing the same score again updates the same song.
// A corrected score has another fingerprint, its version, and stays the same song.

const DIRECTOR_COOKIE = 'ccv_director', CHOIR_COOKIE = 'ccv_choir', MEMBER_COOKIE = 'ccv_member';
const DIRECTOR_DAYS = 30, CHOIR_DAYS = 400; // 400 days is the longest a browser will keep a cookie.
const MAX_ASSIGNMENTS = 300, MAX_SETLISTS = 200, MAX_SETLIST_SONGS = 100, MAX_SETLIST_FILES = 10, MAX_PEOPLE = 100, MAX_NEWS = 300, CODE_LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // Without 0, O, 1, I and L, which look alike.
const MAX_FILE_BYTES = 40 * 1024 * 1024, MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const LEFTOVER_MS = 24 * 60 * 60 * 1000;
const SONG_ID = /^[0-9a-f]{64}$/, FILE_NAME = /^[0-9a-f-]{36}\.(musicxml|m4a|webm|ogg)$/;
// Files on setlists. Only kinds that cannot run anything in the browser. Word files are saved or opened in an app, the others are shown.
const ATTACHMENT_NAME = /^[0-9a-f-]{36}\.(pdf|jpg|png|docx?)$/;
const ATTACHMENT_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const PICTURE_NAME = /^[0-9a-f-]{36}\.jpg$/, MAX_PICTURE_BYTES = 5 * 1024 * 1024, MAX_PICTURES = 10; // The studio makes every picture smaller before it sends it.
const TYPES = { musicxml: 'text/plain; charset=utf-8', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg' };

class Refusal extends Error {
  constructor(status, message, more = {}) { super(message); this.status = status; this.more = more; }
}

export async function onRequest({ request, env }) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof Refusal) return json({ error: e.message, ...e.more }, e.status);
    console.error(e);
    return json({ error: 'The choir storage had a problem. Please try again.' }, 500);
  }
}

async function route(request, env) {
  const url = new URL(request.url), path = url.pathname.replace(/^\/api\/?/, '').split('/'), method = request.method;
  const at = (verb, ...pattern) => method === verb && path.length === pattern.length && pattern.every((p, i) => p === null || p === path[i]);
  if (method !== 'GET' && request.headers.get('Origin') !== url.origin) throw new Refusal(403, 'This request did not come from the practice site.');

  if (at('GET', 'status')) return status(request, env);
  if (!env.GUIDES) throw new Refusal(503, 'Choir storage is not connected to this site yet.');
  if (at('POST', 'director')) return signIn(request, env);
  if (at('POST', 'choir')) return enterChoir(request, env);
  if (at('POST', 'member')) return enterMember(request, env);

  if (at('DELETE', 'director')) return json({ ok: true }, 200, cookie(DIRECTOR_COOKIE, '', 0));

  const director = await whoIs(request, env);
  if (path[0] === 'team' || at('POST', 'link', 'replace') || at('PUT', 'member') || at('DELETE', 'member')) {
    if (!director) throw new Refusal(401, 'Please enter the passcode again.');
    if (!director.owner) throw new Refusal(403, 'Only the owner passcode can do this.');
    if (at('POST', 'link', 'replace')) return json({ token: await replaceChoirToken(env) });
    if (at('PUT', 'member')) return setMemberPasscode(request, env);
    if (at('DELETE', 'member')) { await env.GUIDES.delete([MEMBER_KEY]); return json({ passcode: '' }); }
    if (at('GET', 'team')) return json({ people: (await team(env)).people.map(withoutHash) });
    if (at('POST', 'team')) return addPerson(request, env);
    if (at('POST', 'team', null, 'code')) return renewCode(env, path[1]);
    if (at('DELETE', 'team', null)) return cancelPerson(env, path[1]);
    throw new Refusal(404, 'Not found.');
  }
  if (path[0] === 'drafts') {
    if (!director) throw new Refusal(401, 'Please enter your code again.');
    if (at('GET', 'drafts')) return json({ songs: await listTeamSongs(env) });
    if (at('GET', 'drafts', null)) {
      const { song } = await teamSong(env, songId(path[1])), live = song && await env.GUIDES.get(manifestKey(song.id));
      const { publishedAt = '', title = '' } = live ? await live.json() : {};
      return json({ song, publishedAt, publishedTitle: title });
    }
    if (at('GET', 'drafts', null, null)) return download(env, draftKey(songId(path[1]), fileName(path[2])));
    if (at('PUT', 'drafts', null, 'title')) return renameSong(request, env, songId(path[1]));
    if (at('PUT', 'drafts', null, null)) return upload(request, env, draftKey(songId(path[1]), fileName(path[2])));
    if (at('POST', 'drafts', null)) return saveTeamSong(request, env, songId(path[1]), director);
    if (at('DELETE', 'drafts', null)) return deleteTeamSong(env, songId(path[1]));
    throw new Refusal(404, 'Not found.');
  }
  if (method !== 'GET') {
    if (!director) throw new Refusal(401, 'Please enter your code again.');
    if (at('POST', 'link')) return json({ token: await choirToken(env, true) });
    if (at('PUT', 'songs', null, null)) return upload(request, env, fileKey(songId(path[1]), fileName(path[2])));
    if (at('POST', 'songs', null)) return publish(request, env, songId(path[1]), director);
    if (at('DELETE', 'songs', null)) return removeSong(env, songId(path[1]));
    if (at('POST', 'assignments')) return saveAssignment(request, env, director, null);
    if (at('PUT', 'assignments', null)) return saveAssignment(request, env, director, path[1]);
    if (at('POST', 'setlists')) return saveSetlist(request, env, director, null);
    if (at('PUT', 'setlists', null)) return saveSetlist(request, env, director, path[1]);
    if (at('DELETE', 'setlists', null)) return removeSetlist(env, path[1]);
    if (at('PUT', 'attachments', null)) return upload(request, env, attachmentKey(path[1]), MAX_ATTACHMENT_BYTES, 'This file is too large. Files can have up to 25 MB.');
    if (at('POST', 'news')) return saveNews(request, env, director, null);
    if (at('PUT', 'news', null)) return saveNews(request, env, director, path[1]);
    if (at('DELETE', 'news', null)) return removeNews(env, path[1]);
    if (at('PUT', 'pictures', null)) return upload(request, env, pictureKey(path[1]), MAX_PICTURE_BYTES, 'This picture is too large.');
    if (at('DELETE', 'assignments', null)) { await changeAssignments(env, list => list.filter(x => x.id !== path[1])); return json({ ok: true }); }
    throw new Refusal(404, 'Not found.');
  }
  if (at('GET', 'member')) {
    if (!director) throw new Refusal(401, 'Please enter your code again.');
    return json({ passcode: (await memberPasscode(env))?.passcode || '' });
  }
  // Everything below is what members can reach: with the passcode. Until one is chosen, only phones that opened the earlier choir link get in.
  if (!director) await letIn(request, env);
  if (at('GET', 'songs')) return json({ songs: await listSongs(env) });
  if (at('GET', 'assignments')) return listAssignments(env, director);
  if (at('GET', 'setlists')) return listSetlists(env, director);
  if (at('GET', 'attachments', null)) return openAttachment(env, path[1]);
  if (at('GET', 'news')) return listNews(env, director);
  if (at('GET', 'pictures', null)) return openPicture(env, path[1]);
  if (at('GET', 'songs', null)) {
    const found = await env.GUIDES.get(manifestKey(songId(path[1]))) || await correctedSong(env, path[1]);
    if (!found) throw new Refusal(404, 'This song is no longer published.');
    const song = await found.json();
    // Who published a guide and what the song was called before are for the people who record, not for singers.
    if (!director) { delete song.formerly; for (const g of song.guides) delete g.publishedBy; }
    return json(song);
  }
  if (at('GET', 'songs', null, null)) return download(env, fileKey(songId(path[1]), fileName(path[2])));
  throw new Refusal(404, 'Not found.');
}

const NOT_OPEN = 'The practice site is not open to new members yet.';
const manifestKey = id => 'manifests/' + id + '.json', fileKey = (id, name) => 'files/' + id + '/' + name;
const workKey = id => 'work/' + id + '.json', draftKey = (id, name) => 'drafts/' + id + '/' + name;
const versionKey = version => 'versions/' + version + '.json';
async function correctedSong(env, version) {
  const known = await env.GUIDES.get(versionKey(version));
  return known && env.GUIDES.get(manifestKey((await known.json()).song));
}
function pictureKey(name) { if (!PICTURE_NAME.test(name)) throw new Refusal(404, 'Not found.'); return 'pictures/' + name; }
function attachmentKey(name) { if (!ATTACHMENT_NAME.test(name)) throw new Refusal(404, 'Not found.'); return 'attachments/' + name; }
function songId(id) { if (!SONG_ID.test(id)) throw new Refusal(404, 'Not found.'); return id; }
function fileName(name) { if (!FILE_NAME.test(name)) throw new Refusal(404, 'Not found.'); return name; }

/* Who is asking */

async function status(request, env) {
  let storage = false, choir = false, director = null;
  if (env.GUIDES) try { await env.GUIDES.head('config/choir.json'); storage = true; choir = await isChoir(request, env); director = await whoIs(request, env); } catch (e) { console.error(e); }
  // oldLink: this phone came in through a choir link that has been replaced since.
  return json({ storage, passcode: !!passcode(env), director: !!director, owner: !!director?.owner, name: director?.name || '', choir, oldLink: storage && !choir && !!readCookie(request, CHOIR_COOKIE) });
}

async function signIn(request, env) {
  if (!passcode(env)) throw new Refusal(503, 'The owner passcode is not set in Cloudflare yet.');
  const { passcode: typed } = await body(request);
  const isOwner = typeof typed === 'string' && await same(typed.trim(), passcode(env)), until = String(Date.now() + DIRECTOR_DAYS * 86400000);
  if (isOwner) return json({ owner: true, name: '' }, 200, cookie(DIRECTOR_COOKIE, until + '.' + await sign(passcode(env), 'director:' + until), DIRECTOR_DAYS));
  const hash = typeof typed === 'string' && typed.length < 200 ? await hashCode(typed) : '', person = (await team(env)).people.find(p => p.hash === hash);
  if (person) return json({ owner: false, name: person.name }, 200, cookie(DIRECTOR_COOKIE, until + '.' + person.id + '.' + await signPerson(env, person, until), DIRECTOR_DAYS));
  await new Promise(resolve => setTimeout(resolve, 600)); // Slows down guessing.
  throw new Refusal(401, 'That code does not match. Please check it and try again.');
}

async function enterChoir(request, env) {
  const { token } = await body(request), wanted = await choirToken(env, false);
  if (typeof token !== 'string' || !wanted || !await same(token, wanted)) {
    // Someone who has the new link and taps an old message is still welcome.
    if (await isChoir(request, env)) return json({ ok: true });
    throw new Refusal(401, 'This choir link no longer works. Please ask for the new one.');
  }
  return json({ ok: true }, 200, cookie(CHOIR_COOKIE, token, CHOIR_DAYS));
}

// Says who is asking: the owner, a person with a personal code, or nobody (null).
// The signature is made with the passcode, so changing the passcode in Cloudflare signs every device out.
// A person must also still be on the team list, so cancelling a code works at once on every device.
async function whoIs(request, env) {
  const held = (readCookie(request, DIRECTOR_COOKIE) || '').split('.'), until = held[0], signature = held[held.length - 1];
  if (!passcode(env) || held.length < 2 || held.length > 3 || !(Number(until) > Date.now())) return null;
  if (held.length === 2) return await same(signature, await sign(passcode(env), 'director:' + until)) ? { owner: true, name: 'owner' } : null;
  const person = (await team(env)).people.find(p => p.id === held[1]);
  return person && await same(signature, await signPerson(env, person, until)) ? { owner: false, name: person.name } : null;
}
// The scrambled code is part of the signature, so a new code signs out devices that used the old one.
const signPerson = (env, person, until) => sign(passcode(env), 'person:' + person.id + ':' + person.hash + ':' + until);

async function isChoir(request, env) {
  const held = readCookie(request, CHOIR_COOKIE);
  if (!held) return false;
  const wanted = await choirToken(env, false);
  return !!wanted && same(held, wanted);
}

async function letIn(request, env) {
  const wanted = await memberPasscode(env);
  if (!wanted) { if (await isChoir(request, env)) return; throw new Refusal(401, NOT_OPEN); }
  if (!await same(readCookie(request, MEMBER_COOKIE) || '', wanted.token)) throw new Refusal(401, 'Please enter the passcode.', { ask: 'passcode' });
}

/* The passcode for members. It is kept in the storage, never in the code of this site, which anyone can read. The people who record can see it, so that they can tell it to a member. */

const MEMBER_KEY = 'config/member.json';
const memberPasscode = async env => (await env.GUIDES.get(MEMBER_KEY))?.json();
// Phones like to add capitals and spaces, so those make no difference.
const plain = typed => typed.toLowerCase().replace(/\s/g, '');

async function enterMember(request, env) {
  const { passcode: typed } = await body(request);
  const wanted = await memberPasscode(env);
  if (!wanted) throw new Refusal(401, NOT_OPEN);
  if (typeof typed !== 'string' || typed.length > 200 || !await same(plain(typed), plain(wanted.passcode))) {
    await new Promise(resolve => setTimeout(resolve, 600)); // Slows down guessing.
    throw new Refusal(401, 'That passcode does not match. Please check it and try again.', { ask: 'passcode' });
  }
  return json({ ok: true }, 200, cookie(MEMBER_COOKIE, wanted.token, CHOIR_DAYS));
}

// A different passcode makes a new token, so every member's device asks again.
async function setMemberPasscode(request, env) {
  const passcode = text((await body(request)).passcode, 200), before = await memberPasscode(env);
  if (plain(passcode).length < 4 || passcode.length > 40) throw new Refusal(400, 'Please use 4 to 40 letters or numbers.');
  const token = before && plain(before.passcode) === plain(passcode) ? before.token : hex(crypto.getRandomValues(new Uint8Array(20)));
  await env.GUIDES.put(MEMBER_KEY, JSON.stringify({ passcode, token }));
  return json({ passcode });
}

async function choirToken(env, create) {
  const read = async () => (await (await env.GUIDES.get('config/choir.json'))?.json())?.token;
  const existing = await read();
  if (existing || !create) return existing;
  const token = hex(crypto.getRandomValues(new Uint8Array(20)));
  // Written only if there is still no link, so two people publishing at once end up with the same one.
  await env.GUIDES.put('config/choir.json', JSON.stringify({ token, createdAt: new Date().toISOString() }), { onlyIf: new Headers({ 'If-None-Match': '*' }) });
  return read();
}

// The old link, and every phone that came in through it, stops working as soon as this is saved.
async function replaceChoirToken(env) {
  const token = hex(crypto.getRandomValues(new Uint8Array(20)));
  await env.GUIDES.put('config/choir.json', JSON.stringify({ token, createdAt: new Date().toISOString() }));
  return token;
}

/* The people who record and publish. Only the scrambled code is stored, so a code can be shown once, when it is made. */

const withoutHash = ({ id, name, addedAt }) => ({ id, name, addedAt });
async function team(env) {
  const stored = await env.GUIDES.get('config/team.json');
  return { people: stored ? (await stored.json()).people : [], stored };
}
async function saveTeam(env, people, stored) {
  const saved = await env.GUIDES.put('config/team.json', JSON.stringify({ people }), { onlyIf: new Headers(stored ? { 'If-Match': stored.httpEtag } : { 'If-None-Match': '*' }) });
  if (!saved) throw new Refusal(409, 'The list changed at the same moment. Please try again.');
}
// Twelve letters and numbers, far too many combinations to guess.
function newCode() {
  let code = '';
  while (code.length < 12) for (const x of crypto.getRandomValues(new Uint8Array(24))) if (x < 248 && code.length < 12) code += CODE_LETTERS[x % 31];
  return code.match(/.{4}/g).join('-');
}
async function hashCode(code) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.toUpperCase().replace(/[^A-Z0-9]/g, '')))));
}

async function addPerson(request, env) {
  const name = text((await body(request)).name, 60), { people, stored } = await team(env);
  if (people.some(p => p.name.toLowerCase() === name.toLowerCase()) || name.toLowerCase() === 'owner') throw new Refusal(409, 'That name is already on the list. Please use a different one.');
  if (people.length >= MAX_PEOPLE) throw new Refusal(409, 'The list is full. Please cancel a code that is no longer used.');
  const code = newCode(), person = { id: hex(crypto.getRandomValues(new Uint8Array(8))), name, hash: await hashCode(code), addedAt: new Date().toISOString() };
  await saveTeam(env, [...people, person], stored);
  return json({ person: withoutHash(person), code });
}
async function renewCode(env, id) {
  const { people, stored } = await team(env), person = people.find(p => p.id === id);
  if (!person) throw new Refusal(404, 'This person is no longer on the list.');
  const code = newCode();
  person.hash = await hashCode(code);
  await saveTeam(env, people, stored);
  return json({ person: withoutHash(person), code });
}
async function cancelPerson(env, id) {
  const { people, stored } = await team(env);
  if (people.some(p => p.id === id)) await saveTeam(env, people.filter(p => p.id !== id), stored);
  return json({ ok: true });
}

/* Songs */

async function upload(request, env, key, most = MAX_FILE_BYTES, tooLarge = 'A recording is too large to publish.') {
  if (Number(request.headers.get('Content-Length')) > most) throw new Refusal(413, tooLarge);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) throw new Refusal(400, 'A file arrived empty. Please try again.');
  if (bytes.byteLength > most) throw new Refusal(413, tooLarge);
  await env.GUIDES.put(key, bytes);
  return json({ ok: true });
}

// Runs after every file has arrived. Singers see the previous version until the manifest is replaced in one step.
async function publish(request, env, id, director) {
  const sent = await body(request), key = manifestKey(id);
  // A name that somebody gave the song also holds if this page has not heard of it yet.
  const title = (await teamSong(env, id)).song?.setup?.title || text(sent.title, 200), score = fileName(String(sent.score));
  if (!score.endsWith('.musicxml') || !Array.isArray(sent.guides) || !sent.guides.length || sent.guides.length > 200) throw new Refusal(400, 'There is nothing to publish.');
  // The order the printed measures are sung in. Songs published before this existed leave it out and run straight through.
  const order = readOrder(sent.order);
  // Which version of the score this is. Pages opened before corrections existed do not say, and have the first one.
  const version = sent.version === undefined ? id : songId(String(sent.version));
  if (sent.kept !== undefined && !(Array.isArray(sent.kept) && sent.kept.length <= 5000 && sent.kept.every(x => typeof x === 'string' && x.length <= 100))) throw new Refusal(400, 'The corrections could not be read.');
  const now = new Date().toISOString(), guides = sent.guides.map(g => readGuide(g, now, director.name)), unsaid = new Set(guides.filter((g, i) => sent.guides[i].line === undefined));
  // Lines of the score that the app plays itself. Songs published before this existed leave it out, and the app guesses.
  if (sent.accompaniment !== undefined && !(Array.isArray(sent.accompaniment) && sent.accompaniment.length <= 200)) throw new Refusal(400, 'The accompaniment could not be read.');
  const accompaniment = sent.accompaniment?.map(id => text(id, 60));
  if (new Set(guides.map(sectionKey)).size !== guides.length) throw new Refusal(400, 'A recording was sent twice.');
  // Sections that were removed on the device that recorded them.
  const retired = Array.isArray(sent.retired) ? sent.retired.slice(-2000).filter(r => typeof r?.id === 'string' && r.id).map(sectionKey) : [];

  const stored = await env.GUIDES.get(key), before = stored ? await stored.json() : null, current = before ? versionOf(before) : version;
  // Measures are counted along the sung order, so if that or the score changes, whatever stays published has to move with it.
  let moves = null;
  if (before && (version !== current || JSON.stringify(order) !== JSON.stringify(before.order ?? null))) {
    if (sent.version === undefined && version !== current) throw new Refusal(409, 'Singers have a corrected version of this score. Please reload this page.');
    if (sent.order === undefined) throw new Refusal(409, 'The repeats and verses of this song were set up on another device. Please reload this page, then publish again.');
    moves = readMoves(sent.moves, before);
  }
  const placed = moves ? before.guides.flatMap(g => moves.guides.get(sectionKey(g)).map(to => ({ ...g, ...to }))) : before?.guides || [], earlier = new Map(placed.map(g => [sectionKey(g), g]));
  // A recording that is already published is not sent again, and keeps the name of whoever published it.
  for (const g of guides) { const old = earlier.get(sectionKey(g)); if (old?.file === g.file) Object.assign(g, { publishedBy: old.publishedBy, publishedAt: old.publishedAt }); if (old?.line && unsaid.has(g)) g.line = old.line; }
  const here = new Set((before?.guides || []).map(g => g.file));
  for (const name of [score, ...guides.map(g => g.file)]) if (!here.has(name)) if (!await env.GUIDES.head(fileKey(id, name))) throw new Refusal(409, 'A file did not arrive. Please publish again.');

  // What was published earlier, perhaps by someone else, stays wherever nothing newer covers it.
  const names = new Map(guides.map(g => [g.voiceId, g.label])), sending = new Set(guides.map(sectionKey));
  const kept = placed.filter(g => !sending.has(sectionKey(g)) && !retired.includes(sectionKey(g)) && !accompaniment?.includes(g.voiceId)).map(g => ({ ...g, label: names.get(g.voiceId) || g.label }));
  const heard = stillHeard([...kept, ...guides]);
  const odd = heard.find(g => Math.abs(g.bpm - guides[0].bpm) > .001);
  if (odd) throw new Refusal(409, odd.label + ' is already published at ' + odd.bpm + ' BPM, and these guides are at ' + guides[0].bpm + ' BPM. All voices need the same tempo.');

  const manifest = { id, title, score, guides: heard, accompaniment, ...(sent.order === undefined ? {} : { order }), version, publishedAt: now };
  // Older versions, so that a device that still has one can be told. kept: measures that changed, but whose recording is still right.
  const older = [...new Set([...(before?.earlier || []), ...(before ? [current] : [])])].filter(x => x !== version);
  if (older.length) manifest.earlier = older;
  if (sent.kept?.length) manifest.kept = sent.kept;
  Object.assign(manifest, formerNames(before, title));
  // How loud singers hear the piano part of the score, from 0 to 100. Songs without one leave it out.
  if (sent.piano !== undefined) {
    if (typeof sent.piano !== 'number' || !(sent.piano >= 0 && sent.piano <= 100)) throw new Refusal(400, 'The piano volume could not be read.');
    manifest.piano = sent.piano;
  }
  // Pitch and echo, which are added while the recordings play. Without them, singers hear the recordings as they are.
  for (const [name, choices] of TONE) if (sent[name] !== undefined) {
    if (!choices.includes(sent[name])) throw new Refusal(400, 'The sound settings could not be read.');
    if (sent[name] !== 'off') manifest[name] = sent[name];
  }
  if (version !== id) await env.GUIDES.put(versionKey(version), JSON.stringify({ song: id }));
  const saved = await env.GUIDES.put(key, JSON.stringify(manifest), {
    onlyIf: new Headers(stored ? { 'If-Match': stored.httpEtag } : { 'If-None-Match': '*' }),
    customMetadata: { title: encodeURIComponent(title), publishedAt: now },
  });
  if (!saved) throw new Refusal(409, 'Someone else published this song at the same moment. Please publish again.');
  if (moves?.assignments.size) await changeAssignments(env, list => list.flatMap(x => { const to = x.song === id && moves.assignments.get(x.id); return !to ? [x] : to.gone ? [] : [{ ...x, a: to.a, b: to.b, measures: to.measures, starts: to.starts }]; }));
  try { await removeReplaced(env, manifest, before); } catch (e) { console.error(e); } // The song is already published; leftovers go next time.
  return json({ song: manifest, token: await choirToken(env, true) });
}

const TONE = [['tune', ['off', 'gentle', 'close']], ['echo', ['off', 'little', 'more']]];
const versionOf = song => song.version || song.id;
function readOrder(sent) {
  if (sent === undefined || sent === null) return null;
  const whole = (n, low, high) => Number.isInteger(n) && n >= low && n <= high;
  if (!Array.isArray(sent) || !sent.length || sent.length > 200 || !sent.every(r => r && whole(r.a, 0, 5000) && whole(r.b, r.a, 5000) && whole(r.words, 1, 200) && typeof r.name === 'string')) throw new Refusal(400, 'The order of the song could not be read.');
  return sent.map(r => ({ a: r.a, b: r.b, words: r.words, name: r.name.trim().slice(0, 20) }));
}
// Where the page found each published recording and assignment in the new order or the corrected score. A correction can cut a recording into pieces that share one file. It must have started from what is published now.
function readMoves(sent, before) {
  if (!sent || !Array.isArray(sent.guides) || !Array.isArray(sent.assignments) || JSON.stringify(readOrder(sent.from)) !== JSON.stringify(before.order ?? null) || (sent.version ?? versionOf(before)) !== versionOf(before)) throw new Refusal(409, 'This song changed at the same moment. Please publish again.');
  const place = m => {
    if (m.gone === true) return { gone: true };
    if (!Number.isInteger(m.a) || !Number.isInteger(m.b) || m.a < 0 || m.b < m.a || m.b > 5000) throw new Refusal(400, 'The measures could not be read.');
    return { a: m.a, b: m.b, measures: text(m.measures, MEASURES_LENGTH) };
  };
  const pieces = m => {
    if (!Array.isArray(m.pieces)) { const to = place(m); return to.gone ? [] : [{ ...to, ...(m.cutOut === true ? { cutOut: true } : {}) }]; }
    return m.pieces.slice(0, 200).map(p => {
      if (!/^[a-z0-9]{0,40}$/.test(p.id) || typeof p.leadTime !== 'number' || !(p.leadTime >= 0 && p.leadTime <= 1200)) throw new Refusal(400, 'The measures could not be read.');
      return { ...place(p), voiceId: text(p.voiceId, 60), id: p.id || undefined, leadTime: p.leadTime, ...(p.cutIn === true ? { cutIn: true } : {}), ...(p.cutOut === true ? { cutOut: true } : {}) };
    });
  };
  const guides = new Map(sent.guides.map(m => [sectionKey(m), pieces(m)])), assignments = new Map(sent.assignments.map(m => { const to = place(m); return [String(m.id), to.gone ? to : { ...to, starts: firstWords(m.starts) }]; }));
  if (before.guides.some(g => !guides.has(sectionKey(g)))) throw new Refusal(409, 'Someone else published this song at the same moment. Please publish again.');
  return { guides, assignments };
}

// Two singers can share a voice of the score: the lower and the upper one.
const LINES = ['low', 'high'];
// One voice can have several recordings, each of its own measures. Those made before that was possible have no id, and there is one of them per voice.
const sectionKey = g => g.voiceId + ' ' + (g.id || '');

// Where recordings of a voice share measures, the newest is heard. A lower and an upper singer (line) are heard together, and one without a line can be either. Those covered completely by newer ones are left out. Oldest first.
function stillHeard(guides) {
  const order = guides.map((g, i) => [g, i]).sort(([a, i], [b, j]) => (a.made || 0) - (b.made || 0) || i - j).map(([g]) => g), taken = new Set(), heard = new Set();
  for (const g of [...order].reverse()) {
    for (const line of g.line ? [g.line] : LINES) for (let i = g.a; i <= g.b; i++) { const place = g.voiceId + ' ' + line + ' ' + i; if (!taken.has(place)) { taken.add(place); heard.add(g); } }
  }
  return order.filter(g => heard.has(g));
}

function readGuide(g, now, publishedBy) {
  const number = (value, low, high) => { if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Refusal(400, 'A guide has details that could not be read.'); return value; };
  const file = fileName(String(g?.file)), whole = value => { if (!Number.isInteger(value)) throw new Refusal(400, 'A guide has details that could not be read.'); return value; }, a = whole(number(g.a, 0, 5000));
  if (file.endsWith('.musicxml')) throw new Refusal(400, 'A guide has no recording.');
  const guide = { voiceId: text(g.voiceId, 60), label: text(g.label, 200), file, a, b: whole(number(g.b, a, 5000)), bpm: number(g.bpm, 35, 220), leadTime: number(g.leadTime, 0, 1200), offset: number(g.offset, -5, 10), publishedBy, publishedAt: now };
  // A piece of a longer recording, whose sound goes on before or after these measures.
  for (const cut of ['cutIn', 'cutOut']) if (g[cut] === true) guide[cut] = true;
  if (g.clapDelay !== undefined) guide.clapDelay = number(g.clapDelay, -5, 5);
  // Pages opened before sections existed send no time, and their recording counts as made now.
  guide.made = g.made === undefined ? Date.now() : number(g.made, 0, Date.now() + 86400000);
  if (g.id !== undefined && g.id !== '') { if (!/^[a-z0-9]{1,40}$/.test(g.id)) throw new Refusal(400, 'A guide has details that could not be read.'); guide.id = g.id; }
  // The lower or the upper one of two singers on this part. Pages opened before that was possible do not say (undefined).
  if (g.line) { if (!LINES.includes(g.line)) throw new Refusal(400, 'A guide has details that could not be read.'); guide.line = g.line; }
  // The measures as they are numbered in the score, for the list of published songs.
  if (g.measures !== undefined) guide.measures = text(g.measures, MEASURES_LENGTH);
  return guide;
}

// Singers lose the song first, then its files are deleted. If that fails, the song is put back so that removing it can be tried again.
async function removeSong(env, id) {
  const key = manifestKey(id), stored = await env.GUIDES.get(key);
  if (!stored) return json({ ok: true });
  const song = await stored.json();
  await env.GUIDES.delete([key]);
  try { await removeReplaced(env, { id, guides: [] }, song); } catch (e) {
    console.error(e);
    await env.GUIDES.put(key, JSON.stringify(song), { onlyIf: new Headers({ 'If-None-Match': '*' }), customMetadata: stored.customMetadata });
    throw new Refusal(500, 'The song could not be removed. Please try again.');
  }
  // The team's own copy still needs to be found by its versions.
  if (!await env.GUIDES.head(workKey(id))) try { const versions = [versionOf(song), ...(song.earlier || [])].filter(x => x !== id).map(versionKey); if (versions.length) await env.GUIDES.delete(versions); } catch (e) { console.error(e); }
  // Its assignments go too. Any left behind by a problem here are not shown, because their song is gone.
  try { if ((await assignments(env)).list.some(x => x.song === id)) await changeAssignments(env, list => list.filter(x => x.song !== id)); } catch (e) { console.error(e); }
  await leaveSetlists(env, id);
  return json({ ok: true });
}

async function removeReplaced(env, manifest, before, key = fileKey) {
  const names = m => m ? [m.score, ...m.guides.map(g => g.file)] : [], current = new Set(names(manifest)), old = new Set(names(before)), gone = [];
  const prefix = key(manifest.id, '');
  for (let cursor; ;) {
    const page = await env.GUIDES.list({ prefix, cursor });
    for (const o of page.objects) {
      const name = o.key.slice(prefix.length);
      // Other files may belong to a publish that is still under way, so they are left for a day.
      if (!current.has(name) && (old.has(name) || Date.now() - o.uploaded.getTime() > LEFTOVER_MS)) gone.push(o.key);
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  if (gone.length) await env.GUIDES.delete(gone.slice(0, 1000));
}

async function listSongs(env) {
  const songs = [];
  for (let cursor; ;) {
    const page = await env.GUIDES.list({ prefix: 'manifests/', cursor, include: ['customMetadata'] });
    for (const o of page.objects) songs.push({ id: o.key.slice(10, -5), title: decodeURIComponent(o.customMetadata?.title || 'Untitled'), publishedAt: o.customMetadata?.publishedAt || '' });
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return songs.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/* The team's own copy of each song. Every device that is signed in saves its recordings here, so that others can go on with them. Singers never see it.
   The page decides how two devices' changes fit together. Here a change is only refused if the copy is no longer the one that the page started from (rev), and the page then tries again. */

async function teamSong(env, id) {
  let stored = await env.GUIDES.get(workKey(id));
  if (!stored) { const known = await env.GUIDES.get(versionKey(id)); if (known) stored = await env.GUIDES.get(workKey((await known.json()).song)); }
  return { stored, song: stored ? await stored.json() : null };
}

async function saveTeamSong(request, env, id, director) {
  const sent = await body(request), stored = await env.GUIDES.get(workKey(id)), before = stored ? await stored.json() : null, now = new Date().toISOString();
  if ((sent.rev ?? 0) !== (before?.rev ?? 0)) throw new Refusal(409, 'This song changed at the same moment. Please try again.');
  const score = fileName(String(sent.score)), version = songId(String(sent.version)), setup = readSetup(sent.setup);
  // Pages opened before songs could be renamed do not send the name that somebody gave this one.
  if (!setup.title && before?.setup.title) setup.title = before.setup.title;
  const title = setup.title || text(sent.title, 200);
  if (!score.endsWith('.musicxml') || !Array.isArray(sent.guides) || sent.guides.length > 500) throw new Refusal(400, 'The song could not be read.');
  const known = new Map((before?.guides || []).map(g => [sectionKey(g), g]));
  const guides = sent.guides.map(g => {
    const old = known.get(sectionKey(g)), { publishedBy, publishedAt, ...guide } = readGuide(g, now, '');
    if (old?.line && g.line === undefined) guide.line = old.line;
    return { ...guide, ...(g.unheard === true ? { unheard: true } : {}), sung: readOrder(g.sung), changed: when(g.changed), ...(g.clapCheck === undefined ? {} : { clapCheck: when(g.clapCheck) }), by: old?.by || director.name, at: old?.at || now };
  });
  if (new Set(guides.map(sectionKey)).size !== guides.length) throw new Refusal(400, 'A recording was sent twice.');
  const here = new Set(before ? [before.score, ...before.guides.map(g => g.file)] : []);
  for (const name of [score, ...guides.map(g => g.file)]) if (!here.has(name) && !await env.GUIDES.head(draftKey(id, name))) throw new Refusal(409, 'A file did not arrive. Please try again.');
  const retired = (Array.isArray(sent.retired) ? sent.retired : []).slice(-2000).map(x => ({ voiceId: text(x?.voiceId, 60), id: /^[a-z0-9]{0,40}$/.test(x.id) ? x.id : '' }));
  const keptMeasures = Array.isArray(sent.kept) ? sent.kept.filter(x => typeof x === 'string' && x.length <= 100).slice(0, 5000) : [];
  const parts = (Array.isArray(sent.parts) ? sent.parts : []).slice(0, 60).map(p => ({ name: text(p?.name, 60), done: when(p.done), of: when(p.of) }));
  const earlier = [...new Set([...(before?.earlier || []), ...(before ? [before.version] : [])])].filter(x => x !== version);
  const song = { id, rev: (before?.rev ?? 0) + 1, title, score, version, earlier, kept: keptMeasures, guides, retired, setup, parts, ...formerNames(before, title, sent.printedTitle), addedBy: before?.addedBy || director.name, addedAt: before?.addedAt || now, updatedAt: now };
  if (version !== id) await env.GUIDES.put(versionKey(version), JSON.stringify({ song: id }));
  if (!await env.GUIDES.put(workKey(id), JSON.stringify(song), { onlyIf: new Headers(stored ? { 'If-Match': stored.httpEtag } : { 'If-None-Match': '*' }) })) throw new Refusal(409, 'This song changed at the same moment. Please try again.');
  try { await removeReplaced(env, song, before, draftKey); } catch (e) { console.error(e); } // Leftovers go next time.
  return json({ song });
}
const when = value => { if (typeof value !== 'number' || !(value >= 0 && value <= 1e14)) throw new Refusal(400, 'The song could not be read.'); return value; };

// Which lines are accompaniment, what the parts are called, the name that somebody gave the song, the sung order, the tempo, the piano volume, and the pitch and echo. at says when somebody last changed them.
function readSetup(sent) {
  if (!sent || typeof sent !== 'object') return {};
  const setup = { at: when(sent.at ?? 0) };
  if (Array.isArray(sent.play)) setup.play = sent.play.slice(0, 200).map(x => text(x, 60));
  if (sent.names && typeof sent.names === 'object') setup.names = Object.fromEntries(Object.entries(sent.names).slice(0, 200).filter(([k]) => k.length <= 60 && k !== '__proto__').map(([k, v]) => [k, text(v, 200)]));
  if (sent.order !== undefined) setup.order = readOrder(sent.order);
  if (sent.title !== undefined) setup.title = text(sent.title, 200);
  for (const [name, low, high] of [['bpm', 35, 220], ['piano', 0, 100]]) if (typeof sent[name] === 'number' && sent[name] >= low && sent[name] <= high) setup[name] = sent[name];
  for (const [name, choices] of TONE) if (choices.includes(sent[name])) setup[name] = sent[name];
  return setup;
}

// Earlier names of a song. A corrected score often still has the old name in it, and is recognized by these.
function formerNames(before, title, own) {
  const names = [...new Set([...(typeof own === 'string' && own.trim() ? [own.trim().slice(0, 200)] : []), ...(before?.formerly || []), ...(before ? [before.title] : [])])].filter(x => x !== title).slice(-20);
  return names.length ? { formerly: names } : {};
}

// Gives a song another name, for the team and for singers at once. Nothing else that singers have changes, so this needs no publishing.
async function renameSong(request, env, asked) {
  const title = text((await body(request)).title, 200), id = (await teamSong(env, asked)).song?.id || (await (await correctedSong(env, asked))?.json())?.id || asked;
  const rename = async (key, change) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const stored = await env.GUIDES.get(key); if (!stored) return null;
      const before = await stored.json(), { formerly, ...rest } = before, song = { ...rest, title, ...formerNames(before, title), ...change(before) };
      if (await env.GUIDES.put(key, JSON.stringify(song), { onlyIf: new Headers({ 'If-Match': stored.httpEtag }), ...(stored.customMetadata ? { customMetadata: { ...stored.customMetadata, title: encodeURIComponent(title) } } : {}) })) return song;
    }
    throw new Refusal(409, 'This song changed at the same moment. Please try again.');
  };
  // The name is one of the settings, and devices take over the newest ones.
  const song = await rename(workKey(id), before => ({ rev: before.rev + 1, setup: { ...before.setup, title, at: Math.max(Date.now(), (before.setup.at || 0) + 1) }, updatedAt: new Date().toISOString() }));
  const live = await rename(manifestKey(id), () => ({}));
  if (!song && !live) throw new Refusal(404, 'Somebody has just deleted this song.');
  return json({ title, published: !!live });
}

// Every song of the team, with what is recorded of it and whether singers have all of that.
async function listTeamSongs(env) {
  const read = async prefix => {
    const songs = [];
    for (let cursor; ;) {
      const page = await env.GUIDES.list({ prefix, cursor });
      songs.push(...await Promise.all(page.objects.map(async o => (await env.GUIDES.get(o.key))?.json())));
      if (!page.truncated) return songs.filter(Boolean);
      cursor = page.cursor;
    }
  };
  const [work, live] = await Promise.all([read('work/'), read('manifests/')]), published = new Map(live.map(s => [s.id, s])), saved = new Set(work.map(s => s.id));
  return [
    ...work.map(s => { const p = published.get(s.id); return { id: s.id, title: s.title, formerly: [...(s.formerly || []), ...(p?.formerly || [])], version: s.version, earlier: s.earlier, parts: s.parts, addedBy: s.addedBy, updatedAt: s.updatedAt, publishedAt: p?.publishedAt || '', ...difference(s, p) }; }),
    ...live.filter(s => !saved.has(s.id)).map(s => ({ id: s.id, title: s.title, formerly: s.formerly || [], version: versionOf(s), earlier: s.earlier || [], publishedAt: s.publishedAt, updatedAt: s.publishedAt, unsaved: true, fresh: 0, changed: false })),
  ].sort((a, b) => a.title.localeCompare(b.title));
}
// fresh: how many recordings singers do not have yet. changed: something else is different, such as the timing or the score.
function difference(song, live) {
    const playing = new Set(song.setup.play || []), mine = song.guides.filter(g => !g.unheard && !playing.has(g.voiceId));
  if (!live) return { fresh: mine.length, changed: false };
  const there = new Map(live.guides.map(g => [sectionKey(g), g])), gone = new Set(song.retired.map(sectionKey)), names = song.setup.names || {};
  return {
    fresh: mine.filter(g => !there.has(sectionKey(g))).length,
    changed: song.version !== versionOf(live) || live.guides.some(g => gone.has(sectionKey(g)) || playing.has(g.voiceId) || names[g.voiceId] && !g.label.replace(' · ', ', ').startsWith(names[g.voiceId]))
      || mine.some(g => { const p = there.get(sectionKey(g)); return p && (Math.abs(p.offset - g.offset) > .0005 || (p.line || '') !== (g.line || '')); })
      || song.setup.title !== undefined && song.setup.title !== live.title
      || song.setup.order !== undefined && JSON.stringify(song.setup.order) !== JSON.stringify(live.order ?? null)
      || song.setup.piano !== undefined && song.setup.piano !== (live.piano ?? 60)
      || TONE.some(([name]) => song.setup[name] !== undefined && song.setup[name] !== (live[name] || 'off')),
  };
}

// The team loses the song and its recordings. What singers have is separate, and is removed on its own.
async function deleteTeamSong(env, id) {
  const { stored, song } = await teamSong(env, id);
  if (!stored) return json({ ok: true });
  await env.GUIDES.delete([workKey(song.id)]);
  try {
    await removeReplaced(env, { id: song.id, guides: [] }, song, draftKey);
    if (!await env.GUIDES.head(manifestKey(song.id))) { const versions = [song.version, ...song.earlier].filter(x => x !== song.id).map(versionKey); if (versions.length) await env.GUIDES.delete(versions); }
  } catch (e) { console.error(e); }
  await leaveSetlists(env, song.id);
  return json({ ok: true });
}

/* Assignments. Each is a song, its first and last measure (counted from 0), the first words sung there, and perhaps a rehearsal day (2027-02-02) and a note. It holds no audio, so it always plays what is published now. */

const assignments = env => kept(env, 'assignments'), changeAssignments = (env, change) => changeKept(env, 'assignments', change);

// Assignments, setlists and news are each one list in one file. name: which of them.
async function kept(env, name) {
  const stored = await env.GUIDES.get('config/' + name + '.json');
  return { list: stored ? (await stored.json())[name] : [], stored };
}
// Two people may save at the same moment, so each change is made again on the newest list until it fits.
async function changeKept(env, name, change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { list, stored } = await kept(env, name), next = change(list);
    if (await env.GUIDES.put('config/' + name + '.json', JSON.stringify({ [name]: next }), { onlyIf: new Headers(stored ? { 'If-Match': stored.httpEtag } : { 'If-None-Match': '*' }) })) return next;
  }
  throw new Refusal(409, 'The ' + name + ' changed at the same moment. Please try again.');
}

async function listAssignments(env, director) {
  const [{ list }, songs] = await Promise.all([assignments(env), listSongs(env)]), titles = new Map(songs.map(s => [s.id, s.title]));
  // Newest first. Who made an assignment is for the people who record, not for singers.
  return json({ assignments: list.filter(x => titles.has(x.song)).reverse().map(({ createdBy, ...x }) => ({ ...x, title: titles.get(x.song), ...(director ? { createdBy } : {}) })) });
}

const firstWords = value => typeof value === 'string' ? value.trim().slice(0, 80) : '';
function calendarDay(value) {
  if (!value) return '';
  const day = /^2\d{3}-\d\d-\d\d$/.test(value) ? new Date(value + 'T00:00:00Z') : null;
  if (!day || isNaN(day) || day.toISOString().slice(0, 10) !== value) throw new Refusal(400, 'The day could not be read.');
  return value;
}

async function saveAssignment(request, env, director, id) {
  const sent = await body(request), measure = value => { if (!Number.isInteger(value) || value < 0 || value > 5000) throw new Refusal(400, 'The measures could not be read.'); return value; };
  const a = measure(sent.a), b = measure(sent.b), note = typeof sent.note === 'string' ? sent.note.trim().slice(0, 200) : '';
  if (b < a) throw new Refusal(400, 'The last measure comes before the first.');
  // The measures as they are numbered in the score.
  const details = { song: songId(String(sent.song)), a, b, measures: text(sent.measures, MEASURES_LENGTH), starts: firstWords(sent.starts), note };
  // A page that was opened before rehearsals existed does not send one. Changing an assignment there keeps the day it has.
  if (sent.rehearsal !== undefined) details.rehearsal = calendarDay(sent.rehearsal);
  if (!await env.GUIDES.head(manifestKey(details.song))) throw new Refusal(404, 'This song is no longer published.');
  const made = { id: hex(crypto.getRandomValues(new Uint8Array(8))), createdBy: director.name, createdAt: new Date().toISOString() };
  const list = await changeAssignments(env, list => {
    if (!id) {
      if (list.length >= MAX_ASSIGNMENTS) throw new Refusal(409, 'There are too many assignments. Please remove some that are finished.');
      return [...list, { ...made, ...details }];
    }
    if (!list.some(x => x.id === id)) throw new Refusal(404, 'Someone removed this assignment.');
    return list.map(x => x.id === id ? { ...x, ...details } : x);
  });
  return json({ assignment: list.find(x => x.id === (id || made.id)) });
}

/* Setlists. Each is a performance: a name, perhaps a day (2027-03-14), and songs of the team in the order they are sung. A song can be on it before it is published, and singers see it there once it is.
   files: PDFs, pictures or Word files with the details, each with the name that singers see (name) and what it is called in the storage (file). */

async function listSetlists(env, director) {
  const { list } = await kept(env, 'setlists');
  if (director) return json({ setlists: list });
  // Singers get only what they can open.
  const published = new Set((await listSongs(env)).map(s => s.id));
  return json({ setlists: list.map(({ id, name, day, songs, files }) => ({ id, name, day, songs: songs.filter(s => published.has(s)), ...(files?.length ? { files } : {}) })).filter(x => x.songs.length || x.files) });
}

async function saveSetlist(request, env, director, id) {
  const sent = await body(request), name = text(sent.name, 80), day = calendarDay(sent.day);
  if (!Array.isArray(sent.songs) || sent.songs.length > MAX_SETLIST_SONGS) throw new Refusal(400, 'The songs could not be read.');
  const wanted = [...new Set(sent.songs.map(s => songId(String(s))))], there = await Promise.all(wanted.map(async s => await env.GUIDES.head(workKey(s)) || await env.GUIDES.head(manifestKey(s))));
  // A song that somebody has just deleted is left out.
  const details = { name, day, songs: wanted.filter((s, i) => there[i]) };
  // A page that was opened before files existed does not send any. Changing a setlist there keeps the files it has.
  if (sent.files !== undefined) details.files = await readAttachments(env, sent.files);
  const made = { id: hex(crypto.getRandomValues(new Uint8Array(8))), createdBy: director.name, createdAt: new Date().toISOString() };
  let had = [];
  const list = await changeKept(env, 'setlists', list => {
    if (!id) {
      if (list.length >= MAX_SETLISTS) throw new Refusal(409, 'There are too many performances. Please remove some that are over.');
      return [...list, { ...made, ...details }];
    }
    if (!list.some(x => x.id === id)) throw new Refusal(404, 'Someone removed this performance.');
    had = filesOf(list.find(x => x.id === id));
    return list.map(x => x.id === id ? { ...x, ...details } : x);
  });
  await tidy(env, 'attachments/', attachmentsInUse, had);
  return json({ setlist: list.find(x => x.id === (id || made.id)) });
}

async function removeSetlist(env, id) {
  let had = [];
  await changeKept(env, 'setlists', list => { had = filesOf(list.find(x => x.id === id)); return list.filter(x => x.id !== id); });
  await tidy(env, 'attachments/', attachmentsInUse, had);
  return json({ ok: true });
}

const filesOf = setlist => (setlist?.files || []).map(f => f.file);
async function readAttachments(env, sent) {
  if (!Array.isArray(sent) || sent.length > MAX_SETLIST_FILES) throw new Refusal(400, 'A setlist can have up to ' + MAX_SETLIST_FILES + ' files.');
  const files = sent.map(f => ({ file: String(f?.file), name: text(f?.name, 80).replace(/\p{Surrogate}/gu, '') })), there = await Promise.all(files.map(f => env.GUIDES.head(attachmentKey(f.file))));
  // One that somebody else has just taken off is left out.
  return files.filter((f, i) => there[i] && files.findIndex(x => x.file === f.file) === i);
}
const attachmentsInUse = async env => (await kept(env, 'setlists')).list.flatMap(filesOf);
// Deletes files that no setlist, or pictures that no message, has any more. had: those it had before. Others may belong to one that is being saved right now, so they are left for a day.
async function tidy(env, prefix, inUse, had) {
  try {
    const used = new Set(await inUse(env)), gone = [];
    for (let cursor; ;) {
      const page = await env.GUIDES.list({ prefix, cursor });
      for (const o of page.objects) { const name = o.key.slice(prefix.length); if (!used.has(name) && (had.includes(name) || Date.now() - o.uploaded.getTime() > LEFTOVER_MS)) gone.push(o.key); }
      if (!page.truncated) break;
      cursor = page.cursor;
    }
    if (gone.length) await env.GUIDES.delete(gone.slice(0, 1000));
  } catch (e) { console.error(e); } // The change is already saved; leftovers go next time.
}
// Opens in a page of its own, so problems are said in plain words. Only files that are on a setlist can be opened, under the name they have there.
async function openAttachment(env, name) {
  const key = attachmentKey(name), entry = (await kept(env, 'setlists')).list.flatMap(x => x.files || []).find(f => f.file === name), found = entry && await env.GUIDES.get(key);
  if (!found) return new Response('This file is no longer here. Please go back to the setlist.', { status: 404, headers: { ...PRIVATE, 'Content-Type': 'text/plain; charset=utf-8' } });
  const kind = name.split('.').pop(), saved = encodeURIComponent(entry.name.replace(/[\\/:*?"<>|]/g, '-') + '.' + kind).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(found.body, { headers: { ...PRIVATE, 'Content-Type': ATTACHMENT_TYPES[kind], 'Content-Length': String(found.size), 'Content-Disposition': (kind.startsWith('doc') ? 'attachment' : 'inline') + "; filename*=UTF-8''" + saved } });
}

// A song that is gone for the team and for singers leaves every setlist. One that is only taken away from singers keeps its place.
async function leaveSetlists(env, id) {
  try {
    if (await env.GUIDES.head(workKey(id)) || await env.GUIDES.head(manifestKey(id))) return;
    if ((await kept(env, 'setlists')).list.some(x => x.songs.includes(id))) await changeKept(env, 'setlists', list => list.map(x => ({ ...x, songs: x.songs.filter(s => s !== id) })));
  } catch (e) { console.error(e); } // The page leaves out songs that it does not know.
}

/* News. Each is a message to the members: a title, a text, and when it was posted, which stays the same when it is changed.
   content: the text as a list of blocks, described in lib/writing.js. body: its words alone. Messages from before there was formatting have only that. */

async function listNews(env, director) {
  // Newest first. Who wrote a message is for the team, not for members.
  return json({ news: (await kept(env, 'news')).list.slice().reverse().map(({ createdBy, ...x }) => ({ ...x, ...(director ? { createdBy } : {}) })) });
}

async function saveNews(request, env, director, id) {
  const sent = await body(request), title = text(sent.title, 120, 'The title is missing.');
  // A page that was opened before there was formatting sends only words. They then take the place of what was there.
  const content = sent.content === undefined ? undefined : await readContent(env, sent.content);
  const details = { title, body: content ? wordsOf(content) : text(sent.body, 10000, 'The message is missing.').replace(/\r\n?/g, '\n'), content };
  const made = { id: hex(crypto.getRandomValues(new Uint8Array(8))), createdBy: director.name, postedAt: new Date().toISOString() };
  let had = [];
  const list = await changeKept(env, 'news', list => {
    if (!id) {
      if (list.length >= MAX_NEWS) throw new Refusal(409, 'There is too much news. Please remove some that is old.');
      return [...list, { ...made, ...details }];
    }
    if (!list.some(x => x.id === id)) throw new Refusal(404, 'Someone removed this post.');
    had = picturesOf(list.find(x => x.id === id));
    return list.map(x => x.id === id ? { ...x, ...details } : x);
  });
  await tidy(env, 'pictures/', picturesInUse, had);
  return json({ post: list.find(x => x.id === (id || made.id)) });
}

async function removeNews(env, id) {
  let had = [];
  await changeKept(env, 'news', list => { had = picturesOf(list.find(x => x.id === id)); return list.filter(x => x.id !== id); });
  await tidy(env, 'pictures/', picturesInUse, had);
  return json({ ok: true });
}

const picturesOf = post => (post?.content || []).filter(b => b.kind === 'img').map(b => b.file), picturesInUse = async env => (await kept(env, 'news')).list.flatMap(picturesOf);
// Takes over only what is known here, so whatever a browser sends, members get nothing else.
async function readContent(env, sent) {
  const wrong = () => new Refusal(400, 'The message could not be read.'); let length = 0;
  if (!Array.isArray(sent) || sent.length > 500) throw wrong();
  const runs = list => {
    if (!Array.isArray(list)) throw wrong();
    return list.map(r => {
      if (typeof r?.text !== 'string') throw wrong();
      if ((length += r.text.length) > 10000) throw new Refusal(400, 'The message is too long. Please make it shorter, or share it as two posts.');
      return { text: r.text, ...(r.b ? { b: true } : {}), ...(r.i ? { i: true } : {}), ...(r.u ? { u: true } : {}), ...(typeof r.href === 'string' && r.href.length <= 2000 && /^(https?:\/\/|mailto:)/i.test(r.href) ? { href: r.href } : {}) };
    }).filter(r => r.text);
  };
  const side = value => Number.isInteger(value) && value > 0 && value < 10000 ? value : 1, blocks = [];
  for (const b of sent) {
    const align = ['center', 'right', 'justify'].includes(b?.align) ? { align: b.align } : {};
    if (b?.kind === 'p' || b?.kind === 'h') { const text = runs(b.text); if (text.length) blocks.push({ kind: b.kind, ...align, text }); }
    else if (b?.kind === 'ul' || b?.kind === 'ol') { if (!Array.isArray(b.items) || b.items.length > 500) throw wrong(); const items = b.items.map(runs).filter(r => r.length); if (items.length) blocks.push({ kind: b.kind, ...align, items }); }
    else if (b?.kind === 'img') blocks.push({ kind: 'img', file: String(b.file), alt: text(b.alt, 300, 'A picture has no description yet.'), width: side(b.width), height: side(b.height) });
    else throw wrong();
  }
  const pictures = blocks.filter(b => b.kind === 'img'), there = await Promise.all(pictures.map(b => env.GUIDES.head(pictureKey(b.file))));
  if (pictures.length > MAX_PICTURES) throw new Refusal(400, 'A post can have up to ' + MAX_PICTURES + ' pictures.');
  if (there.some(x => !x)) throw new Refusal(409, 'A picture did not arrive. Please take it out, add it again and save.');
  if (!wordsOf(blocks)) throw new Refusal(400, 'The message is missing.');
  return blocks;
}
const wordsOf = blocks => blocks.map(b => b.kind === 'img' ? b.alt : b.items ? b.items.map(r => r.map(x => x.text).join('')).join('\n') : b.text.map(x => x.text).join('')).join('\n\n').trim();

async function openPicture(env, name) {
  const found = await env.GUIDES.get(pictureKey(name));
  if (!found) throw new Refusal(404, 'This picture is no longer here.');
  // Its name never stands for another picture, so a phone may keep it for a while.
  return new Response(found.body, { headers: { ...PRIVATE, 'Cache-Control': 'private, max-age=604800', 'Content-Type': 'image/jpeg', 'Content-Length': String(found.size), 'Content-Security-Policy': "sandbox; default-src 'none'" } });
}

async function download(env, key) {
  const found = await env.GUIDES.get(key);
  if (!found) throw new Refusal(404, 'This recording is no longer available. Please reload the page.');
  return new Response(found.body, { headers: { ...PRIVATE, 'Content-Type': TYPES[key.split('.').pop()], 'Content-Length': String(found.size), 'Content-Security-Policy': "sandbox; default-src 'none'" } });
}

/* Small helpers */

const MEASURES_LENGTH = 120;

const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };
function json(value, code = 200, setCookie) {
  const headers = new Headers({ ...PRIVATE, 'Content-Type': 'application/json; charset=utf-8' });
  if (setCookie) headers.set('Set-Cookie', setCookie);
  return new Response(JSON.stringify(value), { status: code, headers });
}
async function body(request) {
  let value;
  try { value = JSON.parse(await request.text()); } catch { /* handled below */ }
  if (!value || typeof value !== 'object') throw new Refusal(400, 'The request could not be read.');
  return value;
}
function text(value, longest, missing = 'A name is missing.') { if (typeof value !== 'string' || !value.trim()) throw new Refusal(400, missing); return value.trim().slice(0, longest); }
const passcode = env => (env.OWNER_PASSCODE || '').trim();
const cookie = (name, value, days) => name + '=' + value + '; Path=/; Max-Age=' + days * 86400 + '; HttpOnly; Secure; SameSite=Lax';
function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) { const [k, v] = part.trim().split('='); if (k === name) return v; }
  return null;
}
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
async function sign(secret, message) {
  const encode = s => new TextEncoder().encode(s), key = await crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encode(message))));
}
// Compares signatures made with a one-time key, so the time taken says nothing about how close a guess was.
async function same(a, b) {
  const once = hex(crypto.getRandomValues(new Uint8Array(16)));
  return await sign(once, a) === await sign(once, b);
}

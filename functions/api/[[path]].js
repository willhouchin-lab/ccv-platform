// Server side of guide sharing. Runs on Cloudflare Pages for every address under /api/.
//
// Settings made in the Cloudflare dashboard, separately for Production and Preview:
//   GUIDES          R2 bucket that holds published songs
//   OWNER_PASSCODE  secret passcode that unlocks publishing
//
// What is stored in the bucket:
//   config/choir.json        the token inside the private choir link
//   manifests/<song>.json    what a published song consists of
//   files/<song>/<name>      its score and one recording per voice
// <song> is the fingerprint of the score, so publishing the same score again updates the same song.

const DIRECTOR_COOKIE = 'ccv_director', CHOIR_COOKIE = 'ccv_choir';
const DIRECTOR_DAYS = 30, CHOIR_DAYS = 400; // 400 days is the longest a browser will keep a cookie.
const MAX_FILE_BYTES = 40 * 1024 * 1024;
const LEFTOVER_MS = 24 * 60 * 60 * 1000;
const SONG_ID = /^[0-9a-f]{64}$/, FILE_NAME = /^[0-9a-f-]{36}\.(musicxml|m4a|webm|ogg)$/;
const TYPES = { musicxml: 'text/plain; charset=utf-8', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg' };

class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function onRequest({ request, env }) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof Refusal) return json({ error: e.message }, e.status);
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

  const director = await isDirector(request, env);
  if (method !== 'GET') {
    if (!director) throw new Refusal(401, 'Please enter the passcode again.');
    if (at('POST', 'link')) return json({ token: await choirToken(env, true) });
    if (at('PUT', 'songs', null, null)) return upload(request, env, songId(path[1]), fileName(path[2]));
    if (at('POST', 'songs', null)) return publish(request, env, songId(path[1]));
    throw new Refusal(404, 'Not found.');
  }
  if (!director && !await isChoir(request, env)) throw new Refusal(401, 'Please open the choir link again.');
  if (at('GET', 'songs')) return listSongs(env);
  if (at('GET', 'songs', null)) {
    const found = await env.GUIDES.get(manifestKey(songId(path[1])));
    if (!found) throw new Refusal(404, 'This song is no longer published.');
    return json(await found.json());
  }
  if (at('GET', 'songs', null, null)) return download(env, songId(path[1]), fileName(path[2]));
  throw new Refusal(404, 'Not found.');
}

const manifestKey = id => 'manifests/' + id + '.json', fileKey = (id, name) => 'files/' + id + '/' + name;
function songId(id) { if (!SONG_ID.test(id)) throw new Refusal(404, 'Not found.'); return id; }
function fileName(name) { if (!FILE_NAME.test(name)) throw new Refusal(404, 'Not found.'); return name; }

/* Who is asking */

async function status(request, env) {
  let storage = false, choir = false;
  if (env.GUIDES) try { await env.GUIDES.head('config/choir.json'); storage = true; choir = await isChoir(request, env); } catch (e) { console.error(e); }
  return json({ storage, passcode: !!passcode(env), director: await isDirector(request, env), choir });
}

async function signIn(request, env) {
  if (!passcode(env)) throw new Refusal(503, 'The owner passcode is not set in Cloudflare yet.');
  const { passcode: typed } = await body(request);
  if (typeof typed !== 'string' || !await same(typed.trim(), passcode(env))) {
    await new Promise(resolve => setTimeout(resolve, 600)); // Slows down guessing.
    throw new Refusal(401, 'That passcode does not match. Please check it and try again.');
  }
  const until = String(Date.now() + DIRECTOR_DAYS * 86400000);
  return json({ ok: true }, 200, cookie(DIRECTOR_COOKIE, until + '.' + await sign(passcode(env), 'director:' + until), DIRECTOR_DAYS));
}

async function enterChoir(request, env) {
  const { token } = await body(request), wanted = await choirToken(env, false);
  if (typeof token !== 'string' || !wanted || !await same(token, wanted)) throw new Refusal(401, 'This choir link no longer works. Please ask for the new one.');
  return json({ ok: true }, 200, cookie(CHOIR_COOKIE, token, CHOIR_DAYS));
}

// The signature is made with the passcode, so changing the passcode in Cloudflare signs every device out.
async function isDirector(request, env) {
  const [until, signature] = (readCookie(request, DIRECTOR_COOKIE) || '').split('.');
  if (!passcode(env) || !signature || !(Number(until) > Date.now())) return false;
  return same(signature, await sign(passcode(env), 'director:' + until));
}

async function isChoir(request, env) {
  const held = readCookie(request, CHOIR_COOKIE);
  if (!held) return false;
  const wanted = await choirToken(env, false);
  return !!wanted && same(held, wanted);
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

/* Songs */

async function upload(request, env, id, name) {
  if (Number(request.headers.get('Content-Length')) > MAX_FILE_BYTES) throw new Refusal(413, 'A recording is too large to publish.');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) throw new Refusal(400, 'A file arrived empty. Please try again.');
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Refusal(413, 'A recording is too large to publish.');
  await env.GUIDES.put(fileKey(id, name), bytes);
  return json({ ok: true });
}

// Runs after every file has arrived. Singers see the previous version until the manifest is replaced in one step.
async function publish(request, env, id) {
  const sent = await body(request), key = manifestKey(id);
  const title = text(sent.title, 200), score = fileName(String(sent.score));
  if (!score.endsWith('.musicxml') || !Array.isArray(sent.guides) || !sent.guides.length || sent.guides.length > 40) throw new Refusal(400, 'There is nothing to publish.');
  const now = new Date().toISOString(), guides = sent.guides.map(g => readGuide(g, now));
  // Lines of the score that the app plays itself. Songs published before this existed leave it out, and the app guesses.
  if (sent.accompaniment !== undefined && !(Array.isArray(sent.accompaniment) && sent.accompaniment.length <= 200)) throw new Refusal(400, 'The accompaniment could not be read.');
  const accompaniment = sent.accompaniment?.map(id => text(id, 60));
  if (new Set(guides.map(g => g.voiceId)).size !== guides.length) throw new Refusal(400, 'A voice was sent twice.');
  for (const name of [score, ...guides.map(g => g.file)]) if (!await env.GUIDES.head(fileKey(id, name))) throw new Refusal(409, 'A file did not arrive. Please publish again.');

  const stored = await env.GUIDES.get(key), before = stored ? await stored.json() : null;
  // Voices published earlier, perhaps by someone else, stay unless this publish replaces them.
  const kept = (before?.guides || []).filter(g => !guides.some(n => n.voiceId === g.voiceId) && !accompaniment?.includes(g.voiceId));
  const odd = [...guides, ...kept].find(g => Math.abs(g.bpm - guides[0].bpm) > .001);
  if (odd) throw new Refusal(409, odd.label + ' is already published at ' + odd.bpm + ' BPM, and these guides are at ' + guides[0].bpm + ' BPM. All voices need the same tempo.');

  const manifest = { id, title, score, guides: [...guides, ...kept], accompaniment, publishedAt: now };
  // How loud singers hear the piano part of the score, from 0 to 100. Songs without one leave it out.
  if (sent.piano !== undefined) {
    if (typeof sent.piano !== 'number' || !(sent.piano >= 0 && sent.piano <= 100)) throw new Refusal(400, 'The piano volume could not be read.');
    manifest.piano = sent.piano;
  }
  const saved = await env.GUIDES.put(key, JSON.stringify(manifest), {
    onlyIf: new Headers(stored ? { 'If-Match': stored.httpEtag } : { 'If-None-Match': '*' }),
    customMetadata: { title: encodeURIComponent(title), publishedAt: now },
  });
  if (!saved) throw new Refusal(409, 'Someone else published this song at the same moment. Please publish again.');
  try { await removeReplaced(env, manifest, before); } catch (e) { console.error(e); } // The song is already published; leftovers go next time.
  return json({ song: manifest, token: await choirToken(env, true) });
}

function readGuide(g, now) {
  const number = (value, low, high) => { if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Refusal(400, 'A guide has details that could not be read.'); return value; };
  const file = fileName(String(g?.file)), a = number(g.a, 0, 5000);
  if (file.endsWith('.musicxml')) throw new Refusal(400, 'A guide has no recording.');
  const guide = { voiceId: text(g.voiceId, 60), label: text(g.label, 200), file, a, b: number(g.b, a, 5000), bpm: number(g.bpm, 35, 220), leadTime: number(g.leadTime, 0, 600), offset: number(g.offset, -5, 10), publishedBy: 'owner', publishedAt: now };
  if (g.clapDelay !== undefined) guide.clapDelay = number(g.clapDelay, -5, 5);
  return guide;
}

async function removeReplaced(env, manifest, before) {
  const names = m => m ? [m.score, ...m.guides.map(g => g.file)] : [], current = new Set(names(manifest)), old = new Set(names(before)), gone = [];
  const prefix = fileKey(manifest.id, '');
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
  return json({ songs: songs.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)) });
}

async function download(env, id, name) {
  const found = await env.GUIDES.get(fileKey(id, name));
  if (!found) throw new Refusal(404, 'This recording is no longer available. Please reload the page.');
  return new Response(found.body, { headers: { ...PRIVATE, 'Content-Type': TYPES[name.split('.').pop()], 'Content-Length': String(found.size), 'Content-Security-Policy': "sandbox; default-src 'none'" } });
}

/* Small helpers */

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
function text(value, longest) { if (typeof value !== 'string' || !value.trim()) throw new Refusal(400, 'A name is missing.'); return value.trim().slice(0, longest); }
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

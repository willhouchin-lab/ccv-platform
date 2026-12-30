// Checks the server side of guide sharing against a stand-in for Cloudflare storage. Run with: node --test tests/sharing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../functions/api/[[path]].js', import.meta.url), 'utf8');
const { onRequest } = await import('data:text/javascript,' + encodeURIComponent(source));

class FakeBucket {
  files = new Map(); count = 0;
  async put(key, value, { onlyIf, customMetadata } = {}) {
    const old = this.files.get(key);
    if (onlyIf?.get('If-None-Match') === '*' && old) return null;
    if (onlyIf?.get('If-Match') && onlyIf.get('If-Match') !== old?.httpEtag) return null;
    const bytes = new Uint8Array(await new Response(value).arrayBuffer());
    const file = { key, bytes, size: bytes.length, httpEtag: '"' + ++this.count + '"', customMetadata, uploaded: new Date() };
    this.files.set(key, file);
    return file;
  }
  async head(key) { return this.files.get(key) || null; }
  async get(key) { const f = this.files.get(key); return f ? { ...f, body: f.bytes, json: async () => JSON.parse(new TextDecoder().decode(f.bytes)) } : null; }
  async list({ prefix }) { return { objects: [...this.files.values()].filter(f => f.key.startsWith(prefix)), truncated: false }; }
  async delete(keys) { for (const k of keys) this.files.delete(k); }
}

const SITE = 'https://choir.example', SONG = 'a'.repeat(64), PASSCODE = 'four plain test words';
function site(env = { GUIDES: new FakeBucket(), OWNER_PASSCODE: PASSCODE }) {
  const visitor = () => {
    let jar = '';
    return async (method, path, body, headers = {}) => {
      const reply = await onRequest({ env, request: new Request(SITE + '/api/' + path, { method, headers: { Origin: SITE, Cookie: jar, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }) });
      const set = reply.headers.get('Set-Cookie');
      if (set) { assert.match(set, /HttpOnly; Secure/); const [name] = set.split('='); jar = [...jar.split('; ').filter(c => c && !c.startsWith(name + '=')), set.split(';')[0]].join('; '); }
      return reply;
    };
  };
  return { env, visitor };
}
const guide = (voiceId, file, more = {}) => ({ voiceId, label: 'Voice ' + voiceId, file, a: 0, b: 3, bpm: 80, leadTime: 3, offset: 0, ...more });
async function publish(ask, voices, more, song) {
  const send = async ext => { const name = crypto.randomUUID() + '.' + ext; assert.equal((await ask('PUT', 'songs/' + SONG + '/' + name, 'content of ' + name)).status, 200); return name; };
  const score = await send('musicxml'), guides = [];
  for (const v of voices) guides.push(guide(v, await send('webm'), more));
  return ask('POST', 'songs/' + SONG, { title: 'Row Your Boat – é', score, guides, ...song });
}
async function director(s) { const ask = s.visitor(); assert.equal((await ask('POST', 'director', { passcode: ' ' + PASSCODE + ' ' })).status, 200); return ask; }

test('a published song opens through the choir link and nowhere else', async () => {
  const s = site(), ask = await director(s), { token, song } = await (await publish(ask, ['0:1', '1:1'])).json();
  const stranger = s.visitor(), file = 'songs/' + SONG + '/' + song.guides[0].file;
  for (const path of ['songs', 'songs/' + SONG, file]) assert.equal((await stranger('GET', path)).status, 401);
  assert.equal((await stranger('POST', 'choir', { token: 'f'.repeat(40) })).status, 401);
  const singer = s.visitor();
  assert.equal((await singer('POST', 'choir', { token })).status, 200);
  assert.equal((await (await singer('GET', 'songs')).json()).songs[0].title, 'Row Your Boat – é');
  assert.equal((await (await singer('GET', file)).text()), 'content of ' + song.guides[0].file);
  assert.deepEqual(await (await singer('GET', 'status')).json(), { storage: true, passcode: true, director: false, owner: false, name: '', choir: true, oldLink: false });
});

test('only a director can change anything', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor();
  await singer('POST', 'choir', { token });
  assert.equal((await singer('PUT', 'songs/' + SONG + '/' + crypto.randomUUID() + '.webm', 'x')).status, 401);
  assert.equal((await singer('POST', 'songs/' + SONG, {})).status, 401);
  assert.equal((await singer('POST', 'link')).status, 401);
  assert.equal((await s.visitor()('POST', 'director', { passcode: 'wrong' })).status, 401);
  assert.equal((await ask('POST', 'link', {}, { Origin: 'https://elsewhere.example' })).status, 403);
  const forged = s.visitor();
  assert.equal((await forged('POST', 'link', {}, { Cookie: 'ccv_director=' + (Date.now() + 1e9) + '.' + '0'.repeat(64) })).status, 401);
  s.env.OWNER_PASSCODE = 'a new passcode';
  assert.equal((await ask('POST', 'link')).status, 401, 'changing the passcode signs devices out');
});

test('publishing one voice replaces it, keeps the others and deletes the old recording', async () => {
  const s = site(), ask = await director(s), first = await (await publish(ask, ['0:1', '1:1'])).json(), second = await (await publish(ask, ['0:1'])).json();
  assert.equal(second.token, first.token);
  const find = (r, id) => r.song.guides.find(g => g.voiceId === id).file;
  assert.equal(second.song.guides.length, 2);
  assert.equal(find(second, '1:1'), find(first, '1:1'));
  assert.notEqual(find(second, '0:1'), find(first, '0:1'));
  assert.equal((await ask('GET', 'songs/' + SONG + '/' + find(first, '0:1'))).status, 404);
  assert.equal([...s.env.GUIDES.files.keys()].filter(k => k.startsWith('files/')).length, 3);
});

test('a publish that would break the song is refused and changes nothing', async () => {
  const s = site(), ask = await director(s);
  await publish(ask, ['0:1', '1:1']);
  const before = await (await ask('GET', 'songs/' + SONG)).json();
  const other = await publish(ask, ['0:1'], { bpm: 100 });
  assert.equal(other.status, 409);
  assert.match((await other.json()).error, /same tempo/);
  const missing = crypto.randomUUID();
  assert.equal((await ask('POST', 'songs/' + SONG, { title: 'x', score: missing + '.musicxml', guides: [guide('0:1', missing + '.webm')] })).status, 409);
  assert.equal((await publish(ask, ['0:1'], { leadTime: 'soon' })).status, 400);
  assert.equal((await ask('PUT', 'songs/' + SONG + '/..%2Fconfig', 'x')).status, 404);
  assert.deepEqual(await (await ask('GET', 'songs/' + SONG)).json(), before);
});

test('the piano volume travels with the song', async () => {
  const s = site(), ask = await director(s);
  assert.equal((await (await publish(ask, ['0:1'])).json()).song.piano, undefined);
  assert.equal((await publish(ask, ['0:1'], {}, { piano: 45 })).status, 200);
  assert.equal((await (await ask('GET', 'songs/' + SONG)).json()).piano, 45);
  for (const piano of [101, -1, 'loud', null]) assert.equal((await publish(ask, ['0:1'], {}, { piano })).status, 400);
});

test('pitch and echo travel with the song, and off is the same as nothing', async () => {
  const s = site(), ask = await director(s);
  const { song } = await (await publish(ask, ['0:1'], {}, { tune: 'gentle', echo: 'off' })).json();
  assert.equal(song.tune, 'gentle'); assert.equal(song.echo, undefined);
  assert.equal((await (await ask('GET', 'songs/' + SONG)).json()).tune, 'gentle');
  for (const tone of [{ tune: 'robot' }, { echo: 5 }, { echo: null }]) assert.equal((await publish(ask, ['0:1'], {}, tone)).status, 400);
  const draft = async setup => { const { song } = await (await ask('GET', 'drafts/' + SONG)).json(); const reply = await ask('POST', 'drafts/' + SONG, draftOf(await sendDraft(ask, 'musicxml'), [], { setup, rev: song?.rev || 0 })); assert.equal(reply.status, 200); return (await reply.json()).song.setup; };
  assert.deepEqual(await draft({ at: 1, tune: 'close', echo: 'loud' }), { at: 1, tune: 'close' });
  assert.equal((await (await ask('GET', 'drafts')).json()).songs[0].changed, true);
  await draft({ at: 2, tune: 'gentle', echo: 'off' });
  assert.equal((await (await ask('GET', 'drafts')).json()).songs[0].changed, false);
});

test('a part that becomes accompaniment is no longer a recorded guide', async () => {
  const s = site(), ask = await director(s);
  assert.equal((await (await publish(ask, ['0:1', '1:1'])).json()).song.accompaniment, undefined);
  const { song } = await (await publish(ask, ['0:1'], { label: 'Blue part' }, { accompaniment: ['1:1', '2:1'] })).json();
  assert.deepEqual(song.guides.map(g => [g.voiceId, g.label]), [['0:1', 'Blue part']]);
  assert.deepEqual(song.accompaniment, ['1:1', '2:1']);
  assert.equal([...s.env.GUIDES.files.keys()].filter(k => k.startsWith('files/')).length, 2);
  for (const accompaniment of ['1:1', [5]]) assert.equal((await publish(ask, ['0:1'], {}, { accompaniment })).status, 400);
});

async function person(s, owner, name) { const made = await (await owner('POST', 'team', { name })).json(), ask = s.visitor(); assert.equal((await ask('POST', 'director', { passcode: made.code.toLowerCase().replaceAll('-', ' ') })).status, 200); return { ask, ...made }; }

test('a person with a personal code can publish and remove songs, but not manage people or the link', async () => {
  const s = site(), owner = await director(s), sam = await person(s, owner, 'Sam');
  assert.match(sam.code, /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal((await (await sam.ask('GET', 'status')).json()).name, 'Sam');
  const { song, token } = await (await publish(sam.ask, ['0:1'])).json();
  assert.equal(song.guides[0].publishedBy, 'Sam');
  for (const [verb, path] of [['GET', 'team'], ['POST', 'team'], ['POST', 'team/' + sam.person.id + '/code'], ['DELETE', 'team/' + sam.person.id], ['POST', 'link/replace']]) {
    assert.equal((await sam.ask(verb, path, verb === 'POST' ? { name: 'x' } : undefined)).status, 403, path);
    assert.equal((await s.visitor()(verb, path, verb === 'POST' ? { name: 'x' } : undefined)).status, 401, path);
  }
  const singer = s.visitor();
  await singer('POST', 'choir', { token });
  assert.equal((await (await singer('GET', 'songs/' + SONG)).json()).guides[0].publishedBy, undefined, 'singers are not told who published');
  assert.equal((await singer('DELETE', 'songs/' + SONG)).status, 401);
  assert.equal((await sam.ask('DELETE', 'songs/' + SONG)).status, 200);
});

test('codes are stored scrambled, and cancelling or renewing one works at once', async () => {
  const s = site(), owner = await director(s), sam = await person(s, owner, 'Sam'), alex = await person(s, owner, 'Alex');
  const stored = new TextDecoder().decode(s.env.GUIDES.files.get('config/team.json').bytes), listed = await (await owner('GET', 'team')).text();
  assert.ok(!stored.includes(sam.code) && !stored.includes(sam.code.replaceAll('-', '')) && !listed.includes('hash'));
  assert.equal((await owner('POST', 'team', { name: 'sam' })).status, 409);
  const { code } = await (await owner('POST', 'team/' + sam.person.id + '/code')).json();
  assert.equal((await sam.ask('POST', 'link')).status, 401, 'devices on the old code are signed out');
  assert.equal((await sam.ask('POST', 'director', { passcode: sam.code })).status, 401);
  assert.equal((await sam.ask('POST', 'director', { passcode: code })).status, 200);
  assert.equal((await owner('DELETE', 'team/' + sam.person.id)).status, 200);
  assert.equal((await sam.ask('POST', 'link')).status, 401);
  assert.equal((await sam.ask('POST', 'director', { passcode: code })).status, 401);
  assert.equal((await alex.ask('POST', 'link')).status, 200, 'nobody else is affected');
  assert.equal((await alex.ask('DELETE', 'director')).status, 200);
  assert.equal((await alex.ask('POST', 'link')).status, 401, 'signing out works');
});

test('removing a song deletes its files and leaves other songs alone', async () => {
  const s = site(), ask = await director(s), { song, token } = await (await publish(ask, ['0:1', '1:1'])).json(), singer = s.visitor(), other = 'b'.repeat(64);
  await singer('POST', 'choir', { token });
  s.env.GUIDES.files.set('files/' + other + '/x', { key: 'files/' + other + '/x' });
  const remove = s.env.GUIDES.delete;
  s.env.GUIDES.delete = async keys => { if (keys[0].startsWith('files/')) throw Error('storage trouble'); return remove.call(s.env.GUIDES, keys); };
  assert.equal((await ask('DELETE', 'songs/' + SONG)).status, 500);
  assert.equal((await (await singer('GET', 'songs')).json()).songs[0].title, 'Row Your Boat – é', 'a failed removal can be tried again');
  s.env.GUIDES.delete = remove;
  assert.equal((await ask('DELETE', 'songs/' + SONG)).status, 200);
  assert.deepEqual((await (await singer('GET', 'songs')).json()).songs, []);
  assert.equal((await singer('GET', 'songs/' + SONG)).status, 404);
  assert.equal((await singer('GET', 'songs/' + SONG + '/' + song.guides[0].file)).status, 404);
  assert.deepEqual([...s.env.GUIDES.files.keys()].filter(k => k.startsWith('files/')), ['files/' + other + '/x']);
});

test('replacing the choir link shuts out the old one and keeps the songs', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor();
  await singer('POST', 'choir', { token });
  const fresh = (await (await ask('POST', 'link/replace')).json()).token;
  assert.notEqual(fresh, token);
  assert.equal((await (await ask('POST', 'link')).json()).token, fresh);
  const refused = await singer('GET', 'songs');
  assert.equal(refused.status, 401);
  assert.match((await refused.json()).error, /not open/);
  assert.equal((await (await singer('GET', 'status')).json()).oldLink, true);
  assert.equal((await singer('POST', 'choir', { token })).status, 401);
  assert.equal((await singer('POST', 'choir', { token: fresh })).status, 200);
  assert.equal((await singer('POST', 'choir', { token })).status, 200, 'an old message does no harm once the phone has the new link');
  assert.equal((await (await singer('GET', 'songs')).json()).songs.length, 1);
});

test('missing Cloudflare settings are reported', async () => {
  assert.deepEqual(await (await site({}).visitor()('GET', 'status')).json(), { storage: false, passcode: false, director: false, owner: false, name: '', choir: false, oldLink: false });
  assert.equal((await site({}).visitor()('POST', 'director', { passcode: '' })).status, 503);
  assert.equal((await site({ GUIDES: new FakeBucket() }).visitor()('POST', 'director', { passcode: '' })).status, 503);
});

test('one voice can be published in sections, from several devices, and the newest is heard', async () => {
  const s = site(), ann = await director(s), bob = await director(s), ranges = r => r.song.guides.map(g => [g.id || '', g.a, g.b]);
  const section = async (ask, list, more) => {
    const send = async ext => { const name = crypto.randomUUID() + '.' + ext; await ask('PUT', 'songs/' + SONG + '/' + name, name); return name; }, guides = [];
    for (const [id, a, b, made, file] of list) guides.push(guide('0:1', file || await send('webm'), { id, a, b, made }));
    return ask('POST', 'songs/' + SONG, { title: 'T', score: await send('musicxml'), guides, ...more });
  };
  const files = () => [...s.env.GUIDES.files.keys()].filter(k => k.startsWith('files/')).length;
  const one = await (await section(ann, [['a1', 0, 7, 100]])).json();
  // Another device adds measures without having the first section.
  const two = await (await section(bob, [['b1', 31, 49, 200]])).json();
  assert.deepEqual(ranges(two), [['a1', 0, 7], ['b1', 31, 49]]);
  // A published recording is reused, a partly covered one stays, and its publisher and date do too.
  const three = await (await section(ann, [['a1', 0, 7, 100, one.song.guides[0].file], ['a2', 3, 4, 300]])).json();
  assert.deepEqual(ranges(three), [['a1', 0, 7], ['b1', 31, 49], ['a2', 3, 4]]);
  assert.equal(three.song.guides[0].publishedAt, one.song.guides[0].publishedAt);
  assert.equal(files(), 4);
  // Removing the mend brings the old measures back.
  assert.deepEqual(ranges(await (await section(ann, [['a1', 0, 7, 100, one.song.guides[0].file]], { retired: [{ voiceId: '0:1', id: 'a2' }] })).json()), [['a1', 0, 7], ['b1', 31, 49]]);
  // A newer recording that covers an old one replaces it, also when the old one is sent again later.
  await section(bob, [['b2', 0, 9, 400]]);
  const last = await (await section(ann, [['a1', 0, 7, 100], ['a3', 10, 12, 500]])).json();
  assert.deepEqual(ranges(last), [['b1', 31, 49], ['b2', 0, 9], ['a3', 10, 12]]);
  assert.equal((await section(ann, [['x', 0, 1, 600], ['x', 2, 3, 600]])).status, 400);
  assert.equal((await section(ann, [['x', 0, 1.5, 600]])).status, 400);
  assert.equal((await section(ann, [['X!', 0, 1, 600]])).status, 400);
});

test('assignments are made by directors, seen by singers and go away with their song', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor(), stranger = s.visitor();
  await singer('POST', 'choir', { token });
  const one = { song: SONG, a: 0, b: 7, measures: 'measures 1–8', note: ' For Tuesday ' }, list = async who => (await (await who('GET', 'assignments')).json()).assignments;
  assert.deepEqual(await list(singer), []);
  assert.equal((await stranger('GET', 'assignments')).status, 401);
  for (const [method, path] of [['POST', 'assignments'], ['PUT', 'assignments/x'], ['DELETE', 'assignments/x']]) assert.equal((await singer(method, path, one)).status, 401);

  const { code } = await (await ask('POST', 'team', { name: 'Assistant' })).json(), helper = s.visitor();
  await helper('POST', 'director', { passcode: code });
  const { assignment } = await (await helper('POST', 'assignments', one)).json();
  // Two at the same moment are both kept.
  assert.deepEqual((await Promise.all([ask('POST', 'assignments', { ...one, a: 31, b: 49 }), ask('POST', 'assignments', { ...one, a: 8, b: 8 })])).map(r => r.status), [200, 200]);
  assert.equal((await list(singer)).length, 3);
  const seen = (await list(singer)).find(x => x.id === assignment.id);
  assert.equal(seen.title, 'Row Your Boat – é'); assert.equal(seen.note, 'For Tuesday'); assert.equal('createdBy' in seen, false);
  assert.equal((await list(ask)).find(x => x.id === assignment.id).createdBy, 'Assistant');

  for (const wrong of [{ a: 9 }, { b: 1.5 }, { a: -1 }, { measures: '' }]) assert.equal((await ask('POST', 'assignments', { ...one, ...wrong })).status, 400);
  assert.equal((await ask('POST', 'assignments', { ...one, song: 'b'.repeat(64) })).status, 404);

  assert.equal((await ask('PUT', 'assignments/' + assignment.id, { ...one, b: 3, measures: 'measures 1–4', note: '' })).status, 200);
  const changed = (await list(ask)).find(x => x.id === assignment.id);
  assert.equal(changed.b, 3); assert.equal(changed.note, ''); assert.equal(changed.createdBy, 'Assistant');
  // A rehearsal day and the first words are kept, also by a page that does not know about them yet.
  for (const wrong of ['2027-02-30', 'Tuesday', 5]) assert.equal((await ask('PUT', 'assignments/' + assignment.id, { ...one, rehearsal: wrong })).status, 400);
  assert.equal((await ask('PUT', 'assignments/' + assignment.id, { ...one, rehearsal: '2027-02-02', starts: ' Merrily ' })).status, 200);
  await ask('PUT', 'assignments/' + assignment.id, { ...one, note: 'x' });
  assert.equal((await list(singer)).find(x => x.id === assignment.id).rehearsal, '2027-02-02');
  await ask('PUT', 'assignments/' + assignment.id, { ...one, rehearsal: '', starts: 'Row' });
  assert.deepEqual((await list(singer)).filter(x => x.id === assignment.id).map(x => [x.rehearsal, x.starts]), [['', 'Row']]);
  await publish(ask, ['0:1']);
  assert.equal((await list(singer)).length, 3);
  assert.equal((await ask('DELETE', 'assignments/' + assignment.id)).status, 200);
  assert.equal((await ask('PUT', 'assignments/' + assignment.id, one)).status, 404);

  // Publishing the song again later does not bring old assignments back.
  await ask('DELETE', 'songs/' + SONG);
  assert.deepEqual(await list(singer), []);
  await publish(ask, ['0:1']);
  assert.deepEqual(await list(singer), []);
});

test('when the sung order of a song changes, published recordings and assignments move with it', async () => {
  const s = site(), ask = await director(s), order = [{ a: 0, b: 3, words: 1, name: 'Verse 1' }, { a: 0, b: 3, words: 2, name: 'Verse 2' }, { a: 4, b: 7, words: 1, name: '' }];
  const first = (await (await publish(ask, ['0:1'], { id: 'one', made: 1, a: 4, b: 7 })).json()).song;
  assert.equal('order' in first, false, 'an older page leaves the order out');
  const assign = async (a, b) => (await (await ask('POST', 'assignments', { song: SONG, a, b, measures: 'measures ' + a, note: '' })).json()).assignment.id, kept = await assign(4, 5), gone = await assign(0, 7);
  const next = (moves, more = {}) => publish(ask, ['0:1'], { id: 'two', made: 2, a: 4, b: 7 }, { order, moves, ...more });
  const moves = { from: null, guides: [{ voiceId: '0:1', id: 'one', a: 8, b: 11, measures: 'measures 5–8' }], assignments: [{ id: kept, a: 8, b: 9, measures: 'measures 5–6' }, { id: gone, gone: true }] };
  assert.equal((await next(undefined)).status, 409, 'the page has to say where everything goes');
  assert.equal((await next({ ...moves, guides: [] })).status, 409, 'nothing published is forgotten');
  assert.equal((await next({ ...moves, from: order })).status, 409, 'the page must have seen what is published now');
  assert.equal((await next(moves, { order: [{ a: 3, b: 0, words: 1, name: '' }] })).status, 400);
  assert.equal((await (await ask('GET', 'assignments')).json()).assignments.length, 2, 'a refused publish moves nothing');
  const song = (await (await next(moves)).json()).song;
  assert.deepEqual(song.order, order);
  assert.deepEqual(song.guides.map(g => [g.id, g.a, g.b]), [['one', 8, 11], ['two', 4, 7]]);
  assert.deepEqual((await (await ask('GET', 'assignments')).json()).assignments.map(x => [x.id, x.a, x.b, x.measures]), [[kept, 8, 9, 'measures 5–6']]);
  assert.equal((await publish(ask, ['0:1'], { id: 'three', made: 3 })).status, 409, 'an older page cannot undo the order');
  assert.equal((await publish(ask, ['0:1'], { id: 'three', made: 3 }, { order })).status, 200, 'the same order needs no moves');
});

test('a corrected score stays the same song, and recordings and assignments move with it', async () => {
  const s = site(), ask = await director(s), NEW = 'c'.repeat(64), { song, token } = await (await publish(ask, ['0:1', '1:1'], { id: 'one', a: 0, b: 9, made: 5 })).json(), singer = s.visitor();
  assert.equal(song.version, SONG);
  await singer('POST', 'choir', { token });
  const made = async (a, b) => (await (await ask('POST', 'assignments', { song: SONG, a, b, measures: 'measures', note: '' })).json()).assignment.id;
  const stays = await made(4, 9), goes = await made(2, 2), file = song.guides.find(g => g.voiceId === '0:1').file;
  const at = (id, a, b, more) => ({ voiceId: '0:1', id, a, b, measures: 'measures ' + a, leadTime: 3, ...more });
  const moves = { version: SONG, from: null, guides: [{ voiceId: '0:1', id: 'one', pieces: [at('one', 0, 1, { cutOut: true }), at('two', 2, 8, { leadTime: 9, cutIn: true })] }, { voiceId: '1:1', id: 'one', pieces: [] }],
    assignments: [{ id: stays, a: 3, b: 8, measures: 'moved', starts: 'Gently' }, { id: goes, gone: true }] };
  const again = more => publish(ask, ['1:1'], { id: 'new', a: 3, b: 4, made: 9 }, { version: NEW, order: null, kept: ['0:1 4 1 1'], ...more });

  // Without saying where everything went, or starting from another version, nothing changes.
  assert.equal((await again()).status, 409);
  assert.equal((await again({ moves: { ...moves, version: NEW } })).status, 409);
  assert.equal((await again({ moves })).status, 200);
  const now = await (await ask('GET', 'songs/' + SONG)).json();
  assert.equal(now.version, NEW); assert.deepEqual(now.earlier, [SONG]); assert.deepEqual(now.kept, ['0:1 4 1 1']);
  assert.deepEqual(now.guides.map(g => [g.voiceId, g.id, g.a, g.b, g.leadTime, !!g.cutIn, !!g.cutOut]), [['0:1', 'one', 0, 1, 3, false, true], ['0:1', 'two', 2, 8, 9, true, false], ['1:1', 'new', 3, 4, 3, false, false]]);
  assert.deepEqual(now.guides.slice(0, 2).map(g => g.file), [file, file]);
  assert.equal((await singer('GET', 'songs/' + SONG + '/' + file)).status, 200);
  assert.deepEqual((await (await singer('GET', 'assignments')).json()).assignments.map(x => [x.id, x.a, x.b, x.starts]), [[stays, 3, 8, 'Gently']]);
  assert.equal((await (await ask('GET', 'songs')).json()).songs.length, 1);
  // The corrected file leads to the same song, also on another device.
  assert.equal((await (await ask('GET', 'songs/' + NEW)).json()).id, SONG);
  // A page from before corrections would bring the old score back.
  assert.equal((await publish(ask, ['0:1'])).status, 409);
  await ask('DELETE', 'songs/' + SONG);
  assert.equal((await ask('GET', 'songs/' + NEW)).status, 404);
  assert.deepEqual([...s.env.GUIDES.files.keys()].filter(k => /^(versions|manifests)/.test(k)), []);
});

/* The team's own copy of a song. */
const recording = (voiceId, file, id, more = {}) => ({ ...guide(voiceId, file), id, made: 1000, changed: 1000, sung: null, ...more });
const sendDraft = async (ask, ext) => { const name = crypto.randomUUID() + '.' + ext; assert.equal((await ask('PUT', 'drafts/' + SONG + '/' + name, 'content of ' + name)).status, 200); return name; };
const draftOf = (score, guides, more) => ({ rev: 0, version: SONG, title: 'Row Your Boat', score, guides, retired: [], setup: { at: 5, names: { '0:1': 'Blue part' }, bpm: 90 }, parts: [{ name: 'Blue part', done: 4, of: 8 }], ...more });

test('a saved song reaches the team and nobody else', async () => {
  const s = site(), ask = await director(s), { person, code } = await (await ask('POST', 'team', { name: 'Sam' })).json();
  assert.equal(person.name, 'Sam');
  const saved = await ask('POST', 'drafts/' + SONG, draftOf(await sendDraft(ask, 'musicxml'), [recording('0:1', await sendDraft(ask, 'webm'), 'one')]));
  assert.equal(saved.status, 200);
  const { song } = await saved.json(), sam = s.visitor(), { token } = await (await ask('POST', 'link')).json(), singer = s.visitor();
  await sam('POST', 'director', { passcode: code });
  assert.equal((await singer('POST', 'choir', { token })).status, 200);
  for (const path of ['drafts', 'drafts/' + SONG, 'drafts/' + SONG + '/' + song.guides[0].file]) { assert.equal((await singer('GET', path)).status, 401); assert.equal((await sam('GET', path)).status, 200); }
  assert.equal((await singer('POST', 'drafts/' + SONG, {})).status, 401);
  assert.equal((await singer('DELETE', 'drafts/' + SONG)).status, 401);
  assert.deepEqual((await (await singer('GET', 'songs')).json()).songs, [], 'singers do not see it');
  const listed = (await (await sam('GET', 'drafts')).json()).songs[0];
  assert.deepEqual([listed.fresh, listed.publishedAt, listed.parts, song.guides[0].by, song.setup.bpm], [1, '', [{ name: 'Blue part', done: 4, of: 8 }], 'owner', 90]);
});

test('two devices saving at once do not lose each other\'s recordings', async () => {
  const s = site(), ask = await director(s), score = await sendDraft(ask, 'musicxml'), one = recording('0:1', await sendDraft(ask, 'webm'), 'one'), two = recording('1:1', await sendDraft(ask, 'webm'), 'two');
  assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(score, [one]))).status, 200);
  assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(score, [two]))).status, 409, 'it started from nothing, but there is a copy by now');
  const { song } = await (await ask('GET', 'drafts/' + SONG)).json();
  assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(score, [...song.guides, two], { rev: song.rev }))).status, 200);
  const lost = recording('0:1', crypto.randomUUID() + '.webm', 'three');
  assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(score, [lost], { rev: 2 }))).status, 409, 'its file never arrived');
  assert.equal((await (await ask('GET', 'drafts/' + SONG)).json()).song.guides.length, 2);
});

test('the list says what singers do not have yet, and hiding a song from them keeps the team\'s copy', async () => {
  const s = site(), ask = await director(s), row = async () => (await (await ask('GET', 'drafts')).json()).songs[0];
  const { song: live } = await (await publish(ask, ['0:1'], { id: 'one', label: 'Blue part' })).json();
  assert.deepEqual([(await row()).unsaved, (await row()).fresh], [true, 0], 'published before the team had copies');
  const score = await sendDraft(ask, 'musicxml'), one = recording('0:1', await sendDraft(ask, 'webm'), 'one'), save = async (guides, more) => { const { song } = await (await ask('GET', 'drafts/' + SONG)).json(); assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(score, guides, { rev: song?.rev ?? 0, ...more }))).status, 200); };
  await save([one]);
  assert.deepEqual([(await row()).fresh, (await row()).changed], [0, false]);
  await save([{ ...one, offset: .1 }]);
  assert.deepEqual([(await row()).fresh, (await row()).changed], [0, true]);
  await save([one, recording('0:1', await sendDraft(ask, 'webm'), 'two', { a: 4, b: 7 })]);
  assert.equal((await row()).fresh, 1);
  await save([one], { retired: [{ voiceId: '0:1', id: 'two' }] });
  assert.equal([...s.env.GUIDES.files.keys()].filter(k => k.startsWith('drafts/')).length, 2, 'the removed recording is gone');
  assert.equal((await ask('DELETE', 'songs/' + SONG)).status, 200);
  assert.deepEqual([(await row()).publishedAt, (await row()).fresh], ['', 1]);
  assert.equal((await ask('GET', 'drafts/' + SONG + '/' + one.file)).status, 200);
  assert.equal((await ask('DELETE', 'drafts/' + SONG)).status, 200);
  assert.equal([...s.env.GUIDES.files.keys()].filter(k => /^(drafts|work|files)/.test(k)).length, 0);
  assert.ok(live);
});

test('a corrected score keeps the team\'s copy of the song', async () => {
  const s = site(), ask = await director(s), score = await sendDraft(ask, 'musicxml'), NEWER = 'b'.repeat(64);
  await ask('POST', 'drafts/' + SONG, draftOf(score, []));
  assert.equal((await ask('POST', 'drafts/' + SONG, draftOf(await sendDraft(ask, 'musicxml'), [], { rev: 1, version: NEWER, kept: ['0:1 x'] }))).status, 200);
  const { song } = await (await ask('GET', 'drafts/' + NEWER)).json();
  assert.deepEqual([song.id, song.version, song.earlier, song.kept], [SONG, NEWER, [SONG], ['0:1 x']]);
});

test('setlists are made by directors, and singers see only what is published', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor(), OTHER = 'c'.repeat(64);
  await singer('POST', 'choir', { token });
  const list = async who => (await (await who('GET', 'setlists')).json()).setlists, show = { name: ' Spring Concert ', day: '2027-03-14', songs: [SONG] };
  assert.deepEqual(await list(singer), []);
  assert.equal((await s.visitor()('GET', 'setlists')).status, 401);
  for (const [method, path] of [['POST', 'setlists'], ['PUT', 'setlists/x'], ['DELETE', 'setlists/x']]) assert.equal((await singer(method, path, show)).status, 401);
  for (const wrong of [{ name: ' ' }, { day: '2027-02-30' }, { songs: 'x' }, { songs: undefined }]) assert.equal((await ask('POST', 'setlists', { ...show, ...wrong })).status, 400);

  // A song that only the team has, and one that does not exist.
  await s.env.GUIDES.put('work/' + OTHER + '.json', JSON.stringify({ id: OTHER, title: 'Not yet', version: OTHER, earlier: [], guides: [], retired: [], setup: {} }));
  const { setlist } = await (await ask('POST', 'setlists', { ...show, songs: [OTHER, SONG, SONG, 'd'.repeat(64)] })).json();
  assert.deepEqual([setlist.name, setlist.day, setlist.songs], ['Spring Concert', '2027-03-14', [OTHER, SONG]]);
  await ask('POST', 'setlists', { ...show, name: 'Later', day: '', songs: [OTHER] });
  assert.deepEqual(await list(singer), [{ id: setlist.id, name: 'Spring Concert', day: '2027-03-14', songs: [SONG] }]);
  assert.equal((await list(ask)).length, 2);

  assert.equal((await ask('PUT', 'setlists/' + setlist.id, { ...show, songs: [SONG, OTHER] })).status, 200);
  assert.equal((await ask('PUT', 'setlists/nothing', show)).status, 404);
  assert.deepEqual((await list(ask))[0].songs, [SONG, OTHER]);
  // Deleted for everyone, a song leaves the setlists.
  await ask('DELETE', 'drafts/' + OTHER);
  assert.deepEqual((await list(ask)).map(x => x.songs), [[SONG], []]);
  // Taken away from singers only, it keeps its place.
  await s.env.GUIDES.put('work/' + SONG + '.json', '{}');
  await ask('DELETE', 'songs/' + SONG);
  assert.deepEqual(await list(singer), []);
  await publish(ask, ['0:1']);
  assert.equal((await list(singer)).length, 1);
  assert.equal((await ask('DELETE', 'setlists/' + setlist.id)).status, 200);
  assert.deepEqual(await list(singer), []);
});

test('news is written by directors and read by members, the latest first', async () => {
  const s = site(), ask = await director(s), { token } = await (await ask('POST', 'link', {})).json(), singer = s.visitor();
  await singer('POST', 'choir', { token });
  const list = async who => (await (await who('GET', 'news')).json()).news, words = { title: ' No rehearsal ', body: ' Enjoy the break.\r\n\r\nSee you in March. ' };
  assert.deepEqual(await list(singer), []);
  assert.equal((await s.visitor()('GET', 'news')).status, 401);
  for (const [method, path] of [['POST', 'news'], ['PUT', 'news/x'], ['DELETE', 'news/x']]) assert.equal((await singer(method, path, words)).status, 401);
  for (const wrong of [{ title: ' ' }, { body: '' }, { body: 5 }]) assert.equal((await ask('POST', 'news', { ...words, ...wrong })).status, 400);

  const { post } = await (await ask('POST', 'news', words)).json();
  assert.deepEqual([post.title, post.body], ['No rehearsal', 'Enjoy the break.\n\nSee you in March.']);
  await ask('POST', 'news', { title: 'Second', body: 'Later' });
  assert.deepEqual((await list(singer)).map(x => x.title), ['Second', 'No rehearsal']);
  assert.ok((await list(ask)).every(x => 'createdBy' in x) && (await list(singer)).every(x => !('createdBy' in x)));

  // Changed, it keeps its date and its place.
  assert.equal((await ask('PUT', 'news/' + post.id, { title: 'Rehearsal moved', body: 'To Friday.' })).status, 200);
  assert.equal((await ask('PUT', 'news/nothing', words)).status, 404);
  assert.deepEqual((await list(singer))[1], { id: post.id, postedAt: post.postedAt, title: 'Rehearsal moved', body: 'To Friday.' });
  assert.equal((await ask('DELETE', 'news/' + post.id)).status, 200);
  assert.deepEqual((await list(singer)).map(x => x.title), ['Second']);
});

test('news keeps its formatting and pictures, and nothing else', async () => {
  const s = site(), ask = await director(s), { token } = await (await ask('POST', 'link', {})).json(), singer = s.visitor();
  await singer('POST', 'choir', { token });
  const send = async (who = ask, ext = 'jpg') => { const file = crypto.randomUUID() + '.' + ext; return { file, status: (await who('PUT', 'pictures/' + file, 'a picture')).status }; };
  const there = p => s.env.GUIDES.files.has('pictures/' + p.file), img = (p, more) => ({ kind: 'img', file: p.file, alt: 'The choir', width: 800, height: 600, ...more });
  assert.equal((await send(singer)).status, 401); assert.equal((await send(ask, 'svg')).status, 404);
  const one = await send(), two = await send(); assert.equal(one.status, 200);

  const words = [{ text: 'Hello ', b: true, onclick: 'x' }, { text: 'there', i: 1, href: 'javascript:alert(1)' }, { text: '!', u: true, href: 'https://a.example' }];
  const reply = await ask('POST', 'news', { title: 'T', content: [{ kind: 'h', align: 'center', text: [{ text: 'Head' }], style: 'x' }, { kind: 'p', align: 'middle', text: words }, { kind: 'ul', items: [[{ text: 'a' }], [], [{ text: 'b' }]] }, img(one), img(two, { width: 'x' })] }), { post } = await reply.json();
  assert.equal(reply.status, 200);
  const [shown] = (await (await singer('GET', 'news')).json()).news;
  assert.deepEqual(shown.content, [{ kind: 'h', align: 'center', text: [{ text: 'Head' }] }, { kind: 'p', text: [{ text: 'Hello ', b: true }, { text: 'there', i: true }, { text: '!', u: true, href: 'https://a.example' }] }, { kind: 'ul', items: [[{ text: 'a' }], [{ text: 'b' }]] }, img(one), img(two, { width: 1 })]);
  assert.equal(shown.body, 'Head\n\nHello there!\n\na\nb\n\nThe choir\n\nThe choir');
  const bad = content => ask('POST', 'news', { title: 'T', content }).then(r => r.status);
  for (const content of ['x', [], [{ kind: 'script', text: [] }], [{ kind: 'p', text: [{ text: 5 }] }], [{ kind: 'p', text: [{ text: ' ' }] }], [img(one, { alt: ' ' })], [{ kind: 'p', text: [{ text: 'x'.repeat(10001) }] }]]) assert.equal(await bad(content), 400);
  assert.equal(await bad([img({ file: crypto.randomUUID() + '.jpg' })]), 409); assert.equal(await bad([img({ file: '../config/team.json' })]), 404);

  const opened = await singer('GET', 'pictures/' + one.file); assert.equal(opened.headers.get('Content-Type'), 'image/jpeg'); assert.equal(await opened.text(), 'a picture');
  assert.equal((await s.visitor()('GET', 'pictures/' + one.file)).status, 401);
  // A picture goes with its post, but not one that somebody has just sent for another.
  const fresh = await send();
  await ask('PUT', 'news/' + post.id, { title: 'T', content: [img(two)] }); assert.deepEqual([one, two, fresh].map(there), [false, true, true]);
  await ask('PUT', 'news/' + post.id, { title: 'T', body: 'Only words' }); assert.equal((await (await singer('GET', 'news')).json()).news[0].content, undefined); assert.equal(there(two), false);
  assert.equal((await ask('DELETE', 'news/' + post.id)).status, 200); assert.equal(there(fresh), true);
});

test('a lower and an upper singer share a part, and each is only replaced by its own newer recording', async () => {
  const s = site(), ask = await director(s), lines = r => r.song.guides.map(g => [g.id, g.line || '']);
  const send = async (list, more) => {
    const put = async ext => { const name = crypto.randomUUID() + '.' + ext; await ask('PUT', 'songs/' + SONG + '/' + name, name); return name; }, guides = [];
    for (const [id, line, made, a = 0, b = 7] of list) guides.push(guide('0:1', await put('webm'), { id, line, made, a, b }));
    return ask('POST', 'songs/' + SONG, { title: 'T', score: await put('musicxml'), guides, ...more });
  };
  // The first singer was recorded before anybody thought of a second one.
  await send([['one', undefined, 100]]);
  assert.deepEqual(lines(await (await send([['up', 'high', 200]])).json()), [['one', ''], ['up', 'high']]);
  assert.deepEqual(lines(await (await send([['up2', 'high', 300]])).json()), [['one', ''], ['up2', 'high']]);
  assert.deepEqual(lines(await (await send([['down', 'low', 400]])).json()), [['up2', 'high'], ['down', 'low']]);
  // Sent again by a page that knows nothing of two voices, a recording keeps its place. Said out loud, it changes.
  const known = (await (await ask('GET', 'songs/' + SONG)).json()).guides.find(g => g.id === 'up2');
  const again = async more => { const { line, ...plain } = known, name = crypto.randomUUID() + '.musicxml'; await ask('PUT', 'songs/' + SONG + '/' + name, name); return (await ask('POST', 'songs/' + SONG, { title: 'T', score: name, guides: [{ ...plain, ...more }] })).json(); };
  assert.deepEqual(lines(await again({})), [['up2', 'high'], ['down', 'low']]);
  assert.equal((await send([['x', 'middle', 500]])).status, 400);
  // One voice alone takes the place of both.
  assert.deepEqual(lines(await (await send([['solo', '', 600]])).json()), [['solo', '']]);
});

test('the team\'s copy says which singer a recording is of', async () => {
  const s = site(), ask = await director(s), save = async (rev, more, score, file) => (await ask('POST', 'drafts/' + SONG, { ...draftOf(score, [{ ...recording('0:1', file, 'one'), ...more }]), rev })).json();
  const score = await sendDraft(ask, 'musicxml'), file = await sendDraft(ask, 'webm');
  assert.equal((await save(0, { line: 'high' }, score, file)).song.guides[0].line, 'high');
  assert.equal((await save(1, {}, score, file)).song.guides[0].line, 'high', 'an older page does not say');
  assert.equal((await save(2, { line: '' }, score, file)).song.guides[0].line, undefined);
});

test('a song can be renamed for the team and for singers at once', async () => {
  const s = site(), ask = await director(s), score = await sendDraft(ask, 'musicxml'), file = await sendDraft(ask, 'webm'), one = recording('0:1', file, 'one');
  const { token } = await (await publish(ask, ['0:1'], { id: 'one' })).json(), singer = s.visitor(), rename = (title, who = ask) => who('PUT', 'drafts/' + SONG + '/title', { title });
  await singer('POST', 'choir', { token });
  await ask('POST', 'drafts/' + SONG, draftOf(score, [one]));
  await ask('POST', 'assignments', { song: SONG, a: 0, b: 1, measures: 'measures 1–2' });
  const before = await (await ask('GET', 'songs/' + SONG)).json();
  assert.equal((await rename('Mine', singer)).status, 401);
  assert.equal((await rename('  ')).status, 400);
  assert.equal((await rename(' Boat Song – ü ')).status, 200);
  const seen = await (await singer('GET', 'songs/' + SONG)).json(), { song } = await (await ask('GET', 'drafts/' + SONG)).json();
  assert.deepEqual([seen.title, seen.publishedAt, seen.guides.length, seen.formerly], ['Boat Song – ü', before.publishedAt, 1, undefined]);
  assert.equal((await (await singer('GET', 'songs')).json()).songs[0].title, 'Boat Song – ü');
  assert.equal((await (await singer('GET', 'assignments')).json()).assignments[0].title, 'Boat Song – ü');
  assert.deepEqual([song.title, song.setup.title, song.setup.bpm, song.setup.names, song.rev], ['Boat Song – ü', 'Boat Song – ü', 90, { '0:1': 'Blue part' }, 2]);
  const row = (await (await ask('GET', 'drafts')).json()).songs[0];
  assert.ok(row.formerly.includes('Row Your Boat') && row.formerly.includes('Row Your Boat – é'), 'a corrected file with the old name is recognized');
  // A page that was open all along still sends the old name.
  const again = await (await ask('POST', 'drafts/' + SONG, draftOf(score, [one], { rev: 2, setup: { at: Date.now() + 5000, bpm: 100 } }))).json();
  assert.deepEqual([again.song.title, again.song.setup.bpm], ['Boat Song – ü', 100]);
  assert.equal((await (await publish(ask, ['0:1'], { id: 'one' })).json()).song.title, 'Boat Song – ü');
});

test('a song that only singers have, or only the team, can be renamed too', async () => {
  const live = site(), ask = await director(live);
  assert.equal((await ask('PUT', 'drafts/' + SONG + '/title', { title: 'x' })).status, 404);
  await publish(ask, ['0:1']); assert.equal((await ask('PUT', 'drafts/' + SONG + '/title', { title: 'New' })).status, 200);
  assert.equal((await (await ask('GET', 'drafts')).json()).songs[0].title, 'New');
  const work = site(), own = await director(work); await own('POST', 'drafts/' + SONG, draftOf(await sendDraft(own, 'musicxml'), []));
  assert.equal((await (await own('PUT', 'drafts/' + SONG + '/title', { title: 'New' })).json()).published, false);
  assert.equal((await (await own('GET', 'songs')).json()).songs.length, 0);
});

test('files on a setlist open for singers under their name, and are deleted with it', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor(), stranger = s.visitor();
  await singer('POST', 'choir', { token });
  const send = async (ext, who = ask) => { const file = crypto.randomUUID() + '.' + ext; return { file, status: (await who('PUT', 'attachments/' + file, 'content of ' + ext)).status }; };
  const list = async who => (await (await who('GET', 'setlists')).json()).setlists, there = f => s.env.GUIDES.files.has('attachments/' + f.file);
  for (const ext of ['html', 'svg', 'webm']) assert.equal((await send(ext)).status, 404);
  assert.equal((await send('pdf', singer)).status, 401);
  assert.equal((await ask('PUT', 'attachments/' + crypto.randomUUID() + '.pdf', 'x', { 'Content-Length': String(26 * 1024 * 1024) })).status, 413);

  const pdf = await send('pdf'), word = await send('docx'), show = { name: 'Spring Concert', day: '2027-03-14', songs: [] };
  assert.equal((await singer('GET', 'attachments/' + pdf.file)).status, 404); // Not on a setlist yet.
  assert.equal((await ask('POST', 'setlists', { ...show, files: [{ file: pdf.file, name: ' ' }] })).status, 400);
  assert.equal((await ask('POST', 'setlists', { ...show, files: Array(11).fill({ file: pdf.file, name: 'x' }) })).status, 400);
  const files = [{ file: pdf.file, name: 'Où & when (all)' }, { file: word.file, name: 'Program' }];
  const { setlist } = await (await ask('POST', 'setlists', { ...show, files: [...files, { file: crypto.randomUUID() + '.pdf', name: 'Never arrived' }] })).json();
  assert.deepEqual(setlist.files, files);
  // Singers see a performance that only has files.
  assert.deepEqual(await list(singer), [{ id: setlist.id, name: 'Spring Concert', day: '2027-03-14', songs: [], files }]);

  const opened = await singer('GET', 'attachments/' + pdf.file);
  assert.equal(await opened.text(), 'content of pdf');
  assert.deepEqual(['Content-Type', 'X-Content-Type-Options', 'Content-Disposition'].map(h => opened.headers.get(h)), ['application/pdf', 'nosniff', "inline; filename*=UTF-8''O%C3%B9%20%26%20when%20%28all%29.pdf"]);
  assert.match((await singer('GET', 'attachments/' + word.file)).headers.get('Content-Disposition'), /^attachment/);
  assert.equal((await stranger('GET', 'attachments/' + pdf.file)).status, 401);

  // The passcode for members covers files too.
  await ask('PUT', 'member', { passcode: 'test2030' });
  assert.equal((await singer('GET', 'attachments/' + pdf.file)).status, 401);
  await singer('POST', 'member', { passcode: 'test2030' });
  assert.equal((await singer('GET', 'attachments/' + pdf.file)).status, 200);

  // A page from before files existed does not send any, and they stay.
  await ask('PUT', 'setlists/' + setlist.id, { ...show, songs: [SONG] });
  assert.deepEqual((await list(ask))[0].files, files);
  const waiting = await send('png'); // Belongs to a setlist that somebody is still saving.
  await ask('PUT', 'setlists/' + setlist.id, { ...show, files: [files[1]] });
  assert.deepEqual([there(pdf), there(word), there(waiting)], [false, true, true]);
  await ask('DELETE', 'setlists/' + setlist.id);
  assert.deepEqual([there(word), there(waiting)], [false, true]);
});

test('members need the passcode once it is set, and type it once', async () => {
  const s = site(), ask = await director(s), { token, song } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor(), file = 'songs/' + SONG + '/' + song.guides[0].file;
  await singer('POST', 'choir', { token });
  assert.equal((await singer('GET', 'songs')).status, 200, 'without a passcode the link is enough');
  assert.equal((await ask('PUT', 'member', { passcode: 'abc' })).status, 400);
  assert.equal((await ask('PUT', 'member', { passcode: 'Test 2030' })).status, 200);
  for (const path of ['songs', 'songs/' + SONG, file, 'assignments', 'setlists', 'news']) { const reply = await singer('GET', path); assert.equal(reply.status, 401); assert.equal((await reply.json()).ask, 'passcode'); }
  assert.equal((await singer('POST', 'member', { passcode: 'test2031' })).status, 401);
  assert.equal((await singer('GET', 'songs')).status, 401);
  // Capitals and spaces make no difference.
  assert.equal((await singer('POST', 'member', { passcode: ' test2030 ' })).status, 200);
  for (const path of ['songs', file, 'assignments', 'setlists', 'news']) assert.equal((await singer('GET', path)).status, 200);
  assert.equal((await ask('GET', 'songs')).status, 200, 'the team is not asked');
  // Nobody needs the link any more.
  const stranger = s.visitor(); assert.equal((await (await stranger('GET', 'songs')).json()).ask, 'passcode');
  assert.equal((await stranger('POST', 'member', { passcode: 'test2030' })).status, 200);
  for (const path of ['songs', file]) assert.equal((await stranger('GET', path)).status, 200);
  // Saving the same one again asks nobody, a different one asks everybody.
  await ask('PUT', 'member', { passcode: 'test2030' }); assert.equal((await singer('GET', 'songs')).status, 200);
  await ask('PUT', 'member', { passcode: 'other words' }); assert.equal((await singer('GET', 'songs')).status, 401);
  assert.equal((await ask('DELETE', 'member')).status, 200); assert.equal((await singer('GET', 'songs')).status, 200);
  // Without a passcode the address alone opens nothing, whatever a device held before.
  for (const ask of [stranger, s.visitor()]) {
    const closed = await ask('GET', 'songs'); assert.equal(closed.status, 401); assert.equal((await closed.json()).ask, undefined);
    assert.equal((await ask('POST', 'member', { passcode: 'test2030' })).status, 401);
  }
});

test('the owner sets the passcode for members, the team can see it, members cannot', async () => {
  const s = site(), ask = await director(s), { token } = await (await publish(ask, ['0:1'])).json(), singer = s.visitor(), helper = s.visitor();
  await singer('POST', 'choir', { token });
  const { code } = await (await ask('POST', 'team', { name: 'Ana' })).json(); await helper('POST', 'director', { passcode: code });
  await ask('PUT', 'member', { passcode: 'test2030' });
  assert.equal((await (await helper('GET', 'member')).json()).passcode, 'test2030');
  for (const method of ['PUT', 'DELETE']) { assert.equal((await helper(method, 'member', method === 'PUT' ? { passcode: 'other' } : undefined)).status, 403); assert.equal((await singer(method, 'member', method === 'PUT' ? { passcode: 'other' } : undefined)).status, 401); }
  assert.equal((await singer('GET', 'member')).status, 401);
});

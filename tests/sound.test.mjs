// Checks the pitch correction on made-up voices. Run with: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const S = new Function(readFileSync(new URL('../lib/sound.js', import.meta.url), 'utf8') + ';return Sound;')();
const SR = 48000, NOTES = [60, 62, 64, 67], notes = NOTES.map((midi, i) => ({ midi, at: .5 + i, end: 1.5 + i }));

// A buzzing voice with a few overtones. sung(t) is its pitch as a MIDI number, or null for silence.
function voice(sung, seconds = 5) {
  const data = new Float32Array(SR * seconds); let turn = 0;
  for (let i = 0; i < data.length; i++) { const p = sung(i / SR); if (p === null) continue; turn += 440 * 2 ** ((p - 69) / 12) / SR; for (let h = 1; h <= 8; h++) data[i] += .2 / h * Math.sin(2 * Math.PI * h * turn); }
  return data;
}
const sing = (off, late = 0) => t => { const i = Math.floor(t - .5 - late); return i < 0 || i > 3 || t - .5 - late - i > .92 ? null : NOTES[i] + off(t); };
const hear = data => S.track(data, SR, 0, data.length / SR);
// How far each note is from the score, in half steps.
async function distances(data, octave = 0) { const { from, hop, pitch } = await hear(data); return notes.map(n => { const all = [...pitch].filter((p, f) => p && from + f * hop > n.at + .25 && from + f * hop < n.end - .25).map(p => p - n.midi - octave).sort((a, b) => a - b); return all[all.length >> 1]; }); }
async function tuned(data, strength, score = notes) { const heard = await hear(data), { shift, report } = S.plan(heard, score, strength); return { out: await S.tune(data, SR, heard, shift), report }; }
const near = (list, wanted, by) => list.forEach(x => assert.ok(Math.abs(x - wanted) < by, list.join()));

test('flat and sharp singing comes closer to the notes, by as much as was chosen', async () => {
  for (const off of [-.4, .35]) {
    const data = voice(sing(() => off)); near(await distances(data), off, .03);
    near(await distances((await tuned(data, S.TUNING.gentle)).out), off * .4, .06);
    near(await distances((await tuned(data, S.TUNING.close)).out), off * .08, .06);
  }
});

test('singing that is in tune is left exactly as it was before the first note, and stays in time', async () => {
  const data = voice(sing(() => -.4)), { out } = await tuned(data, .92);
  assert.equal(out.length, data.length);
  assert.deepEqual(out.slice(0, SR * .4), data.slice(0, SR * .4));
  // Loudness follows the same course, so nothing has moved.
  const loud = (x, i) => { let sum = 0; for (let k = 0; k < 960; k++) sum += x[i * 960 + k] ** 2; return Math.sqrt(sum / 960); };
  for (let i = 0; i < 249; i++) assert.ok(Math.abs(loud(out, i) - loud(data, i)) < .12, 'at ' + i * .02);
});

test('vibrato stays', async () => {
  const wave = t => -.3 + .4 * Math.sin(2 * Math.PI * 5.5 * t), { out } = await tuned(voice(sing(wave)), .92), { from, hop, pitch } = await hear(out);
  const held = [...pitch].filter((p, f) => p && from + f * hop > .8 && from + f * hop < 1.3);
  const swing = Math.max(...held) - Math.min(...held); assert.ok(swing > .6 && swing < .9, 'swing ' + swing);
});

test('late singing and another octave still find their notes', async () => {
  near(await distances((await tuned(voice(sing(() => -.4, .2)), .92)).out), 0, .1);
  near(await distances((await tuned(voice(sing(() => -12.4)), .92)).out, -12), 0, .1);
});

test('a note that is far from the score is left as it was sung', async () => {
  const { out, report } = await tuned(voice(sing(t => t >= 2.5 && t < 3.5 ? 1.9 : -.3)), .92), d = await distances(out);
  assert.ok(Math.abs(d[2] - 1.9) < .08, d.join()); assert.ok(Math.abs(d[0]) < .1); assert.equal(report.far, 1);
});

test('silence, noise and a part without notes do no harm', async () => {
  const quiet = new Float32Array(SR), noise = Float32Array.from({ length: SR }, (_, i) => Math.sin(i * i * .37) * .2);
  assert.deepEqual((await tuned(quiet, .92)).out, quiet);
  assert.ok((await tuned(noise, .92)).out.every(Number.isFinite));
  const data = voice(sing(() => -.4)); assert.deepEqual((await tuned(data, .92, [])).out, data);
  assert.equal((await tuned(new Float32Array(100), .92)).out.length, 100);
});

'use strict';
/* The sound of the recordings: bringing the pitch closer to the score, and a little room.

   Both happen while a recording is played. The recording itself is never changed, so either can be turned off again at any time.

   Pitch works in three steps. track() listens to how high the voice is, fifty times a second. plan() finds which note of the score is being sung at each moment, and how far the middle of the voice is from it. Only that slow distance is corrected, so vibrato, slides and the way a note begins stay as they were sung. tune() then plays the recording a very little faster or slower to move its pitch, and skips or repeats a single wave of the voice whenever it has drifted by one, so that it stays in time. */
const Sound = (() => {
  const HOP = .02, LOW = 65, HIGH = 1200;
  // How much of the distance to the note is taken away.
  const TUNING = { gentle: .6, close: .92 };
  // In half steps. A note this far away was probably meant differently, so it is left alone.
  const NEAR = 1.2, FAR = 1.6;
  // Lets the page breathe during longer work.
  const rest = () => new Promise(r => setTimeout(r));

  // The pitch of a single voice between two times, in seconds, as MIDI numbers with fractions. 0 where there is no clear pitch.
  async function track(data, sr, from, to) {
    const every = Math.max(1, Math.round(sr / 12000)), rate = sr / every, hop = rate * HOP, begin = Math.max(0, Math.floor(from * sr)), count = Math.max(0, Math.floor((Math.min(data.length, to * sr) - begin) / every));
    const x = new Float32Array(count); for (let i = 0; i < count; i++) { let sum = 0; for (let k = 0; k < every; k++) sum += data[begin + i * every + k]; x[i] = sum / every; }
    const low = Math.floor(rate / HIGH), high = Math.ceil(rate / LOW), width = Math.round(rate * .028), size = width + high + 1, frames = Math.max(0, Math.floor((count - size) / hop));
    const pitch = new Float32Array(frames), power = new Float32Array(frames), diff = new Float32Array(high + 2);
    for (let f = 0; f < frames; f++) { const at = Math.round(f * hop); let p = 0; for (let i = 0; i < size; i++) p += x[at + i] ** 2; power[f] = p / size; }
    const loud = [...power].sort((a, b) => b - a)[Math.floor(frames * .1)] || 0;
    for (let f = 0; f < frames; f++) {
      if (f % 200 === 199) await rest();
      if (!(power[f] > loud * .003)) continue;
      // The YIN method: the shortest shift after which the wave repeats itself.
      const at = Math.round(f * hop); let sum = 0, found = 0; diff[0] = 1;
      for (let lag = 1; lag <= high + 1; lag++) {
        let d = 0; for (let i = at, end = at + width; i < end; i++) { const e = x[i] - x[i + lag]; d += e * e; }
        sum += d; diff[lag] = sum ? d * lag / sum : 1;
        // The bottom of the first deep dip is the answer, and the longer shifts need no look.
        if (lag > low && diff[lag - 1] < .15 && diff[lag] >= diff[lag - 1]) { found = lag - 1; break; }
      }
      if (!found) continue;
      const a = diff[found - 1], b = diff[found], c = diff[found + 1], bend = a - 2 * b + c, lag = found + (bend > 0 ? (a - c) / 2 / bend : 0);
      pitch[f] = 69 + 12 * Math.log2(rate / lag / 440);
    }
    // Each value belongs to the middle of what was listened to.
    return { from: begin / sr + size / 2 / rate, hop: HOP, pitch };
  }

  // notes: { at, end, midi } in seconds of the recording. Gives the change of pitch at each moment, in half steps, and what was found.
  function plan({ from, hop, pitch }, notes, strength) {
    const n = pitch.length, shift = new Float32Array(n), groups = [];
    for (const x of [...notes].sort((a, b) => a.at - b.at)) { const last = groups.at(-1); if (last && Math.abs(last.at - x.at) < .001) { last.midi.push(x.midi); last.end = Math.max(last.end, x.end); } else groups.push({ at: x.at, end: x.end, midi: [x.midi] }); }
    const report = { notes: 0, far: 0, before: 0, after: 0 }; if (!groups.length || !n) return { shift, report };
    const time = f => from + f * hop, away = (g, p) => g.midi.reduce((best, m) => Math.abs(p - m) < Math.abs(best) ? p - m : best, Infinity);
    // The part may be sung in another octave than it is written.
    const octaves = []; { let g = 0; for (let f = 0; f < n; f++) { const t = time(f); while (g < groups.length - 1 && t >= groups[g + 1].at) g++; if (pitch[f] && t >= groups[g].at && t < groups[g].end) octaves.push(Math.round((pitch[f] - groups[g].midi[0]) / 12)); } }
    const counted = new Map(); for (const o of octaves) counted.set(o, (counted.get(o) || 0) + 1);
    const octave = 12 * ([...counted].sort((a, b) => b[1] - a[1])[0]?.[0] || 0);
    // Which note each moment belongs to. Singers move a little before or after the beat, so the pitch helps to decide, but the notes always come in order.
    const slack = .3, back = [], INF = 1e9; let cost = new Float64Array(groups.length).fill(INF), first = 0; cost[0] = 0;
    for (let f = 0; f < n; f++) {
      const t = time(f), next = new Float64Array(groups.length).fill(INF); while (first < groups.length - 1 && t > groups[first + 1].at + slack) first++;
      const lead = []; back.push({ first, lead });
      for (let g = first; g < groups.length && (g === first || groups[g].at - slack <= t); g++) {
        let best = cost[g], step = 0; for (const s of [1, 2]) if (g >= s && cost[g - s] < best) { best = cost[g - s]; step = s; }
        if (best >= INF) { best = Math.min(...cost.slice(0, g + 1)); step = g - cost.indexOf(best); }
        const late = Math.max(0, groups[g].at - t, g + 1 < groups.length ? t - groups[g + 1].at : 0), off = pitch[f] ? Math.min(2, Math.abs(away(groups[g], pitch[f] - octave))) : 0;
        next[g] = best + off + late * 4; lead[g - first] = step;
      }
      cost = next;
    }
    const owner = new Int32Array(n); { let g = cost.indexOf(Math.min(...cost)); for (let f = n - 1; f >= 0; f--) { owner[f] = g; g -= back[f].lead[g - back[f].first] || 0; } }
    // The slow distance from the note: an average over about a quarter of a second, in which slides and slips count for little.
    const reach = Math.round(.16 / hop);
    for (let a = 0; a < n;) {
      let b = a; while (b + 1 < n && owner[b + 1] === owner[a]) b++;
      const g = groups[owner[a]], off = new Float32Array(b - a + 1).fill(NaN), voiced = [];
      for (let f = a; f <= b; f++) if (pitch[f]) { const d = away(g, pitch[f] - octave); if (Math.abs(d) < 3) { off[f - a] = d; voiced.push(d); } }
      if (voiced.length * hop >= .06) {
        const middle = median(voiced), trust = Math.min(1, Math.max(0, (FAR - Math.abs(middle)) / (FAR - NEAR))); report.notes++; report.before += Math.abs(middle); if (trust < 1) report.far++;
        for (let i = 0; i < off.length; i++) {
          if (Number.isNaN(off[i])) continue;
          let sum = middle * 4, weight = 4;
          for (let k = Math.max(0, i - reach); k <= Math.min(off.length - 1, i + reach); k++) { if (Number.isNaN(off[k]) || Math.abs(off[k] - middle) > .6) continue; const w = .5 + .5 * Math.cos(Math.PI * (k - i) / (reach + 1)); sum += w * off[k]; weight += w; }
          shift[a + i] = -strength * trust * sum / weight;
        }
        report.after += Math.abs(middle) * (1 - strength * trust);
      }
      a = b + 1;
    }
    // Where there is no pitch the last change is held, and a change from note to note takes a moment instead of a jump.
    let held = 0; const wide = Math.round(.04 / hop), raw = shift.slice(); for (let f = 0; f < n; f++) if (pitch[f]) held = raw[f]; else raw[f] = held;
    for (let f = 0; f < n; f++) { let sum = 0, weight = 0; for (let k = -wide; k <= wide; k++) { const w = 1 + Math.cos(Math.PI * k / (wide + 1)); sum += w * raw[Math.min(n - 1, Math.max(0, f + k))]; weight += w; } shift[f] = pitch[f] ? sum / weight : 0; }
    if (report.notes) { report.before /= report.notes; report.after /= report.notes; }
    return { shift, report };
  }
  const median = list => { const s = [...list].sort((a, b) => a - b); return s[s.length >> 1]; };

  // Gives a copy of the recording with the planned changes.
  async function tune(data, sr, { from, hop, pitch }, shift) {
    const out = new Float32Array(data.length), n = shift.length, fade = Math.round(sr * .008), at = i => i >= 0 && i < data.length ? data[i] : 0;
    // The sound between two samples, on a smooth curve through the four around it.
    const read = q => { const i = Math.floor(q), t = q - i, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2); return b + .5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))); };
    let drift = 0, old = 0, mixing = 0; // drift: how many samples ahead of the clock the voice is read.
    for (let i = 0; i < data.length; i++) {
      const place = (i / sr - from) / hop, f = Math.floor(place), inside = f >= 0 && f < n - 1;
      const step = inside && (shift[f] || shift[f + 1]) ? 2 ** ((shift[f] + (shift[f + 1] - shift[f]) * (place - f)) / 12) - 1 : 0;
      if (mixing) { const t = 1 - mixing / fade, w = .5 - .5 * Math.cos(Math.PI * t); out[i] = read(i + old) * (1 - w) + read(i + drift) * w; old += step; mixing--; }
      else out[i] = drift === 0 ? data[i] : read(i + drift);
      drift += step;
      if (!mixing && inside && pitch[f] && i % 16 === 0) {
        const wave = sr / (440 * 2 ** ((pitch[f] - 69) / 12));
        if (Math.abs(drift) > wave * .6) { const by = repeat(data, Math.round(i + drift), wave, drift > 0 ? -1 : 1); if (by && Math.abs(drift + by) < Math.abs(drift)) { old = drift; drift += by; mixing = fade; } }
      }
      if (i % 480000 === 479999) await rest();
    }
    return out;
  }
  // The exact distance to the neighbouring wave: where the sound fits best on what is being played. 0 where nothing fits well.
  function repeat(data, i, wave, way) {
    const size = Math.round(Math.max(wave, 200)), reach = Math.max(2, Math.ceil(wave * .06)); let best = 0, top = .6; const middle = Math.round(wave);
    if (i - middle - reach < 0 || i + middle + reach + size >= data.length) return 0;
    for (let d = middle - reach; d <= middle + reach; d++) { let same = 0, a = 1e-9, b = 1e-9; for (let k = 0; k < size; k += 2) { const x = data[i + k], y = data[i + way * d + k]; same += x * y; a += x * x; b += y * y; } const like = same / Math.sqrt(a * b); if (like > top) { top = like; best = d; } }
    return way * best;
  }

  // The echo of a small, warm room, made here so that nothing has to be downloaded: a few early reflections, then a soft tail that gets darker.
  const ROOM_SECONDS = 1.3;
  function room(ctx) {
    const sr = ctx.sampleRate, size = Math.round(sr * ROOM_SECONDS), buffer = ctx.createBuffer(2, size, sr); let seed = 7;
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 1073741824 - 1; };
    for (let side = 0; side < 2; side++) {
      const data = buffer.getChannelData(side), begin = Math.round(sr * .022); let soft = 0, deep = 0;
      for (let i = begin; i < size; i++) { const t = (i - begin) / sr, k = 1 - Math.exp(-2 * Math.PI * (5200 * Math.exp(-t * 2.2) + 900) / sr); soft += k * (noise() - soft); deep += (1 - Math.exp(-2 * Math.PI * 180 / sr)) * (soft - deep); data[i] = (soft - deep) * Math.min(1, t / .012) * Math.exp(-6.9 * t / 1.1) * Math.min(1, (size - i) / sr / .1); }
      for (const [ms, level] of side ? [[13, .5], [21, .36], [34, .26]] : [[11, .5], [24, .36], [31, .26]]) data[Math.round(sr * ms / 1000)] += level * .35;
      let power = 0; for (const x of data) power += x * x; const even = 1 / Math.sqrt(power); for (let i = 0; i < size; i++) data[i] *= even;
    }
    return buffer;
  }
  return { TUNING, track, plan, tune, room, ROOM_SECONDS };
})();

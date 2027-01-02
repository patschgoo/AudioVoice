// Sound effects, as plain arithmetic on samples. The same code runs on a whole clip and on the
// microphone as it comes in, and gives the same result every time.

import { Clip } from './clip.js';

const TAU = Math.PI * 2;

/** The lowest sensitivity setting, in dB: nothing is too quiet. */
export const LOWEST = -70;
/** Everything off. pitch is in semitones, bass, treble and floor in dB, speed a factor, the rest goes from 0 to 1. */
export const PLAIN = {
  // Cleaning up, which belongs to the person and the room, so choosing a voice leaves it alone.
  floor: LOWEST, lift: 0, rumble: 0, pop: 0, hiss: 0,
  pitch: 0, speed: 1, reverse: false, bass: 0, treble: 0, phone: 0, robot: 0, drive: 0, chorus: 0, tremolo: 0, echo: 0, room: 0, even: 0,
};

export const VOICES = [
  { id: 'plain', name: 'Original' },
  { id: 'studio', name: 'Studio', bass: 3, treble: 3, even: 0.6 },
  { id: 'deep', name: 'Deep', pitch: -5, bass: 4 },
  { id: 'giant', name: 'Giant', pitch: -9, bass: 6, room: 0.25 },
  { id: 'high', name: 'High', pitch: 5 },
  { id: 'chipmunk', name: 'Chipmunk', pitch: 10, speed: 1.15 },
  { id: 'robot', name: 'Robot', robot: 0.85, even: 0.5 },
  { id: 'alien', name: 'Alien', pitch: 4, robot: 0.35, chorus: 0.8, echo: 0.2 },
  { id: 'phone', name: 'Phone', phone: 1, drive: 0.2, even: 0.4 },
  { id: 'megaphone', name: 'Megaphone', phone: 0.9, drive: 0.75, echo: 0.15 },
  { id: 'underwater', name: 'Underwater', treble: -24, bass: 6, chorus: 0.9 },
  { id: 'cave', name: 'Cave', echo: 0.55, room: 0.6 },
  { id: 'hall', name: 'Hall', room: 0.75 },
  { id: 'ghost', name: 'Ghost', pitch: -3, tremolo: 0.6, chorus: 0.6, room: 0.8 },
  { id: 'dream', name: 'Dream', speed: 0.85, chorus: 0.5, room: 0.6, treble: 3 },
  { id: 'rewind', name: 'Backwards', reverse: true },
].map(voice => ({ ...PLAIN, ...voice }));

export const CLEANUPS = [
  { name: 'Off', lift: 0, rumble: 0, pop: 0, hiss: 0 },
  { name: 'Light', lift: 0.35, rumble: 0.4, pop: 0.5, hiss: 0.4 },
  { name: 'Strong', lift: 0.75, rumble: 0.8, pop: 1, hiss: 0.8 },
];

const same = (x, y, keys) => keys.every(key => x[key] === y[key]);
export const CLEAN_KEYS = ['lift', 'rumble', 'pop', 'hiss'];
export const VOICE_KEYS = Object.keys(PLAIN).filter(key => key !== 'floor' && !CLEAN_KEYS.includes(key));
export const sameVoice = (x, y) => same(x, y, VOICE_KEYS);
export const sameCleanup = (x, y) => same(x, y, CLEAN_KEYS);
export const isPlain = sound => same(sound, PLAIN, Object.keys(PLAIN));

const decibels = v => 20 * Math.log10(Math.max(v, 1e-5));
/**
 * Where a voice sits, from one peak per 50 ms: the range of the spoken parts in dB, and a setting between them and
 * the quiet. Null when there is no clear difference between talking and pausing.
 */
export function voiceRange(peaks) {
  if (peaks.length < 30) return null;
  const all = Array.from(peaks, decibels).sort((a, b) => a - b), part = (list, f) => list[Math.floor((list.length - 1) * f)];
  const quiet = Math.max(LOWEST, part(all, 0.05)), loud = part(all, 0.95);
  if (loud < -50 || loud - quiet < 12) return null;
  const spoken = all.filter(v => v > quiet + (loud - quiet) * 0.45), low = part(spoken, 0.1), high = part(spoken, 0.95);
  return { low, high, floor: Math.round(Math.max(LOWEST + 1, Math.min(low - 5, quiet + (low - quiet) * 0.5))) };
}

/** One second-order filter, a state per channel. Coefficients after the Audio EQ Cookbook. */
class Filter {
  constructor(rate, channels) { this.rate = rate; this.state = Array.from({ length: channels }, () => [0, 0]); }
  set(type, hz, db = 0) {
    const w = TAU * Math.min(hz, this.rate * 0.45) / this.rate, cos = Math.cos(w), sin = Math.sin(w);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'low' || type === 'high') {
      const al = sin / Math.SQRT2;
      b1 = type === 'low' ? 1 - cos : -(1 + cos); b0 = b2 = Math.abs(b1) / 2; a0 = 1 + al; a1 = -2 * cos; a2 = 1 - al;
    } else { // shelves
      const A = 10 ** (db / 40), s = type === 'bass' ? 1 : -1, al = sin / 2 * Math.SQRT2, r = 2 * Math.sqrt(A) * al;
      b0 = A * (A + 1 - s * (A - 1) * cos + r); b1 = s * 2 * A * (A - 1 - s * (A + 1) * cos); b2 = A * (A + 1 - s * (A - 1) * cos - r);
      a0 = A + 1 + s * (A - 1) * cos + r; a1 = -s * 2 * (A - 1 + s * (A + 1) * cos); a2 = A + 1 + s * (A - 1) * cos - r;
    }
    this.c = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
    return this;
  }
  run(blocks, wet = 1) {
    const [b0, b1, b2, a1, a2] = this.c;
    blocks.forEach((s, c) => {
      let [z1, z2] = this.state[c];
      for (let i = 0; i < s.length; i++) {
        const x = s[i], y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y;
        s[i] = x + (y - x) * wet;
      }
      this.state[c] = [Math.abs(z1) < 1e-20 ? 0 : z1, Math.abs(z2) < 1e-20 ? 0 : z2];
    });
  }
}

/** How strong a signal is from sample to sample: up fast, down slowly. */
class Follower {
  constructor(rate, up, down) { this.up = 1 - Math.exp(-1 / (rate * up)); this.down = 1 - Math.exp(-1 / (rate * down)); this.v = 0; }
  next(x) { this.v += (x - this.v) * (x > this.v ? this.up : this.down); return this.v; }
}

/**
 * Turns one part of the sound down, but only while it stands out from the rest: the thump of a P, or the
 * hiss of an S. Comparing with the rest makes it work the same for quiet and loud voices.
 */
class Tamer {
  constructor(rate, channels, { part, rest, calm, up, down }) {
    const filters = list => list.map(([type, hz, db]) => new Filter(rate, channels).set(type, hz, db));
    this.part = filters(part); this.rest = filters(rest); this.calm = filters(calm);
    this.partLevel = new Follower(rate, up, down); this.restLevel = new Follower(rate, up, down);
    this.wet = 0; this.glide = 1 - Math.exp(-1 / (rate * up));
  }
  /** Above `limit` times the rest it starts, at twice that it works fully. */
  run(blocks, amount, limit) {
    const through = filters => { const copy = blocks.map(b => b.slice()); for (const filter of filters) filter.run(copy); return copy; };
    const part = through(this.part), rest = through(this.rest), calm = through(this.calm);
    for (let i = 0; i < blocks[0].length; i++) {
      let p = 0, r = 0;
      for (let c = 0; c < blocks.length; c++) { p = Math.max(p, Math.abs(part[c][i])); r = Math.max(r, Math.abs(rest[c][i])); }
      const ratio = this.partLevel.next(p) / (this.restLevel.next(r) + 0.001);
      this.wet += (Math.max(0, Math.min(1, ratio / limit - 1)) * amount - this.wet) * this.glide;
      blocks.forEach((s, c) => { s[i] += (calm[c][i] - s[i]) * this.wet; });
    }
  }
}

/**
 * Changes the pitch and keeps the speed. It reads a short memory of the sound faster or slower than it is
 * written, and when it runs out it jumps by whole waves, found by comparing, so the jump is not heard.
 */
class Pitch {
  constructor(rate, channels) {
    this.size = 1 << Math.ceil(Math.log2(rate * 0.1)); this.mask = this.size - 1;
    this.memory = Array.from({ length: channels }, () => new Float32Array(this.size));
    this.at = 0; this.fade = Math.round(rate * 0.008); this.left = 0; this.old = 0;
    this.min = 0; this.max = 0;
    this.delay = this.fade + 4;
  }
  read(memory, delay) {
    const place = this.at - delay, i = Math.floor(place), f = place - i;
    return memory[i & this.mask] * (1 - f) + memory[(i + 1) & this.mask] * f;
  }
  /** How far to jump: the distance at which the sound looks most like itself. */
  jump(direction) {
    const m = this.memory[0], from = Math.floor(this.at - this.delay), n = this.fade * 2;
    let best = -Infinity, found = this.max;
    for (let j = this.min; j <= this.max; j++) {
      let sum = 0, power = 1e-9;
      for (let i = 0; i < n; i += 4) { const y = m[(from - i - direction * j) & this.mask]; sum += m[(from - i) & this.mask] * y; power += y * y; }
      const score = sum / Math.sqrt(power);
      if (score > best) { best = score; found = j; }
    }
    return direction * found;
  }
  run(blocks, semitones) {
    const step = 1 - 2 ** (semitones / 12);
    // At least as far as the fade after it uses up, and then over the longest wave of a voice.
    this.min = Math.round(Math.max(this.fade * 0.4, this.fade * Math.abs(step) + 16)); this.max = this.min + this.fade * 1.6 | 0;
    const low = this.fade * Math.max(1, -step) + 4, high = low + this.max + 2;
    for (let i = 0; i < blocks[0].length; i++) {
      blocks.forEach((s, c) => { this.memory[c][this.at & this.mask] = s[i]; });
      if (!this.left && (step < 0 ? this.delay < low : step > 0 && this.delay > high)) {
        this.old = this.delay; this.delay += this.jump(step < 0 ? 1 : -1); this.left = this.fade;
      }
      const mix = this.left / this.fade;
      blocks.forEach((s, c) => {
        const y = this.read(this.memory[c], this.delay);
        s[i] = mix ? y * (1 - mix) + this.read(this.memory[c], this.old) * mix : y;
      });
      if (this.left) { this.left--; this.old = Math.max(1, this.old + step); }
      this.delay = Math.max(1, this.delay + step); this.at++;
    }
  }
}

class Delay {
  constructor(size) { this.line = new Float32Array(Math.ceil(size)); this.at = 0; }
  /** What went in `back` samples ago, between samples too. */
  tap(back) {
    const n = this.line.length, place = (this.at - back + n * 2) % n, i = Math.floor(place), f = place - i;
    return this.line[i] * (1 - f) + this.line[(i + 1) % n] * f;
  }
  push(v) { this.line[this.at] = v; this.at = (this.at + 1) % this.line.length; }
}

/** A room, after Schroeder and Moorer: eight echoes that lose their treble, then four that blur them. */
class Room {
  constructor(rate, side) {
    const n = x => Math.round((x + side * 23) * rate / 44100);
    this.combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map(x => ({ line: new Float32Array(n(x)), at: 0, dull: 0 }));
    this.blurs = [556, 441, 341, 225].map(x => ({ line: new Float32Array(n(x)), at: 0 }));
  }
  next(x, size) {
    let out = 0;
    for (const c of this.combs) {
      const y = c.line[c.at];
      c.dull = y * 0.75 + c.dull * 0.25; c.line[c.at] = x * 0.03 + c.dull * size;
      if (++c.at === c.line.length) c.at = 0;
      out += y;
    }
    for (const b of this.blurs) {
      const y = b.line[b.at];
      b.line[b.at] = out + y * 0.5; out = y - out;
      if (++b.at === b.line.length) b.at = 0;
    }
    return out;
  }
}

export class SoundChain {
  constructor(rate, channels) {
    const filter = () => new Filter(rate, channels), each = make => Array.from({ length: channels }, (_, c) => make(c));
    this.rate = rate; this.time = 0;
    this.pitch = new Pitch(rate, channels);
    this.bass = filter(); this.treble = filter();
    this.phone = [filter().set('high', 350), filter().set('high', 350), filter().set('low', 3000), filter().set('low', 3000)];
    this.chorus = each(() => new Delay(rate * 0.04)); this.echo = each(() => new Delay(rate * 0.32)); this.room = each(c => new Room(rate, c));
    this.rumble = [filter(), filter()];
    this.pop = new Tamer(rate, channels, { part: [['low', 110], ['low', 110]], rest: [['high', 180]], calm: [['high', 170], ['high', 170]], up: 0.002, down: 0.05 });
    this.hiss = new Tamer(rate, channels, { part: [['high', 4500], ['high', 4500]], rest: [['low', 3000]], calm: [['treble', 4200, -13]], up: 0.0015, down: 0.03 });
    this.loud = new Follower(rate, 0.0008, 0.05); this.open = 0; this.isOpen = false; this.speech = new Follower(rate, 0.006, 0.18); this.gain = 1;
    this.power = 0;
  }

  /** Leave out what is quieter than the sensitivity setting, and raise quiet speech above it. */
  sensitivity(blocks, { floor, lift }) {
    const { rate } = this, limit = 10 ** (floor / 20), gate = floor > LOWEST, least = gate ? limit : 10 ** (-50 / 20);
    const opens = 1 - Math.exp(-1 / (rate * 0.003)), closes = 1 - Math.exp(-1 / (rate * 0.03)), glide = 1 - Math.exp(-1 / (rate * 0.02));
    for (let i = 0; i < blocks[0].length; i++) {
      let v = 0; for (const s of blocks) v = Math.max(v, Math.abs(s[i]));
      const loud = this.loud.next(v), speech = this.speech.next(v);
      // It closes a little lower than it opens, so the ends of words are kept.
      this.isOpen = loud > least * (this.isOpen ? 0.6 : 1);
      const open = gate && !this.isOpen ? 0 : 1, gain = this.isOpen ? Math.max(1, Math.min(8, (0.35 / Math.max(speech, 1e-4)) ** (lift * 0.8))) : 1;
      this.open += (open - this.open) * (open ? opens : closes); this.gain += (gain - this.gain) * glide;
      for (const s of blocks) s[i] *= this.open * this.gain;
    }
  }

  /** Change blocks in place, one Float32Array per channel. Settings may differ from call to call. */
  process(blocks, sound) {
    if (isPlain(sound)) return;
    const { rate } = this, n = blocks[0].length, { robot, drive, tremolo } = sound;
    const every = change => blocks.forEach((s, c) => { for (let i = 0; i < n; i++) s[i] = change(s[i], this.time + i / rate, c); });
    if (sound.floor > LOWEST || sound.lift) this.sensitivity(blocks, sound);
    if (sound.rumble) for (const filter of this.rumble) filter.set('high', 30 + sound.rumble * 80).run(blocks);
    if (sound.pop) this.pop.run(blocks, sound.pop, 1.1 - sound.pop * 0.5);
    if (sound.hiss) this.hiss.run(blocks, Math.min(1, 0.3 + sound.hiss * 0.7), 1 - sound.hiss * 0.65);
    if (sound.pitch) this.pitch.run(blocks, sound.pitch);
    if (sound.bass) this.bass.set('bass', 180, sound.bass).run(blocks);
    if (sound.treble) this.treble.set('treble', sound.treble < 0 ? 1200 : 3500, sound.treble).run(blocks);
    if (sound.phone) for (const filter of this.phone) filter.run(blocks, sound.phone);
    if (robot) every((x, t) => x * (1 - robot) + x * Math.sin(TAU * 55 * t) * robot * 1.6);
    if (drive) { const k = 1 + drive * 24, level = 1 / Math.tanh(k * 0.5) * (0.5 + 0.2 * (1 - drive)); every(x => x * (1 - Math.min(1, drive * 2)) + Math.tanh(x * k) * level * Math.min(1, drive * 2)); }
    if (sound.chorus) {
      every((x, t, c) => {
        const line = this.chorus[c], swing = phase => rate * (0.014 + 0.006 * Math.sin(TAU * 0.7 * t + phase + c * 1.3));
        line.push(x);
        return x * (1 - sound.chorus * 0.35) + (line.tap(swing(0)) + line.tap(swing(2.1))) * 0.5 * sound.chorus;
      });
    }
    if (tremolo) every((x, t) => x * (1 - tremolo * (0.5 + 0.5 * Math.sin(TAU * 5.5 * t))));
    if (sound.even) { // lift quiet words, hold back loud ones
      const fast = Math.exp(-1 / (rate * 0.01)), slow = Math.exp(-1 / (rate * 0.25));
      for (let i = 0; i < n; i++) {
        let v = 0; for (const s of blocks) v = Math.max(v, s[i] * s[i]);
        this.power = v > this.power ? v + (this.power - v) * fast : v + (this.power - v) * slow;
        const level = Math.sqrt(this.power), gain = Math.min(6, (0.3 / Math.max(level, 0.02)) ** (sound.even * 0.8));
        for (const s of blocks) s[i] *= gain;
      }
    }
    if (sound.echo) {
      every((x, t, c) => {
        const line = this.echo[c], back = line.tap(rate * 0.29);
        line.push(x + back * (0.2 + sound.echo * 0.45));
        return x + back * sound.echo * 0.8;
      });
    }
    if (sound.room) every((x, t, c) => x * (1 - sound.room * 0.35) + this.room[c].next(x, 0.72 + sound.room * 0.22) * sound.room);
    every(x => (Math.abs(x) < 0.85 ? x : Math.sign(x) * (0.85 + 0.15 * Math.tanh((Math.abs(x) - 0.85) / 0.15)))); // never clip
    this.time += n / rate;
  }
}

// A timer would be throttled in a background tab; a message is not.
export const breathe = () => new Promise(done => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
});

/** A new clip with the effects in it, or the same one if there are none. */
export async function applySound(source, sound, signal, onProgress = () => {}) {
  if (isPlain(sound)) return source;
  const { rate, channels } = source, clip = new Clip(rate, channels, source.name), chain = new SoundChain(rate, channels);
  const { speed, reverse } = sound, settings = { ...sound, pitch: sound.pitch - 12 * Math.log2(speed) };
  const length = Math.ceil(source.length / speed), tail = Math.round(rate * Math.max(sound.echo ? 1.2 : 0, sound.room ? 0.6 + sound.room : 0));
  const size = 8192, blocks = Array.from({ length: channels }, () => new Float32Array(size)), raw = new Float32Array(Math.ceil(size * speed) + 3);
  let paused = performance.now();
  for (let at = 0; at < length + tail; at += size) {
    const n = Math.min(size, length + tail - at), part = blocks.map(b => b.subarray(0, n)), first = Math.floor(at * speed);
    part.forEach((out, c) => {
      if (reverse) { source.read(c, source.length - first - raw.length, raw); raw.reverse(); } else source.read(c, first, raw);
      for (let i = 0; i < n; i++) { const place = (at + i) * speed - first, k = Math.floor(place), f = place - k; out[i] = raw[k] * (1 - f) + raw[k + 1] * f; }
    });
    chain.process(part, settings);
    clip.append(part);
    if (performance.now() - paused > 40) { onProgress(at / length); await breathe(); signal?.throwIfAborted(); paused = performance.now(); }
  }
  return clip;
}

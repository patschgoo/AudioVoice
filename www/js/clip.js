// A Clip is audio the renderer can read at any position: a decoded file, or a
// recording that is still growing. Everything on screen is derived from it.

const CHUNK = 1 << 16;
let nextId = 1;

export class Clip {
  /** @param keep  seconds to hold on to; a live view forgets everything older */
  constructor(rate, channels = 1, name = 'recording', keep = Infinity) {
    this.keep = keep;
    this.id = nextId++;
    this.rate = rate;
    this.name = name;
    this.length = 0;
    this.data = Array.from({ length: channels }, () => []);
    this.blockSize = Math.round(rate * 0.05);
    this.peaks = []; // one peak per 50 ms, for the overview and auto level
    this.blockPeak = 0;
    this.blockFill = 0;
  }

  static fromAudioBuffer(buffer, name) {
    const clip = new Clip(buffer.sampleRate, Math.min(2, buffer.numberOfChannels), name);
    const channels = clip.data.map((_, c) => buffer.getChannelData(c));
    for (let i = 0; i < buffer.length; i += CHUNK) clip.append(channels.map(d => d.subarray(i, i + CHUNK)));
    return clip;
  }

  get duration() { return this.length / this.rate; }
  get channels() { return this.data.length; }

  /** Append equal-length Float32Arrays, one per channel. */
  append(blocks) {
    const n = blocks[0].length;
    blocks.forEach((src, c) => {
      const chunks = this.data[c];
      let at = this.length, from = 0;
      while (from < n) {
        const slot = Math.floor(at / CHUNK), offset = at % CHUNK;
        if (!chunks[slot]) chunks[slot] = new Float32Array(CHUNK);
        const take = Math.min(n - from, CHUNK - offset);
        chunks[slot].set(src.subarray(from, from + take), offset);
        at += take; from += take;
      }
    });
    for (let i = 0; i < n; i++) {
      for (const src of blocks) { const v = Math.abs(src[i]); if (v > this.blockPeak) this.blockPeak = v; }
      if (++this.blockFill === this.blockSize) {
        this.peaks.push(this.blockPeak);
        this.blockPeak = this.blockFill = 0;
      }
    }
    this.length += n;
    this.cachedLevel = 0;
    if (this.duration > this.keep) {
      const old = Math.floor((this.length - this.keep * this.rate) / CHUNK) - 1;
      for (const chunks of this.data) if (old >= 0) delete chunks[old];
      if (this.peaks.length > this.keep * 40) this.peaks.splice(0, this.keep * 20);
    }
  }

  /** Fill `out` with samples from `start`; anything outside the clip is silence. */
  read(channel, start, out) {
    const chunks = this.data[Math.min(channel, this.data.length - 1)];
    for (let i = 0; i < out.length;) {
      const at = start + i;
      if (at < 0) { const skip = Math.min(-at, out.length - i); out.fill(0, i, i + skip); i += skip; continue; }
      if (at >= this.length) { out.fill(0, i); break; }
      const slot = Math.floor(at / CHUNK), offset = at % CHUNK;
      const take = Math.min(out.length - i, CHUNK - offset, this.length - at);
      if (chunks[slot]) out.set(chunks[slot].subarray(offset, offset + take), i); else out.fill(0, i, i + take);
      i += take;
    }
    return out;
  }

  /** Both channels as one, so a sound on one side only is not missed. */
  readMix(start, out) {
    this.read(0, start, out);
    if (this.channels === 1) return out;
    if (!(this.second?.length >= out.length)) this.second = new Float32Array(out.length);
    const other = this.read(1, start, this.second.subarray(0, out.length));
    for (let i = 0; i < out.length; i++) out[i] = (out[i] + other[i]) / 2;
    return out;
  }

  /** Typical loud level, so quiet voices still fill the screen. */
  level(live) {
    if (!live && this.cachedLevel) return this.cachedLevel;
    const peaks = live ? this.peaks.slice(-80) : this.peaks.slice();
    peaks.sort((a, b) => a - b);
    const level = Math.max(0.03, peaks[Math.floor(peaks.length * 0.97)] ?? 0.25);
    if (!live) this.cachedLevel = level;
    return level;
  }
}

/** A short synthetic, voice-like clip so the screen has something to show at first open. */
export function sampleClip() {
  const rate = 32000, seconds = 8, out = new Float32Array(rate * seconds);
  const vowels = [[730, 1090, 2440], [270, 2290, 3010], [570, 840, 2410], [530, 1840, 2480], [300, 870, 2240]];
  const state = [[0, 0], [0, 0], [0, 0]];
  const formants = [...vowels[0]];
  let phase = 0, seed = 7;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, syllable = t / 0.36, k = Math.floor(syllable), f = syllable - k;
    const vowel = vowels[(k * 3 + (k >> 2)) % 5];
    const pause = k % 7 === 6;
    const envelope = pause ? 0 : Math.sin(Math.PI * Math.min(1, f * 1.08)) ** 0.7 * (0.6 + 0.4 * Math.sin(k * 2.3) ** 2);
    const pitch = 128 + 26 * Math.sin(t * 1.9) + 14 * Math.sin(k * 1.7) - 20 * f + 2 * Math.sin(t * 34);
    phase = (phase + pitch / rate) % 1;
    seed = (seed * 16807) % 2147483647;
    const noise = seed / 1073741823 - 1;
    const source = (phase < 0.6 ? Math.sin(Math.PI * phase / 0.6) ** 2 : 0) - 0.3 + noise * (f < 0.12 ? 0.5 : 0.03);
    let v = 0;
    for (let j = 0; j < 3; j++) {
      formants[j] += (vowel[j] - formants[j]) * 0.0009;
      const r = Math.exp(-Math.PI * (70 + j * 40) / rate);
      const y = source * (1 - r) * 2 + 2 * r * Math.cos(2 * Math.PI * formants[j] / rate) * state[j][0] - r * r * state[j][1];
      state[j][1] = state[j][0]; state[j][0] = y;
      v += y * [1, 0.7, 0.35][j];
    }
    out[i] = v * envelope;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] *= 0.6 / peak;
  const clip = new Clip(rate, 1, 'sample');
  clip.append([out]);
  return clip;
}

// What the styles are made of: reading the sound at a moment, and drawing glowing lines.
// Nothing here keeps state between frames.

import { column, bandOf, BANDS, HOP, TILT } from './spectrum.js';

export const TAU = Math.PI * 2;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const soft = v => Math.tanh(v * 1.1) / 0.8; // rounds off peaks instead of clipping them
/** The same number between 0 and 1 for the same i, every time. */
export const random = i => { const v = Math.sin(i * 127.1 + 1) * 43758.5453; return v - Math.floor(v); };

/** Stroke with a soft halo made of wide, faint strokes (cheap at any resolution). */
export function glowStroke({ ctx, look, light }, path, color, width, opacity = 1) {
  ctx.strokeStyle = color;
  if (look.glow > 0) {
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
    for (const [scale, a] of [[13, 0.035], [8, 0.055], [4.5, 0.1], [2.4, 0.18]]) {
      ctx.globalAlpha = Math.min(1, a * look.glow * opacity * (light ? 0.5 : 1));
      ctx.lineWidth = width * scale;
      ctx.stroke(path);
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.globalAlpha = opacity;
  ctx.lineWidth = width;
  ctx.stroke(path);
  ctx.globalAlpha = 1;
}

const pool = new Map();
export function samples({ clip }, start, n, channel, key = 'main') {
  let buffer = pool.get(key);
  if (!buffer || buffer.length < n) pool.set(key, buffer = new Float32Array(Math.ceil(n * 1.5)));
  const out = buffer.subarray(0, n);
  return channel === undefined ? clip.readMix(start, out) : clip.read(channel, start, out);
}

/** How loud a frequency range has been lately, so that quiet treble gets a readable line too. */
export function rangeLevel({ clip, t }, from, to) {
  const first = Math.max(0, Math.floor(bandOf(from))), last = Math.min(BANDS - 1, Math.ceil(bandOf(to))), newest = Math.floor(t / HOP / 4);
  let level = 0;
  for (let k = 0; k < 40; k++) {
    const c = column(clip, (newest - k) * 4), age = 1 - k / 40 * 0.7;
    for (let b = first; b <= last; b++) level = Math.max(level, 10 ** ((c[b] - b * TILT) / 20) * age);
  }
  return level;
}

/** Fourth-order low- or high-pass, in place. */
function filter(s, rate, hz, high) {
  for (const q of [0.541, 1.307]) {
    const w0 = 2 * Math.PI * Math.min(hz, rate * 0.45) / rate, c = Math.cos(w0), al = Math.sin(w0) / (2 * q), a0 = 1 + al;
    const b1 = (high ? -(1 + c) : 1 - c) / a0, b0 = Math.abs(b1) / 2, a1 = -2 * c / a0, a2 = (1 - al) / a0;
    let z1 = 0, z2 = 0;
    for (let i = 0; i < s.length; i++) {
      const x = s[i], y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2; z2 = b0 * x - a2 * y;
      s[i] = y;
    }
  }
}

/**
 * The last `ms` before time t. Like a scope's trigger, the window starts on the strongest rising
 * zero crossing nearby, so the trace holds still. In split mode it holds only this line's frequencies.
 */
export function wave(env, t, ms, channel) {
  const { rate } = env.clip, n = Math.max(32, Math.round(rate * ms / 1000));
  const reach = Math.round(rate * 0.012), ahead = Math.round(rate * 0.0012), warm = env.band ? Math.round(rate * 0.03) : 0;
  const s = samples(env, Math.round(t * rate) - n - 2 * reach - ahead - warm, warm + 2 * reach + ahead + n, channel);
  if (env.band) {
    filter(s, rate, env.band[0], true);
    if (env.band[1]) filter(s, rate, env.band[1], false);
  }
  let best = 0, at = warm + reach;
  for (let i = warm + 1; i < warm + 2 * reach; i++) {
    if (s[i - 1] <= 0 && s[i] > 0) {
      const rise = s[i + ahead - 1] - s[i - 1];
      if (rise > best) { best = rise; at = i; }
    }
  }
  return s.subarray(at, at + n);
}

/** Loudness from 0 to 1 at time t. */
export function loudness(env, t) {
  const s = wave(env, t, 30);
  let sum = 0;
  for (const v of s) sum += v * v;
  return clamp(Math.sqrt(sum / s.length) * env.gain * 1.9, 0, 1);
}

/** Box-blur `src` down to `points` values. */
export function smooth(src, points, radius) {
  const sum = new Float64Array(src.length + 1);
  for (let i = 0; i < src.length; i++) sum[i + 1] = sum[i] + src[i];
  return Float32Array.from({ length: points }, (_, p) => {
    const c = Math.round(p / (points - 1) * (src.length - 1));
    const a = Math.max(0, c - radius), b = Math.min(src.length, c + radius + 1);
    return (sum[b] - sum[a]) / (b - a);
  });
}

export const curve = (path, pts) => {
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    path.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  }
  path.lineTo(...pts.at(-1));
};

export const bandLevel = (env, db) => clamp((db + 20 * Math.log10(env.gain) + 58) / 52, 0, 1);

/** Spectrum at t with a short fall-off, so bars drop smoothly. */
export function spectrum(env, t) {
  const now = Math.floor(t / HOP), out = new Float32Array(BANDS);
  for (let k = 0; k < 14; k++) {
    const c = column(env.clip, now - k);
    for (let b = 0; b < BANDS; b++) out[b] = Math.max(out[b], bandLevel(env, c[b]) - k * k * 0.005);
  }
  return out;
}

// draw(ctx, w, h, clip, t, look) paints the picture for time t.
//
// It depends only on its arguments and keeps no state between frames, so the live
// screen, a paused preview and a 4K export of the same moment are the same picture.
// All sizes are relative to the short side of the frame.

import { column, BANDS, HOP } from './spectrum.js';
import { alpha, mix, rgb, isLight } from './palettes.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const soft = v => Math.tanh(v * 1.1) / 0.8; // rounds off peaks instead of clipping them

export function draw(ctx, w, h, clip, t, look, live = false) {
  const env = {
    ctx, w, h, clip, t, look,
    u: Math.min(w, h),
    line: Math.min(w, h) * 0.004 * look.thickness,
    gain: 0.8 / clip.level(live) * look.gain,
    light: isLight(look.bg),
  };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.fillStyle = look.bg;
  ctx.fillRect(0, 0, w, h);
  if (look.grid) grid(env);
  (STYLES.find(s => s.id === look.style) ?? STYLES[0]).draw(env);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

/** Stroke with a soft halo made of wide, faint strokes (cheap at any resolution). */
function glowStroke({ ctx, look, light }, path, color, width, opacity = 1) {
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

function grid({ ctx, w, h, u, look }) {
  const step = u / 8, mx = w / 2, my = h / 2;
  const lines = new Path2D(), ticks = new Path2D();
  for (let x = mx % step; x < w; x += step) { lines.moveTo(x, 0); lines.lineTo(x, h); }
  for (let y = my % step; y < h; y += step) { lines.moveTo(0, y); lines.lineTo(w, y); }
  for (let x = mx % (step / 5); x < w; x += step / 5) { ticks.moveTo(x, my - u * 0.008); ticks.lineTo(x, my + u * 0.008); }
  for (let y = my % (step / 5); y < h; y += step / 5) { ticks.moveTo(mx - u * 0.008, y); ticks.lineTo(mx + u * 0.008, y); }
  ctx.lineWidth = Math.max(1, u * 0.0014);
  ctx.strokeStyle = alpha(look.a, 0.13); ctx.stroke(lines);
  ctx.strokeStyle = alpha(look.a, 0.32); ctx.stroke(ticks);
}

const pool = new Map();
function samples({ clip }, start, n, channel = 0, key = 'main') {
  let buffer = pool.get(key);
  if (!buffer || buffer.length < n) pool.set(key, buffer = new Float32Array(Math.ceil(n * 1.5)));
  return clip.read(channel, start, buffer.subarray(0, n));
}

/** Like a scope's trigger: start on the strongest rising zero crossing nearby, so the trace holds still. */
function trigger(env, start) {
  const reach = Math.round(env.clip.rate * 0.012), ahead = Math.round(env.clip.rate * 0.0012);
  const s = samples(env, start - reach, reach * 2 + ahead, 0, 'trigger');
  let best = 0, at = reach;
  for (let i = 1; i < reach * 2; i++) {
    if (s[i - 1] <= 0 && s[i] > 0) {
      const rise = s[i + ahead - 1] - s[i - 1];
      if (rise > best) { best = rise; at = i; }
    }
  }
  return start - reach + at;
}

/** Triggered window of `ms` ending at time t. */
function wave(env, t, ms, channel = 0) {
  const n = Math.max(32, Math.round(env.clip.rate * ms / 1000));
  return samples(env, trigger(env, Math.round(t * env.clip.rate) - n - Math.round(env.clip.rate * 0.014)), n, channel);
}

/** Box-blur `src` down to `points` values. */
function smooth(src, points, radius) {
  const sum = new Float64Array(src.length + 1);
  for (let i = 0; i < src.length; i++) sum[i + 1] = sum[i] + src[i];
  return Float32Array.from({ length: points }, (_, p) => {
    const c = Math.round(p / (points - 1) * (src.length - 1));
    const a = Math.max(0, c - radius), b = Math.min(src.length, c + radius + 1);
    return (sum[b] - sum[a]) / (b - a);
  });
}

const curve = (path, pts) => {
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    path.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  }
  path.lineTo(...pts.at(-1));
};

const bandLevel = (env, db) => clamp((db + 20 * Math.log10(env.gain) + 58) / 52, 0, 1);

/** Spectrum at t with a short fall-off, so bars drop smoothly. */
function spectrum(env, t) {
  const now = Math.floor(t / HOP), out = new Float32Array(BANDS);
  for (let k = 0; k < 14; k++) {
    const c = column(env.clip, now - k);
    for (let b = 0; b < BANDS; b++) out[b] = Math.max(out[b], bandLevel(env, c[b]) - k * k * 0.005);
  }
  return out;
}

function scope(env) {
  const { w, h, u, t, look, gain, line } = env;
  const channels = env.clip.channels;
  for (let c = 0; c < channels; c++) {
    const mid = h * (channels === 1 ? 0.5 : c ? 0.72 : 0.28), size = u * (channels === 1 ? 0.36 : 0.2);
    for (let ghost = 3; ghost >= 0; ghost--) { // afterglow: the last few sweeps, fading
      const s = wave(env, t - ghost * 0.028, look.window, c), path = new Path2D();
      for (let i = 0; i < s.length; i++) path.lineTo(i / (s.length - 1) * w, mid - soft(s[i] * gain) * size);
      if (ghost) {
        env.ctx.globalAlpha = 0.26 / ghost;
        env.ctx.strokeStyle = look.a; env.ctx.lineWidth = line; env.ctx.stroke(path);
      } else glowStroke(env, path, c ? look.b : look.a, line);
    }
  }
}

function silk(env) {
  const { ctx, w, h, u, t, look, gain, line } = env;
  const layers = 9, points = 140;
  const s = wave(env, t, look.window), pts = smooth(s, points, Math.max(1, Math.round(s.length / 90)));
  for (let k = layers - 1; k >= 0; k--) {
    const f = k / (layers - 1), size = (1 - f * 1.65) * u * 0.46, path = new Path2D();
    curve(path, Array.from(pts, (v, i) => {
      const x = i / (points - 1), taper = Math.sin(Math.PI * x) ** 1.4;
      return [x * w, h / 2 - (soft(v * gain * 1.25) * size + Math.sin(x * 7 + t * 1.6 + k * 0.5) * u * 0.012 * f) * taper];
    }));
    const color = mix(look.a, look.b, f);
    if (k) { ctx.globalAlpha = 0.75 - f * 0.45; ctx.strokeStyle = color; ctx.lineWidth = line * 0.6; ctx.stroke(path); }
    else glowStroke(env, path, color, line * 1.1);
  }
}

function bars(env) {
  const { ctx, w, h, u, t, look, gain, clip } = env;
  const seconds = look.window / 10, gap = u * 0.026, size = gap * clamp(0.3 + look.thickness * 0.12, 0.3, 0.85);
  const step = seconds * gap / w, last = Math.floor(t / step);
  for (let i = last; i > last - w / gap - 2; i--) {
    // Bars sit at fixed moments of the clip and slide left as time passes.
    const x = w - (t - i * step) / step * gap - gap / 2;
    const s = samples(env, Math.round((i - 1) * step * clip.rate), Math.max(8, Math.round(step * clip.rate)));
    let peak = 0;
    for (const v of s) peak = Math.max(peak, Math.abs(v));
    const grow = clamp((t - i * step) / 0.08, 0, 1), tall = Math.max(size, soft(peak * gain) * h * 0.62 * grow);
    const path = new Path2D();
    path.roundRect(x - size / 2, h / 2 - tall / 2, size, tall, size / 2);
    ctx.fillStyle = mix(look.a, look.b, clamp((t - i * step) / seconds, 0, 1));
    if (look.glow > 0) {
      ctx.strokeStyle = ctx.fillStyle; ctx.globalAlpha = 0.09 * look.glow;
      ctx.lineWidth = size * 1.6; ctx.stroke(path); ctx.lineWidth = size * 0.7; ctx.stroke(path);
      ctx.globalAlpha = 1;
    }
    ctx.fill(path);
  }
}

function equalizer(env) {
  const { ctx, w, h, u, t, look } = env;
  const levels = spectrum(env, t), n = w > h ? 48 : 24, pad = u * 0.07, slot = (w - pad * 2) / n;
  const cell = u * 0.022, rows = Math.floor((h - pad * 2) * 0.86 / cell), base = h - pad;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let b = Math.floor(i / n * BANDS); b < Math.floor((i + 1) / n * BANDS); b++) v = Math.max(v, levels[b]);
    const lit = Math.max(1, Math.round(v * rows)), x = pad + i * slot;
    for (let r = 0; r < lit; r++) {
      ctx.fillStyle = mix(look.a, look.b, r / rows);
      const y = base - (r + 1) * cell;
      if (look.glow > 0) { ctx.globalAlpha = 0.1 * look.glow; ctx.fillRect(x - slot * 0.12, y - cell * 0.3, slot * 1.04, cell * 1.4); }
      ctx.globalAlpha = 1;
      ctx.fillRect(x, y, slot * 0.8, cell * 0.72);
    }
  }
}

function ring(env) {
  const { ctx, w, h, u, t, look, gain, line } = env;
  const points = 420, s = wave(env, t, look.window), n = s.length, joined = new Float32Array(n);
  const fade = Math.floor(n * 0.15); // blend the end into the start so the circle closes
  for (let i = 0; i < n; i++) joined[i] = i < n - fade ? s[i] : s[i] * (n - i) / fade + s[0] * (1 - (n - i) / fade);
  const pts = smooth(joined, points + 1, Math.max(1, Math.round(n / 500)));
  let energy = 0;
  for (const v of s) energy += v * v;
  const swell = Math.min(0.06, Math.sqrt(energy / n) * gain * 0.09);
  const trace = (radius, size) => {
    const path = new Path2D();
    for (let i = 0; i < points; i++) {
      const a = i / points * TAU - Math.PI / 2, r = u * (radius + swell + soft(pts[i] * gain) * size);
      path.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    path.closePath();
    return path;
  };
  ctx.fillStyle = alpha(look.a, 0.07);
  ctx.fill(trace(0.27, 0.11));
  ctx.lineWidth = line * 0.6; ctx.strokeStyle = look.b; ctx.globalAlpha = 0.55;
  ctx.stroke(trace(0.24, -0.06));
  ctx.globalAlpha = 1;
  glowStroke(env, trace(0.27, 0.11), look.a, line);
}

function orbit(env) {
  const { w, h, u, t, look, gain, line, clip } = env;
  // Stereo plots left against right. Mono plots the sound against itself a moment later.
  const delay = clip.channels > 1 ? 0 : Math.round(clip.rate * 0.0011);
  const n = Math.round(clip.rate * look.window / 1000), start = Math.round(t * clip.rate) - n - delay;
  const x = samples(env, start, n), y = samples(env, start + delay, n, clip.channels > 1 ? 1 : 0, 'y');
  const parts = 6;
  for (let p = 0; p < parts; p++) {
    const path = new Path2D();
    for (let i = Math.floor(p / parts * n); i <= Math.min(n - 1, Math.floor((p + 1) / parts * n)); i++) {
      path.lineTo(w / 2 + soft(x[i] * gain) * u * 0.4, h / 2 - soft(y[i] * gain) * u * 0.4);
    }
    glowStroke(env, path, mix(look.b, look.a, p / (parts - 1)), line * 0.8, 0.2 + 0.8 * p / (parts - 1));
  }
}

function ridges(env) {
  const { ctx, w, h, u, t, look, line } = env;
  const rows = 26, hop = 5, exact = t / HOP / hop, newest = Math.floor(exact), slide = exact - newest;
  const width = Math.min(w * 0.8, h * 1.25), left = (w - width) / 2, top = h * 0.2, step = h * 0.7 / rows, half = 40;
  for (let r = rows; r >= 0; r--) { // back to front, each row hiding the ones behind
    const c = column(env.clip, (newest - r) * hop), y = top + (rows - r - slide + 1) * step;
    const pts = [];
    for (let i = -half; i <= half; i++) {
      const b = Math.min(BANDS - 1, Math.round(Math.abs(i) * 1.7) + 6);
      const v = (bandLevel(env, c[b]) + bandLevel(env, c[Math.max(0, b - 2)]) + bandLevel(env, c[Math.min(BANDS - 1, b + 2)])) / 3;
      const ripple = 0.8 + 0.2 * Math.sin(i * 1.9 + (newest - r) * 2.1);
      pts.push([left + (i + half) / (half * 2) * width, y - v ** 1.8 * ripple * Math.cos(i / half * Math.PI / 2) ** 1.5 * u * 0.2]);
    }
    const path = new Path2D(); curve(path, pts);
    const fill = new Path2D(path); fill.lineTo(left + width, y + step); fill.lineTo(left, y + step); fill.closePath();
    const f = r / rows, edge = r === rows ? 1 - slide : r === 0 ? slide : 1;
    ctx.globalAlpha = edge; ctx.fillStyle = look.bg; ctx.fill(fill);
    if (r < 2) glowStroke(env, path, look.a, line * 0.7, edge);
    else { ctx.strokeStyle = mix(look.a, look.b, f); ctx.lineWidth = line * 0.7; ctx.globalAlpha = edge * (1 - f * 0.45); ctx.stroke(path); }
  }
  ctx.globalAlpha = 1;
}

let heat;
function heatmap(env) {
  const { ctx, w, h, t, look } = env;
  const cols = 260, exact = t / HOP, newest = Math.floor(exact);
  if (!heat) { heat = document.createElement('canvas'); heat.width = cols; heat.height = BANDS; }
  const small = heat.getContext('2d', { willReadFrequently: true }), image = small.createImageData(cols, BANDS);
  const stops = [rgb(look.bg), rgb(mix(look.bg, look.a, 0.45)), rgb(look.a), rgb(look.b)];
  for (let x = 0; x < cols; x++) {
    const c = column(env.clip, newest - cols + 1 + x);
    for (let b = 0; b < BANDS; b++) {
      const v = bandLevel(env, c[b]) ** 1.4 * 2.999, k = Math.floor(v), f = v - k, o = ((BANDS - 1 - b) * cols + x) * 4;
      for (let j = 0; j < 3; j++) image.data[o + j] = stops[k][j] + (stops[k + 1][j] - stops[k][j]) * f;
      image.data[o + 3] = 255;
    }
  }
  small.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const cw = w / (cols - 2);
  ctx.drawImage(heat, -(exact - newest) * cw, 0, cols * cw, h);
}

export const STYLES = [
  { id: 'scope', name: 'Scope', draw: scope },
  { id: 'silk', name: 'Silk', draw: silk },
  { id: 'bars', name: 'Voice bars', draw: bars },
  { id: 'ring', name: 'Ring', draw: ring },
  { id: 'orbit', name: 'Orbit (XY)', draw: orbit },
  { id: 'ridges', name: 'Ridges', draw: ridges },
  { id: 'equalizer', name: 'Equalizer', draw: equalizer },
  { id: 'heatmap', name: 'Heat map', draw: heatmap },
];

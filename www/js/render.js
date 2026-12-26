// draw(ctx, w, h, clip, t, look) paints the picture for time t.
//
// It depends only on its arguments and keeps no state between frames, so the live
// screen, a paused preview and a 4K export of the same moment are the same picture.
// All sizes are relative to the short side of the frame.

import { column, bandOf, BANDS, HOP, TILT } from './spectrum.js';
import { alpha, mix, rgb, isLight, lineColor } from './palettes.js';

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
  if (look.clear) ctx.clearRect(0, 0, w, h);
  else {
    ctx.fillStyle = look.bg;
    ctx.fillRect(0, 0, w, h);
    if (look.grid) grid(env);
  }
  const style = STYLES.find(s => s.id === look.style) ?? STYLES[0];
  if (style.lines && look.lines > 1) splitLines(env, style);
  else style.draw(env);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  if (look.fade !== 'off') softEdges(env);
}

/** Fade the picture out towards the frame, into the background or, without one, into nothing. */
function softEdges({ ctx, w, h, look }) {
  const { clear, bg, fade, fadeSize } = look, ease = x => x * x * (3 - 2 * x), steps = 12;
  // On a background, cover the edges with its color. Without one, erase them.
  const stops = (shade, at) => {
    for (let i = 0; i <= steps; i++) for (const [place, keep] of at(i / steps)) shade.addColorStop(place, alpha(bg, clear ? keep : 1 - keep));
    return shade;
  };
  if (clear) ctx.globalCompositeOperation = 'destination-in';
  if (fade === 'round') {
    ctx.setTransform(w / 2, 0, 0, h / 2, w / 2, h / 2);
    ctx.fillStyle = stops(ctx.createRadialGradient(0, 0, 0, 0, 0, 1), f => [[1 - fadeSize + f * fadeSize, 1 - ease(f)]]);
    ctx.fillRect(-1, -1, 2, 2);
  } else {
    for (const [x, y, length] of [[1, 0, w], [0, 1, h]]) {
      const edge = Math.min(0.5, fadeSize * Math.min(w, h) / 2 / length); // the same width on all four sides
      ctx.fillStyle = stops(ctx.createLinearGradient(0, 0, x * w, y * h), f => [[f * edge, ease(f)], [1 - f * edge, ease(f)]]);
      ctx.fillRect(0, 0, w, h);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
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
function samples({ clip }, start, n, channel, key = 'main') {
  let buffer = pool.get(key);
  if (!buffer || buffer.length < n) pool.set(key, buffer = new Float32Array(Math.ceil(n * 1.5)));
  const out = buffer.subarray(0, n);
  return channel === undefined ? clip.readMix(start, out) : clip.read(channel, start, out);
}

/** How loud a frequency range has been lately, so that quiet treble gets a readable line too. */
function rangeLevel({ clip, t }, from, to) {
  const first = Math.max(0, Math.floor(bandOf(from))), last = Math.min(BANDS - 1, Math.ceil(bandOf(to))), newest = Math.floor(t / HOP / 4);
  let level = 0;
  for (let k = 0; k < 40; k++) {
    const c = column(clip, (newest - k) * 4), age = 1 - k / 40 * 0.7;
    for (let b = first; b <= last; b++) level = Math.max(level, 10 ** ((c[b] - b * TILT) / 20) * age);
  }
  return level;
}

/** Split the sound into frequency bands and let the style draw each one as if it were alone. */
function splitLines(env, style) {
  const { ctx, w, h, look } = env, n = look.lines, apart = look.arrange === 'separate';
  const edge = i => 110 * (4500 / 110) ** (i / n);
  // Side by side, flat styles stack in rows and round ones fill the grid that leaves them largest.
  let cols = 1;
  if (style.lines === 'round') for (let c = 1; c <= n; c++) if (Math.min(w / c, h / Math.ceil(n / c)) > Math.min(w / cols, h / Math.ceil(n / cols))) cols = c;
  const rows = Math.ceil(n / cols), cw = w / cols, ch = h / rows;
  for (let k = 0; k < n; k++) {
    const color = lineColor(look, k, n), low = k ? edge(k) : 35, high = k < n - 1 ? edge(k + 1) : 9000;
    const boost = clamp(0.55 / (env.gain * Math.max(1e-4, rangeLevel(env, low, high))), 1, 16) ** 0.8;
    const part = {
      ...env, gain: env.gain * boost, band: [low, k < n - 1 ? high : 0],
      // Fast vibrations get a shorter window, or they would blur into a solid block.
      look: { ...look, a: color, b: mix(color, look.b, 0.35), window: Math.max(4, look.window * (edge(k) / edge(0)) ** -0.55) },
    };
    if (apart) {
      const row = style.lines === 'round' ? Math.floor(k / cols) : n - 1 - k, inRow = Math.min(cols, n - row * cols);
      const x = style.lines === 'round' ? (w - inRow * cw) / 2 + (k % cols) * cw : 0;
      ctx.setTransform(1, 0, 0, 1, x, row * ch);
      Object.assign(part, { w: cw, h: ch, u: style.lines === 'round' ? Math.min(cw, ch) : Math.min(w, h, ch * 1.3) });
    }
    style.draw(part);
  }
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
function wave(env, t, ms, channel) {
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
function loudness(env, t) {
  const s = wave(env, t, 30);
  let sum = 0;
  for (const v of s) sum += v * v;
  return clamp(Math.sqrt(sum / s.length) * env.gain * 1.9, 0, 1);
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
  const channels = env.band ? 1 : env.clip.channels;
  for (let c = 0; c < channels; c++) {
    const mid = h * (channels === 1 ? 0.5 : c ? 0.72 : 0.28), size = u * (channels === 1 ? 0.36 : 0.2);
    for (let ghost = env.band ? 1 : 3; ghost >= 0; ghost--) { // afterglow: the last few sweeps, fading
      const s = wave(env, t - ghost * 0.028, look.window, channels > 1 ? c : undefined), path = new Path2D();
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
  // Stereo plots left against right. Otherwise the sound is plotted against itself a moment later.
  const stereo = clip.channels > 1 && !env.band, n = Math.round(clip.rate * look.window / 1000), start = Math.round(t * clip.rate) - n;
  const delay = env.band ? Math.max(1, Math.round(clip.rate / (env.band[0] * 6 + 60))) : Math.round(clip.rate * 0.0011);
  let x, y;
  if (stereo) { x = samples(env, start, n, 0); y = samples(env, start, n, 1, 'y'); }
  else { const s = wave(env, t, look.window + delay / clip.rate * 1000 + 1); x = s; y = s.subarray(delay); }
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
    ctx.globalAlpha = edge; ctx.fillStyle = look.bg;
    if (look.clear) ctx.globalCompositeOperation = 'destination-out';
    ctx.fill(fill);
    ctx.globalCompositeOperation = 'source-over';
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
  const stops = look.clear ? [[...rgb(look.a), 0], [...rgb(look.a), 115], [...rgb(look.a), 255], [...rgb(look.b), 255]]
    : [look.bg, mix(look.bg, look.a, 0.45), look.a, look.b].map(color => [...rgb(color), 255]);
  for (let x = 0; x < cols; x++) {
    const c = column(env.clip, newest - cols + 1 + x);
    for (let b = 0; b < BANDS; b++) {
      const v = bandLevel(env, c[b]) ** 1.4 * 2.999, k = Math.floor(v), f = v - k, o = ((BANDS - 1 - b) * cols + x) * 4;
      for (let j = 0; j < 4; j++) image.data[o + j] = stops[k][j] + (stops[k + 1][j] - stops[k][j]) * f;
    }
  }
  small.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const cw = w / (cols - 2);
  ctx.drawImage(heat, -(exact - newest) * cw, 0, cols * cw, h);
}

// ---- More line styles ----

const trace = (env, points, soften = 500) => {
  const s = wave(env, env.t, env.look.window);
  return smooth(s, points, Math.max(1, Math.round(s.length / soften)));
};

function filled(env) {
  const { ctx, w, h, u, gain, look, line } = env, pts = trace(env, 260);
  const path = new Path2D(); curve(path, Array.from(pts, (v, i) => [i / 259 * w, h / 2 - soft(v * gain) * u * 0.38]));
  const area = new Path2D(path); area.lineTo(w, h / 2); area.lineTo(0, h / 2); area.closePath();
  const shade = ctx.createLinearGradient(0, h / 2 - u * 0.4, 0, h / 2 + u * 0.4);
  shade.addColorStop(0, alpha(look.a, 0.6)); shade.addColorStop(0.5, alpha(look.a, 0.08)); shade.addColorStop(1, alpha(look.b, 0.6));
  ctx.fillStyle = shade; ctx.fill(area);
  glowStroke(env, path, look.a, line);
}

function mirror(env) {
  const { ctx, w, h, u, gain, look, line } = env, s = wave(env, env.t, look.window).map(Math.abs), points = 120;
  const pts = smooth(s, points, Math.max(2, Math.round(s.length / 70)));
  for (const [scale, a] of [[1, 0.28], [0.68, 0.45], [0.36, 0.9]]) {
    const up = Array.from(pts, (v, i) => [i / (points - 1) * w, soft(v * gain * 1.7) * u * 0.4 * scale * Math.sin(Math.PI * i / (points - 1)) ** 0.5 + line / 2]);
    const path = new Path2D();
    curve(path, up.map(([x, y]) => [x, h / 2 - y]));
    up.reverse().forEach(([x, y]) => path.lineTo(x, h / 2 + y));
    path.closePath();
    ctx.globalAlpha = a; ctx.fillStyle = mix(look.a, look.b, 1 - scale); ctx.fill(path);
  }
  ctx.globalAlpha = 1;
}

function dots(env) {
  const { ctx, w, h, u, gain, look, line } = env, n = w > h ? 110 : 64, pts = trace(env, n), main = new Path2D(), halo = new Path2D();
  pts.forEach((v, i) => {
    const x = (i + 0.5) / n * w, y = h / 2 - soft(v * gain) * u * 0.38, r = line * (1.1 + Math.min(1.6, Math.abs(v * gain) * 2.2));
    main.moveTo(x + r, y); main.arc(x, y, r, 0, TAU);
    halo.moveTo(x + r * 2.6, y); halo.arc(x, y, r * 2.6, 0, TAU);
  });
  ctx.fillStyle = look.a;
  ctx.globalAlpha = Math.min(1, 0.16 * look.glow); ctx.fill(halo);
  ctx.globalAlpha = 1; ctx.fill(main);
}

function ribbon(env) {
  const { ctx, w, h, u, t, gain, look, line } = env, strands = 22, n = 130, pts = trace(env, n + strands, 60);
  ctx.lineWidth = Math.max(1, line * 0.45);
  for (let k = 0; k < strands; k++) {
    const f = k / (strands - 1), path = new Path2D();
    curve(path, Array.from({ length: n }, (_, i) => {
      const x = i / (n - 1), twist = Math.sin(x * 5 + t * 0.9) * (f - 0.5) * u * 0.24;
      return [x * w, h / 2 - soft(pts[i + k] * gain * 1.2) * u * 0.32 - twist];
    }));
    ctx.globalAlpha = 0.35 + 0.5 * Math.abs(f - 0.5) * 2; ctx.strokeStyle = mix(look.a, look.b, f); ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

function steps(env) {
  const { ctx, w, h, u, gain, look } = env, cell = u * 0.03, n = Math.floor(w / cell), pts = trace(env, n, 120);
  const left = (w - n * cell) / 2, size = cell * 0.8;
  pts.forEach((v, i) => {
    const level = Math.round(soft(v * gain) * u * 0.4 / cell), dir = Math.sign(level) || 1;
    for (let r = 0; r <= Math.abs(level); r++) {
      const top = r === Math.abs(level);
      ctx.globalAlpha = top ? 1 : 0.12 + 0.3 * r / Math.abs(level); ctx.fillStyle = top ? look.a : look.b;
      ctx.fillRect(left + i * cell, h / 2 - dir * r * cell - size / 2, size, size);
    }
  });
  ctx.globalAlpha = 1;
}

function stems(env) {
  const { ctx, w, h, u, gain, look, line } = env, n = w > h ? 64 : 36, pts = trace(env, n, 200), lines = new Path2D(), heads = new Path2D();
  pts.forEach((v, i) => {
    const x = (i + 0.5) / n * w, y = h / 2 - soft(v * gain) * u * 0.38, r = line * 1.9;
    lines.moveTo(x, h / 2); lines.lineTo(x, y); heads.moveTo(x + r, y); heads.arc(x, y, r, 0, TAU);
  });
  glowStroke(env, lines, look.b, line * 0.5, 0.6);
  ctx.fillStyle = look.a; ctx.fill(heads);
}

function flower(env) {
  const { ctx, w, h, u, gain, look, line } = env, petals = 6, half = 60, pts = trace(env, half + 1, 40);
  for (const [scale, a] of [[1, 1], [0.66, 0.6], [0.36, 0.45]]) {
    const path = new Path2D();
    for (let i = 0; i < petals * half * 2; i++) {
      const p = i % (half * 2), v = pts[p > half ? half * 2 - p : p], angle = i / (petals * half * 2) * TAU - Math.PI / 2 + env.t * 0.15;
      const r = u * (0.25 + soft(v * gain * 1.3) * 0.17) * scale;
      path.lineTo(w / 2 + Math.cos(angle) * r, h / 2 + Math.sin(angle) * r);
    }
    path.closePath();
    ctx.fillStyle = alpha(mix(look.b, look.a, scale), 0.09); ctx.fill(path);
    glowStroke(env, path, mix(look.b, look.a, scale), line * (0.5 + scale / 2), a);
  }
}

function spiral(env) {
  const { w, h, u, gain, look, line } = env, turns = 4, n = 900, pts = trace(env, n, 700), path = new Path2D();
  pts.forEach((v, i) => {
    const f = i / (n - 1), angle = f * turns * TAU - env.t * 0.5, r = u * (0.05 + 0.38 * f + soft(v * gain) * 0.045 * Math.min(1, f * 5));
    path.lineTo(w / 2 + Math.cos(angle) * r, h / 2 + Math.sin(angle) * r);
  });
  glowStroke(env, path, look.a, line * 0.8);
}

// ---- More round styles ----

function sunburst(env) {
  const { w, h, u, t, look, line } = env, levels = spectrum(env, t), n = 60, inner = u * (0.15 + 0.03 * loudness(env, t));
  for (let i = 0; i < n; i++) {
    const v = levels[Math.floor(i / n * 82) + 4], path = new Path2D();
    for (const side of [-1, 1]) {
      const a = -Math.PI / 2 + side * (i + 0.5) / n * Math.PI, r = inner + u * 0.02 + v ** 1.4 * u * 0.28;
      path.moveTo(w / 2 + Math.cos(a) * inner, h / 2 + Math.sin(a) * inner);
      path.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    glowStroke({ ...env, look: { ...look, glow: look.glow * 0.5 } }, path, mix(look.a, look.b, i / n), line * 1.3);
  }
}

function pulse(env) {
  const { ctx, w, h, u, t, look, line } = env, every = 0.07, last = Math.floor(t / every), reach = Math.hypot(w, h) / 2, seconds = 1.9;
  for (let k = Math.ceil(seconds / every); k >= 0; k--) {
    const at = (last - k) * every, age = (t - at) / seconds, v = loudness(env, at);
    if (age > 1 || v < 0.04) continue;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, u * 0.08 + age * (reach - u * 0.08), 0, TAU);
    ctx.strokeStyle = mix(look.a, look.b, age); ctx.lineWidth = line * (0.6 + v * 7) * (1 - age * 0.5);
    ctx.globalAlpha = (1 - age) ** 1.3 * (0.25 + v * 0.75); ctx.stroke();
  }
  ctx.globalAlpha = 1; ctx.fillStyle = look.a;
  ctx.beginPath(); ctx.arc(w / 2, h / 2, u * (0.05 + 0.05 * loudness(env, t)), 0, TAU); ctx.fill();
}

function blob(env) {
  const { ctx, w, h, u, t, look, line } = env, levels = spectrum(env, t), v = loudness(env, t);
  const part = j => { let sum = 0; for (let b = j * 14; b < j * 14 + 14; b++) sum += levels[b]; return sum / 14; };
  const parts = [0, 1, 2, 3, 4, 5].map(part);
  for (let layer = 2; layer >= 0; layer--) {
    const path = new Path2D();
    for (let i = 0; i < 240; i++) {
      const a = i / 240 * TAU;
      let r = 0.2 + v * 0.07 + layer * 0.035;
      parts.forEach((p, j) => { r += p * 0.045 * Math.sin((j + 2) * a + t * (0.7 + j * 0.35) * (j % 2 ? 1 : -1) + layer * 0.5); });
      path.lineTo(w / 2 + Math.cos(a) * r * u, h / 2 + Math.sin(a) * r * u);
    }
    path.closePath();
    const shade = ctx.createLinearGradient(w / 2 - u * 0.3, h / 2 - u * 0.3, w / 2 + u * 0.3, h / 2 + u * 0.3);
    shade.addColorStop(0, look.a); shade.addColorStop(1, look.b);
    ctx.globalAlpha = layer ? 0.18 : 0.95; ctx.fillStyle = shade; ctx.fill(path);
    if (!layer) glowStroke(env, path, look.a, line, 0.5);
  }
  ctx.globalAlpha = 1;
}

function tunnel(env) {
  const { ctx, w, h, u, t, look, line } = env, hop = 4, exact = t / HOP / hop, newest = Math.floor(exact), rings = 24;
  for (let k = rings; k >= 0; k--) {
    const age = (k + exact - newest) / rings, c = column(env.clip, (newest - k) * hop), scale = 0.05 + age ** 1.8 * 1.0, path = new Path2D();
    for (let i = 0; i < 96; i++) {
      const b = 6 + Math.round((i > 48 ? 96 - i : i) * 1.5), a = i / 96 * TAU + Math.PI / 2 + age * 0.6;
      const r = u * scale * (0.75 + bandLevel(env, c[b]) ** 1.5 * 0.45);
      path.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    path.closePath();
    ctx.globalAlpha = clamp((1.04 - age) * 1.3, 0, 1); ctx.strokeStyle = mix(look.b, look.a, age); ctx.lineWidth = line * (0.4 + age * 1.6); ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

// ---- More bars and meters ----

const bandPeak = (levels, i, n) => { let v = 0; for (let b = Math.floor(i / n * BANDS); b < Math.floor((i + 1) / n * BANDS); b++) v = Math.max(v, levels[b]); return v; };

function towers(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), n = w > h ? 32 : 16, slot = w * 0.92 / (n * 2), size = slot * 0.64;
  for (let i = 0; i < n; i++) {
    const tall = Math.max(size, bandPeak(levels, i, n) ** 1.3 * h * 0.78);
    ctx.fillStyle = mix(look.a, look.b, i / n);
    for (const side of [-1, 1]) {
      const x = w / 2 + side * (i + 0.5) * slot - size / 2, path = new Path2D();
      path.roundRect(x, h / 2 - tall / 2, size, tall, size / 2);
      if (look.glow > 0) { ctx.globalAlpha = 0.12 * look.glow; ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = u * 0.016; ctx.stroke(path); ctx.globalAlpha = 1; }
      ctx.fill(path);
    }
  }
}

function hills(env) {
  const { ctx, w, h, t, look, line } = env;
  for (let k = 3; k >= 0; k--) {
    const levels = spectrum(env, t - k * 0.09), pts = [];
    for (let i = 0; i <= 48; i++) {
      let v = 0;
      for (let d = -2; d <= 2; d++) v += levels[clamp(i * 2 + d, 0, BANDS - 1)] / 5;
      pts.push([i / 48 * w, h * 0.94 - v ** 1.3 * h * 0.8 - k * h * 0.02]);
    }
    const path = new Path2D(); curve(path, pts);
    const area = new Path2D(path); area.lineTo(w, h); area.lineTo(0, h); area.closePath();
    const color = mix(look.a, look.b, k / 3), shade = ctx.createLinearGradient(0, h * 0.15, 0, h);
    shade.addColorStop(0, alpha(color, 0.65)); shade.addColorStop(1, alpha(color, 0.06));
    ctx.fillStyle = shade; ctx.globalAlpha = 1 - k * 0.2; ctx.fill(area);
    if (k) { ctx.strokeStyle = color; ctx.lineWidth = line * 0.5; ctx.stroke(path); } else glowStroke(env, path, look.a, line);
  }
}

function matrix(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), cell = u / 20, cols = Math.floor(w * 0.94 / cell), rows = Math.floor(h * 0.9 / cell);
  const left = (w - cols * cell) / 2, base = h - (h - rows * cell) / 2, dim = new Path2D();
  for (let i = 0; i < cols; i++) {
    const lit = bandPeak(levels, Math.min(i, BANDS - 1), Math.min(cols, BANDS)) * rows;
    for (let r = 0; r < rows; r++) {
      const x = left + (i + 0.5) * cell, y = base - (r + 0.5) * cell, on = clamp(lit - r, 0, 1), size = cell * (0.12 + 0.28 * on);
      if (!on) { dim.moveTo(x + size, y); dim.arc(x, y, size, 0, TAU); continue; }
      ctx.fillStyle = mix(look.a, look.b, r / rows); ctx.beginPath(); ctx.arc(x, y, size, 0, TAU); ctx.fill();
    }
  }
  ctx.fillStyle = alpha(look.a, 0.22); ctx.fill(dim);
}

function needle(env) {
  const { ctx, w, h, u, t, look, line } = env, r = Math.min(w * 0.42, h * 0.72), cx = w / 2, cy = h / 2 + r * 0.52;
  let level = 0, weight = 0; // a real needle has weight: follow the last 0.4 s, newest most
  for (let k = 0; k < 10; k++) { const f = Math.exp(-k / 3.2); level += loudness(env, t - k * 0.04) * f; weight += f; }
  const angle = v => -Math.PI / 2 + (v - 0.5) * 1.75, at = (v, d) => [cx + Math.cos(angle(v)) * d, cy + Math.sin(angle(v)) * d];
  for (const [from, to, color] of [[0, 0.72, look.a], [0.74, 1, look.b]]) {
    const arc = new Path2D(); arc.arc(cx, cy, r, angle(from), angle(to));
    glowStroke(env, arc, color, line * (color === look.b ? 2.4 : 1.2));
  }
  for (let i = 0; i <= 20; i++) {
    const v = i / 20, long = i % 5 === 0, path = new Path2D();
    path.moveTo(...at(v, r * 0.97)); path.lineTo(...at(v, r * (long ? 0.88 : 0.93)));
    ctx.strokeStyle = v > 0.72 ? look.b : look.a; ctx.lineWidth = line * (long ? 1.1 : 0.6); ctx.stroke(path);
  }
  ctx.fillStyle = alpha(look.a, 0.75); ctx.font = `600 ${Math.round(r * 0.12)}px Barlow, sans-serif`; ctx.textAlign = 'center';
  ctx.fillText('VU', cx, cy - r * 0.42);
  const hand = new Path2D(), v = clamp(level / weight * 1.15, 0, 1); hand.moveTo(...at(v, r * 0.16)); hand.lineTo(...at(v, r * 0.95));
  glowStroke(env, hand, mix(look.a, look.b, 0.5), line * 1.2);
  ctx.beginPath(); ctx.arc(cx, cy, u * 0.035, 0, TAU); ctx.fillStyle = look.a; ctx.fill();
}

// ---- More scenes ----

function aurora(env) {
  const { ctx, w, h, t, look } = env, n = 72, strip = w / n;
  if (!env.light) ctx.globalCompositeOperation = 'lighter';
  for (let layer = 0; layer < 3; layer++) {
    const levels = spectrum(env, t - layer * 0.12), color = mix(look.a, look.b, layer / 2);
    for (let i = 0; i < n; i++) {
      const place = i / n * 60 + 10 + 9 * Math.sin(i * 0.12 + t * 0.5 + layer * 2), b = Math.floor(place), f = place - b;
      const v = levels[clamp(b, 0, 95)] * (1 - f) + levels[clamp(b + 1, 0, 95)] * f;
      const base = h * (0.86 - layer * 0.09) + Math.sin(i * 0.15 + t * 0.8 + layer) * h * 0.05, tall = h * (0.08 + 0.66 * v ** 1.2);
      const shade = ctx.createLinearGradient(0, base - tall, 0, base + h * 0.06);
      shade.addColorStop(0, alpha(color, 0)); shade.addColorStop(0.8, alpha(color, 0.12 + 0.42 * v)); shade.addColorStop(1, alpha(color, 0));
      ctx.fillStyle = shade; ctx.fillRect(i * strip, base - tall, strip + 1, tall + h * 0.06);
    }
  }
}

function sparks(env) {
  const { ctx, w, h, u, t, look, line } = env, levels = spectrum(env, t), n = 260, random = i => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };
  const beat = loudness(env, t);
  for (let i = 0; i < n; i++) {
    const v = levels[Math.floor(random(i) * 84) + 4], speed = 0.05 + random(i + 0.3) * 0.12, life = (random(i + 0.7) + t * speed) % 1;
    const a = random(i + 0.5) * TAU + t * 0.08, r = u * 0.06 + life * Math.max(w, h) * 0.56 * (0.8 + 0.2 * beat), x = w / 2 + Math.cos(a) * r, y = h / 2 + Math.sin(a) * r;
    const size = line * (0.4 + v ** 2 * 4.5) * (0.5 + life), fade = Math.sin(Math.PI * life) * (0.12 + 0.88 * v);
    ctx.fillStyle = mix(look.a, look.b, random(i));
    if (look.glow > 0) { ctx.globalAlpha = Math.min(1, fade * 0.16 * look.glow); ctx.beginPath(); ctx.arc(x, y, size * 3, 0, TAU); ctx.fill(); }
    ctx.globalAlpha = fade; ctx.beginPath(); ctx.arc(x, y, size, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** `lines` marks styles that can draw one line per frequency range, and how they sit side by side. */
export const STYLES = [
  { group: 'Lines', id: 'scope', name: 'Scope', draw: scope, lines: 'flat' },
  { group: 'Lines', id: 'silk', name: 'Silk', draw: silk, lines: 'flat' },
  { group: 'Lines', id: 'filled', name: 'Filled', draw: filled, lines: 'flat' },
  { group: 'Lines', id: 'mirror', name: 'Mirror', draw: mirror, lines: 'flat' },
  { group: 'Lines', id: 'ribbon', name: 'Ribbon', draw: ribbon, lines: 'flat' },
  { group: 'Lines', id: 'dots', name: 'Dots', draw: dots, lines: 'flat' },
  { group: 'Lines', id: 'stems', name: 'Stems', draw: stems, lines: 'flat' },
  { group: 'Lines', id: 'steps', name: 'Pixels', draw: steps, lines: 'flat' },
  { group: 'Round', id: 'ring', name: 'Ring', draw: ring, lines: 'round' },
  { group: 'Round', id: 'orbit', name: 'Orbit (XY)', draw: orbit, lines: 'round' },
  { group: 'Round', id: 'flower', name: 'Flower', draw: flower, lines: 'round' },
  { group: 'Round', id: 'spiral', name: 'Spiral', draw: spiral, lines: 'round' },
  { group: 'Round', id: 'pulse', name: 'Pulse', draw: pulse },
  { group: 'Round', id: 'sunburst', name: 'Sunburst', draw: sunburst },
  { group: 'Round', id: 'blob', name: 'Blob', draw: blob },
  { group: 'Round', id: 'tunnel', name: 'Tunnel', draw: tunnel },
  { group: 'Bars and meters', id: 'bars', name: 'Voice bars', draw: bars },
  { group: 'Bars and meters', id: 'equalizer', name: 'Equalizer', draw: equalizer },
  { group: 'Bars and meters', id: 'towers', name: 'Towers', draw: towers },
  { group: 'Bars and meters', id: 'matrix', name: 'Dot matrix', draw: matrix },
  { group: 'Bars and meters', id: 'needle', name: 'Needle', draw: needle },
  { group: 'Scenes', id: 'ridges', name: 'Ridges', draw: ridges },
  { group: 'Scenes', id: 'heatmap', name: 'Heat map', draw: heatmap },
  { group: 'Scenes', id: 'hills', name: 'Hills', draw: hills },
  { group: 'Scenes', id: 'aurora', name: 'Aurora', draw: aurora },
  { group: 'Scenes', id: 'sparks', name: 'Sparks', draw: sparks },
];

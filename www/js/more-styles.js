// The second set of styles. The same rules as in styles.js.

import { column, BANDS, HOP } from './spectrum.js';
import { alpha, mix } from './palettes.js';
import { TAU, clamp, soft, random, glowStroke, wave, loudness, smooth, curve, bandLevel, spectrum } from './paint.js';

const trace = (env, points, soften = 500, t = env.t) => {
  const s = wave(env, t, env.look.window);
  return smooth(s, points, Math.max(1, Math.round(s.length / soften)));
};
const line = (w, n, y) => { const path = new Path2D(); for (let i = 0; i < n; i++) path.lineTo(i / (n - 1) * w, y(i)); return path; };
const peak = (levels, i, n) => { let v = 0; for (let b = Math.floor(i / n * BANDS); b < Math.floor((i + 1) / n * BANDS); b++) v = Math.max(v, levels[b]); return v; };
const dot = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0.1, r), 0, TAU); ctx.fill(); };

// ---- Lines ----

function zigzag(env) {
  const { w, h, u, gain, look } = env, n = w > h ? 48 : 28, pts = trace(env, n, 160);
  env.ctx.lineJoin = 'miter';
  glowStroke(env, line(w, n, i => h / 2 - soft(Math.abs(pts[i]) * gain * 1.2) * u * 0.38 * (i % 2 ? 1 : -1)), look.a, env.line);
  env.ctx.lineJoin = 'round';
}

function square(env) {
  const { w, h, u, gain, look } = env, n = w > h ? 64 : 36, pts = trace(env, n, 140), path = new Path2D();
  pts.forEach((v, i) => { const y = h / 2 - Math.round(soft(v * gain) * 8) / 8 * u * 0.38; path.lineTo(i / n * w, y); path.lineTo((i + 1) / n * w, y); });
  glowStroke(env, path, look.a, env.line);
}

function helix(env) {
  const { ctx, w, h, u, t, gain, look } = env, n = 160, pts = trace(env, n, 60), rungs = 40;
  const turn = x => x * 11 + t * 1.6, size = i => u * (0.1 + 0.24 * Math.min(1, Math.abs(soft(pts[i] * gain)) * 1.1));
  for (let k = 0; k < rungs; k++) {
    const i = Math.round((k + 0.5) / rungs * (n - 1)), x = i / (n - 1), y = Math.sin(turn(x)) * size(i);
    ctx.strokeStyle = mix(look.a, look.b, k / rungs); ctx.globalAlpha = 0.25 + 0.4 * Math.abs(Math.cos(turn(x))); ctx.lineWidth = env.line * 0.6;
    ctx.beginPath(); ctx.moveTo(x * w, h / 2 - y); ctx.lineTo(x * w, h / 2 + y); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  glowStroke(env, line(w, n, i => h / 2 + Math.sin(turn(i / (n - 1))) * size(i)), look.b, env.line);
  glowStroke(env, line(w, n, i => h / 2 - Math.sin(turn(i / (n - 1))) * size(i)), look.a, env.line);
}

function layers(env) { // the last moments, stacked behind each other
  const { ctx, w, h, u, t, gain, look } = env, rows = 9, n = 180;
  for (let k = rows - 1; k >= 0; k--) {
    const pts = trace(env, n, 120, t - k * 0.07), f = k / (rows - 1), shift = (k - rows / 2) * u * 0.05;
    const path = line(w, n, i => h / 2 - shift - soft(pts[i] * gain) * u * 0.24 * (1 - f * 0.4));
    if (k) { ctx.globalAlpha = (1 - f) ** 1.3 * 0.8 + 0.1; ctx.strokeStyle = mix(look.a, look.b, f); ctx.lineWidth = env.line * (1 - f * 0.5); ctx.stroke(path); ctx.globalAlpha = 1; }
    else glowStroke(env, path, look.a, env.line);
  }
}

function heartbeat(env) { // a monitor that writes from left to right and starts over
  const { ctx, w, h, u, t, look } = env, seconds = Math.max(1.5, look.window / 12), n = 300, head = (t / seconds) % 1, path = new Path2D(), old = new Path2D();
  for (let i = 0; i < n; i++) {
    const x = i / n, behind = (head - x + 1) % 1;
    if (behind > 0.94) continue;
    const at = t - behind * seconds, beat = (at * 1.9) % 1, v = loudness(env, at - at % 0.02);
    const shape = Math.exp(-(((beat - 0.3) / 0.018) ** 2)) - 0.35 * Math.exp(-(((beat - 0.37) / 0.02) ** 2)) + 0.18 * Math.exp(-(((beat - 0.58) / 0.05) ** 2)) + 0.25 * Math.sin(at * 90) * v;
    const line = x < head ? path : old, y = h / 2 - shape * (0.1 + v) * u * 0.4;
    if (i === 0 || Math.abs(x - head) < 1 / n || (behind > 0.935)) line.moveTo(x * w, y); else line.lineTo(x * w, y);
  }
  glowStroke(env, old, look.b, env.line * 0.7, 0.45);
  glowStroke(env, path, look.a, env.line);
  ctx.fillStyle = look.a; dot(ctx, head * w, h / 2, env.line * 1.8);
}

function strings(env) { // six strings, each moved by its own part of the sound
  const { w, h, u, t, look } = env, count = 6, levels = spectrum(env, t);
  for (let k = 0; k < count; k++) {
    const v = peak(levels, k, count + 1), y = h / 2 + (k - (count - 1) / 2) * u * 0.13, waves = k + 2;
    const path = line(w, 160, i => y + Math.sin(i / 159 * Math.PI * waves) * Math.sin(t * (38 + k * 9)) * v ** 1.5 * u * 0.06 * Math.sin(i / 159 * Math.PI) ** 0.5);
    glowStroke(env, path, mix(look.b, look.a, k / (count - 1)), env.line * (1.5 - k * 0.15), 0.4 + 0.6 * v);
  }
}

// ---- Round ----

function dotring(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), n = 72;
  for (let i = 0; i < n; i++) {
    const v = levels[Math.floor(Math.abs(i - n / 2) / (n / 2) * 78) + 4], a = i / n * TAU + Math.PI / 2 + t * 0.1;
    for (let r = 0; r < 7; r++) {
      const on = clamp(v * 7 - r, 0, 1), d = u * (0.17 + r * 0.042);
      ctx.globalAlpha = 0.12 + 0.88 * on; ctx.fillStyle = mix(look.a, look.b, r / 6);
      dot(ctx, w / 2 + Math.cos(a) * d, h / 2 + Math.sin(a) * d, u * 0.0055 * (0.6 + on * (0.6 + r * 0.1)));
    }
  }
  ctx.globalAlpha = 1;
}

function arc(env) { // half a circle of bars, standing on the lower edge
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), n = 44, r0 = u * 0.24, cy = h / 2 + u * 0.24;
  for (let i = 0; i < n; i++) {
    const v = peak(levels, i, n), a = Math.PI + (i + 0.5) / n * Math.PI, r = r0 + u * (0.012 + v ** 1.3 * 0.34), path = new Path2D();
    path.moveTo(w / 2 + Math.cos(a) * r0, cy + Math.sin(a) * r0); path.lineTo(w / 2 + Math.cos(a) * r, cy + Math.sin(a) * r);
    glowStroke({ ...env, look: { ...look, glow: look.glow * 0.4 } }, path, mix(look.a, look.b, i / n), u * 0.011);
  }
  ctx.strokeStyle = alpha(look.a, 0.5); ctx.lineWidth = env.line * 0.6;
  ctx.beginPath(); ctx.arc(w / 2, cy, r0 * 0.93, Math.PI, TAU); ctx.stroke();
}

function vinyl(env) { // one groove per moment; the needle sits at the outside
  const { ctx, w, h, u, t, gain, look } = env, grooves = 26, n = 240, turn = t * 3.5;
  for (let k = 0; k < grooves; k++) {
    const pts = trace(env, n + 1, 50, t - k * 0.06), f = k / grooves, r0 = u * (0.43 - f * 0.28), path = new Path2D();
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU + turn, edge = Math.min(1, i / 20, (n - i) / 20), r = r0 + soft(pts[i] * gain) * u * 0.02 * edge;
      path.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    path.closePath();
    ctx.globalAlpha = k ? 0.75 - f * 0.5 : 1; ctx.strokeStyle = mix(look.a, look.b, f); ctx.lineWidth = env.line * (k ? 0.45 : 1); ctx.stroke(path);
  }
  ctx.globalAlpha = 1; ctx.fillStyle = look.b; ctx.beginPath(); ctx.arc(w / 2, h / 2, u * 0.11, 0, TAU); ctx.arc(w / 2, h / 2, u * 0.012, 0, TAU, true); ctx.fill();
  ctx.strokeStyle = look.a; ctx.lineWidth = env.line; ctx.beginPath(); ctx.arc(w / 2, h / 2, u * 0.08, turn, turn + 1.1); ctx.stroke();
}

function radar(env) {
  const { ctx, w, h, u, t, look } = env, R = u * 0.43, sweep = t * 1.7, n = 120;
  ctx.strokeStyle = alpha(look.a, 0.25); ctx.lineWidth = Math.max(1, env.line * 0.4);
  for (const f of [0.33, 0.66, 1]) { ctx.beginPath(); ctx.arc(w / 2, h / 2, R * f, 0, TAU); ctx.stroke(); }
  for (let i = 0; i < n; i++) { // what the beam met on its last turn, slowly fading
    const age = i / n, a = sweep - age * TAU, c = column(env.clip, Math.floor((t - age * TAU / 1.7) / HOP));
    ctx.globalAlpha = (1 - age) ** 1.5 * 0.16; ctx.fillStyle = look.a;
    ctx.beginPath(); ctx.moveTo(w / 2, h / 2); ctx.arc(w / 2, h / 2, R, a - TAU / n * 1.2, a); ctx.fill();
    for (let b = 6; b < 90; b += 7) {
      const v = bandLevel(env, c[b]);
      if (v < 0.25) continue;
      ctx.globalAlpha = (1 - age) * v; ctx.fillStyle = mix(look.a, look.b, b / 90);
      dot(ctx, w / 2 + Math.cos(a) * R * (b + 4) / 96, h / 2 + Math.sin(a) * R * (b + 4) / 96, u * 0.009 * v);
    }
  }
  ctx.globalAlpha = 1;
  const beam = new Path2D(); beam.moveTo(w / 2, h / 2); beam.lineTo(w / 2 + Math.cos(sweep) * R, h / 2 + Math.sin(sweep) * R);
  glowStroke(env, beam, look.a, env.line * 0.8);
}

function globe(env) { // a turning ball of points, pushed out where the sound is strong
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), rows = 22, tilt = 0.45;
  for (let r = 1; r < rows; r++) {
    const lat = r / rows * Math.PI, v = levels[8 + Math.floor(Math.abs(r - rows / 2) / (rows / 2) * 66)], n = Math.max(6, Math.round(Math.sin(lat) * 46));
    for (let i = 0; i < n; i++) {
      const lon = i / n * TAU + t * 0.5, push = 0.28 * (1 + v ** 1.5 * 0.45 * (0.6 + 0.4 * Math.sin(lon * 4 + r)));
      const x = Math.sin(lat) * Math.cos(lon), z0 = Math.sin(lat) * Math.sin(lon), y0 = Math.cos(lat);
      const y = y0 * Math.cos(tilt) - z0 * Math.sin(tilt), z = y0 * Math.sin(tilt) + z0 * Math.cos(tilt), near = (z + 1) / 2;
      ctx.globalAlpha = 0.12 + 0.88 * near ** 1.6; ctx.fillStyle = mix(look.a, look.b, v);
      dot(ctx, w / 2 + x * push * u, h / 2 + y * push * u, env.line * (0.5 + near * 0.9 + v * 0.6));
    }
  }
  ctx.globalAlpha = 1;
}

// ---- Bars and meters ----

function peaks(env) { // bars with caps that fall slowly
  const { ctx, w, h, u, t, look } = env, n = w > h ? 36 : 20, slot = w * 0.9 / n, base = h * 0.92, tall = h * 0.8, caps = new Float32Array(n), levels = spectrum(env, t);
  for (let k = 0; k < 9; k++) {
    const past = k ? spectrum(env, t - k * 0.1) : levels;
    for (let i = 0; i < n; i++) caps[i] = Math.max(caps[i], peak(past, i, n) - Math.max(0, k * 0.1 - 0.2) ** 2 * 1.4);
  }
  for (let i = 0; i < n; i++) {
    const x = w * 0.05 + i * slot, top = peak(levels, i, n) * tall, shade = ctx.createLinearGradient(0, base - tall, 0, base);
    shade.addColorStop(0, look.b); shade.addColorStop(1, look.a);
    ctx.fillStyle = shade;
    if (look.glow > 0) { ctx.globalAlpha = 0.12 * look.glow; ctx.fillRect(x - slot * 0.1, base - top - slot * 0.1, slot * 0.92, top + slot * 0.1); ctx.globalAlpha = 1; }
    ctx.fillRect(x, base - top, slot * 0.72, top);
    ctx.fillStyle = look.b; ctx.fillRect(x, base - Math.max(top, caps[i] * tall) - u * 0.018, slot * 0.72, u * 0.008);
  }
}

function meters(env) { // a studio level meter per channel
  const { ctx, w, h, u, t, look } = env, rows = 2, cells = w > h ? 40 : 24, cell = w * 0.88 / cells, tall = Math.min(h * 0.2, u * 0.18);
  for (let r = 0; r < rows; r++) {
    const channel = env.clip.channels > 1 ? r : undefined;
    const level = at => { const s = wave(env, at, 30, channel); let sum = 0; for (const v of s) sum += v * v; return clamp(Math.sqrt(sum / s.length) * env.gain * 1.9, 0, 1); };
    let now = level(t), hold = now;
    for (let k = 1; k < 12; k++) { const v = level(t - k * 0.07); now = Math.max(now, v - k * 0.13); hold = Math.max(hold, v - Math.max(0, k - 8) * 0.05); }
    const y = h / 2 + (r ? tall * 0.12 : -tall * 1.12), lit = Math.round(now ** 0.7 * cells), cap = Math.round(hold ** 0.7 * cells) - 1;
    for (let i = 0; i < cells; i++) {
      const on = i < lit || i === cap;
      ctx.globalAlpha = on ? 1 : 0.13; ctx.fillStyle = i / cells > 0.72 ? look.b : look.a;
      if (on && look.glow > 0) { ctx.globalAlpha = 0.14 * look.glow; ctx.fillRect(w * 0.06 + i * cell - cell * 0.15, y - u * 0.008, cell * 1.05, tall + u * 0.016); ctx.globalAlpha = 1; }
      ctx.fillRect(w * 0.06 + i * cell, y, cell * 0.74, tall);
    }
  }
  ctx.globalAlpha = 1;
}

// ---- Scenes ----

function terrain(env) { // a landscape of sound that comes towards you
  const { ctx, w, h, u, t, look } = env, rows = 30, cols = 40, hop = 4, exact = t / HOP / hop, newest = Math.floor(exact), slide = exact - newest;
  const horizon = h * 0.34, at = (i, z, v) => { const s = 1 / (0.35 + z * 2.6); return [w / 2 + (i / cols - 0.5) * w * 1.1 * s, horizon + (h * 0.3 - v ** 1.5 * u * 0.34) * s]; };
  let before = null;
  for (let r = rows; r >= 0; r--) {
    const c = column(env.clip, (newest - r) * hop), z = (r + slide) / rows, row = [];
    for (let i = 0; i <= cols; i++) row.push(at(i, z, bandLevel(env, c[6 + Math.round(Math.abs(i / cols - 0.5) * 2 * 74)]) * (0.35 + 0.65 * Math.min(1, Math.abs(i / cols - 0.5) * 6))));
    ctx.globalAlpha = (1 - z) ** 1.2; ctx.strokeStyle = mix(look.a, look.b, z); ctx.lineWidth = env.line * (0.35 + 0.5 * (1 - z));
    const path = new Path2D();
    row.forEach(([x, y], i) => { path.lineTo(x, y); if (before && i % 2 === 0) { path.moveTo(...before[i]); path.lineTo(x, y); } });
    ctx.stroke(path);
    before = row;
  }
  ctx.globalAlpha = 1;
}

function stars(env) { // flying through stars, faster when it is loud
  const { ctx, w, h, u, t, look } = env, n = 320, beat = loudness(env, t), far = Math.hypot(w, h) * 0.55;
  for (let i = 0; i < n; i++) {
    const life = (random(i) + t * (0.12 + random(i + 0.2) * 0.25)) % 1, a = random(i + 0.4) * TAU, d = life ** 2.4 * far + u * 0.03, tail = u * (0.004 + beat * 0.16) * life ** 1.5;
    const x = Math.cos(a), y = Math.sin(a);
    ctx.globalAlpha = Math.min(1, life * 2.2) * (0.45 + 0.55 * beat); ctx.strokeStyle = mix(look.a, look.b, random(i + 0.6)); ctx.lineWidth = env.line * (0.3 + life * 1.3);
    ctx.beginPath(); ctx.moveTo(w / 2 + x * d, h / 2 + y * d); ctx.lineTo(w / 2 + x * (d + tail), h / 2 + y * (d + tail)); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function bubbles(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), n = 70;
  for (let i = 0; i < n; i++) {
    const life = (random(i) + t * (0.05 + random(i + 0.1) * 0.08)) % 1, v = levels[6 + Math.floor(random(i + 0.3) * 76)];
    const x = w * random(i + 0.5) + Math.sin(t * 1.3 + i) * u * 0.02, y = h * (1.08 - life * 1.16), r = u * (0.008 + random(i + 0.7) * 0.028) * (0.7 + v * 1.8);
    const color = mix(look.a, look.b, random(i + 0.9)), fade = Math.sin(Math.PI * life) ** 0.5 * (0.35 + 0.65 * v);
    ctx.globalAlpha = fade * 0.22; ctx.fillStyle = color; dot(ctx, x, y, r);
    ctx.globalAlpha = fade; ctx.strokeStyle = color; ctx.lineWidth = env.line * 0.5; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    dot(ctx, x - r * 0.35, y - r * 0.35, r * 0.14);
  }
  ctx.globalAlpha = 1;
}

function ocean(env) {
  const { ctx, w, h, u, t, look } = env, n = 60;
  for (let k = 0; k < 6; k++) {
    const levels = spectrum(env, t - k * 0.06), f = k / 5, base = h * (0.42 + f * 0.42), pts = [];
    for (let i = 0; i <= n; i++) {
      const x = i / n, b = 6 + ((x * 50 + k * 13) % 76), v = (levels[Math.floor(b)] * 2 + levels[Math.min(95, Math.floor(b) + 3)] + levels[Math.max(0, Math.floor(b) - 3)]) / 4;
      pts.push([x * w, base - (Math.sin(x * (7 + k) + t * (0.9 + f) + k * 2) * 0.03 + v * 0.16 * (0.6 + 0.4 * Math.sin(x * 9 - t + k))) * u]);
    }
    const path = new Path2D(); curve(path, pts);
    const area = new Path2D(path); area.lineTo(w, h); area.lineTo(0, h); area.closePath();
    const color = mix(look.b, look.a, f), shade = ctx.createLinearGradient(0, base - u * 0.15, 0, h);
    shade.addColorStop(0, alpha(color, 0.38)); shade.addColorStop(1, alpha(color, 0.04));
    ctx.fillStyle = shade; ctx.fill(area);
    if (k === 5) glowStroke(env, path, color, env.line * 0.8); else { ctx.strokeStyle = color; ctx.globalAlpha = 0.7; ctx.lineWidth = env.line * 0.5; ctx.stroke(path); ctx.globalAlpha = 1; }
  }
}

function fireworks(env) { // a burst every so often, as big as the sound was at that moment
  const { ctx, w, h, u, t, look } = env, every = 0.28, seconds = 1.5;
  for (let k = Math.floor(t / every); k > (t - seconds) / every && k >= 0; k--) {
    const at = k * every, age = (t - at) / seconds, v = loudness(env, at);
    if (v < 0.12) continue;
    const cx = w * (0.15 + 0.7 * random(k)), cy = h * (0.18 + 0.45 * random(k + 0.5)), rays = 26 + Math.round(v * 30), color = mix(look.a, look.b, random(k + 0.3));
    const out = 1 - (1 - age) ** 3, r = u * (0.1 + v * 0.34);
    for (let i = 0; i < rays; i++) {
      const a = i / rays * TAU + random(k + i) * 0.3, d = r * out * (0.6 + 0.4 * random(k * 7 + i)), back = d * (0.72 + age * 0.26), fall = age * age * u * 0.09;
      ctx.globalAlpha = (1 - age) ** 1.2; ctx.strokeStyle = color; ctx.lineWidth = env.line * (1.1 - age * 0.7);
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * back, cy + Math.sin(a) * back + fall * 0.8); ctx.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d + fall); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

export const MORE_STYLES = [
  { group: 'Lines', id: 'zigzag', name: 'Zigzag', draw: zigzag, lines: 'flat' },
  { group: 'Lines', id: 'square', name: 'Square', draw: square, lines: 'flat' },
  { group: 'Lines', id: 'helix', name: 'Helix', draw: helix, lines: 'flat' },
  { group: 'Lines', id: 'layers', name: 'Layers', draw: layers, lines: 'flat' },
  { group: 'Lines', id: 'heartbeat', name: 'Heartbeat', draw: heartbeat },
  { group: 'Lines', id: 'strings', name: 'Strings', draw: strings },
  { group: 'Round', id: 'dotring', name: 'Dot ring', draw: dotring },
  { group: 'Round', id: 'arc', name: 'Arc', draw: arc },
  { group: 'Round', id: 'vinyl', name: 'Record', draw: vinyl },
  { group: 'Round', id: 'radar', name: 'Radar', draw: radar },
  { group: 'Round', id: 'globe', name: 'Globe', draw: globe },
  { group: 'Bars and meters', id: 'peaks', name: 'Peaks', draw: peaks },
  { group: 'Bars and meters', id: 'meters', name: 'Meters', draw: meters },
  { group: 'Scenes', id: 'terrain', name: 'Terrain', draw: terrain },
  { group: 'Scenes', id: 'stars', name: 'Stars', draw: stars },
  { group: 'Scenes', id: 'bubbles', name: 'Bubbles', draw: bubbles },
  { group: 'Scenes', id: 'ocean', name: 'Ocean', draw: ocean },
  { group: 'Scenes', id: 'fireworks', name: 'Fireworks', draw: fireworks },
];

// Styles with real depth: things to fly through, and things that turn in space.
// The same rules as in styles.js: the picture depends only on the clip, the time and the settings.

import { column, HOP } from './spectrum.js';
import { alpha, mix } from './palettes.js';
import { TAU, clamp, soft, random, glowStroke, wave, loudness, smooth, bandLevel, spectrum } from './paint.js';

/** Turns a point by spin and tilt and looks at it from the front: x and y on the picture, how near (0 to 1), and its scale. */
function camera({ w, h, u }, spin, tilt, size, depth = 0.28) {
  const [cs, ss, ct, st] = [Math.cos(spin), Math.sin(spin), Math.cos(tilt), Math.sin(tilt)];
  return (x, y, z) => {
    const x1 = x * cs + z * ss, z1 = z * cs - x * ss, y1 = y * ct - z1 * st, z2 = z1 * ct + y * st, scale = 1 / (1 + z2 * depth);
    return [w / 2 + x1 * scale * size * u, h / 2 - y1 * scale * size * u, clamp(0.5 - z2 / 2, 0, 1), scale];
  };
}

/** Lines in space, gathered by nearness and color, because thousands of single strokes would be slow. */
class Wire {
  constructor(env, near = 5, colors = 5) { Object.assign(this, { env, near, colors, paths: new Map() }); }
  line(p, q, level) {
    const n = Math.round((p[2] + q[2]) / 2 * this.near), c = Math.round(clamp(level, 0, 1) * this.colors), key = n * 100 + c;
    let path = this.paths.get(key);
    if (!path) this.paths.set(key, path = new Path2D());
    path.moveTo(p[0], p[1]); path.lineTo(q[0], q[1]);
  }
  draw(width = 1) {
    const { ctx, look, line } = this.env;
    for (const key of [...this.paths.keys()].sort((a, b) => a - b)) {
      const near = Math.floor(key / 100) / this.near, level = key % 100 / this.colors, path = this.paths.get(key);
      ctx.strokeStyle = mix(look.a, look.b, level);
      if (look.glow > 0 && near > 0.5) { ctx.globalAlpha = 0.14 * look.glow * near; ctx.lineWidth = line * width * 4; ctx.stroke(path); }
      ctx.globalAlpha = 0.1 + 0.9 * near ** 1.5; ctx.lineWidth = line * width * (0.35 + 0.65 * near + level * 0.4); ctx.stroke(path);
    }
    ctx.globalAlpha = 1;
  }
}

/** The band for place i of n around a circle, the same on both sides so that it closes. */
const around = (i, n, top = 72) => 6 + Math.round((1 - Math.abs(i / n * 2 - 1)) * top);
const dot = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0.1, r), 0, TAU); ctx.fill(); };

/** Moments of sound coming towards you: calls each(moment, distance, levels) from far to near. */
function approach(env, count, step, each, near = 0.16) {
  const hop = 4, exact = env.t / HOP / hop, newest = Math.floor(exact), slide = exact - newest;
  for (let k = 0; k < count; k++) {
    const distance = (count - k - slide) * step + near, c = column(env.clip, (newest - k) * hop);
    each(newest - k, distance, b => bandLevel(env, c[b]), 1 - (k + slide) / count);
  }
}

// ---- To fly through ----

function wormhole(env) {
  const { ctx, w, h, u, look } = env, count = 38, step = 0.11, n = 72, middle = s => [Math.sin(s * 1.1) * 0.75 + Math.sin(s * 0.43) * 0.5, Math.cos(s * 0.9) * 0.45];
  const exact = env.t / HOP / 4, [ox, oy] = middle((exact - count) * step), wires = [];
  let before = null;
  approach(env, count, step, (moment, d, level, far) => {
    const [mx, my] = middle(moment * step), points = [];
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU + Math.PI / 2 + moment * 0.03, r = 0.42 * (1 - level(around(i, n)) ** 1.5 * 0.42);
      points.push([w / 2 + ((mx - ox) * 0.45 + Math.cos(a) * r * 0.8) * u / d, h / 2 + ((my - oy) * 0.45 + Math.sin(a) * r * 0.8) * u / d]);
    }
    wires.push([points, before, far, level(20)]); before = points;
  });
  for (const [points, last, far, v] of wires) {
    const near = 1 - far, path = new Path2D();
    points.forEach(([x, y]) => path.lineTo(x, y)); path.closePath();
    if (last) for (let i = 0; i < n; i += 6) { path.moveTo(...last[i]); path.lineTo(...points[i]); }
    ctx.strokeStyle = mix(look.b, look.a, clamp(near * 1.3 - v * 0.3, 0, 1));
    if (look.glow > 0) { ctx.globalAlpha = 0.1 * look.glow * v; ctx.lineWidth = env.line * (2 + near * 7); ctx.stroke(path); }
    ctx.globalAlpha = clamp(far * 5, 0, 1) * (0.25 + 0.75 * near); ctx.lineWidth = env.line * (0.3 + near * 1.3); ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

function stargate(env) { // stars inside stars, each twisted a little further
  const { ctx, w, h, u, t, look } = env, rings = [];
  approach(env, 26, 0.13, (moment, d, level, far) => {
    let v = 0; for (let b = 8; b < 70; b += 6) v = Math.max(v, level(b));
    const path = new Path2D(), points = 6;
    for (let i = 0; i < points * 2; i++) {
      const a = i / points * Math.PI + moment * 0.07 + t * 0.15, r = u * 0.34 / d * (i % 2 ? 0.62 - v * 0.22 : 1 + v * 0.15);
      path.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    path.closePath(); rings.push([path, far, v, moment]);
  });
  for (const [path, far, v, moment] of rings) {
    const near = 1 - far, color = mix(look.a, look.b, ((moment % 8) + 8) % 8 / 7), shown = clamp(far * 4, 0, 1);
    ctx.globalAlpha = shown * v * 0.1; ctx.fillStyle = color; ctx.fill(path);
    ctx.strokeStyle = color;
    if (look.glow > 0) { ctx.globalAlpha = shown * v * 0.2 * look.glow; ctx.lineWidth = env.line * (1.5 + near * 6); ctx.stroke(path); }
    ctx.globalAlpha = shown * (0.3 + 0.7 * Math.max(near, v)); ctx.lineWidth = env.line * (0.4 + near * 1.6); ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

function corridor(env) { // four walls of lamps; each row is a moment, each lamp a pitch
  const { ctx, w, h, u, look } = env, rows = 7, wide = Math.min(w / u, 1.6), W = 0.5 * wide, H = 0.5 * Math.min(h / u, 1.6), step = 0.16;
  const at = (x, y, d) => [w / 2 + x * u / d * 0.9, h / 2 + y * u / d * 0.9];
  approach(env, 24, step, (moment, d, level, far) => {
    const d2 = d + step * 0.8, shown = clamp(far * 5, 0, 1) * (0.35 + 0.65 * (1 - far));
    for (let r = 0; r < rows; r++) {
      const a = (r + 0.1) / rows * 2 - 1, b = (r + 0.9) / rows * 2 - 1, m = Math.abs(r - 3) / 3;
      const side = level(8 + Math.round((rows - 1 - r) / (rows - 1) * 66)), flat = level(10 + Math.round(m * 60));
      for (const [v, ...quad] of [[side, [-W, a * H], [-W, b * H]], [side, [W, a * H], [W, b * H]], [flat, [a * W, -H], [b * W, -H]], [flat, [a * W, H], [b * W, H]]]) {
        const [p, q] = quad, path = new Path2D();
        for (const [x, y, z] of [[...p, d], [...q, d], [...q, d2], [...p, d2]]) path.lineTo(...at(x, y, z));
        path.closePath();
        ctx.globalAlpha = shown * (0.09 + 0.91 * v ** 1.3); ctx.fillStyle = mix(look.a, look.b, clamp(v * 1.3 - 0.3, 0, 1)); ctx.fill(path);
      }
    }
  }, 0.3);
  ctx.globalAlpha = 1;
}

function city(env) { // flying low over towers that stand as high as their pitch is loud
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), cols = w > h ? 15 : 9, rows = 15, travel = t * 1.6, first = Math.floor(travel), horizon = h * 0.36;
  const at = (x, y, z) => [w / 2 + x * u / z, horizon + (0.75 - y) * u / z];
  ctx.lineWidth = Math.max(1, env.line * 0.5);
  for (let r = rows; r >= 1; r--) {
    const z = (first + r - travel) * 0.5 + 0.55, fade = clamp((rows - r + travel - first) / 5, 0, 1) * clamp((z - 0.5) * 3, 0, 1);
    for (const c of Array.from({ length: cols }, (_, i) => (i % 2 ? i : cols - 1 - i)).sort((p, q) => Math.abs(q - cols / 2 + 0.5) - Math.abs(p - cols / 2 + 0.5))) {
      const k = (first + r) * 31 + c, x = (c - (cols - 1) / 2) * 0.42, street = c === (cols - 1) / 2;
      if (street) continue;
      const v = levels[6 + Math.floor(random(k) * 74)], tall = 0.06 + (0.15 + 0.85 * random(k + 0.5)) * v ** 1.4 * 0.95, half = 0.15, color = mix(look.a, look.b, v);
      const front = [[x - half, 0, z], [x + half, 0, z], [x + half, tall, z], [x - half, tall, z]], edge = x > 0 ? x - half : x + half;
      const side = [[edge, 0, z], [edge, 0, z + 0.3], [edge, tall, z + 0.3], [edge, tall, z]], roof = [[x - half, tall, z], [x + half, tall, z], [x + half, tall, z + 0.3], [x - half, tall, z + 0.3]];
      for (const [face, tint] of [[roof, 0.55], [side, 0.12], [front, 0.24]]) {
        const path = new Path2D(); face.forEach(p => path.lineTo(...at(...p))); path.closePath();
        ctx.globalAlpha = fade; ctx.fillStyle = mix(look.bg, color, tint * (0.5 + v)); ctx.fill(path);
        ctx.strokeStyle = color; ctx.globalAlpha = fade * (0.35 + 0.65 * v); ctx.stroke(path);
      }
    }
  }
  ctx.globalAlpha = 1;
}

function vortex(env) { // a funnel: every sound runs down it in rings
  const { t } = env, see = camera(env, t * 0.9, -0.62, 0.4, 0.2), rings = 30, n = 72, wire = new Wire(env, 6, 5);
  let before = null;
  for (let k = 0; k < rings; k++) {
    const f = k / (rings - 1), r = 0.1 + f ** 1.3 * 1.15, c = column(env.clip, Math.round((t - (1 - f) * 0.9) / HOP)), row = [], levels = [];
    for (let i = 0; i < n; i++) {
      const v = bandLevel(env, c[around(i, n)]), a = i / n * TAU + (1 - f) ** 2 * 3.4;
      levels.push(v); row.push(see(Math.cos(a) * r, 0.42 - 0.17 / (r + 0.06) + v ** 1.5 * 0.4 * f, Math.sin(a) * r));
    }
    for (let i = 0; i < n; i++) { wire.line(row[i], row[(i + 1) % n], levels[i]); if (before && i % 4 === 0) wire.line(before[i], row[i], levels[i]); }
    before = row;
  }
  wire.draw(0.9);
}

// ---- To look at ----

function blackhole(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), beat = loudness(env, t), R = u * 0.145, flat = 0.25, n = 900;
  const half = front => {
    for (let i = 0; i < n; i++) {
      const f = random(i), r = 1.45 + f * 2.1, a = random(i + 0.5) * TAU + t * 5.5 / r ** 1.5, y = Math.sin(a);
      if (y > 0 !== front) continue;
      const v = levels[6 + Math.floor((1 - f) * 26 + random(i + 0.7) * 48)], path = new Path2D(), long = 0.2 + v * 0.6, lift = Math.sin(a * 3 + t * 2) * v * 0.1;
      path.ellipse(w / 2, h / 2 - lift * R, r * R, r * R * flat, 0, a - long, a);
      ctx.strokeStyle = mix(look.b, look.a, f); ctx.globalAlpha = (0.3 + 0.7 * v) * (1 - f * 0.45) * (0.65 + 0.35 * Math.cos(a)); ctx.lineWidth = env.line * (0.6 + v * 1.4); ctx.stroke(path);
    }
  };
  half(false);
  for (let k = 0; k < 14; k++) { // the far side of the disc, bent over the top and under the bottom
    const v = levels[8 + k * 5], r = R * (1.12 + k * 0.075 + v * 0.08), path = new Path2D();
    path.ellipse(w / 2, h / 2, r, r * (0.99 - k * 0.012), 0, 0, TAU);
    ctx.globalAlpha = (1 - k / 14) * (0.24 + 0.7 * v); ctx.strokeStyle = mix(look.b, look.a, k / 13); ctx.lineWidth = env.line * (0.7 + v); ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
  ctx.save();
  if (look.clear) ctx.globalCompositeOperation = 'destination-out'; else ctx.fillStyle = look.bg;
  dot(ctx, w / 2, h / 2, R * 1.04);
  ctx.restore();
  const rim = new Path2D(); rim.arc(w / 2, h / 2, R * 1.07, 0, TAU);
  glowStroke(env, rim, look.b, env.line * (0.8 + beat * 1.6));
  half(true);
  ctx.globalAlpha = 1;
}

function galaxy(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), beat = loudness(env, t), see = camera(env, t * 0.25, -0.95, 0.44, 0.25), n = 1100;
  const core = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, u * (0.1 + beat * 0.16));
  core.addColorStop(0, alpha(look.b, 0.5 + beat * 0.4)); core.addColorStop(0.4, alpha(look.b, 0.16)); core.addColorStop(1, alpha(look.b, 0));
  ctx.fillStyle = core; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const r = 0.06 + random(i) ** 0.8 * 1.05, arm = i % 4 / 4 * TAU, loose = (random(i + 0.3) - 0.5) * (0.5 + 0.5 / (r + 0.3)) * 0.9, a = arm + Math.log(r + 0.1) * 2.3 + loose;
    const v = levels[6 + Math.floor((1 - Math.min(1, r)) * 20 + random(i + 0.6) * 54)], up = (random(i + 0.8) - 0.5) * 0.1 * (1.4 - r) + v ** 2 * 0.22 * (random(i + 0.9) - 0.35);
    const [x, y, near, scale] = see(Math.cos(a) * r, up, Math.sin(a) * r);
    ctx.globalAlpha = clamp(0.4 + v * 0.8, 0, 1) * (0.55 + 0.45 * near); ctx.fillStyle = mix(look.b, look.a, clamp(r * 1.2, 0, 1));
    dot(ctx, x, y, env.line * scale * (0.45 + random(i + 0.7) * 0.6 + v * 0.8));
  }
  ctx.globalAlpha = 1;
}

function planet(env) { // the rings are the wave, one moment each
  const { ctx, w, h, u, t, gain, look } = env, beat = loudness(env, t), R = u * (0.195 + beat * 0.02), lean = -0.32, count = 11, n = 160;
  const rings = Array.from({ length: count }, (_, k) => {
    const s = wave(env, t - k * 0.05, look.window), pts = smooth(s, n + 1, Math.max(1, Math.round(s.length / 160))), f = k / (count - 1);
    return { f, at: i => { const a = i / n * TAU, edge = Math.min(1, i / 12, (n - i) / 12), r = R * (1.42 + f * 1.05) + soft(pts[i] * gain) * edge * R * 0.16; return [Math.cos(a) * r, Math.sin(a) * r * 0.27 - Math.abs(soft(pts[i] * gain)) * edge * R * 0.1]; } };
  });
  const half = (from, to) => {
    for (const { f, at } of rings) {
      const path = new Path2D(); for (let i = from; i <= to; i++) path.lineTo(...at(i));
      if (f === 0) glowStroke(env, path, look.a, env.line * 0.9);
      else { ctx.strokeStyle = mix(look.a, look.b, f); ctx.globalAlpha = 0.9 - f * 0.6; ctx.lineWidth = env.line * (0.9 - f * 0.4); ctx.stroke(path); ctx.globalAlpha = 1; }
    }
  };
  ctx.save(); ctx.translate(w / 2, h / 2); ctx.rotate(lean);
  half(n / 2, n);
  const ball = new Path2D(); ball.arc(0, 0, R, 0, TAU);
  const shade = ctx.createRadialGradient(-R * 0.4, -R * 0.45, R * 0.05, 0, 0, R);
  shade.addColorStop(0, mix(look.bg, look.a, 0.85)); shade.addColorStop(0.55, mix(look.bg, look.a, 0.38)); shade.addColorStop(1, mix(look.bg, look.a, 0.1));
  ctx.fillStyle = shade; ctx.fill(ball);
  ctx.save(); ctx.clip(ball);
  const levels = spectrum(env, t);
  for (let k = 0; k < 12; k++) { // bands of cloud
    const y = (k / 11 * 2 - 1) * R, v = levels[8 + k * 6], path = new Path2D();
    for (let i = 0; i <= 40; i++) path.lineTo((i / 20 - 1) * R, y + Math.sin(i * 0.4 + t * 1.5 + k * 2) * R * 0.05 * (0.4 + v) + (1 - (i / 20 - 1) ** 2) * R * 0.08);
    ctx.strokeStyle = look.b; ctx.globalAlpha = 0.06 + v * 0.45; ctx.lineWidth = R * (0.03 + v * 0.08); ctx.stroke(path);
  }
  ctx.restore();
  half(0, n / 2);
  ctx.restore();
}

function donut(env) {
  const { t } = env, levels = spectrum(env, t), see = camera(env, t * 0.5, 0.75 + Math.sin(t * 0.4) * 0.3, 0.3), U = 60, V = 16, wire = new Wire(env);
  const ring = Array.from({ length: U }, (_, i) => {
    const a = i / U * TAU, v = levels[around(i, U)], r = 0.24 + v ** 1.4 * 0.34;
    return { v, points: Array.from({ length: V }, (_, j) => { const b = j / V * TAU + t * 0.8; return see(Math.cos(a) * (0.95 + Math.cos(b) * r), Math.sin(b) * r, Math.sin(a) * (0.95 + Math.cos(b) * r)); }) };
  });
  ring.forEach(({ v, points }, i) => { const next = ring[(i + 1) % U].points; points.forEach((p, j) => { wire.line(p, points[(j + 1) % V], v); if (j % 2 === 0) wire.line(p, next[j], v); }); });
  wire.draw(0.8);
}

function knot(env) { // one endless line, tied in a knot and shaken by the wave
  const { ctx, t, gain, look } = env, n = 360, s = wave(env, t, look.window), pts = smooth(s, n + 1, Math.max(1, Math.round(s.length / 200))), see = camera(env, t * 0.55, 0.5 + Math.sin(t * 0.3) * 0.4, 0.31), pieces = [];
  let before = null;
  for (let i = 0; i <= n; i++) {
    const a = i / n * TAU, edge = Math.min(1, i / 20, (n - i) / 20), v = soft(pts[i] * gain) * edge, r = 0.78 + 0.4 * Math.cos(3 * a) + v * 0.16;
    const p = see(Math.cos(2 * a) * r, 0.46 * Math.sin(3 * a) + v * 0.2, Math.sin(2 * a) * r);
    if (before) pieces.push([before, p, i / n]);
    before = p;
  }
  pieces.sort((p, q) => p[0][2] - q[0][2]);
  for (const [p, q, f] of pieces) {
    const near = p[2], color = mix(look.a, look.b, Math.abs(f * 2 - 1)), wide = env.line * (1 + near * 4.5);
    ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
    if (look.glow > 0) { ctx.globalAlpha = 0.05 * look.glow; ctx.strokeStyle = color; ctx.lineWidth = wide * 3; ctx.stroke(); }
    ctx.globalAlpha = 1; ctx.strokeStyle = mix(look.bg, color, 0.18 + 0.82 * near ** 1.3); ctx.lineWidth = wide; ctx.stroke();
  }
}

function spikes(env) { // a ball of needles, one for every pitch and direction
  const { ctx, t, look } = env, levels = spectrum(env, t), see = camera(env, t * 0.6, 0.35 + Math.sin(t * 0.5) * 0.3, 0.2), n = 520, wire = new Wire(env, 6, 5), tips = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (i + 0.5) / n * 2, r = Math.sqrt(1 - y * y), a = i * 2.399963, v = levels[6 + Math.floor((1 - Math.abs(y)) * 30 + random(i) * 44)], out = 1 + v ** 1.8 * 1.15;
    const p = see(Math.cos(a) * r * 0.86, y * 0.86, Math.sin(a) * r * 0.86), q = see(Math.cos(a) * r * out, y * out, Math.sin(a) * r * out);
    wire.line(p, q, v); if (q[2] > 0.45) tips.push([q, v]);
  }
  wire.draw(0.9);
  for (const [[x, y, near], v] of tips) { ctx.globalAlpha = near; ctx.fillStyle = mix(look.a, look.b, v); dot(ctx, x, y, env.line * (0.5 + v * 1.3)); }
  ctx.globalAlpha = 1;
}

function hypercube(env) { // a cube with a fourth direction, turning through itself
  const { t, gain, look } = env, beat = loudness(env, t), n = 24, s = wave(env, t, look.window), pts = smooth(s, n * 4 + 1, Math.max(1, Math.round(s.length / 120)));
  const see = camera(env, t * 0.35, 0.45, 0.27 + beat * 0.05), wire = new Wire(env, 5, 4), a = t * 0.55;
  const corner = k => {
    const [x, y, z, q] = [0, 1, 2, 3].map(b => (k >> b & 1 ? 1 : -1));
    const x2 = x * Math.cos(a) - q * Math.sin(a), q2 = x * Math.sin(a) + q * Math.cos(a), s = 1.5 / (2.5 - q2);
    return [x2 * s, y * s, z * s, q];
  };
  const corners = Array.from({ length: 16 }, (_, k) => corner(k));
  for (let k = 0; k < 16; k++) for (let b = 0; b < 4; b++) {
    if (k >> b & 1) continue;
    const from = corners[k], to = corners[k | 1 << b], across = b === 1 ? [1, 0, 0.4] : [0, 1, 0];
    let before = null;
    for (let i = 0; i <= n; i++) {
      const f = i / n, v = soft(pts[i + (k % 4) * n] * gain) * Math.sin(f * Math.PI) * 0.22, p = see(...[0, 1, 2].map(d => from[d] + (to[d] - from[d]) * f + across[d] * v));
      if (before) wire.line(before, p, b === 3 ? 0.5 : from[3] > 0 ? 1 : 0);
      before = p;
    }
  }
  wire.draw(1.3);
}

function swarm(env) { // a cloud of sparks that holds together while it is quiet
  const { ctx, t, look } = env, levels = spectrum(env, t), beat = loudness(env, t), see = camera(env, t * 0.7, 0.4, 0.27), n = 1000;
  for (let i = 0; i < n; i++) {
    const y = 1 - (i + 0.5) / n * 2, r = Math.sqrt(1 - y * y), a = i * 2.399963 + Math.sin(t * 0.8 + y * 3) * 0.8, v = levels[6 + i % 76];
    const fold = Math.sin(a * 3 + t * 2.1) * Math.sin(y * 5 - t * 1.7), out = 0.75 + fold * (0.12 + beat * 0.4) + v ** 2 * random(i) * 0.75;
    const [x, h, near, scale] = see(Math.cos(a) * r * out, y * out, Math.sin(a) * r * out);
    ctx.globalAlpha = 0.12 + 0.88 * near ** 1.4; ctx.fillStyle = mix(look.a, look.b, clamp(out - 0.5, 0, 1));
    dot(ctx, x, h, env.line * scale * (0.45 + near * 0.6 + v * 0.7));
  }
  ctx.globalAlpha = 1;
}

function jellyfish(env) {
  const { ctx, w, h, u, t, look } = env, levels = spectrum(env, t), beat = loudness(env, t), pulse = 0.5 + 0.5 * Math.sin(t * 2.4), see = camera(env, t * 0.3, 0.3, 0.3, 0.2), wire = new Wire(env, 5, 5);
  const wide = 0.78 - pulse * 0.12 + beat * 0.12, top = 0.72 + pulse * 0.06, n = 40, rows = 9;
  const core = ctx.createRadialGradient(w / 2, h * 0.5 - u * 0.1, 0, w / 2, h * 0.5 - u * 0.1, u * 0.34);
  core.addColorStop(0, alpha(look.b, 0.1 + beat * 0.3)); core.addColorStop(1, alpha(look.a, 0));
  ctx.fillStyle = core; ctx.fillRect(0, 0, w, h);
  let before = null;
  for (let k = 0; k <= rows; k++) { // the bell
    const f = k / rows * 1.72, row = Array.from({ length: n }, (_, i) => { const a = i / n * TAU, r = Math.sin(f) * wide * (1 + (k === rows ? 0.05 * Math.sin(a * 8 + t * 3) : 0)); return see(Math.cos(a) * r, 0.05 + Math.cos(f) * top, Math.sin(a) * r); });
    row.forEach((p, i) => { const v = levels[around(i, n)] * k / rows; if (k) wire.line(p, row[(i + 1) % n], v); if (before && i % 2 === 0) wire.line(before[i], p, v); });
    before = row;
  }
  for (let i = 0; i < 20; i++) { // and the arms, each moved by its own pitch
    const a = i / 20 * TAU, v = levels[8 + (i * 7) % 72], r0 = wide * (i % 2 ? 0.92 : 0.45);
    let last = null;
    for (let k = 0; k <= 26; k++) {
      const f = k / 26, sway = Math.sin(t * 2.6 - f * 7 + i) * f * (0.07 + v * 0.3), r = r0 * (1 - f * 0.35) + sway, p = see(Math.cos(a) * r, -0.06 - f * (1.05 + (i % 3) * 0.16), Math.sin(a) * r + sway * 0.5);
      if (last) wire.line(last, p, v); last = p;
    }
  }
  wire.draw(0.9);
}

export const DEEP_STYLES = [
  ['wormhole', 'Wormhole', wormhole], ['stargate', 'Star gate', stargate], ['corridor', 'Corridor', corridor], ['vortex', 'Vortex', vortex], ['blackhole', 'Black hole', blackhole],
  ['galaxy', 'Galaxy', galaxy], ['planet', 'Planet', planet], ['donut', 'Donut', donut], ['knot', 'Knot', knot], ['spikes', 'Spikes', spikes],
  ['hypercube', '4D cube', hypercube], ['swarm', 'Swarm', swarm], ['jellyfish', 'Jellyfish', jellyfish], ['city', 'City', city],
].map(([id, name, draw]) => ({ group: '3D', id, name, draw }));

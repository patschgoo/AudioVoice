// What happens to the picture after the style has painted it: effects, color filters, the background and the title.
// Like the styles, all of it depends only on the time and the settings.

import { alpha, mix } from './palettes.js';
import { TAU, clamp, random, loudness } from './paint.js';

/** Strengths from 0 to 1, or a choice. */
export const NO_EFFECTS = { trails: 0, depth: 0, beat: 0, shake: 0, spin: 0, mirror: 'off', split: 0, glitch: 0, pixels: 0, bloom: 0, blur: 0, cycle: 0, scan: 0, grain: 0, vignette: 0, filter: 'none' };

export const MIRRORS = [['off', 'Off'], ['sides', 'Sides'], ['four', 'Four'], ['kaleido', 'Star']];
export const FILTERS = [
  ['none', 'None', ''], ['vivid', 'Vivid', 'saturate(1.9) contrast(1.1)'], ['faded', 'Faded', 'saturate(.5) contrast(.85) brightness(1.15)'],
  ['mono', 'Mono', 'grayscale(1)'], ['sepia', 'Sepia', 'sepia(1)'], ['night', 'Night', 'grayscale(1) sepia(1) hue-rotate(65deg) saturate(4)'],
  ['heat', 'Heat', 'grayscale(1) sepia(1) hue-rotate(-28deg) saturate(5)'], ['ice', 'Ice', 'grayscale(1) sepia(1) hue-rotate(160deg) saturate(3)'],
  ['hard', 'Hard', 'contrast(2.2)'], ['invert', 'Negative', 'invert(1)'],
];

/** Ready-made mixes. */
export const EFFECT_MIXES = [
  { id: 'none', name: 'None' },
  { id: 'dreamy', name: 'Dreamy', bloom: 0.8, trails: 0.6, vignette: 0.4 },
  { id: 'club', name: 'Club', beat: 0.7, split: 0.35, bloom: 0.5, cycle: 0.5 },
  { id: 'tape', name: 'Old tape', scan: 0.6, grain: 0.5, split: 0.3, glitch: 0.25, vignette: 0.6, filter: 'faded' },
  { id: 'broken', name: 'Broken', glitch: 0.9, split: 0.7, shake: 0.3, scan: 0.3 },
  { id: 'arcade', name: 'Arcade', pixels: 0.5, scan: 0.5, filter: 'vivid' },
  { id: 'kaleido', name: 'Kaleidoscope', mirror: 'kaleido', spin: 0.3, trails: 0.4 },
  { id: 'warp', name: 'Warp', depth: 0.8, spin: 0.15, beat: 0.4 },
  { id: 'film', name: 'Film', grain: 0.7, vignette: 0.8, filter: 'mono' },
].map(mix => ({ ...NO_EFFECTS, ...mix }));

const KEYS = Object.keys(NO_EFFECTS);
export const sameEffects = (x, y) => KEYS.every(key => x[key] === y[key]);
const onLayer = fx => fx && KEYS.some(key => !['scan', 'grain', 'vignette', 'filter'].includes(key) && fx[key] && fx[key] !== 'off');

// Spare canvases, kept for the few sizes in use at a time.
const spares = new Map();
function spare(name, w, h) {
  const key = `${name} ${w} ${h}`;
  let canvas = spares.get(key);
  spares.delete(key);
  if (!canvas) canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  spares.set(key, canvas); // most recently used last
  if (spares.size > 12) { const [old] = spares.keys(); spares.get(old).width = 0; spares.delete(old); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.imageSmoothingEnabled = true;
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

export function paintBackground(env) {
  const { ctx, w, h, look } = env;
  const { bg, a, b, back, photo } = look;
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  if (back === 'fade') {
    const shade = ctx.createLinearGradient(0, 0, w * 0.4, h);
    shade.addColorStop(0, mix(bg, a, 0.3)); shade.addColorStop(0.55, bg); shade.addColorStop(1, mix(bg, b, 0.3));
    ctx.fillStyle = shade; ctx.fillRect(0, 0, w, h);
  } else if (back === 'glow') {
    const shade = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2), v = loudness(env, env.t);
    shade.addColorStop(0, mix(bg, a, 0.18 + 0.27 * v)); shade.addColorStop(0.35 + 0.35 * v, mix(bg, a, 0.06)); shade.addColorStop(1, bg);
    ctx.fillStyle = shade; ctx.fillRect(0, 0, w, h);
  } else if (back === 'picture' && photo) {
    const scale = Math.max(w / photo.width, h / photo.height), pw = photo.width * scale, ph = photo.height * scale;
    ctx.imageSmoothingQuality = 'high'; ctx.drawImage(photo, (w - pw) / 2, (h - ph) / 2, pw, ph);
    ctx.fillStyle = alpha(bg, look.dim); ctx.fillRect(0, 0, w, h);
  }
}

/** Does the style have to be painted on a sheet of its own, and laid over the background afterwards? */
export const needsLayer = look => onLayer(look.fx) || (!look.clear && look.back && look.back !== 'plain');

/** @param paint  paints the style into the env it is given */
export function paintLayer(env, paint) {
  const { ctx, w, h, u, t, look } = env, fx = look.fx ?? NO_EFFECTS;
  const sheet = name => spare(name, w, h);
  const style = (to, at) => { to.lineJoin = to.lineCap = 'round'; paint({ ...env, ctx: to, t: at, look: { ...look, clear: true } }); to.setTransform(1, 0, 0, 1, 0, 0); to.globalCompositeOperation = 'source-over'; to.globalAlpha = 1; };
  let now = sheet('1'), next = '2';
  /** Draw the sheet onto a fresh one, in some changed way. */
  const pass = change => { const to = sheet(next); change(to, now.canvas); next = next === '2' ? '1' : '2'; now = to; to.setTransform(1, 0, 0, 1, 0, 0); };
  const loud = fx.beat || fx.shake || fx.glitch ? loudness(env, t) : 0;

  style(now, t);
  for (let k = 1; fx.trails && k <= 4; k++) {
    const ghost = sheet('ghost');
    style(ghost, t - k * 0.065);
    now.globalCompositeOperation = 'destination-over'; now.globalAlpha = fx.trails * 0.75 ** k;
    now.drawImage(ghost.canvas, 0, 0);
    now.globalCompositeOperation = 'source-over'; now.globalAlpha = 1;
  }
  if (fx.beat || fx.shake || fx.spin) {
    const tick = Math.floor(t * 30), jolt = u * 0.06 * fx.shake * loud, zoom = 1 + fx.beat * (loud - 0.35) * 0.45;
    pass((to, from) => {
      to.translate(w / 2 + (random(tick) - 0.5) * 2 * jolt, h / 2 + (random(tick + 0.5) - 0.5) * 2 * jolt);
      to.rotate(fx.spin * t * 1.2); to.scale(zoom, zoom); to.drawImage(from, -w / 2, -h / 2);
    });
  }
  if (fx.mirror === 'sides' || fx.mirror === 'four') {
    const half = Math.ceil(w / 2), rows = fx.mirror === 'four' ? Math.ceil(h / 2) : h;
    pass((to, from) => {
      for (const x of [1, -1]) for (const y of fx.mirror === 'four' ? [1, -1] : [1]) {
        to.setTransform(x, 0, 0, y, x < 0 ? w : 0, y < 0 ? h : 0); to.drawImage(from, 0, 0, half, rows, 0, 0, half, rows);
      }
    });
  } else if (fx.mirror === 'kaleido') {
    const wedges = 12, r = Math.hypot(w, h);
    pass((to, from) => {
      for (let i = 0; i < wedges; i++) {
        to.save(); to.translate(w / 2, h / 2); to.rotate(i / wedges * TAU); if (i % 2) to.scale(1, -1);
        to.beginPath(); to.moveTo(0, 0); to.arc(0, 0, r, -TAU / wedges / 2 - 0.003, TAU / wedges / 2 + 0.003); to.clip();
        to.drawImage(from, -w / 2, -h / 2); to.restore();
      }
    });
  }
  if (fx.depth) {
    pass((to, from) => {
      for (let k = 6; k >= 0; k--) {
        const scale = (1 + 0.16 * fx.depth) ** k;
        to.setTransform(scale, 0, 0, scale, w / 2 * (1 - scale), h / 2 * (1 - scale)); to.globalAlpha = k ? 0.6 * 0.72 ** k : 1; to.drawImage(from, 0, 0);
      }
    });
  }
  if (fx.split) {
    const shift = u * 0.02 * fx.split;
    pass((to, from) => {
      for (const [color, dx] of [['#ff2448', -shift], ['#1fd6ff', shift]]) {
        const tint = sheet('ghost');
        tint.drawImage(from, 0, 0); tint.globalCompositeOperation = 'source-in'; tint.fillStyle = color; tint.fillRect(0, 0, w, h);
        to.globalAlpha = 0.75; to.drawImage(tint.canvas, dx, 0);
      }
      to.globalAlpha = 1; to.drawImage(from, 0, 0);
    });
  }
  if (fx.glitch) {
    const tick = Math.floor(t * 14), cuts = 14;
    pass((to, from) => {
      for (let i = 0; i < cuts; i++) {
        const y0 = Math.round(i / cuts * h), y1 = Math.round((i + 1) / cuts * h), hit = random(tick * 31 + i) < fx.glitch * (0.15 + 0.6 * loud);
        const dx = hit ? (random(tick * 17 + i) - 0.5) * u * 0.5 * fx.glitch : 0;
        to.drawImage(from, 0, y0, w, y1 - y0, dx, y0, w, y1 - y0);
      }
    });
  }
  if (fx.pixels) {
    const cell = u * (0.006 + 0.034 * fx.pixels), sw = Math.max(1, Math.round(w / cell)), sh = Math.max(1, Math.round(h / cell)), small = spare('small', sw, sh);
    small.imageSmoothingQuality = 'high'; small.drawImage(now.canvas, 0, 0, sw, sh);
    pass(to => { to.imageSmoothingEnabled = false; to.globalAlpha = 1; to.drawImage(small.canvas, 0, 0, w, h); to.drawImage(small.canvas, 0, 0, w, h); });
  }
  if (fx.blur) pass((to, from) => { to.filter = `blur(${u * 0.02 * fx.blur}px)`; to.drawImage(from, 0, 0); to.filter = 'none'; });
  if (fx.bloom) { // blurred at a quarter of the size, which looks the same and costs a sixteenth
    const sw = Math.ceil(w / 4), sh = Math.ceil(h / 4), small = spare('bloom', sw, sh);
    small.filter = `blur(${u * 0.009}px)`; small.drawImage(now.canvas, 0, 0, sw, sh); small.filter = 'none';
    now.globalCompositeOperation = env.light ? 'destination-over' : 'lighter'; now.globalAlpha = fx.bloom;
    now.drawImage(small.canvas, 0, 0, w, h); if (fx.bloom > 0.5) { now.globalAlpha = fx.bloom - 0.5; now.drawImage(small.canvas, 0, 0, w, h); }
    now.globalCompositeOperation = 'source-over'; now.globalAlpha = 1;
  }
  if (fx.cycle) ctx.filter = `hue-rotate(${Math.round(t * fx.cycle * 200) % 360}deg)`;
  ctx.drawImage(now.canvas, 0, 0);
  ctx.filter = 'none';
}

let noise;
function grainTile() {
  if (noise) return noise;
  noise = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const ctx = noise.getContext('2d'), image = ctx.createImageData(256, 256);
  for (let i = 0, seed = 1; i < image.data.length; i += 4) { seed = seed * 16807 % 2147483647; image.data.fill(seed & 255, i, i + 3); image.data[i + 3] = 255; }
  ctx.putImageData(image, 0, 0);
  return noise;
}

/** Effects on the finished picture. They keep to what is there, so a missing background stays missing. */
export function paintOver({ ctx, w, h, u, t, look }) {
  const fx = look.fx;
  if (!fx) return;
  const filter = FILTERS.find(([id]) => id === fx.filter)?.[2];
  if (filter) {
    const copy = spare('ghost', w, h);
    copy.drawImage(ctx.canvas, 0, 0);
    ctx.globalCompositeOperation = 'copy'; ctx.filter = filter; ctx.drawImage(copy.canvas, 0, 0); ctx.filter = 'none';
  }
  ctx.globalCompositeOperation = 'source-atop';
  if (fx.scan) {
    const step = Math.max(2, u / 150), path = new Path2D();
    for (let y = (t * step * 4) % step - step; y < h; y += step) path.rect(0, y, w, step / 2);
    ctx.fillStyle = `rgba(0,0,0,${0.6 * fx.scan})`; ctx.fill(path);
  }
  if (fx.grain) {
    const size = u / 540 * 256 * 1.5, tick = Math.floor(t * 24), ox = random(tick) * size, oy = random(tick + 0.5) * size;
    ctx.globalAlpha = 0.28 * fx.grain;
    for (let y = -oy; y < h; y += size) for (let x = -ox; x < w; x += size) ctx.drawImage(grainTile(), x, y, size + 1, size + 1);
    ctx.globalAlpha = 1;
  }
  if (fx.vignette) {
    const shade = ctx.createRadialGradient(0, 0, 0.35, 0, 0, 1.25);
    shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, `rgba(0,0,0,${fx.vignette})`);
    ctx.setTransform(w / 2, 0, 0, h / 2, w / 2, h / 2); ctx.fillStyle = shade; ctx.fillRect(-1, -1, 2, 2); ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  ctx.globalCompositeOperation = 'source-over';
}

export function paintTitle({ ctx, w, h, u, t, clip, look }, live) {
  const text = look.title?.trim();
  if (text) {
    const font = size => `600 ${size}px Barlow, 'Arial Narrow', sans-serif`, room = w * 0.88;
    let size = u * 0.075;
    ctx.font = font(size);
    const wide = ctx.measureText(text).width;
    if (wide > room) { size *= room / wide; ctx.font = font(size); }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = look.a;
    ctx.fillText(text, w / 2, look.titlePlace === 'top' ? u * 0.1 : h - u * (look.progress ? 0.13 : 0.1));
    ctx.textBaseline = 'alphabetic';
  }
  if (look.progress && !live) {
    const left = u * 0.06, y = h - u * 0.05, tall = u * 0.01, all = w - left * 2;
    const bar = (part, color) => { ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(left, y, Math.max(tall, all * part), tall, tall / 2); ctx.fill(); };
    bar(1, alpha(look.a, 0.25)); bar(clamp(t / (clip.duration || 1), 0, 1), look.a);
  }
}

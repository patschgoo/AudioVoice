// draw(ctx, w, h, clip, t, look) paints the picture for time t.
//
// It depends only on its arguments and keeps no state between frames, so the live
// screen, a paused preview and a 4K export of the same moment are the same picture.
// From back to front: background, grid, style with its effects, effects on the whole, soft edges, title.

import { alpha, mix, isLight, lineColor } from './palettes.js';
import { clamp, rangeLevel } from './paint.js';
import { STYLES } from './styles.js';
import { needsLayer, paintBackground, paintLayer, paintOver, paintTitle } from './effects.js';

export { STYLES };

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
    paintBackground(env);
    if (look.grid) grid(env);
  }
  const style = STYLES.find(s => s.id === look.style) ?? STYLES[0];
  const paint = env => (style.lines && look.lines > 1 ? splitLines(env, style) : style.draw(env));
  if (needsLayer(look)) paintLayer(env, paint); else paint(env);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  paintOver(env);
  if (look.fade && look.fade !== 'off') softEdges(env);
  paintTitle(env, live);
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

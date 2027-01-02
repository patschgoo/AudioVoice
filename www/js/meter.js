// The sensitivity bar: how loud it is right now, where the normal voice sits, and what is too quiet to count.

import { LOWEST, voiceRange } from './sound.js';

const INSET = 14; // half the handle of the slider that lies over it
const decibels = v => 20 * Math.log10(Math.max(v, 1e-5));
const ranges = new WeakMap();

/** The normal voice of a clip. Of a running microphone, that of the last 20 seconds. */
export function normalVoice(clip, running) {
  const old = ranges.get(clip), now = running ? Math.floor(clip.duration * 4) : clip.length;
  if (old?.at === now) return old.range;
  const range = voiceRange(running ? clip.peaks.slice(-400) : clip.peaks);
  ranges.set(clip, { at: now, range });
  return range;
}

let shown = LOWEST;
export function drawMeter(canvas, { level, range, floor }) {
  const scale = Math.min(devicePixelRatio || 1, 3), w = canvas.clientWidth, h = canvas.clientHeight, ctx = canvas.getContext('2d');
  if (canvas.width !== Math.round(w * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale); }
  const style = getComputedStyle(canvas), ink = style.color, blue = style.getPropertyValue('accent-color');
  const x = db => INSET + Math.max(0, Math.min(1, (db - LOWEST) / -LOWEST)) * (w - INSET * 2);
  shown = Math.max(decibels(level), shown - 2.5); // up at once, down gently
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (range) { // the normal voice, as a field behind the level
    ctx.fillStyle = blue; ctx.globalAlpha = 0.32;
    ctx.beginPath(); ctx.roundRect(x(range.low), 4, Math.max(6, x(range.high) - x(range.low)), h - 8, 6); ctx.fill();
  }
  const cells = Math.floor((w - INSET * 2) / 7), heard = floor <= LOWEST || shown >= floor;
  for (let i = 0; i < cells; i++) {
    const db = LOWEST + i / (cells - 1) * -LOWEST, on = db <= shown && shown > LOWEST, out = floor > LOWEST && db < floor;
    ctx.fillStyle = ink; ctx.globalAlpha = on ? (out || !heard ? 0.45 : 1) : 0.16;
    const tall = out ? 6 : h * 0.4;
    ctx.fillRect(x(db) - 2, (h - tall) / 2, 4, tall);
  }
  ctx.globalAlpha = 1;
}

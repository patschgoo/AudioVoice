export const PALETTES = [
  { id: 'phosphor', name: 'Phosphor', bg: '#04120c', a: '#3dffa0', b: '#c8ffe2' },
  { id: 'amber', name: 'Amber tube', bg: '#140a02', a: '#ff9d1e', b: '#ffe3a6' },
  { id: 'arctic', name: 'Arctic', bg: '#03121d', a: '#33c9ff', b: '#e4f8ff' },
  { id: 'ember', name: 'Ember', bg: '#16040a', a: '#ff3b2f', b: '#ffc247' },
  { id: 'orchid', name: 'Orchid', bg: '#0e0616', a: '#ff4fa3', b: '#7ad7ff' },
  { id: 'chalk', name: 'Chalk', bg: '#17191a', a: '#f4f5f2', b: '#a9b0ad' },
  { id: 'ink', name: 'Ink on paper', bg: '#f6f7f4', a: '#14232b', b: '#e2401b' },
  { id: 'blueprint', name: 'Blueprint', bg: '#1246a8', a: '#ffffff', b: '#a8d0ff' },
  { id: 'greenscreen', name: 'Green screen', bg: '#00b140', a: '#ffffff', b: '#ffffff' },
];

export const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export const mix = (x, y, f) => {
  const a = rgb(x), b = rgb(y);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * f).toString(16).padStart(2, '0')).join('');
};
export const alpha = (hex, f) => `rgba(${rgb(hex).join(',')},${f})`;
export const isLight = hex => { const [r, g, b] = rgb(hex); return r * 0.3 + g * 0.59 + b * 0.11 > 110; };

function hsl(hex) {
  const [r, g, b] = rgb(hex).map(v => v / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}
function hex(h, s, l) {
  const part = n => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return '#' + [0, 8, 4].map(n => Math.round(part(n) * 255).toString(16).padStart(2, '0')).join('');
}

/** Hue in degrees, saturation and value from 0 to 100, as the sliders of the color mixer use them. */
export function toHsv(color) {
  const [r, g, b] = rgb(color), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  return { h: Math.round(hsl(color).h), s: max ? d / max * 100 : 0, v: max / 2.55 };
}
export function fromHsv({ h, s, v }) {
  const part = n => { const k = (n + h / 60) % 6; return v / 100 * (1 - s / 100 * Math.max(0, Math.min(k, 4 - k, 1))); };
  return '#' + [5, 3, 1].map(n => Math.round(part(n) * 255).toString(16).padStart(2, '0')).join('');
}

/** Color of line k of n: clearly different hues, or shades of the theme. */
export function lineColor(look, k, n) {
  const f = n > 1 ? k / (n - 1) : 0;
  if (!look.rainbow) return mix(look.a, look.b, f);
  const a = hsl(look.a), bg = hsl(look.bg), vivid = bg.s > 0.5 && bg.l > 0.15 && bg.l < 0.85;
  // On a colored background, such as a green screen, stay away from its own hue.
  const h = vivid ? bg.h + 65 + 230 * f : (a.s < 0.25 ? 10 : a.h) + 280 * f;
  return hex(h % 360, 0.85, isLight(look.bg) ? (vivid ? 0.82 : 0.42) : vivid ? 0.76 : 0.62);
}

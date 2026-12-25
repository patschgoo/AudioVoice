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

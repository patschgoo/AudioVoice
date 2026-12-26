// Log-spaced spectrum columns, one per 1/60 s, cached per clip.

const SIZE = 2048, LOW = 70, HIGH = 9000;
export const BANDS = 96, HOP = 1 / 60, TILT = 0.22;
/** Band number, with fraction, of a frequency. */
export const bandOf = hz => BANDS * Math.log(hz / LOW) / Math.log(HIGH / LOW);
const re = new Float32Array(SIZE), im = new Float32Array(SIZE), input = new Float32Array(SIZE);
const hann = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (SIZE - 1)));
const cos = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / SIZE));
const sin = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.sin(2 * Math.PI * i / SIZE));
const reversed = Uint16Array.from({ length: SIZE }, (_, i) => {
  let r = 0;
  for (let b = 1; b < SIZE; b <<= 1) { r = (r << 1) | (i & 1); i >>= 1; }
  return r;
});

function fft() {
  for (let i = 0; i < SIZE; i++) { re[reversed[i]] = input[i] * hann[i]; im[i] = 0; }
  for (let size = 2; size <= SIZE; size <<= 1) {
    const half = size >> 1, step = SIZE / size;
    for (let i = 0; i < SIZE; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const x = re[b] * cos[k] + im[b] * sin[k], y = im[b] * cos[k] - re[b] * sin[k];
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  }
}

const silence = new Float32Array(BANDS).fill(-120);
const caches = new WeakMap();

/** Band levels in dB for the window ending at column `index`. */
export function column(clip, index) {
  if (index <= 0 || index * HOP > clip.duration) return silence;
  let cache = caches.get(clip);
  if (!cache) caches.set(clip, cache = new Map());
  let bands = cache.get(index);
  if (bands) return bands;
  clip.readMix(Math.round(index * HOP * clip.rate) - SIZE, input);
  fft();
  bands = new Float32Array(BANDS);
  const bin = hz => hz * SIZE / clip.rate;
  for (let b = 0; b < BANDS; b++) {
    const from = bin(LOW * (HIGH / LOW) ** (b / BANDS)), to = bin(LOW * (HIGH / LOW) ** ((b + 1) / BANDS));
    let power = 0;
    if (to - from < 1.5) { // narrower than a bin: interpolate so low bands stay smooth
      const i = Math.floor((from + to) / 2), f = (from + to) / 2 - i;
      power = (re[i] ** 2 + im[i] ** 2) * (1 - f) + (re[i + 1] ** 2 + im[i + 1] ** 2) * f;
    } else {
      const end = Math.min(SIZE / 2, Math.ceil(to));
      for (let i = Math.floor(from); i < end; i++) power = Math.max(power, re[i] ** 2 + im[i] ** 2);
    }
    // Voices lose energy towards the treble; tilt it back so the right side moves too.
    bands[b] = 10 * Math.log10(power / (SIZE / 4) ** 2 + 1e-12) + b * TILT;
  }
  if (cache.size > 1500) cache.delete(cache.keys().next().value);
  cache.set(index, bands);
  return bands;
}

// Renders a clip to a video file frame by frame. It is not a screen capture: a slow
// computer takes longer, but never drops a frame, whatever the resolution.

import {
  Output, Mp4OutputFormat, MovOutputFormat, WebMOutputFormat, BufferTarget, StreamTarget, CanvasSource, VideoSampleSource, VideoSample,
  EncodedVideoPacketSource, EncodedPacket, AudioBufferSource,
  getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from '../vendor/mediabunny.min.mjs';
import { draw } from './render.js';

export const QUALITIES = [
  { id: 720, name: '720p', mbps: 6 },
  { id: 1080, name: '1080p', mbps: 14 },
  { id: 1440, name: '2K', mbps: 24 },
  { id: 2160, name: '4K', mbps: 50 },
];
export const SHAPES = [
  { id: '16:9', name: 'Wide', x: 16, y: 9 },
  { id: '9:16', name: 'Tall', x: 9, y: 16 },
  { id: '1:1', name: 'Square', x: 1, y: 1 },
];
const CODECS = { mp4: { video: ['avc', 'hevc', 'av1', 'vp9'], audio: ['aac', 'opus'] }, webm: { video: ['vp9', 'av1', 'vp8'], audio: ['opus'] } };
export const CODEC_NAMES = { prores: 'ProRes 4444', 'pcm-s16': 'uncompressed', avc: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', aac: 'AAC', opus: 'Opus' };
const AUDIO_BITRATE = 192000;

export function frameSize({ shape, quality }) {
  const { x, y } = SHAPES.find(s => s.id === shape), short = Math.min(x, y);
  return { width: quality * x / short, height: quality * y / short };
}

export function bitrate({ shape, quality, fps }) {
  const { width, height } = frameSize({ shape, quality });
  return QUALITIES.find(q => q.id === quality).mbps * 1e6 * (width * height) / (quality * quality * 16 / 9) * (fps > 30 ? 1.5 : 1);
}

/** An upper limit. ProRes has no set bitrate: its frames took 0.8 to 10.7 bits per pixel over all styles. */
export function estimateBytes(video, seconds) {
  const { width, height } = frameSize(video);
  const picture = video.format === 'mov' ? 10.7 * width * height * video.fps : bitrate(video) * (video.alpha ? 1.5 : 1);
  return (picture + (video.format === 'mov' ? 1536000 : AUDIO_BITRATE)) * seconds / 8;
}

/** Encoded at 48 kHz unless the clip already has a rate every codec accepts. */
const audioRate = clip => (clip.rate === 44100 ? 44100 : 48000);

/** Which codecs this device can use for the chosen settings, or null. `video.alpha` asks for a transparent background. */
export async function findCodecs(video, clip) {
  // Made by code that comes with the app, so it works wherever threads do.
  if (video.format === 'mov') return globalThis.Worker && globalThis.WebAssembly ? { video: 'prores', audio: 'pcm-s16', sampleRate: audioRate(clip) } : null;
  if (!globalThis.VideoEncoder || !globalThis.AudioEncoder) return null;
  const size = frameSize(video), list = CODECS[video.format];
  const v = await getFirstEncodableVideoCodec(video.alpha ? ['vp9', 'vp8'] : list.video, { ...size, bitrate: bitrate(video) });
  const rates = [audioRate(clip), 48000];
  for (const sampleRate of rates) {
    const a = await getFirstEncodableAudioCodec(list.audio, { numberOfChannels: clip.channels, sampleRate, bitrate: AUDIO_BITRATE });
    if (v && a) return { video: v, audio: a, sampleRate };
  }
  return null;
}

/** Resample the whole clip only if its rate differs from the output rate. */
async function audioSlices(clip, rate) {
  const seconds = 0.5;
  if (clip.rate === rate) {
    const n = Math.round(seconds * rate);
    return i => {
      const length = Math.min(n, clip.length - i * n);
      if (length <= 0) return null;
      const out = new AudioBuffer({ length, numberOfChannels: clip.channels, sampleRate: rate });
      for (let c = 0; c < clip.channels; c++) clip.read(c, i * n, out.getChannelData(c));
      return out;
    };
  }
  const input = new AudioBuffer({ length: clip.length, numberOfChannels: clip.channels, sampleRate: clip.rate });
  for (let c = 0; c < clip.channels; c++) clip.read(c, 0, input.getChannelData(c));
  const context = new OfflineAudioContext(clip.channels, Math.ceil(clip.duration * rate), rate);
  const node = context.createBufferSource();
  node.buffer = input; node.connect(context.destination); node.start();
  const { Clip } = await import('./clip.js');
  return audioSlices(Clip.fromAudioBuffer(await context.startRendering(), clip.name), rate);
}

// A timer would be throttled in a background tab; a message is not.
const breathe = () => new Promise(done => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
});

/**
 * The canvas as RGBA. Pixels that are fully transparent come out black, and compression would smear that black
 * into the edge of the wave, so in every 8 x 8 block that holds part of the wave they take on its color.
 */
export function readPixels(ctx, width, height) {
  const { data } = ctx.getImageData(0, 0, width, height), pixels = new Uint32Array(data.buffer);
  for (let top = 0; top < height; top += 8) for (let left = 0; left < width; left += 8) {
    const right = Math.min(width, left + 8), bottom = Math.min(height, top + 8);
    let r = 0, g = 0, b = 0, sum = 0, empty = false;
    for (let y = top; y < bottom; y++) for (let i = y * width + left, end = y * width + right; i < end; i++) {
      const p = pixels[i], a = p >>> 24;
      if (!a) { empty = true; continue; }
      r += (p & 255) * a; g += (p >> 8 & 255) * a; b += (p >> 16 & 255) * a; sum += a;
    }
    if (!empty || !sum) continue;
    const color = Math.round(b / sum) << 16 | Math.round(g / sum) << 8 | Math.round(r / sum);
    for (let y = top; y < bottom; y++) for (let i = y * width + left, end = y * width + right; i < end; i++) if (pixels[i] < 0x1000000) pixels[i] = color;
  }
  return data;
}

/** The picture track: `add(t)` takes what is on the canvas, `end()` waits for the last frame. */
async function pictureTrack({ canvas, ctx, codec, video }) {
  const { width, height } = canvas, duration = 1 / video.fps, config = { codec, bitrate: bitrate(video), keyFrameInterval: 2 };
  if (!video.alpha) {
    const source = new CanvasSource(canvas, config);
    return { source, add: t => source.add(t, duration), async end() {}, close() {} };
  }
  if (codec !== 'prores') {
    const source = new VideoSampleSource({ ...config, alpha: 'keep' });
    return {
      source, async end() {}, close() {},
      async add(timestamp) {
        const sample = new VideoSample(readPixels(ctx, width, height), { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp, duration });
        try { await source.add(sample); } finally { sample.close(); }
      },
    };
  }
  const { createProResEncoderPool, ProResProfile } = await import('../vendor/prores-encoder-parallel.mjs');
  const source = new EncodedVideoPacketSource('prores'), colorSpace = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  const meta = { decoderConfig: { codec: 'ap4h', codedWidth: width, codedHeight: height, colorSpace } };
  let done = 0, written = Promise.resolve();
  // Each worker keeps about three frames in memory, and a phone has little to spare at 4K.
  const memory = /Android/.test(navigator.userAgent) ? 250e6 : 800e6;
  const workers = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8, Math.floor(memory / (width * height * 12))));
  const pool = await createProResEncoderPool({
    workers,
    width, height, frameRate: video.fps, profile: ProResProfile.P4444,
    onFrameData: data => {
      const packet = new EncodedPacket(data, 'key', done++ / video.fps, duration);
      written = written.then(() => source.add(packet, meta));
      written.catch(() => {}); // reported by the next add() or end()
    },
  });
  return {
    source,
    async add() { await written; await pool.addFrameRgba(readPixels(ctx, width, height)); },
    async end() { await pool.flush(); await written; },
    close: () => pool.destroy(),
  };
}

const FORMATS = {
  mp4: { type: 'video/mp4', make: writable => new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }) },
  mov: { type: 'video/quicktime', make: () => new MovOutputFormat({ fastStart: false }) },
  webm: { type: 'video/webm', make: () => new WebMOutputFormat() },
};
export const fileType = format => FORMATS[format].type;

/**
 * @param writable  optional file stream; without it the video is returned as a Blob
 */
export async function exportVideo({ clip, look, video, writable, signal, onProgress = () => {} }) {
  const codecs = await findCodecs(video, clip);
  if (!codecs) throw new Error('unsupported');
  const { width, height } = frameSize(video);
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', video.alpha ? { willReadFrequently: true } : { alpha: false });

  // Cancelling closes the muxer's stream like a normal end. Turn that into an abort, or half a video would be kept.
  const file = writable?.getWriter();
  let failed = false;
  const sink = file && new WritableStream({
    write: chunk => file.write(chunk),
    close: () => (failed ? file.abort() : file.close()),
    abort: reason => file.abort(reason),
  });
  const target = sink ? new StreamTarget(sink, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
  const output = new Output({ format: FORMATS[video.format].make(writable), target });
  const sound = new AudioBufferSource({ codec: codecs.audio, bitrate: AUDIO_BITRATE });
  let picture;

  try {
    picture = await pictureTrack({ canvas, ctx, codec: codecs.video, video });
    output.addVideoTrack(picture.source, { frameRate: video.fps });
    output.addAudioTrack(sound);
    const slice = await audioSlices(clip, codecs.sampleRate);
    await output.start();
    const frames = Math.max(1, Math.ceil(clip.duration * video.fps));
    let nextSlice = 0, paused = performance.now();
    for (let i = 0; i < frames; i++) {
      signal?.throwIfAborted();
      const t = i / video.fps;
      while (nextSlice * 0.5 <= t) { const part = slice(nextSlice++); if (part) await sound.add(part); }
      draw(ctx, width, height, clip, t, look);
      await picture.add(t);
      if (performance.now() - paused > 100) { onProgress((i + 1) / frames, canvas); await breathe(); paused = performance.now(); }
    }
    for (let part; (part = slice(nextSlice++));) await sound.add(part);
    await picture.end();
    signal?.throwIfAborted();
    await output.finalize();
    onProgress(1, canvas);
  } catch (error) {
    failed = true;
    if (output.state !== 'finalized') await output.cancel().catch(() => {});
    await file?.abort().catch(() => {});
    throw error;
  } finally {
    await picture?.close();
  }
  return { codecs, blob: writable ? null : new Blob([target.buffer], { type: fileType(video.format) }) };
}

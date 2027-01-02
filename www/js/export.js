// Writes a clip as a video, a sound file or a GIF. Video is rendered frame by frame. It is not a screen capture: a slow
// computer takes longer, but never drops a frame, whatever the resolution.

import {
  Output, Mp4OutputFormat, MovOutputFormat, WebMOutputFormat, MkvOutputFormat, Mp3OutputFormat, WavOutputFormat, FlacOutputFormat, OggOutputFormat,
  BufferTarget, StreamTarget, CanvasSource, VideoSampleSource, VideoSample,
  EncodedVideoPacketSource, EncodedPacket, AudioBufferSource,
  getFirstEncodableVideoCodec, getFirstEncodableAudioCodec, canEncodeAudio,
} from '../vendor/mediabunny.min.mjs';
import { draw } from './render.js';
import { breathe } from './sound.js';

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
const H264 = { video: ['avc', 'hevc', 'av1', 'vp9'], audio: ['aac', 'opus'] };
const CODECS = {
  mp4: H264, mov: { video: ['avc', 'hevc'], audio: ['aac', 'pcm-s16'] }, mkv: H264, webm: { video: ['vp9', 'av1', 'vp8'], audio: ['opus'] },
  mp3: { audio: ['mp3'] }, wav: { audio: ['pcm-s16'] }, m4a: { audio: ['aac'] }, flac: { audio: ['flac'] }, ogg: { audio: ['opus'] },
};
export const VIDEO_FORMATS = [['mp4', 'MP4'], ['webm', 'WebM'], ['mov', 'MOV'], ['mkv', 'MKV'], ['gif', 'GIF']];
export const SOUND_FORMATS = [['mp3', 'MP3'], ['wav', 'WAV'], ['m4a', 'M4A'], ['flac', 'FLAC'], ['ogg', 'OGG']];
export const CODEC_NAMES = { prores: 'ProRes 4444', 'pcm-s16': 'uncompressed', avc: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', aac: 'AAC', opus: 'Opus', mp3: 'MP3', flac: 'FLAC' };
export const GIF_SECONDS = 30;
const AUDIO_BITRATE = 192000;

export function frameSize({ shape, quality, format }) {
  const { x, y } = SHAPES.find(s => s.id === shape), short = Math.min(x, y);
  // A GIF holds every frame almost uncompressed, so it is made smaller.
  const size = format === 'gif' ? { 720: 360, 1080: 540 }[quality] ?? 720 : quality;
  return { width: size * x / short, height: size * y / short };
}
export const frameRate = ({ fps, format }) => (format === 'gif' ? (fps > 30 ? 25 : 20) : fps);

export function bitrate({ shape, quality, fps }) {
  const { width, height } = frameSize({ shape, quality });
  return QUALITIES.find(q => q.id === quality).mbps * 1e6 * (width * height) / (quality * quality * 16 / 9) * (fps > 30 ? 1.5 : 1);
}

/** An upper limit in bytes. `kind` is 'both', 'picture' or 'sound'. */
export function estimateBytes(kind, format, video, clip) {
  const { width, height } = frameSize({ ...video, format }), seconds = format === 'gif' ? Math.min(GIF_SECONDS, clip.duration) : clip.duration;
  const raw = clip.channels * 16 * audioRate(clip), prores = format === 'mov' && video.alpha;
  const sound = kind === 'picture' ? 0 : format === 'wav' || prores ? raw : format === 'flac' ? raw * 0.75 : AUDIO_BITRATE;
  const picture = kind === 'sound' ? 0
    : format === 'gif' ? width * height * frameRate({ ...video, format }) * 5
    : prores ? 10.7 * width * height * video.fps // it has no set bitrate: frames took 0.8 to 10.7 bits per pixel over all styles
    : bitrate(video) * (video.alpha ? 1.5 : 1);
  return (picture + sound) * seconds / 8;
}

/** Encoded at 48 kHz unless the clip already has a rate every codec accepts. */
const audioRate = clip => (clip.rate === 44100 ? 44100 : 48000);

/** Encoders that come with the app, for formats the system cannot write. Loaded when first needed. */
const OWN = {
  mp3: async () => (await import('../vendor/mediabunny-mp3-encoder.min.mjs')).registerMp3Encoder(),
  flac: async () => (await import('../vendor/mediabunny-flac-encoder.min.mjs')).registerFlacEncoder(),
};
const loading = {};
async function ensureEncoder(codec) {
  if (OWN[codec] && !loading[codec] && !await canEncodeAudio(codec)) loading[codec] = OWN[codec]();
  await loading[codec];
}

/** Which codecs this device can use for one file, or null. `video.alpha` asks for a transparent background. */
export async function findCodecs(kind, format, video, clip) {
  if (format === 'gif') return {};
  if (!globalThis.VideoEncoder || !globalThis.AudioEncoder) return null;
  const list = CODECS[format], found = {};
  if (kind !== 'sound') {
    const size = frameSize(video);
    // ProRes is made by code that comes with the app, so it works wherever threads do.
    if (video.alpha && format === 'mov') found.video = globalThis.Worker && globalThis.WebAssembly ? 'prores' : null;
    else found.video = await getFirstEncodableVideoCodec(video.alpha ? ['vp9', 'vp8'] : list.video, { ...size, bitrate: bitrate(video) });
    if (!found.video) return null;
  }
  if (kind === 'picture') return found;
  if (found.video === 'prores') return { ...found, audio: 'pcm-s16', sampleRate: audioRate(clip) };
  await ensureEncoder(list.audio[0]);
  for (const sampleRate of [audioRate(clip), 48000]) {
    const audio = await getFirstEncodableAudioCodec(list.audio, { numberOfChannels: clip.channels, sampleRate, bitrate: AUDIO_BITRATE });
    if (audio) return { ...found, audio, sampleRate };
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

const inFront = writable => ({ fastStart: writable ? false : 'in-memory' });
const FORMATS = {
  mp4: { type: 'video/mp4', make: writable => new Mp4OutputFormat(inFront(writable)) },
  mov: { type: 'video/quicktime', make: () => new MovOutputFormat({ fastStart: false }) },
  webm: { type: 'video/webm', make: () => new WebMOutputFormat() },
  mkv: { type: 'video/x-matroska', make: () => new MkvOutputFormat() },
  gif: { type: 'image/gif' },
  png: { type: 'image/png' },
  mp3: { type: 'audio/mpeg', make: () => new Mp3OutputFormat() },
  wav: { type: 'audio/wav', make: () => new WavOutputFormat() },
  m4a: { type: 'audio/mp4', make: writable => new Mp4OutputFormat(inFront(writable)) },
  flac: { type: 'audio/flac', make: () => new FlacOutputFormat() },
  ogg: { type: 'audio/ogg', make: () => new OggOutputFormat() },
};
export const fileType = format => FORMATS[format].type;

const makeCanvas = (size, alpha) => {
  const canvas = Object.assign(document.createElement('canvas'), size);
  return { canvas, ctx: canvas.getContext('2d', alpha ? { willReadFrequently: true } : { alpha: false }) };
};

/** One moment as a PNG. */
export async function exportStill({ clip, look, video, t }) {
  const size = frameSize(video), { canvas, ctx } = makeCanvas(size, look.clear);
  draw(ctx, size.width, size.height, clip, t, look);
  return new Promise((done, failed) => { canvas.toBlob(blob => (blob ? done(blob) : failed(new Error('no picture'))), 'image/png'); });
}

async function exportGif({ clip, look, video, writable, signal, onProgress }) {
  const { GIFEncoder, quantize, applyPalette } = await import('../vendor/gifenc.mjs');
  const made = { ...video, format: 'gif' }, size = frameSize(made), fps = frameRate(made), { width, height } = size;
  const canvas = Object.assign(document.createElement('canvas'), size), ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const gif = GIFEncoder(), frames = Math.max(1, Math.ceil(Math.min(GIF_SECONDS, clip.duration) * fps));
  for (let i = 0; i < frames; i++) {
    signal?.throwIfAborted();
    draw(ctx, width, height, clip, i / fps, look);
    const { data } = ctx.getImageData(0, 0, width, height), palette = quantize(data, 256);
    gif.writeFrame(applyPalette(data, palette), width, height, { palette, delay: 1000 / fps });
    onProgress((i + 1) / frames, canvas); await breathe();
  }
  gif.finish();
  const blob = new Blob([gif.bytesView()], { type: fileType('gif') });
  if (!writable) return blob;
  const file = writable.getWriter(), piece = 4 * 1024 * 1024;
  for (let position = 0; position < blob.size; position += piece) {
    await file.write({ type: 'write', position, data: new Uint8Array(await blob.slice(position, position + piece).arrayBuffer()) });
  }
  await file.close();
  return null;
}

/**
 * Write one file.
 * @param kind      'both' for picture and sound, 'picture' or 'sound'
 * @param format    one of VIDEO_FORMATS or SOUND_FORMATS
 * @param writable  optional file stream; without it the file is returned as a Blob
 */
export async function exportFile({ kind, format, clip, look, video, writable, signal, onProgress = () => {} }) {
  if (format === 'gif') {
    try { return { blob: await exportGif({ clip, look, video, writable, signal, onProgress }) }; }
    catch (error) { await writable?.abort().catch(() => {}); throw error; }
  }
  const codecs = await findCodecs(kind, format, video, clip);
  if (!codecs) throw new Error('unsupported');

  // Cancelling closes the muxer's stream like a normal end. Turn that into an abort, or half a file would be kept.
  const file = writable?.getWriter();
  let failed = false;
  const sink = file && new WritableStream({
    write: chunk => file.write(chunk),
    close: () => (failed ? file.abort() : file.close()),
    abort: reason => file.abort(reason),
  });
  const target = sink ? new StreamTarget(sink, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
  const output = new Output({ format: FORMATS[format].make(writable), target });
  const size = frameSize(video), { canvas, ctx } = codecs.video ? makeCanvas(size, video.alpha) : {};
  const sound = codecs.audio && new AudioBufferSource({ codec: codecs.audio, ...(/^(pcm|flac)/.test(codecs.audio) ? {} : { bitrate: AUDIO_BITRATE }) });
  let picture;

  try {
    if (canvas) {
      picture = await pictureTrack({ canvas, ctx, codec: codecs.video, video });
      output.addVideoTrack(picture.source, { frameRate: video.fps });
    }
    if (sound) output.addAudioTrack(sound);
    const slice = sound ? await audioSlices(clip, codecs.sampleRate) : () => null;
    await output.start();
    const frames = canvas ? Math.max(1, Math.ceil(clip.duration * video.fps)) : 0;
    let nextSlice = 0, paused = performance.now();
    const rest = async done => {
      signal?.throwIfAborted();
      if (performance.now() - paused > 100) { onProgress(done, canvas); await breathe(); paused = performance.now(); }
    };
    for (let i = 0; i < frames; i++) {
      const t = i / video.fps;
      while (nextSlice * 0.5 <= t) { const part = slice(nextSlice++); if (part) await sound.add(part); }
      draw(ctx, canvas.width, canvas.height, clip, t, look);
      await picture.add(t);
      await rest((i + 1) / frames);
    }
    for (let part; (part = slice(nextSlice++));) { await sound.add(part); await rest(canvas ? 1 : nextSlice * 0.5 / clip.duration); }
    await picture?.end();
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
  return { codecs, blob: writable ? null : new Blob([target.buffer], { type: fileType(format) }) };
}

// Renders a clip to a video file frame by frame. It is not a screen capture: a slow
// computer takes longer, but never drops a frame, whatever the resolution.

import {
  Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, StreamTarget, CanvasSource, AudioBufferSource,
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
export const CODEC_NAMES = { avc: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', aac: 'AAC', opus: 'Opus' };
const AUDIO_BITRATE = 192000;

export function frameSize({ shape, quality }) {
  const { x, y } = SHAPES.find(s => s.id === shape), short = Math.min(x, y);
  return { width: quality * x / short, height: quality * y / short };
}

export function bitrate({ shape, quality, fps }) {
  const { width, height } = frameSize({ shape, quality });
  return QUALITIES.find(q => q.id === quality).mbps * 1e6 * (width * height) / (quality * quality * 16 / 9) * (fps > 30 ? 1.5 : 1);
}

export const estimateBytes = (video, seconds) => (bitrate(video) + AUDIO_BITRATE) * seconds / 8;

/** Encoded at 48 kHz unless the clip already has a rate every codec accepts. */
const audioRate = clip => (clip.rate === 44100 ? 44100 : 48000);

/** Which codecs this device can use for the chosen settings, or null. */
export async function findCodecs(video, clip) {
  if (!globalThis.VideoEncoder || !globalThis.AudioEncoder) return null;
  const size = frameSize(video), list = CODECS[video.format];
  const v = await getFirstEncodableVideoCodec(list.video, { ...size, bitrate: bitrate(video) });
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
 * @param writable  optional file stream; without it the video is returned as a Blob
 */
export async function exportVideo({ clip, look, video, writable, signal, onProgress = () => {} }) {
  const codecs = await findCodecs(video, clip);
  if (!codecs) throw new Error('unsupported');
  const { width, height } = frameSize(video);
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { alpha: false });

  // Cancelling closes the muxer's stream like a normal end. Turn that into an abort, or half a video would be kept.
  const file = writable?.getWriter();
  let failed = false;
  const sink = file && new WritableStream({
    write: chunk => file.write(chunk),
    close: () => (failed ? file.abort() : file.close()),
    abort: reason => file.abort(reason),
  });
  const target = sink ? new StreamTarget(sink, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
  const format = video.format === 'mp4' ? new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }) : new WebMOutputFormat();
  const output = new Output({ format, target });
  const picture = new CanvasSource(canvas, { codec: codecs.video, bitrate: bitrate(video), keyFrameInterval: 2 });
  const sound = new AudioBufferSource({ codec: codecs.audio, bitrate: AUDIO_BITRATE });
  output.addVideoTrack(picture, { frameRate: video.fps });
  output.addAudioTrack(sound);

  try {
    const slice = await audioSlices(clip, codecs.sampleRate);
    await output.start();
    const frames = Math.max(1, Math.ceil(clip.duration * video.fps));
    let nextSlice = 0, paused = performance.now();
    for (let i = 0; i < frames; i++) {
      signal?.throwIfAborted();
      const t = i / video.fps;
      while (nextSlice * 0.5 <= t) { const part = slice(nextSlice++); if (part) await sound.add(part); }
      draw(ctx, width, height, clip, t, look);
      await picture.add(t, 1 / video.fps);
      if (performance.now() - paused > 100) { onProgress((i + 1) / frames, canvas); await breathe(); paused = performance.now(); }
    }
    for (let part; (part = slice(nextSlice++));) await sound.add(part);
    signal?.throwIfAborted();
    await output.finalize();
    onProgress(1, canvas);
  } catch (error) {
    failed = true;
    if (output.state !== 'finalized') await output.cancel().catch(() => {});
    await file?.abort().catch(() => {});
    throw error;
  }
  return { codecs, blob: writable ? null : new Blob([target.buffer], { type: `video/${video.format}` }) };
}

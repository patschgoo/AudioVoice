import { sampleClip } from './clip.js';
import { STYLES, draw } from './render.js';
import { PALETTES } from './palettes.js';
import { startRecording, decode } from './mic.js';
import { isAndroidApp, keepAwake, createVideo, shareVideo } from './android.js';
import { QUALITIES, SHAPES, CODEC_NAMES, frameSize, estimateBytes, findCodecs, exportVideo } from './export.js';

const $ = id => document.getElementById(id);
const MAX_RECORDING = 30 * 60; // seconds, about 330 MB of samples in memory

// ---- Settings, remembered on this device ----

const { a, b, bg } = PALETTES[0];
const look = { style: 'scope', a, b, bg, gain: 1, window: 40, thickness: 1.2, glow: 1, grid: true };
const video = { shape: '16:9', quality: 1080, fps: 30, format: 'mp4' };
try {
  const saved = JSON.parse(localStorage.getItem('audiovoice') ?? '{}');
  for (const [target, from] of [[look, saved.look], [video, saved.video]]) {
    for (const key in target) if (typeof from?.[key] === typeof target[key]) target[key] = from[key];
  }
} catch { /* storage is unavailable: use the defaults */ }
const remember = () => { try { localStorage.setItem('audiovoice', JSON.stringify({ look, video })); } catch { /* not essential */ } };

// ---- State ----

let clip = sampleClip();
let isSample = true;
let position = loudMoment(clip);
let recording = null, starting = false;
let playing = null;   // { context, node, startedAt, from }
let exporting = null; // AbortController
let result = null;    // { blob, name }
let dirty = true;

/** A moment with sound in it, for still pictures. */
function loudMoment({ peaks, duration }) {
  let loud = 0;
  for (let i = Math.floor(peaks.length * 0.4); i < peaks.length; i++) if (peaks[i] > (peaks[loud] ?? 0) || !loud) loud = i;
  return Math.min(duration, (loud + 2) * 0.05);
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const size = bytes => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);
const notice = text => { $('notice').textContent = text ?? ''; $('notice').hidden = !text; };

// ---- Screen ----

const screen = $('screen'), screenCtx = screen.getContext('2d', { alpha: false });

function fitScreen() {
  const box = $('bezel'), style = getComputedStyle(box), pad = parseFloat(style.paddingLeft) * 2;
  const { width, height } = frameSize(video), scale = Math.min((box.clientWidth - pad) / width, (box.clientHeight - pad) / height);
  const w = Math.max(40, width * scale), h = Math.max(40, height * scale), dpr = Math.min(devicePixelRatio || 1, 2, 1920 / Math.max(w, h));
  screen.style.width = `${w}px`; screen.style.height = `${h}px`;
  screen.width = Math.round(w * dpr); screen.height = Math.round(h * dpr);
  const o = $('overview');
  o.width = o.clientWidth * (devicePixelRatio || 1); o.height = o.clientHeight * (devicePixelRatio || 1);
  dirty = true;
}
const resize = new ResizeObserver(fitScreen);
resize.observe($('bezel')); resize.observe($('overview'));

function drawOverview() {
  const canvas = $('overview'), ctx = canvas.getContext('2d'), { width: w, height: h } = canvas;
  const style = getComputedStyle(document.body), level = clip.level(!!recording), bars = Math.max(1, Math.floor(w / (4 * (devicePixelRatio || 1))));
  const done = recording ? 1 : position / (clip.duration || 1);
  ctx.clearRect(0, 0, w, h);
  for (let i = 0; i < bars; i++) {
    const from = Math.floor(i / bars * clip.peaks.length), to = Math.max(from + 1, Math.floor((i + 1) / bars * clip.peaks.length));
    let peak = 0;
    for (let k = from; k < to; k++) peak = Math.max(peak, clip.peaks[k] ?? 0);
    const tall = Math.max(2, Math.min(1, peak / level) * h * 0.72);
    ctx.fillStyle = style.color; ctx.globalAlpha = i / bars <= done ? 1 : 0.35;
    ctx.fillRect(i / bars * w, (h - tall) / 2, w / bars * 0.55, tall);
  }
}

function tick() {
  requestAnimationFrame(tick);
  if (exporting) return; // the exporter shows its own frames
  if (playing) {
    position = playing.from + Math.max(0, playing.context.currentTime - playing.startedAt);
    if (position >= clip.duration) { stopPlaying(); position = clip.duration; }
  }
  if (recording) {
    position = clip.duration;
    $('liveTime').textContent = clock(position);
    if (position >= MAX_RECORDING) stopRecording();
  }
  if (!dirty && !playing && !recording) return;
  dirty = false;
  draw(screenCtx, screen.width, screen.height, clip, position, look, !!recording);
  drawOverview();
  $('seek').value = position / (clip.duration || 1);
  $('time').textContent = recording ? clock(position) : `${clock(position)} / ${clock(clip.duration)}`;
}

// ---- Transport ----

function refresh() {
  const busy = !!exporting;
  $('record').disabled = busy || starting;
  $('record').classList.toggle('on', !!recording);
  $('recordLabel').textContent = recording ? 'Stop' : 'Record';
  $('live').hidden = !recording;
  $('open').disabled = $('play').disabled = $('seek').disabled = busy || !!recording || starting;
  $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('source').textContent = recording ? 'Listening to your microphone' : isSample ? 'Sample sound. Press Record and talk, or open a file.' : clip.name;
  for (const el of document.querySelectorAll('.panel button, .panel input, .panel select')) if (el.id !== 'cancel') el.disabled = busy;
  $('progress').hidden = !busy;
  $('result').hidden = !result || busy;
  updateEstimate();
  keepAwake(!!recording || busy);
  dirty = true;
}

function setClip(next, sample = false) {
  clip = next; isSample = sample; result = null; position = 0;
  notice(); refresh(); drawThumbnails();
}

async function play() {
  if (position >= clip.duration - 0.05) position = 0;
  const context = new AudioContext(), from = position, start = Math.floor(from * clip.rate);
  const buffer = context.createBuffer(clip.channels, Math.max(1, clip.length - start), clip.rate);
  for (let c = 0; c < clip.channels; c++) clip.read(c, start, buffer.getChannelData(c));
  const node = context.createBufferSource();
  node.buffer = buffer; node.connect(context.destination);
  playing = { context, node, from, startedAt: Infinity };
  const mine = playing;
  refresh();
  await context.resume();
  if (playing !== mine) return;
  node.start();
  playing.startedAt = context.currentTime + (context.outputLatency || context.baseLatency || 0);
}
function stopPlaying() {
  if (!playing) return;
  playing.context.close(); playing = null; refresh();
}

async function record() {
  stopPlaying(); notice(); starting = true; refresh();
  try {
    const session = await startRecording($('mic').value);
    recording = session; clip = session.clip; isSample = false; result = null;
    session.ended.then(() => { if (recording === session) { stopRecording(); notice('The microphone was disconnected. What you recorded so far is kept.'); } });
    listMicrophones();
  } catch (error) {
    notice(error.name === 'NotFoundError' ? 'No microphone was found. Connect one, or open an audio file instead.'
      : error.name === 'NotAllowedError' && isAndroidApp ? 'AudioVoice may not use the microphone. Allow it in Android Settings, Apps, AudioVoice, Permissions, then press Record again.'
      : error.name === 'NotAllowedError' ? 'The microphone is blocked here. Allow it for this page and press Record again. Inside the Claude phone app it is not available, so open this page in your browser, or open an audio file.'
      : `The microphone could not start (${error.message}). Another app may be using it.`);
  }
  starting = false; refresh();
}
async function stopRecording() {
  const session = recording;
  recording = null;
  await session.stop();
  if (clip.duration < 0.2) { setClip(sampleClip(), true); notice('That recording was too short to use. Press Record, talk, then press Stop.'); return; }
  const at = new Date();
  clip.name = `recording ${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}.${String(at.getMinutes()).padStart(2, '0')}`;
  setClip(clip);
}

// Android silences the microphone for apps in the background, so end the take there.
document.addEventListener('visibilitychange', () => {
  if (isAndroidApp && document.hidden && recording) stopRecording().then(() => notice('Recording stopped because you left the app. What you recorded so far is kept.'));
});

async function openFile(file) {
  if (!file || recording || exporting || starting) return;
  stopPlaying(); notice(); $('source').textContent = `Opening ${file.name}`;
  try { setClip(await decode(file)); }
  catch { refresh(); notice(`${file.name} could not be opened. MP3, WAV, M4A, OGG and FLAC files work, and most videos with sound.`); }
}

async function listMicrophones() {
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId);
  const chosen = $('mic').value;
  $('mic').replaceChildren(new Option('Default', ''), ...devices.filter(d => d.deviceId !== 'default').map(d => new Option(d.label || 'Microphone', d.deviceId)));
  $('mic').value = devices.some(d => d.deviceId === chosen) ? chosen : '';
  $('micRow').hidden = devices.length < 2;
}

$('record').onclick = () => (recording ? stopRecording() : record());
$('play').onclick = () => (playing ? stopPlaying() : play());
$('seek').oninput = e => { const was = playing; stopPlaying(); position = e.target.value * clip.duration; dirty = true; if (was) play(); };
$('open').onclick = () => $('file').click();
$('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('drop').hidden = false; });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').hidden = true; });
addEventListener('drop', e => { e.preventDefault(); $('drop').hidden = true; openFile(e.dataTransfer.files[0]); });
addEventListener('keydown', e => {
  if (e.code === 'Space' && !e.target.closest('button, input, select') && !$('play').disabled) { e.preventDefault(); $('play').click(); }
});

// ---- Look ----

const thumbs = STYLES.map(style => {
  const button = document.createElement('button'), canvas = document.createElement('canvas');
  canvas.width = 176; canvas.height = 132;
  button.append(canvas, style.name);
  button.onclick = () => { look.style = style.id; changed(); };
  $('styles').append(button);
  return { style, button, canvas };
});
function drawThumbnails() {
  if (recording) return;
  const t = loudMoment(clip);
  for (const { style, canvas } of thumbs) {
    draw(canvas.getContext('2d'), canvas.width, canvas.height, clip, t, { ...look, style: style.id, grid: false, thickness: look.thickness * 2, window: style.id === 'bars' ? look.window / 2 : look.window });
  }
}
for (const p of PALETTES) {
  const button = document.createElement('button');
  button.title = p.name; button.setAttribute('aria-label', p.name); button.dataset.id = p.id;
  button.innerHTML = `<svg viewBox="0 0 34 44" preserveAspectRatio="xMidYMid slice"><rect width="34" height="44" fill="${p.bg}"/><path d="M4 22c4-16 7-16 10 0s6 14 8 0 5-8 8 0" fill="none" stroke="${p.a}" stroke-width="3" stroke-linecap="round"/><circle cx="17" cy="37" r="2.5" fill="${p.b}"/></svg>`;
  button.onclick = () => { Object.assign(look, { a: p.a, b: p.b, bg: p.bg }); changed(); };
  $('palettes').append(button);
}
let thumbTimer;
function changed() {
  for (const { style, button } of thumbs) button.setAttribute('aria-pressed', style.id === look.style);
  for (const button of $('palettes').children) {
    const p = PALETTES.find(x => x.id === button.dataset.id);
    button.setAttribute('aria-pressed', p.a === look.a && p.b === look.b && p.bg === look.bg);
  }
  $('colorA').value = look.a; $('colorB').value = look.b; $('colorBg').value = look.bg;
  for (const key of ['gain', 'window', 'thickness', 'glow']) $(key).value = look[key];
  $('grid').checked = look.grid;
  clearTimeout(thumbTimer); thumbTimer = setTimeout(drawThumbnails, 120);
  if (result) { result = null; $('result').hidden = true; }
  remember(); dirty = true;
}
for (const [id, key] of [['colorA', 'a'], ['colorB', 'b'], ['colorBg', 'bg']]) $(id).oninput = e => { look[key] = e.target.value; changed(); };
for (const key of ['gain', 'window', 'thickness', 'glow']) $(key).oninput = e => { look[key] = +e.target.value; changed(); };
$('grid').onchange = e => { look.grid = e.target.checked; changed(); };

// ---- Video ----

function choices(id, options) {
  const box = $(id), buttons = options.map(([value, label]) => {
    const button = document.createElement('button');
    button.textContent = label; button.setAttribute('role', 'radio');
    button.onclick = () => { video[id] = value; mark(); result = null; $('result').hidden = true; remember(); fitScreen(); updateEstimate(); };
    box.append(button);
    return [value, button];
  });
  const mark = () => buttons.forEach(([value, button]) => {
    button.setAttribute('aria-checked', value === video[id]); button.tabIndex = value === video[id] ? 0 : -1;
  });
  box.onkeydown = e => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const [, next] = buttons[(buttons.findIndex(([v]) => v === video[id]) + step + buttons.length) % buttons.length];
    next.click(); next.focus();
  };
  if (!options.some(([value]) => value === video[id])) video[id] = options[0][0];
  mark();
}
choices('shape', SHAPES.map(s => [s.id, `${s.name} ${s.id}`]));
choices('quality', QUALITIES.map(q => [q.id, q.name]));
choices('fps', [[30, '30 fps'], [60, '60 fps']]);
choices('format', [['mp4', 'MP4'], ['webm', 'WebM']]);

let estimateRun = 0;
async function updateEstimate() {
  const run = ++estimateRun, codecs = recording ? null : await findCodecs(video, clip).catch(() => null);
  if (run !== estimateRun) return;
  const { width, height } = frameSize(video);
  $('export').disabled = !!exporting || !!recording || !codecs;
  $('estimate').textContent = recording ? 'Press Stop first. You can still change every setting afterwards.'
    : codecs ? `${width} × ${height}, ${CODEC_NAMES[codecs.video]} with ${CODEC_NAMES[codecs.audio]} sound, up to ${size(estimateBytes(video, clip.duration))}`
    : !globalThis.VideoEncoder ? 'This browser cannot make videos. Use Chrome, Edge or the Windows app.'
    : `This device cannot make ${width} × ${height} ${video.format === 'mp4' ? 'MP4' : 'WebM'} videos. Try a lower quality or the other file type.`;
}

/** Where the system has a save dialog, stream straight to disk: a long 4K video may not fit in memory. */
async function pickFile(name) {
  if (isAndroidApp) return createVideo(name);
  if (!globalThis.showSaveFilePicker) return null;
  try {
    const handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Video', accept: { [`video/${video.format}`]: [`.${video.format}`] } }] });
    return {
      name: handle.name,
      writable: await handle.createWritable(),
      discard: async () => { if (!(await handle.getFile()).size) await handle.remove?.(); }, // the dialog made an empty file
    };
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return null; // for example inside a sandboxed frame
  }
}

$('export').onclick = async () => {
  const name = `${clip.name.replace(/[\\/:*?"<>|]/g, '-')} ${video.quality}p.${video.format}`;
  stopPlaying(); notice(); result = null;
  exporting = new AbortController();
  $('bar').value = 0; $('percent').textContent = '0%';
  let file = null;
  try {
    file = await pickFile(name);
    refresh();
    $('progress').scrollIntoView({ block: 'nearest' });
    const { blob } = await exportVideo({
      clip, look: { ...look }, video: { ...video }, writable: file?.writable, signal: exporting.signal,
      onProgress(done, frame) {
        $('bar').value = done; $('percent').textContent = `${Math.floor(done * 100)}%`;
        screenCtx.drawImage(frame, 0, 0, screen.width, screen.height);
      },
    });
    result = { blob, name: file?.name ?? name, uri: file?.uri };
    $('resultText').textContent = blob ? `Your video is ready: ${result.name}, ${size(blob.size)}` : isAndroidApp ? `Saved to ${file.folder} as ${result.name}` : `Saved ${result.name}`;
    $('save').hidden = !blob;
    $('share').hidden = !result.uri;
  } catch (error) {
    await file?.discard?.().catch(() => {});
    if (error.name !== 'AbortError') {
      console.error(error);
      notice(error.name === 'QuotaExceededError' ? 'There is not enough free disk space for this video.' : 'The video could not be finished on this device. Try a lower quality, 30 fps, or the other file type.');
    }
  }
  exporting = null; refresh();
  if (result) $('result').scrollIntoView({ block: 'nearest' });
};
$('share').onclick = () => shareVideo(result).catch(() => notice('Sharing did not open. The video is saved in your gallery.'));
$('cancel').onclick = () => exporting?.abort();

$('save').onclick = async () => {
  if (!result?.blob) return;
  const { blob, name } = result;
  if (globalThis.claude?.use) { // running as a page on claude.ai, where the host does the saving
    try {
      const downloads = await claude.use('downloads');
      if (!downloads) throw { code: 'unavailable' };
      await downloads.save({ filename: name, data: blob });
      $('resultText').textContent = `Saved ${name}`;
    } catch (error) {
      if (error.code !== 'declined') notice(error.code === 'rate_limited' ? 'Another save is still open. Wait a moment and try again.' : error.code === 'too_large' ? 'This file is too large to save here. Try a lower quality.' : 'Saving is not available in this view. Open the page in your browser and try again.');
    }
    return;
  }
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
};

changed(); refresh(); tick();

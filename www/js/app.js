import { sampleClip } from './clip.js';
import { STYLES, draw } from './render.js';
import { colorMixer } from './mixer.js';
import { PALETTES, isLight } from './palettes.js';
import { listen, decode } from './mic.js';
import { NO_EFFECTS, EFFECT_MIXES, FILTERS, MIRRORS, sameEffects } from './effects.js';
import { PLAIN, VOICES, VOICE_KEYS, CLEANUPS, CLEAN_KEYS, LOWEST, SoundChain, applySound, isPlain, sameVoice, sameCleanup } from './sound.js';
import { drawMeter, normalVoice } from './meter.js';
import { isAndroidApp, keepAwake, hideSystemBars, createFile, shareFile } from './android.js';
import { QUALITIES, SHAPES, VIDEO_FORMATS, SOUND_FORMATS, CODEC_NAMES, GIF_SECONDS, frameSize, frameRate, estimateBytes, findCodecs, fileType, exportFile, exportStill } from './export.js';

const $ = id => document.getElementById(id);
const MAX_RECORDING = 30 * 60; // seconds, about 330 MB of samples in memory

// ---- Settings, remembered on this device ----

const { a, b, bg } = PALETTES[0];
const look = { style: 'scope', a, b, bg, gain: 1, window: 40, thickness: 1.2, glow: 1, grid: true, lines: 1, arrange: 'overlap', rainbow: true, clear: false, fade: 'off', fadeSize: 0.4,
  back: 'plain', dim: 0.4, title: '', titlePlace: 'bottom', progress: false, fx: { ...NO_EFFECTS } };
const sound = { ...PLAIN };
const video = { shape: '16:9', quality: 1080, fps: 30, format: 'mp4', clearFormat: 'mov', parts: 'both', audio: 'mp3' };
const onClaude = !!globalThis.claude?.use; // running as a page on claude.ai, where the host does the saving
try {
  const saved = JSON.parse(localStorage.getItem('audiovoice') ?? '{}');
  const take = (target, from) => {
    for (const key in target) {
      if (typeof from?.[key] !== typeof target[key]) continue;
      if (typeof target[key] === 'object') take(target[key], from[key]); else target[key] = from[key];
    }
  };
  take(look, saved.look); take(video, saved.video); take(sound, saved.sound);
} catch { /* storage is unavailable: use the defaults */ }
const remember = () => { try { localStorage.setItem('audiovoice', JSON.stringify({ look: { ...look, photo: undefined }, video, sound })); } catch { /* not essential */ } };

/** What an export makes: one file, or two. Without a background, only some file types can keep the transparency. */
function plan() {
  const format = look.clear ? video.clearFormat : video.format, made = { ...video, format, alpha: look.clear };
  const picture = { kind: 'picture', format }, heard = { kind: 'sound', format: video.audio };
  const files = { both: [format === 'gif' ? picture : { kind: 'both', format }], separate: [picture, heard], picture: [picture], sound: [heard] }[video.parts];
  return { made, files };
}

// ---- State ----

let raw = sampleClip(); // as it was recorded or opened
let clip = raw;         // with the sound effects: what is shown, played and exported
let applying = null;    // AbortController, while the effects are being worked out
let isSample = true;
let position = loudMoment(clip);
let listening = null; // the open microphone: { clip, live, stop, before }
let starting = false;
let playing = null;   // { context, node, startedAt, from }
let exporting = null; // AbortController
let results = [];     // files made by the last export: { blob, name, uri, type }
let dirty = true;
let full = false;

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

const screen = $('screen'), screenCtx = screen.getContext('2d');

function fitScreen() {
  const box = $('bezel'), style = getComputedStyle(box), pad = parseFloat(style.paddingLeft) * 2;
  const { width, height } = full ? { width: box.clientWidth, height: box.clientHeight } : frameSize(video), scale = Math.min((box.clientWidth - pad) / width, (box.clientHeight - pad) / height);
  const w = Math.max(40, width * scale), h = Math.max(40, height * scale), dpr = Math.min(devicePixelRatio || 1, 2, 1920 / Math.max(w, h));
  screen.style.width = `${w}px`; screen.style.height = `${h}px`;
  screen.width = Math.round(w * dpr); screen.height = Math.round(h * dpr);
  const o = $('overview');
  o.width = o.clientWidth * (devicePixelRatio || 1); o.height = o.clientHeight * (devicePixelRatio || 1);
  dirty = true;
}
const resize = new ResizeObserver(fitScreen);
resize.observe($('bezel')); resize.observe($('overview'));
// Upright on a phone the tabs stay in view right below the picture.
new ResizeObserver(([{ target }]) => document.body.style.setProperty('--stage', `${target.offsetHeight}px`)).observe(document.querySelector('.stage'));

/** The sound as it came in, which grows while the microphone is open. */
const heard = () => listening?.raw ?? clip;

function drawOverview() {
  const canvas = $('overview'), ctx = canvas.getContext('2d'), { width: w, height: h } = canvas;
  const clip = heard(), style = getComputedStyle(document.body), level = clip.level(!!listening), bars = Math.max(1, Math.floor(w / (4 * (devicePixelRatio || 1))));
  const done = listening ? 1 : position / (clip.duration || 1);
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
  if (listening) {
    position = clip.duration;
    if (!listening.live) $('liveTime').textContent = clock(position);
    if (!listening.live && position >= MAX_RECORDING) stopListening();
  }
  if (!dirty && !playing && !listening) return;
  dirty = false;
  draw(screenCtx, screen.width, screen.height, clip, position, look, !!listening);
  drawOverview(); showMeter();
  $('seek').value = position / (clip.duration || 1);
  $('time').textContent = listening ? (listening.live ? 'Live' : clock(position)) : `${clock(position)} / ${clock(clip.duration)}`;
}

// ---- Transport ----

function refresh() {
  const busy = !!exporting;
  $('record').disabled = busy || starting;
  const live = !!listening?.live, recording = !!listening && !live;
  $('record').classList.toggle('on', recording);
  $('recordLabel').textContent = recording ? 'Stop' : 'Record';
  $('watch').disabled = busy || starting || recording;
  $('watch').classList.toggle('on', live);
  $('watchLabel').textContent = live ? 'Stop' : 'Live';
  $('watch').setAttribute('aria-label', live ? 'Stop live view' : 'Live view');
  $('live').classList.toggle('view', live);
  $('liveText').textContent = live ? 'Live' : 'Recording';
  $('liveTime').textContent = '';
  $('live').hidden = !listening;
  $('open').disabled = $('play').disabled = $('seek').disabled = busy || !!listening || starting;
  $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('source').textContent = live ? 'Live microphone. Nothing is saved.' : recording ? 'Recording your microphone' : isSample ? 'Sample sound. Press Live or Record.' : clip.name;
  for (const el of document.querySelectorAll('.panel button, .panel input, .panel select')) if (el.id !== 'cancel' && el.role !== 'tab') el.disabled = busy;
  if (!busy) { showLook(); showSound(); }
  $('progress').hidden = !busy;
  $('result').hidden = !results.length || busy;
  updateEstimate();
  keepAwake(!!listening || busy);
  dirty = true;
}

function setClip(next, sample = false) {
  raw = clip = next; isSample = sample; results = []; position = 0;
  notice(); refresh(); drawThumbnails(); hear();
}

/** Work the sound effects into the clip. A newer call replaces one that is still running. */
async function hear() {
  applying?.abort();
  const mine = applying = new AbortController(), note = $('soundNote'), wanted = { ...sound }, source = raw;
  const slow = setTimeout(() => { note.textContent = 'Working on the sound'; updateEstimate(); }, 250);
  try {
    const next = await applySound(source, wanted, mine.signal, done => { if (note.textContent.startsWith('W')) note.textContent = `Working on the sound, ${Math.floor(done * 100)}%`; });
    if (mine !== applying || listening) return;
    const was = playing, share = position / (clip.duration || 1);
    if (was) stopPlaying();
    clip = next; position = Math.min(share, 1) * clip.duration;
    drawThumbnails();
    if (was) play();
  } catch (error) { if (error.name !== 'AbortError') throw error; } finally {
    clearTimeout(slow);
    if (mine === applying) { applying = null; showSound(); dirty = true; updateEstimate(); }
  }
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

/** Open the microphone, to record or only to watch. */
async function startListening(live) {
  if (listening) await stopListening(); // from live view straight into a recording
  stopPlaying(); notice(); starting = true; refresh();
  try {
    const change = rate => { const chain = new SoundChain(rate, 1); return blocks => chain.process(blocks, sound); };
    const session = await listen($('mic').value, live, change);
    applying?.abort();
    session.before = { clip: raw, isSample, share: position / (clip.duration || 1) };
    listening = session; clip = session.clip; isSample = false; results = [];
    session.ended.then(async () => {
      if (listening !== session) return;
      await stopListening();
      notice(live ? 'The microphone was disconnected.' : 'The microphone was disconnected. What you recorded so far is kept.');
    });
    listMicrophones();
  } catch (error) {
    const button = live ? 'Live' : 'Record';
    notice(error.name === 'NotFoundError' ? 'No microphone was found. Connect one, or open an audio file instead.'
      : error.name === 'NotAllowedError' && isAndroidApp ? `AudioVoice may not use the microphone. Allow it in Android Settings, Apps, AudioVoice, Permissions, then press ${button} again.`
      : error.name === 'NotAllowedError' ? `The microphone is blocked here. Allow it for this page and press ${button} again. Inside the Claude phone app it is not available, so open this page in your browser, or open an audio file.`
      : `The microphone could not start (${error.message}). Another app may be using it.`);
  }
  starting = false; refresh();
}

/** End a live view, returning to what was open before, or end a recording and keep it. */
async function stopListening() {
  const session = listening;
  listening = null;
  await session.stop();
  const short = !session.live && clip.duration < 0.2;
  if (session.live || short) {
    setClip(session.before.clip, session.before.isSample);
    position = session.before.share * clip.duration;
    if (short) notice('That recording was too short to use. Press Record, talk, then press Stop.');
    return;
  }
  const at = new Date();
  session.raw.name = `recording ${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}.${String(at.getMinutes()).padStart(2, '0')}`;
  setClip(session.raw);
}

// Android silences the microphone for apps in the background, so stop listening there.
addEventListener('appleft', async () => {
  if (!listening) return;
  const { live } = listening;
  await stopListening();
  notice(live ? 'Live view stopped because you left the app.' : 'Recording stopped because you left the app. What you recorded so far is kept.');
});

async function openFile(file) {
  if (!file || exporting || starting || (listening && !listening.live)) return;
  if (listening) await stopListening();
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

$('record').onclick = () => (listening && !listening.live ? stopListening() : startListening(false));
$('watch').onclick = () => (listening ? stopListening() : startListening(true));
$('mic').onchange = async () => { if (listening?.live) { await stopListening(); startListening(true); } };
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

const groups = {};
const thumbs = STYLES.map(style => {
  if (!groups[style.group]) {
    const heading = document.createElement('h3');
    heading.textContent = style.group;
    groups[style.group] = Object.assign(document.createElement('div'), { className: 'styles' });
    $('styles').append(heading, groups[style.group]);
  }
  const button = document.createElement('button'), canvas = document.createElement('canvas');
  canvas.width = 176; canvas.height = 132;
  button.append(canvas, style.name);
  button.onclick = () => { look.style = style.id; changed(); };
  groups[style.group].append(button);
  return { style, button, canvas };
});
let thumbRun = 0;
async function drawThumbnails() {
  const run = ++thumbRun, t = loudMoment(clip);
  for (const [i, { style, canvas }] of thumbs.entries()) {
    if (i % 4 === 0) await new Promise(requestAnimationFrame); // a few per frame, so playback stays smooth
    if (run !== thumbRun || listening) return;
    draw(canvas.getContext('2d'), canvas.width, canvas.height, clip, t, { ...look, style: style.id, grid: false, clear: false, fx: undefined, back: 'plain', title: '', progress: false, thickness: look.thickness * 2, window: style.id === 'bars' ? look.window / 2 : look.window });
  }
}
for (const p of PALETTES) {
  const button = document.createElement('button');
  button.title = p.name; button.setAttribute('aria-label', p.name); button.dataset.id = p.id;
  button.innerHTML = `<svg viewBox="0 0 34 44" preserveAspectRatio="xMidYMid slice"><rect width="34" height="44" fill="${p.bg}"/><path d="M4 22c4-16 7-16 10 0s6 14 8 0 5-8 8 0" fill="none" stroke="${p.a}" stroke-width="3" stroke-linecap="round"/><circle cx="17" cy="37" r="2.5" fill="${p.b}"/></svg>`;
  button.onclick = () => { Object.assign(look, { a: p.a, b: p.b, bg: p.bg }, p.id === 'greenscreen' && { grid: false }); changed(); };
  $('palettes').append(button);
}
let thumbTimer;
const showColors = colorMixer({ colorA: 'a', colorB: 'b', colorBg: 'bg' }, key => look[key], (key, color) => { look[key] = color; changed(); });
function showLook() {
  for (const { style, button } of thumbs) button.setAttribute('aria-pressed', style.id === look.style);
  for (const button of $('palettes').children) {
    const p = PALETTES.find(x => x.id === button.dataset.id);
    button.setAttribute('aria-pressed', p.a === look.a && p.b === look.b && p.bg === look.bg);
  }
  showColors();
  for (const key of ['gain', 'window', 'thickness', 'glow', 'dim']) $(key).value = look[key];
  if (document.activeElement !== $('title')) $('title').value = look.title;
  $('titlePlace').hidden = !look.title.trim(); $('progressBar').checked = look.progress;
  $('backBox').hidden = look.clear; $('photoBox').hidden = look.back !== 'picture'; $('dimRow').hidden = !look.photo;
  $('photo').textContent = look.photo ? 'Choose another picture' : 'Choose a picture';
  showEffects();
  $('clear').checked = look.clear; $('fadeSize').value = look.fadeSize;
  $('fadeRow').hidden = look.fade === 'off';
  // Without a background there is nothing to draw the grid on. Full screen has no checkerboard, so it keeps the color.
  $('grid').disabled = look.clear;
  $('format').hidden = look.clear; $('clearFormat').hidden = !look.clear;
  screen.classList.toggle('clear', look.clear); screen.classList.toggle('light', isLight(look.bg));
  document.body.style.setProperty('--backdrop', look.bg);
  $('clearNote').hidden = !look.clear;
  $('grid').checked = look.grid && !look.clear; $('rainbow').checked = look.rainbow;
  const splits = !!STYLES.find(style => style.id === look.style)?.lines;
  for (const el of document.querySelectorAll('#lines button')) el.disabled = !splits;
  for (const el of document.querySelectorAll('#arrange button, #rainbow')) el.disabled = !splits || look.lines === 1;
  $('linesNote').textContent = !splits ? 'This style shows the whole sound at once. Most styles under Lines, and Ring, Orbit, Flower and Spiral, can be split.'
    : look.lines === 1 ? 'Shows bass, middle and treble as lines of their own, for music or several voices.'
    : 'From bass to treble. Quiet ranges are drawn larger so you can read them.';
}
function changed() {
  showLook();
  clearTimeout(thumbTimer); thumbTimer = setTimeout(drawThumbnails, 120);
  forget(); remember(); updateEstimate(); dirty = true;
}
/** What was made before no longer matches the settings. */
function forget() { results = []; $('result').hidden = true; }
for (const key of ['gain', 'window', 'thickness', 'glow', 'fadeSize', 'dim']) $(key).oninput = e => { look[key] = +e.target.value; changed(); };
for (const key of ['grid', 'rainbow', 'clear']) $(key).onchange = e => { look[key] = e.target.checked; changed(); };

$('title').oninput = e => { look.title = e.target.value; changed(); };
$('progressBar').onchange = e => { look.progress = e.target.checked; changed(); };
$('photo').onclick = () => $('photoFile').click();
$('photoFile').onchange = async e => {
  const [file] = e.target.files; e.target.value = '';
  if (!file) return;
  try { look.photo = await createImageBitmap(file); notice(); changed(); }
  catch { notice(`${file.name} could not be opened as a picture. JPG, PNG, WebP and GIF files work.`); }
};

// ---- Tabs ----

const tabs = [...$('tabs').children];
function openTab(tab, focus) {
  for (const each of tabs) {
    const on = each === tab;
    each.setAttribute('aria-selected', on); each.tabIndex = on ? 0 : -1;
    $(each.getAttribute('aria-controls')).hidden = !on;
  }
  dirty = true;
  if (focus) tab.focus();
  const panel = document.querySelector('.panel');
  panel.scrollTop = 0;
  if (getComputedStyle(panel).overflowY === 'visible') scrollTo(0, 0); // on a phone the page itself scrolls
}
for (const tab of tabs) tab.onclick = () => openTab(tab);
$('tabs').onkeydown = e => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (step) { e.preventDefault(); openTab(tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length], true); }
};
openTab(tabs[0]);

// ---- Effects and sound ----

/** A row of ready-made choices. Returns a function that marks the ones in use. */
function chips(id, list, isOn, choose) {
  const buttons = list.map(item => {
    const button = Object.assign(document.createElement('button'), { textContent: item.name });
    button.onclick = () => choose(item);
    $(id).append(button);
    return button;
  });
  return () => buttons.forEach((button, i) => button.setAttribute('aria-pressed', isOn(list[i])));
}
/** Sliders for the keys of an object. */
function knobs(id, list, target, after) {
  const inputs = list.map(([key, name, min = 0, max = 1, step = 0.01]) => {
    const label = Object.assign(document.createElement('label'), { className: 'knob', textContent: `${name} ` });
    const input = Object.assign(document.createElement('input'), { type: 'range', id: key, min, max, step });
    input.oninput = () => { target[key] = +input.value; after(); };
    label.append(input); $(id).append(label);
    return [key, input];
  });
  return () => { for (const [key, input] of inputs) input.value = target[key]; };
}

const markMixes = chips('mixes', EFFECT_MIXES, mix => sameEffects(mix, look.fx), mix => { for (const key in NO_EFFECTS) look.fx[key] = mix[key]; markMirror(); changed(); });
const markFilters = chips('filters', FILTERS.map(([id, name]) => ({ id, name })), ({ id }) => look.fx.filter === id, ({ id }) => { look.fx.filter = id; changed(); });
const markFx = knobs('fxKnobs', [
  ['trails', 'Trails'], ['depth', 'Depth'], ['beat', 'Beat zoom'], ['shake', 'Shake'], ['spin', 'Spin', -1, 1], ['split', 'Color split'], ['glitch', 'Glitch'], ['pixels', 'Pixels'],
  ['bloom', 'Bloom'], ['blur', 'Blur'], ['cycle', 'Color cycle'], ['scan', 'Scan lines'], ['grain', 'Grain'], ['vignette', 'Dark corners'],
], look.fx, () => changed());
function showEffects() { markMixes(); markFilters(); markFx(); }

let soundTimer;
function soundChanged() {
  showSound(); remember(); forget();
  if (listening) return; // the microphone takes the new settings by itself
  clearTimeout(soundTimer); soundTimer = setTimeout(hear, 120);
}
const markVoices = chips('voices', VOICES, voice => sameVoice(voice, sound), voice => { for (const key of VOICE_KEYS) sound[key] = voice[key]; soundChanged(); });
const markCleanups = chips('cleanups', CLEANUPS, way => sameCleanup(way, sound), way => { for (const key of CLEAN_KEYS) sound[key] = way[key]; soundChanged(); });
const markClean = knobs('cleanKnobs', [['lift', 'Raise quiet'], ['pop', 'Pop filter'], ['hiss', 'Sharp S'], ['rumble', 'Less rumble']], sound, soundChanged);
const markSound = knobs('soundKnobs', [
  ['pitch', 'Pitch', -12, 12, 1], ['speed', 'Speed', 0.5, 2, 0.05], ['bass', 'Bass', -24, 12, 1], ['treble', 'Treble', -24, 12, 1], ['echo', 'Echo'], ['room', 'Room'],
  ['robot', 'Robot'], ['phone', 'Phone'], ['drive', 'Distortion'], ['chorus', 'Chorus'], ['tremolo', 'Tremble'], ['even', 'Even loudness'],
], sound, soundChanged);
function showSound() {
  markVoices(); markSound(); markCleanups(); markClean(); $('floor').value = sound.floor; $('reverse').checked = sound.reverse;
  $('soundNote').textContent = listening?.live ? 'Live view shows these effects. Speed and backwards need a recording.'
    : listening ? 'Your recording stays untouched. Changes are heard once you press Stop.'
    : isPlain(sound) ? 'Press play to hear a voice. Your recording itself stays untouched.' : 'Heard when you play, and in everything you export. Your recording itself stays untouched.';
}
/** The sensitivity bar. It reads the sound before any effects, so it stays still when they change. */
function showMeter() {
  if ($('sound').hidden) return;
  const source = listening?.raw ?? raw, { peaks } = source, at = (sound.reverse && !listening ? clip.duration - position : position) * (listening ? 1 : sound.speed);
  const level = listening ? Math.max(peaks.at(-1) ?? 0, source.blockPeak) : peaks[Math.min(peaks.length - 1, Math.floor(at * 20))] ?? 0;
  const range = normalVoice(source, !!listening), { floor } = sound, db = v => `${Math.round(v)} dB`.replace('-', '−');
  drawMeter($('meter'), { level, range, floor });
  const what = range ? `Your normal voice is the blue field, ${db(range.low)} to ${db(range.high)}.`.replace('Your', isSample ? 'The sample' : 'Your').replace('sample normal', 'sample')
    : listening ? 'Talk for a few seconds, with short pauses, to see where your normal voice sits.' : 'No clear voice was found in this sound.';
  const text = `${what} ${floor > LOWEST ? `Anything quieter than ${db(floor)} is left out.` : 'Drag the red line right to leave out quiet noise.'}${isSample && !listening ? ' Press Live to see your own.' : ''}`;
  if ($('meterText').textContent !== text) $('meterText').textContent = text;
  $('floor').setAttribute('aria-valuetext', floor > LOWEST ? db(floor) : 'Off');
  $('autoFloor').disabled = !range || !!exporting;
}
$('floor').oninput = e => { sound.floor = +e.target.value; dirty = true; soundChanged(); };
$('autoFloor').onclick = () => { const range = normalVoice(listening?.raw ?? raw, !!listening); if (range) { sound.floor = range.floor; dirty = true; soundChanged(); } };
$('reverse').onchange = e => { sound.reverse = e.target.checked; soundChanged(); };

// ---- Export ----

function choices(id, options, target = video, after = () => { forget(); remember(); fitScreen(); updateEstimate(); }) {
  const box = $(id), buttons = options.map(([value, label]) => {
    const button = document.createElement('button');
    button.textContent = label; button.setAttribute('role', 'radio');
    button.onclick = () => { target[id] = value; mark(); after(); };
    box.append(button);
    return [value, button];
  });
  const mark = () => buttons.forEach(([value, button]) => {
    button.setAttribute('aria-checked', value === target[id]); button.tabIndex = value === target[id] ? 0 : -1;
  });
  box.onkeydown = e => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const [, next] = buttons[(buttons.findIndex(([v]) => v === target[id]) + step + buttons.length) % buttons.length];
    next.click(); next.focus();
  };
  if (!options.some(([value]) => value === target[id])) target[id] = options[0][0];
  mark();
  return mark;
}
choices('lines', [[1, 'Off'], [3, '3 lines'], [5, '5 lines'], [8, '8 lines']], look, () => changed());
choices('arrange', [['overlap', 'Overlapping'], ['separate', 'Separate']], look, () => changed());
choices('fade', [['off', 'None'], ['sides', 'Sides'], ['round', 'Round']], look, () => changed());
choices('shape', SHAPES.map(s => [s.id, `${s.name} ${s.id}`]));
choices('quality', QUALITIES.map(q => [q.id, q.name]));
choices('fps', [[30, '30 fps'], [60, '60 fps']]);
const markMirror = choices('mirror', MIRRORS, look.fx, () => changed());
choices('back', [['plain', 'Plain'], ['fade', 'Fade'], ['glow', 'Glow'], ['picture', 'Picture']], look, () => changed());
choices('titlePlace', [['top', 'Top'], ['bottom', 'Bottom']], look, () => changed());
choices('parts', [['both', 'Together'], ['separate', 'Separate files'], ['picture', 'Only picture'], ['sound', 'Only sound']]);
// claude.ai does not hand over every kind of file.
choices('format', onClaude ? VIDEO_FORMATS.filter(([id]) => id !== 'mov' && id !== 'mkv') : VIDEO_FORMATS);
choices('clearFormat', onClaude ? [['webm', 'WebM']] : [['mov', 'MOV'], ['webm', 'WebM']]);
choices('audio', onClaude ? SOUND_FORMATS.filter(([id]) => id === 'mp3' || id === 'wav') : SOUND_FORMATS);

const FORMAT_NAMES = Object.fromEntries([...VIDEO_FORMATS, ...SOUND_FORMATS]);
const shared = (files, kind) => files.some(file => file.kind === kind || file.kind === 'both');

let estimateRun = 0;
async function updateEstimate() {
  const run = ++estimateRun, { made, files } = plan();
  $('videoBox').hidden = video.parts === 'sound'; $('audioBox').hidden = !files.some(file => file.kind === 'sound');
  const codecs = listening ? [] : await Promise.all(files.map(({ kind, format }) => findCodecs(kind, format, made, clip).catch(() => null)));
  if (run !== estimateRun) return;
  const note = !shared(files, 'picture') ? '' : made.format === 'gif' ? `A GIF has no sound${clip.duration > GIF_SECONDS ? ` and holds the first ${GIF_SECONDS} seconds` : ''}. Every chat and website plays it.`
    : !made.alpha ? ''
    : made.format === 'mov' ? 'For editing programs such as Premiere Pro, After Effects, DaVinci Resolve and Final Cut. The files are large. If yours shows black instead, export an MP4 in the Green screen colors and remove the green there.'
    : `For OBS, websites and other programs that read transparent WebM. Many editing programs show it on black. ${onClaude ? 'The Windows and Android apps can make MOV files for those.' : 'Use MOV there.'}`;
  $('formatNote').hidden = !note; $('formatNote').textContent = note;
  const fails = files.find((file, i) => !codecs[i]);
  $('export').disabled = !!exporting || !!listening || !!fails || !!applying;
  $('still').disabled = !!exporting || !!listening || starting;
  $('export').textContent = files.length > 1 ? 'Export 2 files' : files[0].kind === 'sound' ? 'Export sound' : 'Export video';
  const describe = ({ kind, format }, i) => {
    const { width, height } = frameSize({ ...made, format }), found = codecs[i];
    const what = [kind !== 'sound' && `${width} × ${height}`, kind !== 'sound' && found.video && CODEC_NAMES[found.video], format === 'gif' && `${frameRate(made)} pictures a second`].filter(Boolean).join(', ');
    const heard = found.audio && (kind === 'both' ? ` with ${CODEC_NAMES[found.audio]} sound` : CODEC_NAMES[found.audio] === FORMAT_NAMES[format] ? '' : `, ${CODEC_NAMES[found.audio]}`);
    return `${FORMAT_NAMES[format]}${what && `: ${what}`}${heard || ''}, up to ${size(estimateBytes(kind, format, made, clip))}`;
  };
  $('estimate').textContent = listening?.live ? 'Live view is not saved. To make a video, press Record.'
    : listening ? 'Press Stop first. You can still change every setting afterwards.'
    : applying ? 'The sound effects are being worked out.'
    : !fails ? files.map(describe).join('. ')
    : !globalThis.VideoEncoder ? 'This browser cannot make videos. Use Chrome, Edge or the Windows app.'
    : fails.kind === 'sound' ? `This device cannot make ${FORMAT_NAMES[fails.format]} files. Try MP3 or WAV.`
    : `This device cannot make ${FORMAT_NAMES[fails.format]} videos in this size. Try a lower quality or another format.`;
}

const safeName = name => name.replace(/[\\/:*?"<>|]/g, '-');
const nameOf = ({ kind, format }, made) => safeName(kind === 'sound' ? `${clip.name}.${format}` : `${clip.name} ${made.quality}p${made.alpha ? ' no background' : ''}.${format}`);

/** A file on disk, written while it is made: a long 4K video may not fit in memory. */
async function diskFile(handle) {
  return {
    name: handle.name,
    writable: await handle.createWritable(),
    discard: async () => { if (!(await handle.getFile()).size) await handle.remove?.(); }, // it was made empty
  };
}
async function freeName(folder, name) {
  const [, stem, end] = /^(.*)(\.[^.]+)$/.exec(name);
  for (let n = 1; ; n++) {
    const next = n === 1 ? name : `${stem} (${n})${end}`;
    try { await folder.getFileHandle(next); } catch (error) { if (error.name === 'NotFoundError') return next; }
  }
}
/**
 * Ask where the files go: a file dialog for one, a folder for two. Returns one function per file, which opens it
 * when its turn comes, or nothing where files are handed over afterwards.
 */
async function choosePlaces(names, formats) {
  if (isAndroidApp) return names.map((name, i) => () => createFile(name, fileType(formats[i])));
  try {
    if (names.length > 1) {
      if (!globalThis.showDirectoryPicker) return [];
      const folder = await showDirectoryPicker({ mode: 'readwrite' });
      return names.map(name => async () => diskFile(await folder.getFileHandle(await freeName(folder, name), { create: true })));
    }
    if (!globalThis.showSaveFilePicker) return [];
    const handle = await showSaveFilePicker({ suggestedName: names[0], types: [{ description: FORMAT_NAMES[formats[0]] ?? 'Picture', accept: { [fileType(formats[0])]: [`.${formats[0]}`] } }] });
    return [() => diskFile(handle)];
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return []; // for example inside a sandboxed frame
  }
}

/** @param jobs  what to make: { name, format, label, run(writable, onProgress) => blob or null } */
async function makeFiles(jobs) {
  setFull(false); stopPlaying(); notice(); results = [];
  exporting = new AbortController();
  $('bar').value = 0; $('percent').textContent = '0%';
  let file = null;
  try {
    const places = await choosePlaces(jobs.map(job => job.name), jobs.map(job => job.format));
    refresh();
    $('progress').scrollIntoView({ block: 'nearest' });
    for (const [i, { name, format, label, run }] of jobs.entries()) {
      file = await places[i]?.() ?? null;
      // The picture takes nearly all of the time.
      const from = i ? 0.95 : 0, to = i || jobs.length === 1 ? 1 : 0.95;
      const blob = await run(file?.writable, (done, frame) => {
        const all = from + done * (to - from);
        $('bar').value = all; $('percent').textContent = `${Math.floor(all * 100)}%`;
        if (!frame) return;
        screenCtx.clearRect(0, 0, screen.width, screen.height);
        screenCtx.drawImage(frame, 0, 0, screen.width, screen.height);
      });
      results.push({ blob, name: file?.name ?? name, uri: file?.uri, type: fileType(format), folder: file?.folder, label });
      file = null;
    }
  } catch (error) {
    await file?.discard?.().catch(() => {});
    if (error.name !== 'AbortError') {
      console.error(error);
      notice(error.name === 'QuotaExceededError' ? 'There is not enough free disk space for this file.' : 'The file could not be finished on this device. Try a lower quality, 30 fps, or another format.');
    }
  }
  exporting = null; showResults(); refresh();
  if (results.length) $('result').scrollIntoView({ block: 'nearest' });
}

function showResults() {
  $('resultText').textContent = results.map(({ blob, name, folder }) => (blob ? `Ready: ${name}, ${size(blob.size)}` : folder ? `Saved to ${folder} as ${name}` : `Saved ${name}`)).join('. ');
  $('resultButtons').replaceChildren(...results.filter(file => file.blob || file.uri).map(file => {
    const button = Object.assign(document.createElement('button'), { className: 'export', textContent: `${file.blob ? 'Save' : 'Share'} ${file.label}` });
    button.onclick = () => (file.blob ? save(file) : shareFile(file).catch(() => notice('Sharing did not open. The file is saved on your phone.')));
    return button;
  }));
}

$('export').onclick = () => {
  const { made, files } = plan(), frozen = { ...look, fx: { ...look.fx } };
  return makeFiles(files.map(({ kind, format }) => ({
    name: nameOf({ kind, format }, made), format, label: kind === 'sound' ? 'sound' : format === 'gif' ? 'GIF' : 'video',
    run: async (writable, onProgress) => (await exportFile({ kind, format, clip, look: frozen, video: made, writable, signal: exporting.signal, onProgress })).blob,
  })));
};
$('still').onclick = () => {
  const { made } = plan(), t = position, frozen = { ...look, fx: { ...look.fx } };
  return makeFiles([{
    name: safeName(`${clip.name} ${clock(t).replace(':', '.')}.png`), format: 'png', label: 'picture',
    run: async writable => {
      const blob = await exportStill({ clip, look: frozen, video: { ...made, format: 'png' }, t });
      if (!writable) return blob;
      const file = writable.getWriter();
      await file.write({ type: 'write', position: 0, data: new Uint8Array(await blob.arrayBuffer()) });
      await file.close();
      return null;
    },
  }]);
};
$('cancel').onclick = () => exporting?.abort();

async function save({ blob, name }) {
  if (onClaude) {
    try {
      const downloads = await claude.use('downloads');
      if (!downloads) throw { code: 'unavailable' };
      await downloads.save({ filename: name, data: blob });
    } catch (error) {
      if (error.code !== 'declined') notice(error.code === 'rate_limited' ? 'Another save is still open. Wait a moment and try again.' : error.code === 'too_large' ? 'This file is too large to save here. Try a lower quality.' : 'Saving is not available in this view. Open the page in your browser and try again.');
    }
    return;
  }
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// ---- Full screen ----

let idleTimer;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  if (full) idleTimer = setTimeout(() => document.body.classList.add('idle'), 2500);
}
function setFull(on) {
  if (on === full) return;
  full = on;
  document.body.classList.toggle('full', on);
  $('full').setAttribute('aria-pressed', on); $('full').setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
  $('fullIcon').setAttribute('d', on ? 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5' : 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5');
  hideSystemBars(on);
  // Where the browser refuses, the picture still fills the window.
  if (!isAndroidApp && on) document.documentElement.requestFullscreen?.().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  wake(); fitScreen();
}
$('full').onclick = () => setFull(!full);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setFull(false); });
addEventListener('leavefullscreen', () => setFull(false));
for (const type of ['pointermove', 'pointerdown', 'keydown']) addEventListener(type, wake);
addEventListener('keydown', e => {
  if (e.key === 'Escape') setFull(false);
  if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest('input, select')) setFull(!full);
});

changed(); showSound(); refresh(); tick(); hear();

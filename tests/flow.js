// The user journeys, driven through the real interface. Shared by the browser and desktop tests.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const OUT = path.join(__dirname, '..', 'test-output');
fs.mkdirSync(OUT, { recursive: true });

/** Silence for one second, then a tone: shows whether picture and sound line up. */
function writeWav(name, { rate = 44100, channels = 2, seconds = 2, from = 1 } = {}) {
  const n = rate * seconds, data = Buffer.alloc(44 + n * channels * 2);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(channels, 22); data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * channels * 2, 28); data.writeUInt16LE(channels * 2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(n * channels * 2, 40);
  for (let i = from * rate; i < n; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(Math.sin(2 * Math.PI * (c ? 330 : 220) * i / rate) * 16000, 44 + (i * channels + c) * 2);
  const file = path.join(OUT, name);
  fs.writeFileSync(file, data);
  return file;
}

const run = (tool, args) => { const r = spawnSync(tool, args, { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout + r.stderr; };
function probe(file) {
  const seen = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' });
  assert.equal(seen.status, 0, seen.stderr);
  if (seen.stderr) console.log(`ffprobe on ${path.basename(file)}: ${seen.stderr}`);
  const { streams, format } = JSON.parse(seen.stdout);
  const v = streams.find(s => s.codec_type === 'video'), a = streams.find(s => s.codec_type === 'audio');
  const info = { ...(v && { video: v.codec_name, size: `${v.width}x${v.height}`, frames: +v.nb_read_packets }), ...(a && { audio: a.codec_name, channels: a.channels }), seconds: +format.duration, bytes: +format.size };
  console.log(path.basename(file), JSON.stringify(info));
  run('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']); // every frame must decode
  return info;
}
const near = (x, y, by, what) => assert.ok(Math.abs(x - y) <= by, `${what}: ${x}, expected ${y}`);

/** Bring the tab with this control to the front. */
const reveal = (page, selector) => page.evaluate(selector => {
  const tab = document.querySelector(selector).closest('[role=tabpanel]');
  if (tab?.hidden) document.getElementById(tab.getAttribute('aria-labelledby')).click();
}, selector);
/** Pick options by their text, wherever they are. Of two with the same text, the one that is in use counts. */
const choose = async (page, options) => {
  for (const name of options) {
    const missing = await page.evaluate(name => {
      const button = [...document.querySelectorAll('[role=radio]')].find(b => b.textContent === name && !b.parentElement.hidden && !b.disabled);
      if (!button) return true;
      const tab = button.closest('[role=tabpanel]');
      if (tab.hidden) document.getElementById(tab.getAttribute('aria-labelledby')).click();
    }, name);
    assert.ok(!missing, `no option ${name}`);
    await page.getByRole('radio', { name, exact: true }).first().click();
  }
};
const style = async (page, name) => { await reveal(page, '#styles'); await page.locator('#styles').getByRole('button', { name, exact: true }).click(); };

/** Export with the current settings and fetch the file that Save would hand over. */
async function exportTo(page, name) {
  await page.evaluate(() => { delete globalThis.showSaveFilePicker; globalThis.showSaveFilePicker = undefined; globalThis.showDirectoryPicker = undefined; });
  const started = Date.now();
  await reveal(page, '#export');
  await page.waitForFunction(() => !document.getElementById('export').disabled, null, { timeout: 20000 });
  await page.click('#export');
  await page.waitForSelector('#result:not([hidden]), #notice:not([hidden])', { timeout: 300000 });
  assert.equal(await page.isVisible('#result'), true, await page.textContent('#notice'));
  await page.evaluate(() => {
    globalThis.kept ??= URL.createObjectURL;
    URL.createObjectURL = blob => { globalThis.savedBlob = blob; return kept.call(URL, new Blob([])); };
    HTMLAnchorElement.prototype.click = () => {};
  });
  const files = [], buttons = page.locator('#resultButtons button');
  for (let i = 0; i < await buttons.count(); i++) {
    await buttons.nth(i).click();
    const data = await page.evaluate(() => new Promise(done => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.readAsDataURL(savedBlob); }));
    const file = path.join(OUT, i ? name.replace(/\.\w+$/, '.second') : name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    files.push(file);
  }
  await page.evaluate(() => { URL.createObjectURL = kept; }); // the encoders start their workers with it
  console.log(`exported ${name} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return files.length > 1 ? files : files[0];
}

/** Text that is cut off, controls outside the page or too small to hit, and system dialogs the app cannot lay out. */
const layoutProblems = page => page.evaluate(() => {
  const found = [], root = document.documentElement;
  if (root.scrollWidth > innerWidth) found.push(`page is ${root.scrollWidth} wide in ${innerWidth}`);
  if (document.querySelector('input[type=color]')) found.push('uses the color dialog of the system');
  if (innerWidth < 1000 && !document.body.classList.contains('full')) {
    const stage = document.querySelector('.stage'), box = stage.getBoundingClientRect();
    if (getComputedStyle(stage).position === 'sticky' && innerHeight - box.height < 190) found.push(`only ${Math.round(innerHeight - box.height)} px left for the controls`);
  }
  for (const e of document.querySelectorAll('button, p, h1, h3, legend, label, output')) {
    if (!e.offsetParent) continue;
    const box = e.getBoundingClientRect(), name = e.id || e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30);
    if (e.clientWidth && (e.scrollWidth > e.clientWidth + 1 || (e.id === 'source' && e.scrollHeight > e.clientHeight + 2))) found.push(`cut off: ${name}`);
    if (box.left < -1 || box.right > innerWidth + 1) found.push(`outside: ${name}`);
    if (e.tagName === 'BUTTON' && (box.width < 40 || box.height < 40)) found.push(`too small: ${name}, ${Math.round(box.width)} x ${Math.round(box.height)}`);
  }
  return found;
});

module.exports = { reveal, style, layoutProblems, OUT, assert, run, writeWav, probe, near, choose, exportTo };

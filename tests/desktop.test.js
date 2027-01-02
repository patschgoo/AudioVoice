// Drives the desktop app: the source tree by default, or a packaged one given in APP_EXE.
const { _electron } = require('playwright-core');
const path = require('node:path');
const { OUT, assert, writeWav, probe, choose, exportTo, reveal, style } = require('./flow.js');

(async () => {
  const mic = writeWav('desktop-mic.wav', { rate: 48000, channels: 1, from: 0 });
  const flags = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`];
  if (process.platform === 'linux') flags.push('--no-sandbox'); // containers run as root
  const app = await _electron.launch(process.env.APP_EXE
    ? { executablePath: process.env.APP_EXE, args: flags }
    : { executablePath: require('electron'), args: [path.join(__dirname, '..'), ...flags] });
  const page = await app.firstWindow(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await page.waitForSelector('#styles button');
  await page.evaluate(() => localStorage.clear()); // the settings of an earlier run
  await page.reload();
  await page.waitForSelector('#styles button');

  await page.click('#record');
  await page.waitForSelector('#live:not([hidden])');
  await page.waitForTimeout(2000);
  await page.click('#record');
  await page.waitForSelector('#live', { state: 'hidden' });
  await style(page, 'Silk');
  await choose(page, ['4K', '30 fps', 'MP4', 'Wide 16:9']);
  await page.waitForTimeout(500);
  console.log(await page.textContent('#estimate'));
  await page.screenshot({ path: path.join(OUT, `desktop-${process.platform}.png`) });
  const info = probe(await exportTo(page, `desktop-${process.platform}.mp4`));
  assert.equal(info.size, '3840x2160');
  assert.equal(info.video, 'h264');
  if (process.platform === 'win32') assert.equal(info.audio, 'aac');
  assert.ok(info.seconds > 1.5, `recorded ${info.seconds} s`);
  // The transparent format is made by WebAssembly in threads, which the app's own security policy has to allow.
  await reveal(page, '#clear'); await page.check('#clear');
  await choose(page, ['720p', 'MOV']);
  const clear = probe(await exportTo(page, `desktop-${process.platform}.mov`));
  assert.deepEqual([clear.video, clear.audio, clear.size], ['prores', 'pcm_s16le', '1280x720']);
  assert.deepEqual(errors, []);
  await app.close();
  console.log('desktop: all passed');
})().catch(e => { console.error(e); process.exit(1); });

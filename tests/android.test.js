// Drives the installed app on a connected phone or emulator, over adb.
const { _android } = require('playwright-core');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { OUT, assert, writeWav, probe, choose, layoutProblems } = require('./flow.js');

const PKG = 'io.github.patschgoo.audiovoice.test', FOLDER = '/sdcard/Movies/AudioVoice';
const APK = process.env.APK || 'android/app/build/outputs/apk/debug/app-debug.apk';
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const wait = ms => new Promise(done => setTimeout(done, ms));
const shot = name => fs.writeFileSync(`${OUT}/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 28 }));

/** Tap a system button, such as the one in the permission dialog. */
async function tap(pattern) {
  for (let i = 0; i < 20; i++) {
    let screen = '';
    try { adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml'); screen = adb('shell', 'cat', '/sdcard/ui.xml'); } catch { /* screen still moving */ }
    const node = screen.match(/<node [^>]*>/g)?.find(n => pattern.test(n));
    if (node) {
      const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
      adb('shell', 'input', 'tap', String((x1 + x2) / 2 | 0), String((y1 + y2) / 2 | 0));
      return;
    }
    await wait(500);
  }
  shot('android-no-button');
  throw new Error(`No button matches ${pattern}`);
}

// A stuck emulator must not hold the build for its full time limit.
setTimeout(() => { console.error('Gave up after 15 minutes'); process.exit(1); }, 15 * 60000).unref();

(async () => {
  const wav = fs.readFileSync(writeWav('android.wav', { seconds: 0.5, from: 0 })).toString('base64');
  adb('install', '-r', APK);
  adb('shell', 'rm', '-rf', FOLDER);
  // Android explains full screen once with a dialog of its own, which would take the Back key.
  adb('shell', 'settings', 'put', 'secure', 'immersive_mode_confirmations', 'confirmed');
  // Large system text and a phone set to German, as a phone in use may well be.
  adb('shell', 'settings', 'put', 'system', 'font_scale', '1.3');
  adb('shell', 'cmd', 'locale', 'set-app-locales', PKG, '--locales', 'de-DE');
  const [device] = await _android.devices();
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/io.github.patschgoo.audiovoice.MainActivity`);
  const page = await (await device.webView({ pkg: PKG })).page(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await page.waitForSelector('#styles button');
  console.log(await page.evaluate(() => navigator.userAgent));

  const exported = async name => {
    await page.click('#export');
    await page.waitForSelector('#result:not([hidden]), #notice:not([hidden])', { timeout: 300000 });
    assert.equal(await page.isVisible('#result'), true, await page.textContent('#notice'));
    const text = await page.textContent('#resultText'), file = /^Saved to Movies\/AudioVoice as (.+)$/.exec(text)?.[1];
    assert.ok(file, text);
    adb('pull', `${FOLDER}/${file}`, `${OUT}/${name}`);
    return probe(`${OUT}/${name}`);
  };

  // An emulator draws and encodes without a graphics chip, so give it the lightest picture.
  await page.evaluate(() => {
    const glow = document.getElementById('glow');
    glow.value = 0; glow.dispatchEvent(new Event('input'));
    [...document.querySelectorAll('#styles button')].find(b => b.textContent === 'Voice bars').click();
  });

  // Record through the real permission dialog.
  shot('android-start');
  const started = page.click('#record');
  await tap(/permission_allow_foreground_only_button/);
  await started;
  await page.waitForSelector('#live:not([hidden])', { timeout: 15000 });
  await wait(1500);
  shot('android-recording');
  await page.evaluate(() => document.getElementById('record').click()); // a driven tap takes seconds on an emulator
  await page.waitForSelector('#live', { state: 'hidden' });
  assert.equal(await page.isVisible('#notice'), false, await page.textContent('#notice'));
  await choose(page, ['720p', '30 fps', 'MP4', 'Tall 9:16']);
  await wait(500);
  const live = await exported('android-live.mp4');
  // Phones encode H.264 in hardware. An emulator has no such encoder, and the app falls back to VP9.
  assert.match(live.video, /^(h264|vp9)$/); assert.equal(live.size, '720x1280'); assert.equal(live.audio, 'aac');
  assert.ok(live.seconds > 1.5, `recorded ${live.seconds} s`);
  shot('android-saved');

  // Open a file, then export it at every quality this device can encode.
  await page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0)), files = new DataTransfer();
    files.items.add(new File([bytes], 'tone.wav', { type: 'audio/wav' }));
    const input = document.getElementById('file');
    input.files = files.files; input.dispatchEvent(new Event('change'));
  }, wav);
  await page.waitForFunction(() => document.getElementById('source').textContent === 'tone');
  await choose(page, ['Wide 16:9']);
  for (const [quality, size] of [['1080p', '1920x1080'], ['4K', '3840x2160']]) {
    await choose(page, [quality]);
    await wait(700);
    if (await page.isDisabled('#export')) { console.log(`${quality}: ${await page.textContent('#estimate')}`); continue; }
    const info = await exported(`android-${quality}.mp4`);
    assert.equal(info.size, size); assert.equal(info.frames, 15);
  }

  // Without a background, as MOV and WebM.
  await choose(page, ['720p']);
  await page.evaluate(() => document.getElementById('clear').click());
  for (const [format, codec] of [['MOV', 'prores'], ['WebM', 'vp9']]) {
    await choose(page, [format]);
    await wait(700);
    const info = await exported(`android-clear.${format.toLowerCase()}`);
    assert.equal(info.video, codec); assert.equal(info.size, '1280x720'); assert.equal(info.frames, 15);
  }
  await page.evaluate(() => document.getElementById('clear').click());

  // Cancel leaves nothing behind in the gallery.
  const before = adb('shell', 'ls', '-A', FOLDER);
  await choose(page, ['4K']);
  await wait(700);
  await page.click('#export'); await page.click('#cancel');
  await page.waitForSelector('#progress', { state: 'hidden' });
  await wait(500);
  assert.equal(adb('shell', 'ls', '-A', FOLDER), before);

  // Live view runs, and leaves nothing behind.
  await page.evaluate(() => document.getElementById('watch').click());
  await page.waitForSelector('#live.view:not([hidden])', { timeout: 15000 });
  await wait(1500);
  await page.evaluate(() => document.getElementById('watch').click());
  await page.waitForSelector('#live', { state: 'hidden' });
  assert.equal(await page.textContent('#source'), 'tone');

  // Nothing is cut off, upright or sideways.
  console.log(await page.evaluate(() => `${innerWidth} x ${innerHeight}, ${navigator.language}, body text ${getComputedStyle(document.getElementById('source')).fontSize}`));
  await page.evaluate(() => document.getElementById('colorA').click());
  assert.deepEqual(await layoutProblems(page), []);
  shot('android-upright');
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '1');
  await page.waitForFunction(() => innerWidth > innerHeight);
  await wait(1500);
  console.log(await page.evaluate(() => `${innerWidth} x ${innerHeight}`));
  assert.deepEqual(await layoutProblems(page), []);
  shot('android-sideways');
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '0');
  await page.waitForFunction(() => innerWidth < innerHeight);
  await page.evaluate(() => document.getElementById('mixerDone').click());

  // Full screen hides the system bars, and Back leaves it but not the app.
  await page.evaluate(() => document.getElementById('full').click());
  await wait(2500);
  assert.equal(await page.evaluate(() => { const r = document.getElementById('screen').getBoundingClientRect(); return Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2; }), true);
  assert.match(adb('shell', 'dumpsys window | grep -E "type=statusBars.*visible="'), /visible=false/);
  console.log(adb('shell', 'dumpsys window | grep -E "mCurrentFocus"'));
  adb('shell', 'input', 'keyevent', 'BACK');
  for (let i = 0; i < 20 && await page.evaluate(() => document.body.classList.contains('full')); i++) await wait(500);
  assert.equal(await page.evaluate(() => document.body.classList.contains('full')), false);

  // Leaving with Back during a recording keeps the take.
  await page.click('#record');
  await page.waitForSelector('#live:not([hidden])');
  await wait(1500);
  adb('shell', 'input', 'keyevent', 'BACK');
  // A slow emulator takes a while to stop the activity, and coming back sooner would cancel that.
  let recording = true;
  for (let i = 0; i < 40 && recording; i++) { await wait(500); recording = await page.evaluate(() => !document.getElementById('live').hidden); }
  if (recording) console.log(adb('shell', 'dumpsys activity activities | grep -E "ResumedActivity|audiovoice.*state=|mStopped|state="').slice(0, 3000), adb('logcat', '-d', '-t', '60', '-s', 'Capacitor:*', 'Capacitor/Console:*'));
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/io.github.patschgoo.audiovoice.MainActivity`);
  await page.waitForSelector('#notice:not([hidden])');
  assert.match(await page.textContent('#notice'), /kept/);
  assert.match(await page.textContent('#source'), /^recording /);

  assert.deepEqual(errors, []);
  await device.close();
  console.log('android: all passed');
  process.exit(0);
})().catch(e => { console.error(e); try { shot('android-failure'); } catch { /* no device */ } process.exit(1); });

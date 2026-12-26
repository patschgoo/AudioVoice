const { chromium } = require('playwright-core');
const { serve } = require('./serve.js');
const { OUT, assert, run, writeWav, probe, near, choose, exportTo } = require('./flow.js');

(async () => {
  const mic = writeWav('mic.wav', { rate: 48000, channels: 1, from: 0 }), sync = writeWav('sync.wav');
  const server = await serve(0);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined, channel: process.env.CHROMIUM_PATH ? undefined : 'chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`],
  });
  const errors = [];
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => m.type() === 'error' && errors.push(`${m.text()} ${m.location().url}`));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return page;
  };

  // The journeys are independent, so each gets its own window and they run together.
  const live = async () => {
    const page = await open();
    // Live: record, change style while recording, stop, export.
    await page.click('#record');
    await page.waitForSelector('#live:not([hidden])');
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Ring' }).click();
    await page.screenshot({ path: `${OUT}/recording.png` });
    await page.waitForTimeout(1000);
    await page.click('#record');
    await page.waitForSelector('#live', { state: 'hidden' });
    const recorded = await page.evaluate(() => +document.getElementById('time').textContent.split('/ 0:')[1]);
    assert.ok(recorded >= 2, `recorded ${recorded} s`);
    await choose(page, ['720p', '30 fps', 'WebM', 'Tall 9:16']);
    const info = probe(await exportTo(page, 'live.webm'));
    assert.equal(info.size, '720x1280');
    assert.match(run('ffmpeg', ['-i', `${OUT}/live.webm`, '-af', 'volumedetect', '-f', 'null', '-']), /max_volume: -[0-9]\./, 'the voice is in the video');

  };

  const file = async () => {
    const page = await open();
    // File: a stereo 44.1 kHz recording, 1080p60. Sound and picture must start together.
    await page.setInputFiles('#file', sync);
    await page.waitForFunction(() => document.getElementById('source').textContent === 'sync');
    await page.getByRole('button', { name: 'Scope' }).click();
    await page.uncheck('#grid');
    await choose(page, ['1080p', '60 fps', 'MP4', 'Wide 16:9']);
    const video = await exportTo(page, 'sync.mp4'), info = probe(video);
    assert.equal(info.size, '1920x1080'); assert.equal(info.frames, 120); assert.equal(info.channels, 2);
    near(info.seconds, 2, 0.06, 'length');
    const sound = +/silence_end: ([\d.]+)/.exec(run('ffmpeg', ['-i', video, '-af', 'silencedetect=n=-30dB:d=0.3', '-f', 'null', '-']))[1];
    // First frame whose upper edge of the first trace's swing is lit.
    const luma = run('ffmpeg', ['-i', video, '-vf', 'crop=iw:ih*0.1:0:ih*0.12,signalstats,metadata=print:key=lavfi.signalstats.YMAX', '-an', '-f', 'null', '-']);
    const times = [...luma.matchAll(/pts_time:([\d.]+)[\s\S]*?YMAX=(\d+)/g)].map(m => [+m[1], +m[2]]);
    const picture = times.find(([, y]) => y > 90)[0];
    console.log({ sound, picture });
    near(sound, 1, 0.03, 'sound starts'); near(picture, 1, 0.05, 'picture starts');

  };

  const sizes = async () => {
    const page = await open();
    // Every quality and shape has the promised size.
    await page.setInputFiles('#file', writeWav('short.wav', { seconds: 1, from: 0 }));
    await page.waitForFunction(() => document.getElementById('source').textContent === 'short');
    await choose(page, ['30 fps']);
    for (const [quality, size] of [['2K', '2560x1440'], ['4K', '3840x2160']]) {
      await choose(page, [quality]);
      assert.equal(probe(await exportTo(page, `${quality}.mp4`)).size, size);
    }

  };

  const disk = async () => {
    const page = await open();
    // Streaming to disk, through the same code the save dialog uses.
    await page.setInputFiles('#file', writeWav('disk.wav', { seconds: 1, from: 0 }));
    await page.waitForFunction(() => document.getElementById('source').textContent === 'disk');
    await choose(page, ['720p']);
    const streamed = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory(), handle = await root.getFileHandle('stream.mp4', { create: true });
      globalThis.showSaveFilePicker = async () => handle;
      document.getElementById('export').click();
      while (!document.getElementById('resultText').textContent.startsWith('Saved')) await new Promise(r => setTimeout(r, 100));
      return new Promise(async done => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.readAsDataURL(await handle.getFile()); });
    });
    require('node:fs').writeFileSync(`${OUT}/stream.mp4`, Buffer.from(streamed, 'base64'));
    assert.equal(probe(`${OUT}/stream.mp4`).frames, 30);

    // Cancelling an export over an existing file leaves that file as it was.
    await choose(page, ['4K']);
    await page.click('#export'); await page.click('#cancel');
    await page.waitForSelector('#progress', { state: 'hidden' });
    const kept = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('stream.mp4')).getFile()).size);
    assert.equal(kept, require('node:fs').statSync(`${OUT}/stream.mp4`).size);

    // Cancel leaves the app usable; a file that is not audio is explained.
    await page.evaluate(() => { globalThis.showSaveFilePicker = undefined; });
    await choose(page, ['4K']);
    await page.click('#export'); await page.click('#cancel');
    await page.waitForSelector('#progress', { state: 'hidden' });
    assert.equal(await page.isEnabled('#record'), true); assert.equal(await page.isVisible('#result'), false);
    await page.setInputFiles('#file', __filename);
    await page.waitForSelector('#notice:not([hidden])');
    assert.match(await page.textContent('#notice'), /could not be opened/);

  };

  const watching = async () => {
    const page = await open();
    await page.setInputFiles('#file', writeWav('before.wav', { seconds: 1, from: 0 }));
    await page.waitForFunction(() => document.getElementById('source').textContent === 'before');
    // Live view shows a moving picture, offers no export, and gives back what was open.
    await page.click('#watch');
    await page.waitForSelector('#live.view:not([hidden])');
    await page.waitForTimeout(1000);
    const picture = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.getElementById('screen').toDataURL())))));
    await page.getByRole('button', { name: 'Voice bars' }).click();
    const first = await picture();
    await page.waitForTimeout(300);
    assert.notEqual(await picture(), first);
    assert.equal(await page.isDisabled('#export'), true);
    await page.screenshot({ path: `${OUT}/live.png` });
    await page.click('#watch');
    await page.waitForSelector('#live', { state: 'hidden' });
    assert.equal(await page.textContent('#source'), 'before');
    // Live view can go straight into a recording.
    await page.click('#watch');
    await page.waitForSelector('#live.view:not([hidden])');
    await page.click('#record');
    await page.waitForSelector('#live:not(.view):not([hidden])');
    await page.waitForTimeout(800);
    await page.click('#record');
    await page.waitForFunction(() => document.getElementById('source').textContent.startsWith('recording '));
    // An hour of live sound takes no more memory than half a minute, and the newest part still reads right.
    assert.deepEqual(await page.evaluate(async () => {
      const { Clip } = await import('/js/clip.js'), clip = new Clip(8000, 1, 'live', 30), second = new Float32Array(8000).fill(0.5);
      for (let i = 0; i < 3600; i++) clip.append([second]);
      const out = clip.read(0, clip.length - 8000 * 29, new Float32Array(8000 * 29));
      return { chunks: Object.keys(clip.data[0]).length <= 7, peaks: clip.peaks.length <= 1201, right: out.every(v => v === 0.5), old: clip.read(0, 0, new Float32Array(4))[0] };
    }), { chunks: true, peaks: true, right: true, old: 0 });
  };

  const looks = async () => {
    const page = await open();
    // Every style draws something of its own, and splitting changes the picture where it is offered.
    const names = await page.locator('#styles button').allTextContents(), seen = new Set();
    assert.equal(names.length, 26);
    const picture = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.getElementById('screen').toDataURL('image/jpeg', 0.5))))));
    for (const name of names) {
      await page.getByRole('button', { name, exact: true }).click();
      const whole = await picture();
      seen.add(whole);
      if (await page.getByRole('radio', { name: '5 lines' }).isEnabled()) {
        await choose(page, ['5 lines', 'Overlapping']);
        const over = await picture();
        await choose(page, ['Separate']);
        assert.ok(over !== whole && await picture() !== over, `${name} splits`);
        await choose(page, ['Off']);
      }
    }
    assert.equal(seen.size, 26);

    // Full screen fills the window, hides its controls when idle, and Escape leaves it.
    await page.click('#full');
    await page.waitForFunction(() => { const r = document.getElementById('screen').getBoundingClientRect(); return Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2; });
    await page.waitForSelector('body.idle', { timeout: 5000 });
    await page.mouse.move(300, 300);
    await page.waitForSelector('body:not(.idle)');
    await page.screenshot({ path: `${OUT}/full.png` });
    await page.click('#full');
    await page.waitForSelector('body:not(.full)');
    await page.screenshot({ path: `${OUT}/looks.png` });
  };

  await Promise.all([live(), file(), sizes(), disk(), watching(), looks()]);
  assert.deepEqual(errors, []);
  await browser.close(); server.close();
  console.log('web: all passed');
})().catch(e => { console.error(e); process.exit(1); });

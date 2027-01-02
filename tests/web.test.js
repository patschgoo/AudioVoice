const { chromium } = require('playwright-core');
const { serve } = require('./serve.js');
const { OUT, assert, run, writeWav, probe, near, choose, exportTo, layoutProblems, reveal, style } = require('./flow.js');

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
    await style(page, 'Ring');
    await page.screenshot({ path: `${OUT}/recording.png` });
    await page.waitForTimeout(1000);
    await page.click('#record');
    await page.waitForSelector('#live', { state: 'hidden' });
    const recorded = await (await page.waitForFunction(() => +document.getElementById('time').textContent.split('/ 0:')[1])).jsonValue();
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
    await style(page, 'Scope');
    await reveal(page, '#grid'); await page.uncheck('#grid');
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

    // Clicks from outside can arrive after a fast computer has finished, so cancel from within the page.
    const cancelExport = () => page.evaluate(async () => {
      document.getElementById('export').click();
      while (document.getElementById('progress').hidden) await new Promise(r => setTimeout(r));
      document.getElementById('cancel').click();
    });
    // Cancelling an export over an existing file leaves that file as it was.
    await choose(page, ['4K']);
    await cancelExport();
    await page.waitForSelector('#progress', { state: 'hidden' });
    const kept = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('stream.mp4')).getFile()).size);
    assert.equal(kept, require('node:fs').statSync(`${OUT}/stream.mp4`).size);

    // Cancel leaves the app usable; a file that is not audio is explained.
    await page.evaluate(() => { globalThis.showSaveFilePicker = undefined; });
    await choose(page, ['4K']);
    await cancelExport();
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
    await style(page, 'Voice bars');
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
    assert.equal(names.length, 58);
    const picture = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.getElementById('screen').toDataURL('image/jpeg', 0.5))))));
    for (const name of names) {
      await style(page, name);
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
    assert.equal(seen.size, 58);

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

  const clear = async () => {
    const page = await open();
    // Soft edges fade into the background color, here on Tunnel, which reaches the frame.
    const corner = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const c = document.getElementById('screen'), { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height), at = (x, y) => [...data.slice((y * c.width + x) * 4, (y * c.width + x) * 4 + 4)];
      let edge = 0, middle = 0;
      const plain = at(0, 0);
      const differs = (x, y) => Math.max(...at(x, y).map((v, i) => Math.abs(v - plain[i])));
      for (let x = 0; x < c.width; x++) { edge = Math.max(edge, differs(x, 1), differs(x, c.height - 2)); middle = Math.max(middle, differs(x, c.height >> 1)); }
      done({ edge, middle, plain });
    }))));
    await style(page, 'Tunnel');
    assert.ok((await corner()).edge > 40, 'Tunnel is cut off by the frame');
    for (const kind of ['Sides', 'Round']) {
      await choose(page, [kind]);
      const { edge, middle, plain } = await corner();
      assert.ok(edge <= 3 && middle > 100, `${kind}: edge ${edge}, middle ${middle}`);
      assert.equal(plain[3], 255);
    }
    // No background: nothing is left outside the wave, on the screen and in the files.
    await reveal(page, '#clear'); await page.check('#clear');
    assert.deepEqual((await corner()).plain, [0, 0, 0, 0]);
    assert.equal(await page.isDisabled('#grid'), true);
    await page.screenshot({ path: `${OUT}/clear.png` });
    await choose(page, ['None', '720p', '60 fps']);
    await style(page, 'Scope');
    await reveal(page, '#glow'); await page.fill('#glow', '0');
    await page.setInputFiles('#file', writeWav('one.wav', { channels: 1 }));
    await page.waitForFunction(() => document.getElementById('source').textContent === 'one');
    for (const [format, codec, sound, decoder] of [['MOV', 'prores', 'pcm_s16le', []], ['WebM', 'vp9', 'opus', ['-c:v', 'libvpx-vp9']]]) {
      await choose(page, [format]);
      const video = await exportTo(page, `clear.${format.toLowerCase()}`), info = probe(video);
      assert.deepEqual([info.video, info.audio, info.size, info.frames], [codec, sound, '1280x720', 120]);
      near(info.seconds, 2, 0.06, 'length');
      const raw = require('node:child_process').spawnSync('ffmpeg', ['-v', 'error', ...decoder, '-i', video, '-vf', 'select=eq(n\\,110),format=gbrap', '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1e8 });
      assert.equal(raw.status, 0, String(raw.stderr));
      // Planes: green, blue, red, alpha. The trace is #3dffa0.
      const n = 1280 * 720, [g, b, r, a] = [0, 1, 2, 3].map(i => raw.stdout.subarray(i * n, (i + 1) * n));
      let solid = 0, empty = 0, off = 0, faint = 0;
      for (let i = 0; i < n; i++) {
        if (a[i] > 250) { solid++; off = Math.max(off, Math.abs(r[i] - 0x3d), Math.abs(g[i] - 0xff), Math.abs(b[i] - 0xa0)); }
        else if (a[i] < 3) empty++;
        else if (g[i] < 200) faint++; // a dark fringe
      }
      console.log(format, { solid, empty, off, faint });
      assert.ok(off < 30, 'the wave has its own color');
      assert.ok(solid > 2000 && empty > n * 0.9, 'only the wave is there');
      assert.ok(faint < solid * 0.02, 'no dark fringe');
      const alphas = run('ffmpeg', [...decoder, '-i', video, '-vf', 'alphaextract,crop=iw:ih*0.1:0:ih*0.12,signalstats,metadata=print:key=lavfi.signalstats.YMAX', '-an', '-f', 'null', '-']);
      const picture = [...alphas.matchAll(/pts_time:([\d.]+)[\s\S]*?YMAX=(\d+)/g)].find(m => +m[2] > 90)[1];
      near(+picture, 1, 0.05, 'picture starts');
      const heard = +/silence_end: ([\d.]+)/.exec(run('ffmpeg', ['-i', video, '-af', 'silencedetect=n=-30dB:d=0.3', '-vn', '-f', 'null', '-']))[1];
      near(heard, 1, 0.03, 'sound starts');
    }
  };

  const open1 = async (name, seconds) => {
    const page = await open();
    await page.setInputFiles('#file', writeWav(`${name}.wav`, { seconds, from: 0, channels: 1 }));
    await page.waitForFunction(name => document.getElementById('source').textContent === name, name);
    return page;
  };

  const formats = async () => {
    const page = await open1('formats', 1);
    await choose(page, ['720p', '30 fps']);
    // Every format, with the codecs it should hold. This Chromium has no AAC, so M4A is turned down with a reason.
    for (const [format, video, audio] of [['MKV', 'h264', 'opus'], ['MP4', 'h264', 'opus'], ['GIF', 'gif', undefined]]) {
      await choose(page, ['Together', format]);
      const info = probe(await exportTo(page, `all.${format.toLowerCase()}`));
      assert.deepEqual([info.video, info.audio], [video, audio], format); near(info.seconds, 1, 0.06, `${format} length`);
      if (format === 'GIF') { assert.equal(info.size, '640x360'); assert.equal(info.frames, 20); }
    }
    await choose(page, ['MP4', 'Only sound']);
    assert.equal(await page.isVisible('#videoBox'), false);
    for (const [format, codec] of [['MP3', 'mp3'], ['WAV', 'pcm_s16le'], ['FLAC', 'flac'], ['OGG', 'opus']]) {
      await choose(page, [format]);
      const file = await exportTo(page, `all.${format.toLowerCase()}`), info = probe(file);
      assert.equal(info.audio, codec); assert.equal(info.video, undefined); near(info.seconds, 1, 0.08, `${format} length`);
      assert.match(run('ffmpeg', ['-i', file, '-af', 'volumedetect', '-f', 'null', '-']), /max_volume: -[4-8]\./, `${format} is as loud as the recording`);
    }
    await choose(page, ['Only picture']);
    assert.equal(probe(await exportTo(page, 'silent.mp4')).audio, undefined);
    // Apart: two files in one go.
    await choose(page, ['Separate files', 'MP3']);
    const [picture, sound] = await exportTo(page, 'apart.mp4');
    assert.deepEqual([probe(picture).audio, probe(picture).video, probe(sound).audio, probe(sound).video], [undefined, 'h264', 'mp3', undefined]);
    // A still picture.
    await page.click('#still');
    await page.waitForFunction(() => /\.png/.test(document.getElementById('resultText').textContent));
  };

  const places = async () => {
    const page = await open1('places', 1);
    // Two files go to a folder, and never over a file that is already there.
    await choose(page, ['720p', '30 fps', 'Separate files', 'WAV']);
    const names = () => page.evaluate(async () => { const out = []; for await (const [name, handle] of (await (await navigator.storage.getDirectory()).getDirectoryHandle('out', { create: true })).entries()) out.push(`${name} ${(await handle.getFile()).size > 1000}`); return out.sort(); });
    await page.evaluate(() => { globalThis.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('out', { create: true }); });
    await page.waitForFunction(() => !document.getElementById('export').disabled);
    for (let n = 1; n <= 2; n++) {
      await page.click('#export');
      await page.waitForFunction(n => document.getElementById('resultText').textContent.split('Saved').length === 3 && (n === 1 || /\(2\)/.test(document.getElementById('resultText').textContent)), n, { timeout: 30000 });
    }
    assert.deepEqual(await names(), ['places (2).wav true', 'places 720p (2).mp4 true', 'places 720p.mp4 true', 'places.wav true']);
  };

  const effects = async () => {
    const page = await open();
    const picture = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.getElementById('screen').toDataURL('image/jpeg', 0.5))))));
    await style(page, 'Silk');
    const plain = await picture(), seen = new Set([plain]);
    await page.click('#tab-effects');
    for (const box of ['#mixes', '#filters']) {
      const chips = page.locator(`${box} button`), n = await chips.count();
      for (let i = 1; i < n; i++) { await chips.nth(i).click(); seen.add(await picture()); }
      await chips.nth(0).click();
      assert.equal(await picture(), plain, `${box} can be undone`);
    }
    assert.equal(seen.size, 1 + 8 + 9);
    for (const id of ['trails', 'depth', 'beat', 'spin', 'split', 'pixels', 'bloom', 'blur', 'cycle', 'scan', 'grain', 'vignette']) {
      await page.fill(`#${id}`, '1');
      assert.notEqual(await picture(), plain, id);
      await page.fill(`#${id}`, '0');
    }
    for (const way of ['Sides', 'Four', 'Star']) {
      await page.locator('#mirror').getByText(way, { exact: true }).click();
      assert.notEqual(await picture(), plain, way);
    }
    await page.locator('#mixes button').first().click();
    assert.equal(await picture(), plain);
    // A background, a picture behind it and a title.
    await page.click('#tab-colors');
    for (const back of ['Fade', 'Glow']) { await choose(page, [back]); assert.notEqual(await picture(), plain, back); }
    await page.locator('#back').getByText('Picture').click();
    const before = await picture();
    await page.setInputFiles('#photoFile', `${__dirname}/../www/icon.png`);
    await page.waitForSelector('#dimRow:not([hidden])');
    assert.notEqual(await picture(), before);
    await page.fill('#title', 'My show');
    await page.check('#progressBar');
    await page.screenshot({ path: `${OUT}/effects.png` });
    // All of it survives a reload, except the picture, which stays on the disk.
    await page.reload();
    assert.deepEqual(await page.evaluate(() => [document.getElementById('title').value, document.getElementById('progressBar').checked]), ['My show', true]);
  };

  const sounds = async () => {
    const page = await open1('sounds', 1);
    await choose(page, ['Only sound', 'WAV']);
    const duration = () => page.evaluate(() => document.getElementById('time').textContent.split('/ ')[1]);
    // How many waves a second the exported tone has.
    const tone = async name => {
      const file = await exportTo(page, `${name}.wav`), data = require('node:fs').readFileSync(file), from = data.indexOf('data') + 8, s = new Int16Array(data.buffer.slice(data.byteOffset + from, data.byteOffset + data.length - (data.length - from) % 2));
      let waves = 0; const at = Math.round(s.length * 0.2), to = Math.round(s.length * 0.8);
      for (let i = at; i < to; i++) if (s[i - 1] <= 0 && s[i] > 0) waves++;
      return { hz: waves / (to - at) * 48000, seconds: s.length / 48000 };
    };
    near((await tone('plain')).hz, 220, 3, 'unchanged');
    await page.click('#tab-sound');
    await page.fill('#pitch', '12');
    await page.waitForTimeout(300);
    near((await tone('octave')).hz, 440, 6, 'an octave up');
    await page.click('#tab-sound');
    await page.getByRole('button', { name: 'Original' }).click();
    await page.fill('#speed', '0.5');
    await page.waitForFunction(() => document.getElementById('time').textContent.endsWith('0:02'));
    const slow = await tone('slow');
    near(slow.hz, 220, 4, 'slower, but as high'); near(slow.seconds, 2, 0.05, 'twice as long');
    await page.click('#tab-sound');
    for (const button of await page.locator('#voices button').all()) { await button.click(); await page.waitForTimeout(220); }
    await page.getByRole('button', { name: 'Original' }).click();
    await page.waitForFunction(() => document.getElementById('time').textContent.endsWith('0:01'));
    assert.equal(await duration(), '0:01');
    // Recording with a voice on keeps the plain recording underneath.
    await page.getByRole('button', { name: 'Robot' }).click();
    await page.click('#record'); await page.waitForSelector('#live:not([hidden])'); await page.waitForTimeout(900); await page.click('#record');
    await page.waitForFunction(() => document.getElementById('source').textContent.startsWith('recording '));
    await page.getByRole('button', { name: 'Original' }).click();
    await page.waitForTimeout(300);
    assert.ok((await tone('recorded')).hz > 200);
  };

  const clean = async () => {
    const page = await open1('clean', 1);
    // Quiet noise goes, a voice stays, quiet speech comes up, a thump and a hiss go down.
    const db = await page.evaluate(async () => {
      const { PLAIN, applySound } = await import('/js/sound.js'), { Clip } = await import('/js/clip.js');
      const T = Math.PI * 2, rate = 48000, noise = i => { const v = Math.sin(i * 127.1 + 1) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };
      const voice = i => { let v = 0; for (let k = 1; k < 14; k++) v += Math.sin(T * 120 * k * i / rate) / k; return v * 0.15; }, hiss = i => (noise(i) - 2 * noise(i - 1) + noise(i - 2)) * 0.05;
      const change = async (make, sound) => {
        const clip = new Clip(rate, 1); clip.append([Float32Array.from({ length: rate * 2 }, (_, i) => make(i))]);
        const power = c => c.read(0, rate, new Float32Array(rate * 0.9)).reduce((sum, v) => sum + v * v, 1e-9);
        return 10 * Math.log10(power(await applySound(clip, { ...PLAIN, ...sound })) / power(clip));
      };
      const all = { floor: -45, pop: 1, hiss: 1 };
      return { voice: await change(voice, all), noise: await change(i => noise(i) * 0.003, { floor: -45 }), quiet: await change(i => voice(i) * 0.1, { lift: 1, floor: -45 }), noiseWithLift: await change(i => noise(i) * 0.002, { lift: 1 }),
        thump: await change(i => Math.sin(T * 50 * i / rate) * 0.4 + voice(i) * 0.1, { pop: 1 }), s: await change(hiss, { hiss: 1 }), rumble: await change(i => Math.sin(T * 40 * i / rate) * 0.3, { rumble: 1 }) };
    });
    console.log('cleaning up, in dB', db);
    near(db.voice, 0, 1, 'a normal voice stays'); near(db.noiseWithLift, 0, 0.5, 'noise is not raised');
    assert.ok(db.noise < -40 && db.quiet > 8 && db.thump < -15 && db.s < -6 && db.rumble < -15, JSON.stringify(db));
    // The bar: a voice with pauses has a range, and the button sets the line below it.
    const talk = writeWav('talk.wav', { seconds: 4, from: 0, channels: 1 }), fs = require('node:fs'), data = fs.readFileSync(talk);
    for (let i = 0; i < (data.length - 44) / 2; i++) if (i / 44100 % 1 > 0.6) data.writeInt16LE(Math.round(data.readInt16LE(44 + i * 2) * 0.004), 44 + i * 2);
    fs.writeFileSync(talk, data);
    await page.click('#tab-sound');
    assert.match(await page.textContent('#meterText'), /No clear voice/);
    assert.equal(await page.isDisabled('#autoFloor'), true);
    await page.setInputFiles('#file', talk);
    await page.waitForFunction(() => /^Your normal voice/.test(document.getElementById('meterText').textContent));
    await page.click('#autoFloor');
    const floor = +await page.inputValue('#floor');
    assert.ok(floor > -55 && floor < -15, `line at ${floor}`);
    await page.click('#cleanups button:nth-child(3)');
    await page.getByRole('button', { name: 'Robot' }).click(); await page.getByRole('button', { name: 'Original' }).click();
    assert.deepEqual([+await page.inputValue('#floor'), await page.getAttribute('#cleanups button:nth-child(3)', 'aria-pressed')], [floor, 'true'], 'a voice leaves the clean-up alone');
    await page.click('#cleanups button:nth-child(1)'); await page.waitForTimeout(400);
    await choose(page, ['Only sound', 'WAV']);
    const out = fs.readFileSync(await exportTo(page, 'talk-clean.wav')), at = seconds => Math.max(...Array.from({ length: 2000 }, (_, i) => Math.abs(out.readInt16LE(44 + (Math.round(seconds * out.readUInt32LE(24)) + i) * 2))));
    assert.ok(at(1.3) > 10000 && at(1.9) < 3, `talking ${at(1.3)}, pause ${at(1.9)}`);
    // Live, the bar follows the microphone.
    await page.click('#tab-sound'); await page.click('#watch'); await page.waitForSelector('#live:not([hidden])');
    await page.waitForFunction(() => { const c = document.getElementById('meter'); return /Talk for|normal voice/.test(document.getElementById('meterText').textContent) && c.getContext('2d').getImageData(0, c.height / 2, c.width, 1).data.filter((v, i) => i % 4 === 3 && v === 255).length > 20; });
  };

  const colors = async () => {
    const page = await open(), color = () => page.evaluate(() => JSON.parse(localStorage.getItem('audiovoice')).look.a);
    // The app's own color mixer: a swatch, the sliders, a typed code, and black without losing the hue.
    await reveal(page, '#colorA'); await page.click('#colorA');
    await page.click('#swatches [aria-label=Blue]');
    assert.equal(await color(), '#3d6bff');
    await page.fill('#brightness', '0');
    assert.equal(await color(), '#000000');
    await page.fill('#brightness', '100');
    assert.match(await color(), /^#3d6[a-c]ff$/); // whole degrees of hue
    await page.fill('#hue', '0');
    assert.equal(await color(), '#ff3d3d');
    await page.fill('#hex', '12ab');
    assert.equal(await color(), '#ff3d3d');
    await page.fill('#hex', '12AB34');
    assert.equal(await color(), '#12ab34');
    await page.click('#mixerDone');
    assert.equal(await page.isVisible('#mixer'), false);
    // Every color survives the way through the sliders.
    assert.equal(await page.evaluate(async () => {
      const { fromHsv, toHsv } = await import('/js/palettes.js');
      let off = 0;
      for (let i = 0; i < 0x1000000; i += 4099) { const c = `#${i.toString(16).padStart(6, '0')}`, d = fromHsv(toHsv(c)); for (const k of [1, 3, 5]) off = Math.max(off, Math.abs(parseInt(c.substr(k, 2), 16) - parseInt(d.substr(k, 2), 16))); }
      return off;
    }) <= 3, true);
  };

  // Phones upright and sideways, small and with large system text, a tablet, and the smallest desktop window.
  const layouts = () => Promise.all([[320, 600], [360, 740, 1.3], [412, 915], [740, 360], [915, 412, 1.3], [820, 1180], [420, 600], [1280, 720]].map(async ([width, height, text = 1]) => {
    const page = await open(), size = `${width} x ${height}, text ${text}`;
    await page.setViewportSize({ width, height });
    if (text !== 1) await page.evaluate(text => {
      const sizes = [...document.querySelectorAll('body, body *')].map(e => [e, parseFloat(getComputedStyle(e).fontSize)]);
      for (const [e, px] of sizes) e.style.fontSize = `${px * text}px`;
    }, text);
    const check = async what => assert.deepEqual(await layoutProblems(page), [], `${size}: ${what}`);
    for (const tab of ['colors', 'effects', 'sound', 'save', 'waves']) { await page.click(`#tab-${tab}`); await check(tab); }
    await reveal(page, '#colorBg'); await page.click('#colorBg'); await check('color mixer');
    await page.click('#mixerDone');
    await page.check('#clear'); await choose(page, ['Round']); await check('no background');
    await choose(page, ['Separate files']); await check('two files');
    await page.click('#watch'); await page.waitForSelector('#live:not([hidden])'); await check('live');
    await page.click('#full'); await page.waitForSelector('body.full', { state: 'attached' }); await check('full screen');
    await page.context().close();
  }));

  // node tests/web.test.js formats effects: only these parts.
  const parts = { live, file, sizes, disk, watching, looks, clear, colors, formats, effects, sounds, clean, places, layouts };
  const only = process.argv.slice(2);
  for (const group of [['live', 'file', 'sizes', 'disk', 'watching', 'looks', 'clear', 'colors'], ['formats', 'effects', 'sounds', 'clean', 'places'], ['layouts']]) {
    await Promise.all(group.filter(name => !only.length || only.includes(name)).map(name => parts[name]().catch(e => { e.message = `${name}: ${e.message}`; throw e; })));
  }
  assert.deepEqual(errors, []);
  await browser.close(); server.close();
  console.log('web: all passed');
})().catch(e => { console.error(e); process.exit(1); });

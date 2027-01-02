# AudioVoice

Talk, or open a recording, and get an oscilloscope video of it with the sound included.

- **Live view.** Watch the microphone for as long as you like. Only the last 30 seconds are held in memory, and nothing is saved.
- **Recording or file.** Record from a microphone, or open MP3, WAV, M4A, OGG, FLAC and most videos.
- **58 styles.** Lines, 3D such as Tunnel, Wormhole, Black hole and Galaxy, round shapes, bars and meters, and scenes.
- **Picture effects.** Trails, depth, beat zoom, kaleidoscope, glitch, pixels, bloom, film grain and more, as 8 ready-made
  mixes or with your own sliders, and 9 color filters.
- **Sound effects.** 15 voices such as Deep, Robot, Phone and Cave, and sliders for pitch, speed, echo, room and more.
  They work on live view too, and never change the recording itself.
- **Sensitivity and clean-up.** A bar shows how loud you are and where your normal voice sits; drag its line, and what is
  quieter is left out. Quiet speech can be raised without raising the noise, and there is a pop filter, a de-esser for
  sharp S sounds and a rumble filter.
- **Background and title.** A fade, a glow or your own picture behind the wave, a title and a progress bar.
- **Split by pitch.** 16 of the styles can draw 3, 5 or 8 frequency ranges as lines of their own, over each other
  or apart. This separates bass from treble, not one person from another.
- **Full screen.** Fills the whole display, live or during playback. Press F or the button on the picture.
- **Colors.** 9 palettes including a green screen, plus your own trace, accent and background.
- **Soft edges.** Fade the picture out at the sides, or all around as an oval.
- **No background.** Only the wave, to lay over another video. Exports as MOV (ProRes 4444, for editing programs)
  or WebM (VP9, for OBS and the web), both with sound. MOV files are large, up to 80 MB a second at 1080p30.
- **Export.** Picture and sound in one file, as two files in one go, or only one of them.
- **Video.** 720p, 1080p, 2K and 4K; wide, tall or square; 30 or 60 fps; MP4, WebM, MKV or GIF. Any moment as PNG.
- **Sound.** MP3, WAV, M4A, FLAC or OGG.

## Run it

```sh
npm install
npm start        # desktop app
npm run web      # the same app in a browser at http://localhost:8080
npm run dist     # Windows installer and portable .exe in dist/ (run on Windows)
npm run android  # Android test build (needs the Android SDK and Java 21)
```

Every push builds and tests both apps. Builds from `main` land in the
[preview release](https://github.com/patschgoo/AudioVoice/releases/tag/preview): `AudioVoice.apk` for Android 10
and newer, and `AudioVoice-Setup.exe` and `AudioVoice-Portable.exe` for Windows. They are test builds, so both systems
warn that they do not know the app. The Android one is signed with the public key in this repository; a store
release needs a private one.

## How it works

`www/` is the whole app in plain JavaScript, with no build step. `desktop/` is a thin Electron shell around it and
`android/` a Capacitor one, whose `PhonePlugin.java` writes files to AudioVoice under Movies, Music or Pictures.

- `clip.js` holds uncompressed samples, from a file or a recording that is still growing.
- `sound.js` works the sound effects into a clip, or into a microphone block by block.
- `meter.js` draws the sensitivity bar and finds the normal voice.
- `render.js` paints the picture for a moment `t`. It depends only on the clip, the time and the settings,
  so the live screen and a 4K export of the same moment match.
- `export.js` renders and encodes frame by frame with WebCodecs. It is not a screen capture, so a slow
  computer takes longer but drops no frames, and a recording can be exported again in another style or size.
  Where there is a save dialog, the video goes straight to disk.

`styles.js`, `more-styles.js` and `deep-styles.js` (3D) hold the wave styles, `effects.js` what is laid over them. To add a style, write a function
in `more-styles.js` and add it to `MORE_STYLES`.

## Tests

`npm test` drives the browser app (set `CHROMIUM_PATH`, or have Chrome installed) `npm run test:desktop`
the desktop app, and `npm run test:android` the app on a connected phone or emulator.
`node tests/web.test.js formats effects` runs only those parts. They check the finished videos with `ffprobe` and `ffmpeg`.

Uses [Mediabunny](https://mediabunny.dev) (MPL-2.0) for media files,
[prores-wasm-encoder](https://github.com/OlivierEstevez/ProRes-WASM-encoder) 1.1.0 (LGPL-2.1-or-later) for ProRes, LAME (LGPL) and libFLAC (BSD) through Mediabunny's encoders for MP3 and FLAC,
[gifenc](https://github.com/mattdesl/gifenc) (MIT) for GIF, and the Barlow typeface (OFL); licenses are beside the files.

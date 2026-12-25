# AudioVoice

Talk, or open a recording, and get an oscilloscope video of it with the sound included.

- **Live or from a file.** Record from a microphone, or open MP3, WAV, M4A, OGG, FLAC and most videos.
- **8 styles.** Scope, Silk, Voice bars, Ring, Orbit (XY), Ridges, Equalizer, Heat map.
- **Colors.** 9 palettes including a green screen, plus your own trace, accent and background.
- **Video.** 720p, 1080p, 2K and 4K; wide, tall or square; 30 or 60 fps; MP4 or WebM.

## Run it

```sh
npm install
npm start        # desktop app
npm run web      # the same app in a browser at http://localhost:8080
npm run dist     # Windows installer and portable .exe in dist/ (run on Windows)
```

Every push also builds and tests the Windows app; the files are under Actions, "Windows app", Artifacts.
The app is not code-signed yet, so Windows SmartScreen warns on first start.

## How it works

`www/` is the whole app in plain JavaScript, with no build step. `desktop/` is a thin Electron shell around it.

- `clip.js` holds uncompressed samples, from a file or a recording that is still growing.
- `render.js` paints the picture for a moment `t`. It depends only on the clip, the time and the settings,
  so the live screen and a 4K export of the same moment match.
- `export.js` renders and encodes frame by frame with WebCodecs. It is not a screen capture, so a slow
  computer takes longer but drops no frames, and a recording can be exported again in another style or size.
  Where there is a save dialog, the video goes straight to disk.

To add a style, write a function in `render.js` and add it to `STYLES`.

## Tests

`npm test` drives the browser app (set `CHROMIUM_PATH`, or have Chrome installed) and `npm run test:desktop`
the desktop app. Both use a fake microphone and check the finished videos with `ffprobe` and `ffmpeg`.

Uses [Mediabunny](https://mediabunny.dev) (MPL-2.0) for video files and the Barlow typeface (OFL); licenses are beside the files.

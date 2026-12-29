# Studio

A practice studio for fiddle tunes, at mgilvryallen.github.io/studio/. Open a recording and it finds
each time through (octave drops and tempo jumps included), the parts, phrases and beats, and the tunes
in a set. Loop any phrase, slow it down, keep albums. It syncs across devices through the private gist
the Tunes app already uses, and links both ways with Tunes. On a Mac, the Tune Studio app (mac/app) keeps
the recordings, maps, loops and albums in iCloud Drive › Tune Studio, so every Mac signed in to the same
iCloud sees the same library, with the tunes the Mac mini fetches already in it.

## Layout
- `src/` the page, in parts; `build.py` inlines them into `index.html` (one file, works offline).
- `test/` Node tests with a fake DOM: `node test/test_studio.js` (tie-ins, sync, albums), `test_page.js`,
  `test_passes.js`, `test_sets.js`, `test_real.js`.
- `mac/app/` the Mac app: a window onto this page with its library in iCloud Drive (README there).
- `mac/` the Mac mini side: studio-cli (the same analysis, from the command line), Tune Fetch,
  the real-track tests, and STUDIO-API.md (what Studio asks the mini for).
- `fonts/`, `icons/`, `manifest.webmanifest`, `sw.js` as in the other apps.
- `tunes-patch/` the matching change for the Tunes app. `front-page/` the apps.json entry and
  levels.js for mgilvryallen.github.io. `docs/app-format.md` the drill-in extension of the app format.

## Build
`python3 build.py` then commit `index.html` with the sources. Bump `CACHE` in sw.js when you ship.
`python3 mac/build-cli.py` rebuilds mac/studio-cli.js from src/analysis.js.

## Data
- Recordings stay on each device; only maps, names, loops, albums and history cards sync
  (tune-studio.json in the Tunes gist). The GitHub token only ever goes to api.github.com.
- The Session: the page may call its web API from your device. No Claude session reads its tunes.csv
  (its license forbids AI use).

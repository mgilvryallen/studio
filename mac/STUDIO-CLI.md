# Running Tune Studio's analysis on the Mac mini

`studio-cli.js` is one self-contained Node script (about 48 KB): the same analysis as the page (beats that follow tempo changes, times through, octave per pass, parts and phrases), reading any audio file through ffmpeg and printing a plain-text report. Rebuild it from `src/` with `python3 mac/build-cli.py`.

Usage: `node studio-cli.js <audio file> [more files…] [--form "A(4 5 4 4) A B(4 4 4 4) B"] [--tracklist list.txt] [--json]`

Each track is split into its tunes (sets). Several files are read as an album, in the order given, with a summary at the end. `--tracklist`: a text file with one line per track, tunes split by " / ", used to name the tunes and to flag tracks where the count differs. `--form` applies to every tune; separate several with " | " for the tunes of one set.

## Running a whole album: Brightly or Darkly

1. Save `brightly-or-darkly-tracklist.txt` (sent with the script) as `~/Desktop/tune-studio/brightly-or-darkly-tracklist.txt`, exactly as sent. It has 16 lines, one per track, tunes split by " / ".
2. Make the folder `~/Desktop/tune-studio/brightly-or-darkly`.
3. For each of the 16 tracks, in album order, list candidates first without downloading (`yt-dlp --print "%(title)s | %(channel)s | %(duration_string)s | %(webpage_url)s" "ytsearch5:<album> <track's tunes>"`), pick the album's own studio recording (official audio or the label's upload over live videos; if only a live version turns up, use it and say so), then download only that one as audio, numbered by its place on the album:
   `yt-dlp -x --audio-format m4a -o "$HOME/Desktop/tune-studio/brightly-or-darkly/01.%(ext)s" "<the URL you picked>"` (then `02`, `03` … `16`).
4. Run the whole album in one go, with the track list:
   ```
   cd ~/Desktop/tune-studio/brightly-or-darkly
   node ../studio-cli.js 01.m4a 02.m4a 03.m4a 04.m4a 05.m4a 06.m4a 07.m4a 08.m4a 09.m4a 10.m4a 11.m4a 12.m4a 13.m4a 14.m4a 15.m4a 16.m4a --tracklist ../brightly-or-darkly-tracklist.txt
   ```
5. Send back the whole printed report (it ends with an album summary), plus the title and URL used for each track. Keep the audio on the Mac only; don't upload it or send it anywhere.


## Instructions for the Claude Code session on the mini

1. Make a folder `~/Desktop/tune-studio` and save the script you were sent there as `studio-cli.js`, exactly as sent.
2. Run `node --version`. If Node is missing, stop and ask Gordon before running `brew install node`. Install nothing else.
3. Check `ffmpeg -version` and `yt-dlp --version` work (both should already be installed).
4. List candidates without downloading:
   `yt-dlp --print "%(title)s | %(channel)s | %(duration_string)s | %(webpage_url)s" "ytsearch5:Nora Brown Stephanie Coleman Lady of the Lake"`
   Pick the studio recording of "Lady of the Lake" by Nora Brown and Stephanie Coleman (the title track of their 2023 EP). Prefer the official audio or record label upload over a live video; if only live versions show up, use one and say so.
5. Download only that one, as audio:
   `yt-dlp -x --audio-format m4a -o "$HOME/Desktop/tune-studio/lady-of-the-lake.%(ext)s" "<the URL you picked>"`
6. Run:
   `cd ~/Desktop/tune-studio && node studio-cli.js lady-of-the-lake.m4a --form "A(4 5 4 4) A B(4 4 4 4) B"`
7. Send back the whole printed report, plus the title and URL of the recording you used. Keep the audio on the Mac only (it's a personal practice copy); don't upload it or send it anywhere.


## Porting note (Dec 28, 2026)

`src/analysis.js` now holds the mini's analysis (merged with the page's boundary fixes), so `mac/build-cli.py`
rebuilds `mac/studio-cli.js` without losing anything. One change on top: the page's `analyze()` passes beat
vectors to `meter()`, so the page hears the melody repeats too (studio-cli already did this in `analyzeTrack`).
The page imports module version 2 (top-level beats, `formParts`, `passLength`, per-pass `sure`, and
`recording.possibleMismatch`, which keeps those tunes unnamed and out of Tunes); version 1 still loads.

# Tune Studio module format (version 2)

One JSON file per recording, written next to its audio: `<name>.m4a` + `<name>.tune.json`, in
`iCloud Drive/Tune Studio/`. The app can show a recording's tunes, passes and part map from it without
re-analysing.

Made by `node studio-cli.js <audio> --meta meta.json --out <name>.tune.json` (or `--json` to print it).
`meta.json` is optional: `{title, artist, composer, album, source, tunes: [names]}`.

```jsonc
{
  "format": "tune-studio-module", "version": 2,
  // what Studio's importer reads, at the top level
  "audio": "Bruce Molsky - Jeff Sturgeon.m4a", "file": "Bruce Molsky - Jeff Sturgeon.m4a",   // the audio beside it
  "title": "Jeff Sturgeon", "artist": "Bruce Molsky", "album": "Poor Man's Troubles", "track": null,
  "composer": null, "source": "https://www.youtube.com/watch?v=…",
  "duration": 122.96, "key": "A major", "meter": "2/4 or 4/4 (reel, hornpipe, polka)", "beatsPerBar": 2,
  "beats": [0.441, 0.912, …],                                    // every beat, seconds
  "listed": ["Jeff Sturgeon"],                                   // tune names given (track list or meta)
  "recording": { "title": …, "artist": …, "composer": …, "album": …, "track": …, "source": …,
                 "askedFor": null, "possibleMismatch": false, "tunes": ["Jeff Sturgeon"] },
  "analysis": { "script": "studio-cli.js", "date": "…", "seconds": 123.0, "key": "A major", "tuningCents": 0,
    "meter": { "beatsPerBar": 2, "compound": false, "swung": false, "label": "…", "grouping3": -0.5, "thirds": 0.9, "late": 0.6 },
    "tempoEvery10s": [129, 129, 133, "-"] },
  "tunes": [                                                     // a set gives several, in order
    { "name": "Jeff Sturgeon", "start": 0.441, "end": 122.7, "key": "A major",
      "passLength": 48,                                          // beats in one time through
      "form": "A(4 5) A(4 5) B(4 4 7) B(4 4 7)",                 // parsePhraseForm text; phrases are beat counts
      "formParts": [ { "label": "A", "phrases": [4, 5] }, … ],
      "parts": [ { "label": "A", "pass": 0, "start": 0.441, "phrases": [4, 5] }, … ],   // every part of every pass
      "passes": [ { "start": 0.441, "end": 22.7, "startBeat": 0, "bpm": 129.0,
          "octave": 0,                                           // -1: down an octave from the 1st time through
          "sim": 1.0, "sure": true, "full": true,                // sure: heard to match the 1st; full: not cut short
          "parts": [ { "label": "A", "start": 0.441, "startBeat": 0, "beats": 9, "phrases": [4, 5] }, … ] } ] } ]
}
```

- Times are seconds from the start of the audio, to the millisecond. `startBeat` indexes `beats`.
- Version 1 (before Dec 28 evening) had `beats` under `analysis`, `form` as a list and no top-level fields; all modules in the folder were rewritten as version 2.
- `phrases` are beat counts. Bars are `meter.beatsPerBar` beats, so `[4, 5]` in 2 is two bars, then two and a half.
- A tune with no confident time-through layout still has `passLength` and `passes`; `sure: false` marks passes
  that were counted, not heard.

## The folder

- `index.json`: `{format: "tune-studio-index", version: 1, updated, items: [{module, audio, title, artist, composer, key, meter, tunes}]}`.
- `jobs.json`: the last 50 requests to the Mac mini, `{updated, jobs: [...]}`. Each job: `id`, `request` `{q, title?,
  artist?, composer?, tunes?}`, `status` (`queued` → `searching` → `downloading` → `analysing` → `done` | `failed`),
  `created`, `updated` (Unix seconds), `pick` `{title, by, url, source, minutes}`, `alternatives`, `note`,
  `audio`, `module`, `summary` `{key, meter, tunes: [{name, times, beats, bpm}]}`, `sure`, `warning`, `error`.
  `sure: false` means the picked recording's title doesn't carry the tune name asked for: a possible mismatch. It is kept (Gordon decides), its tunes are left unnamed, and its module has `recording.possibleMismatch: true` and `recording.askedFor`.

## Asking the Mac mini (Tune Fetch)

Same address and key as Tutor's Tune Fetch (Tailscale only; key in the `X-Token` header or `token=`):

- `POST /studio` with JSON `{q, title?, artist?, composer?, tunes?, album?, track?}` (tunes: names split by " / "), or
  `GET /studio?q=…&composer=…`: queues a job, answers `202 {job}`.
- `GET /jobs`: `{jobs, icloud: {last_ok, waiting_since, pending}}`, the same jobs as `jobs.json`, for when iCloud is slow.
- Studio's own calls (studio/mac/STUDIO-API.md): `POST /studio/request?q=…&name=…` (one job per name; asking again
  returns it), `GET /studio/jobs` (newest first; status queued / fetching / mapping / done / failed, plus
  `possibleMismatch` and `warning`), `GET /studio/file?id=…&kind=module|audio` (from the Mac's local copies).

The server keeps finished files in a local outbox and copies them into iCloud Drive (audio before its module) as
soon as macOS lets it, so the app should only show a module once its audio file is there too.

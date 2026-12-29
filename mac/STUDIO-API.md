# Studio endpoints for Tune Fetch

Live on the Mac mini since Dec 28, 2026 (mac/tunefetch/server.py). The mini writes modules in the format
in MODULE.md (version 2), whose top-level fields are the ones listed below.

Studio's "Ask the mini" box and its "Waiting for a recording" list call these on the same Tune Fetch
server as /health, /search and /audio, with the same `token` query parameter. Until they exist, Studio
says the Mac doesn't take Studio requests yet and keeps working without them.

| Call | What it does | Answer |
|---|---|---|
| `POST /studio/request?q=…&name=…&token=…` | Start a job: find a good recording for `q` (a tune name plus type, or a link), fetch the audio, map it with studio-cli, write a tune module (MODULE.md) next to the audio in iCloud Drive › Tune Studio. `name` is the tune name as Gordon's Tunes list has it. | `{ "id": "…", "status": "queued" }` |
| `GET /studio/jobs?token=…` | Recent jobs, newest first. | `{ "jobs": [{ "id", "q", "name", "title", "status": "queued" \| "fetching" \| "mapping" \| "done" \| "failed", "error"?, "updated" }] }` |
| `GET /studio/file?id=…&kind=module&token=…` | The job's module JSON. | JSON |
| `GET /studio/file?id=…&kind=audio&token=…` | The job's audio. | audio bytes, `Content-Type` set |
| `GET /studio/library?token=…` | Every module the mini has made (its index.json), for "Get everything the mini has made". | `{ "items": [{ "module", "audio", "title", "artist", "key", "meter", "tunes", "possibleMismatch" }] }` |
| `GET /studio/file?module=<name>.tune.json&kind=module\|audio&token=…` | A library item's module or audio, by module file name. Served from the mini's outbox, its local copies or iCloud Drive › Tune Studio. | JSON or audio bytes |

Notes
- One job per tune name: asking again for a name that's queued or done returns that job.
- Studio asks by itself only for tunes newly marked Seed or Sprout in Tunes, never the whole backlog.
- Keep the module's `audio` field equal to the audio file's name, so a module imported from iCloud
  Drive finds its audio.

## Module fields Studio reads now

Studio's importer reads these, ignores anything else, and will follow MODULE.md once it lands:

```json
{
  "title": "Brightly or Darkly 05", "artist": "…", "album": "Brightly or Darkly", "track": 5,
  "composer": "…", "source": "https://…", "audio": "05 Maeve's.m4a", "duration": 241.3,
  "key": "D major", "meter": "4/4 reel", "beatsPerBar": 2,
  "beats": [0.52, 0.97, "… beat times in seconds (optional; else built from each pass's tempo)"],
  "tunes": [{
    "name": "Maeve's", "key": "D major", "type": "reel", "composer": "", "source": "",
    "form": "A(4 4 4 4) A B(4 4 4 4) B",
    "passes": [{ "start": 0.5, "end": 31.9, "bpm": 116, "octave": 0 }],
    "parts": [{ "label": "A", "pass": 0, "start": 0.5, "phrases": [4, 4, 4, 4] }],
    "history": { "composer": "", "trad": true, "earliest": "", "region": "", "history": "",
                 "sources": [{ "label": "", "url": "https://…" }], "guesses": [""] }
  }]
}
```
`tunesInTrack` is read as a synonym for `tunes`. A top-level `history` (a card or a list of cards,
each with a `title`) is read too.

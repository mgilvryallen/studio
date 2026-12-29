# Tune Studio for the Mac

A small native app (TuneStudio.swift, no Xcode project) that shows the Studio page in a window and keeps its
library in **iCloud Drive › Tune Studio**, the folder the Mac mini already fills with fetched tunes:

- every recording in that folder appears in the app; a tune module next to it (`<name>.tune.json`) gives it
  the mini's map, so it opens ready;
- a recording opened in the app is copied into the folder, so the other Mac gets it;
- maps, loops, albums and history cards go in `studio-data.json` in the same folder (the same record the
  web page keeps in the Tunes gist), merged newest-wins, with deletions remembered.

No token, no Tailscale: iCloud Drive does the syncing. The page itself comes from mgilvryallen.github.io/studio,
cached in ~/Library/Application Support/Tune Studio/web and refreshed in the background (so the app picks up
page changes on its next launch), with a copy inside the app for when there's no network.

## Build and install
    bash mac/app/build.sh --install
builds a universal (Apple silicon and Intel) app, signs it ad hoc, puts it in /Applications and copies it to
iCloud Drive › Tune Studio › App. On another Mac: drag Tune Studio from that folder to Applications. If macOS
says it can't check the app, Control-click it, choose Open, then Open (once).

Rebuild only when TuneStudio.swift changes; page changes arrive on their own.

`TUNESTUDIO_TEST=<seconds>` (and optionally `TUNESTUDIO_JS=<async function body>`) runs the app, prints what the
page reports after that long, and quits: used for build checks.

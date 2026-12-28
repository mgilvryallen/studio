# Keeping the front page current

This app (Studio) is one of the apps on https://mgilvryallen.github.io/ (repo `mgilvryallen/mgilvryallen.github.io`).
The front page shows the `description` in this app's `manifest.webmanifest`, read live, so the
manifest is where this app describes itself to the world.

Whenever a change adds, removes or renames something a person using the app would notice, update
in the same commit:

- `description` in `manifest.webmanifest`: one to three plain sentences on what the app does and
  its main features, in the same voice as the README. It is also the install prompt's text.
- the matching `<meta name="description">` in `index.html` (same text).
- the README's feature list.

If you can also reach the front page repo, update this app's fallback `about` line in its `APPS`
list to match (it's only shown if the manifest can't be read).

# Building

`index.html` is built: edit `src/` and run `python3 build.py`. Run the tests in `test/` (Node) before a commit.
`mac/studio-cli.js` is built too, by `python3 mac/build-cli.py`, from `src/fft.js`, `src/analysis.js` and `mac/cli-main.js`;
the Mac mini runs it (real-track tests in `mac/tests/`, see `mac/TESTS.md`). Keep the analysis in `src/analysis.js` only.

No Claude session reads, downloads or processes The Session's data dump (tunes.csv): its license forbids AI use.
The page handles it on the user's device. The Session's web pages may be linked and cited.

The service worker's cache is named `studio-…`. Tunes clears caches whose names start with `tune`, so never
name this app's cache that way.

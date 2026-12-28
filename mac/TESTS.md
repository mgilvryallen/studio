# Tune Studio regression tests

Real recordings, scored against what is known about them, so a fix for one track can't quietly break another.

## Running

```
cd tune-studio-cli
node tests/run-tests.js ~/Desktop/tune-studio            # all 17 tracks, 20 checks
node tests/run-tests.js ~/Desktop/tune-studio --only lady-of-the-lake
node tests/run-tests.js ~/Desktop/tune-studio --json score.json
```

The audio is not in this repo and must never be committed: the tests expect `lady-of-the-lake.m4a` and
`brightly-or-darkly/01.m4a … 16.m4a` in the folder given (they live on Gordon's Mac mini only). Needs Node and ffmpeg.

`tests/truth.json` holds the truth for each track:

- Lady of the Lake (Nora Brown & Stephanie Coleman): one tune; one time through is 66 beats, AABB with A of 4+5+4+4
  phrases; 6–8 times through; the first time through is an octave higher than the rest (Gordon's own notes).
- Brightly or Darkly, tracks 01–16: the number of tunes in each set, from the album's track list.

Checks: the tune count for every track (17). For Lady also: pass length found with no form given, times through
counted with the form given, and the octave drop after the first time through (3). That makes 20.

`studio-cli.js` can now be loaded as a module (`require('./studio-cli.js')` gives `TLA`, `FFT`, `analyzeTrack` and
`parseAnyForm`); run directly, it is the same command line as before.

## Scores

| Step | Score | What changed |
|---|---|---|
| Before (script at 1e0d75f) | 8 / 20 | Lady split into 2 tunes, pass length 16, no octave drop; tune count right on 8 of 16 album tracks |
| Continuous tune splitter | 16 / 20 | Lady one tune; 13 of 16 album tracks |
| Pass-length prior | 17 / 20 | Lady pass length 66 |
| Drone left out of the melody register | **18 / 20** | Lady octave drop found: 0 −1 −1 −1 −1 −1 −1 |

Each step kept every earlier pass passing.

## Causes and fixes

**1. Tunes over-split (Lady into 2, several album sets wrong).** The splitter took a yes/no match matrix
(similarity ≥ 0.8) over ±128 beats. A tempo change (Lady goes from about 98 to 157 beats a minute at 0:20 and back
to about 105 at 1:40, which is Gordon's "speed up") or a looser stretch dropped matches below 0.8, which read
as a new tune. Fix: `splitTunes` now scores every 8-beat block by how well the music around a candidate cut matches
the other side, anywhere in the track, against how well it matches its own side (best offset ±4 beats,
continuous similarity). It cuts only at local minima of that ratio ≤ 0.8, at least 8 blocks apart.

**2. Pass length 16 instead of 66.** In an AABB tune the music repeats at the length of one part almost as
strongly as at one time through, so the strongest lag was a part (16–17 beats), not the time through.
Neither centring the vectors nor octave-aware vectors separated the two. Fix: among the candidate lags (they
come as a doubling chain, 17 / 33 / 66 / 132), prefer the one nearest 64 beats, which is AABB of 8-bar parts at
2 beats a bar. Ties go to better coverage.

**3. No octave drop found.** The pitch track is dominated by the fiddle's open G drone: one note (MIDI 55)
holds 69% of confident frames. So the per-pass median was always 55, whatever octave the tune was in. Also,
beat-by-beat differences against pass 1 were too sparse once the tempo changed. Fix: find a drone (one exact note
with more than 30% of confident frames), leave it out of the melody pitch, and compare each time through's
melody register (median of all its confident non-drone pitches) with the first. With the drone out, the
registers are 67.3, then 62.4, 62.4, 61.7, 61.7, 59.6, 58.3. A whole octave shows as only 5–9 semitones
because the low octave's bottom notes fall under the 180 Hz pitch floor or onto the drone note and drop out.
So with a drone the threshold is 4.5 semitones; without one it stays at the old 8.

Tried and dropped: leaving the drone out of the tune-matching vectors too. It broke Lady's pass length
(49 beats) and didn't help track 06.

## Still missing (2)

- **Track 06**: 1 tune found, 2 known. The lowest cross/own ratio is 0.88 at about 110 s, well above the cut.
- **Track 12**: 2 tunes found, 1 known. A false cut at 38.7 s, ratio 0.78, just under the cut.

These pull one threshold in opposite directions, so they need a different cue, such as a key or tempo change
at the boundary, not a retuned number.

Checked on the real tracks and dropped: rejoining a split when the part after it matches the track's
opening, so the cut can be more sensitive. Track 12's false split at 39 s doesn't resemble the opening
(0.51 against 0.93 within the opening). Raising the cut to the 0.88 that track 06 needs adds splits on 08
(120 s) and 12 (74 s) that don't resemble their openings either (0.44, 0.63), so rejoining can't undo them.

## Caveats

- The 0.8 cut and the 64-beat prior are calibrated on these tracks. The 64-beat prior assumes reel- or
  hornpipe-style AABB of 8-bar parts. Jigs and tunes with other part lengths still get the lag nearest 64 of
  the chain they produce, but this hasn't been tested on any.
- Octaves on the album tracks have no truth yet. Without a drone they are judged on the old 8-semitone rule.
- The analysis in this file was built from a `src/` that isn't in this repo. These changes need porting there
  and into the web page (`splitTunes`, the lag choice in `findPasses`, `droneNote`, `beatVectors` notes, and the
  per-pass register octave).

## Round 2: meter, many-part tunes, rejoining splits (28 checks)

New truth: meter for Lady (2 a bar), track 10 (jigs, 6/8), track 12 (Humours of Glynn, slip jig, 9/8) and
Winds on the Tor (Gordon: a waltz); Grigsby's Hornpipe (Molsky) has at least 4 parts (Gordon: 5 or 6 maybe).
Score **26 / 28**. The original 20 are unchanged at 18; the two misses are still tracks 06 and 12.

- **Meter** (`TLA.meter`, `r.meter`): grouping in 3 if accents and the bass come round every 3 beats more
  strongly than every 4; beats split in 3 if onset energy at the beat's thirds is at least 0.45 of that at its
  half. The splits are 0.40 for the waltz and 0.53 for the slip jig, so that threshold sits on one track each.
  The 32-bar pass preference now follows the meter (64 beats in 2, 96 in 3), and so do phrases and bar marks.
  A 3/2 tune (border reel, polska) shows as 3 a bar; whether the beat heard is a half or a quarter can't be
  told from the grid, and none was tested.
- **Many parts**: layouts with 4–6 parts played twice and 3–8 played once. With more than 4 parts the score
  also asks that neighbouring different parts sound different. Grigsby's now reads A B C D of 28 beats each,
  not two long parts.
- **Rejoin**: a cut is dropped when the part after it opens the way the tune before it opened (≥ 0.9 of how
  well that opening matches within its own tune). Real tune changes on the album score 0.80 at most. This
  fixes a cut between two times through of Dixon's Reel.

## Round 3: slip jigs, schottis, polska (38 checks)

New meter truth: 6 more slip jigs (The Butterfly, Kid on the Mountain, The Foxhunter's, Hardiman the Fiddler,
A Fig for a Kiss, Drops of Brandy), two schottises (Härjedalsschottis, Skräplandschottis), Himlens polska and a
springleik from Gudbrandsdal, all brought in through the Mac mini's Tune Fetch studio jobs. Score **34 / 38**.

- Grouping now adds a structure cue to the accent cue: how much the melody repeats at 12/24/72 beats (bars of 3)
  against 8/16/32 (bars of 2). Accents alone read most solo-fiddle slip jigs as 2 a bar.
- Subdivision compares energy at a beat's thirds with its quarter, not its half. In bars of 2, energy at 2/3 but
  not 1/3 is swing (schottis), not a jig.
- Misses: Drops of Brandy (John Doherty, solo) and the springleik read as 2 a bar. Polska and springleik bars are
  uneven, so a fixed three-way grid fits them poorly; they need beat-length patterns within the bar.

## Round 4: Väsen Live in Japan, more reels (50 checks)

Added: 7 polskas/waltz/polka from Väsen's Live in Japan (track types from their titles), Master Crowley's
(64-beat reel) and The Star of Munster (reel). Score **43 / 50**.

- Fixed: in a short recording (two times through) a whole time through repeats only once, so its share fell
  under the cut and the 16-beat part won. Whole multiples of the best lag now stay candidates at 60% of its share.
- Meter misses: Glada polskan and the slängpolska read as 2 a bar; Calles vals as a slip jig (thirds cue too
  high on a waltz with triplet ornaments). Polskas are 4 of 6 right.
- Pipeline failure types: a tune named after a person ("Angus Mackenzie") matched a recording by that person
  and was marked sure; YouTube can refuse a download (403) once, and asking again worked.

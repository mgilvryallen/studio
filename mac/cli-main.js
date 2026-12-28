// ---- command line ----
// node studio-cli.js <audio file> [more files…] [--form "A(4 5 4 4) A B(4 4 4 4) B"] [--tracklist list.txt] [--json] [--out module.json] [--meta meta.json]
// --json prints the tune module (see MODULE.md); --out writes it to a file; --meta adds title, artist, composer, album, source.
// Several files are read as an album in the order given. --tracklist: one line per track, tunes split by " / ".
// --form applies to every tune; use " | " to give one per tune in a set, like "A8 A8 B8 B8 | A(4 5 4 4) A B B".
// One track, start to finish: beats, pitch, beat pictures, tunes, and the times through in each.
// forms: null, [form] for every tune, or one form per tune. Used by the command line and by tests.
function analyzeTrack(x, sr, forms) {
  const r = TLA.analyze([x], sr, {});
  const B = Array.from(r.beats), bv = TLA.beatVectors(Array.from(r.beatIdx), r.f0, r.conf, r.chroma, r.tuning);
  r.meter = TLA.meter(r.beatIdx, r.envZ, r.low, bv);
  const sp = TLA.splitTunes(bv, B, { forms: forms && forms.length === 1 ? null : forms, beatsPerBar: r.meter.beatsPerBar });
  if (forms && forms.length === 1) for (const tu of sp.tunes) tu.res = TLA.findPassesIn(bv, B, tu.lo, tu.hi, { form: forms[0], beatsPerBar: r.meter.beatsPerBar, beatsPerPhrase: 4 });
  return { r, B, bv, sp };
}
function parseAnyForm(txt) {
  const ph = TLA.parsePhraseForm(txt, 4); if (ph) return ph;
  const m = String(txt).toUpperCase().match(/^([A-Z\s]+?)\s*(\d+)$/); let def = 8, t = String(txt).toUpperCase(); if (m && !/\d/.test(m[1])) { def = +m[2]; t = m[1]; }
  const res = []; const re = /([A-Z])\s*(\d+)?/g; let r; while ((r = re.exec(t))) res.push({ label: r[1], phrases: TLA.splitPhrases((r[2] ? +r[2] : def) * 2, 4) });
  return res.length ? res : null;
}
if (require.main !== module) module.exports = { TLA, FFT, analyzeTrack, parseAnyForm };
else {
const { spawnSync } = require('child_process');
const fs = require('fs');
const args = process.argv.slice(2), opt = {}, files = [];
for (let i = 0; i < args.length; i++) { if (args[i].startsWith('--')) { const k = args[i].slice(2); if (k === 'json') opt.json = true; else opt[k] = args[++i]; } else files.push(args[i]); }
if (!files.length) { console.log('Usage: node studio-cli.js <audio file> [more files…] [--form "A(4 5 4 4) A B(4 4 4 4) B"] [--tracklist list.txt] [--json] [--out module.json] [--meta meta.json]'); process.exit(1); }
const SR = 22050;
const fmt = t => { const m = Math.floor(t / 60), s = t - 60 * m; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); };
const ord = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
const listed = opt.tracklist ? fs.readFileSync(opt.tracklist, 'utf8').split(/\r?\n/).map(l => l.replace(/^\s*\d+[\.\)]?\s*/, '').trim()).filter(Boolean).map(l => l.split(/\s+\/\s+/)) : [];
const formsArg = opt.form ? opt.form.split(/\s*\|\s*/) : [];
const out = [], say = s => out.push(s), album = [];
function track(file, ti) {
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  if (dec.status !== 0) { say(`\n#### ${file}\nffmpeg could not read the file: ${String(dec.stderr || dec.error || '').slice(0, 300)}`); return; }
  const buf = dec.stdout, x = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 4)));
  const meta = opt.meta ? JSON.parse(fs.readFileSync(opt.meta, 'utf8')) : {};
  const T0 = Date.now(), names = listed[ti] || meta.tunes || [];
  const forms = formsArg.length ? formsArg.map(parseAnyForm) : null;
  const { r, B, bv, sp } = analyzeTrack(x, SR, forms);
  say(`\n#### ${files.length > 1 ? 'Track ' + (ti + 1) + ': ' : ''}${file}`);
  say(`Length ${fmt(x.length / SR)} · ${B.length} beats · key ${r.key[0] ? r.key[0].name : '?'} · tuning ${r.tuning.toFixed(0)} cents from A440 · analysed in ${((Date.now() - T0) / 1000).toFixed(1)} s`);
  say(`Meter ${r.meter.label} · ${r.meter.beatsPerBar} beats a bar${r.meter.compound ? ', each split in 3' : ''} (grouping-in-3 score ${r.meter.grouping3}, thirds ${r.meter.thirds}, late ${r.meter.late})`);
  const tl = []; for (let t = 0; t < x.length / SR; t += 10) { const w = []; for (let i = 1; i < B.length; i++) if (B[i] >= t && B[i] < t + 10) w.push(B[i] - B[i - 1]); w.sort((a, b) => a - b); tl.push(w.length > 3 ? Math.round(60 / w[w.length >> 1]) : '-'); }
  say('Tempo every 10 s: ' + tl.join(' '));
  say(`Tune changes (each mark is 8 beats; _ = what came before hardly comes back after): ${Array.from(sp.novelty).map(v => v <= 0.8 ? '_' : v < 0.9 ? '-' : '^').join('')}`);
  say(`${sp.tunes.length} tune${sp.tunes.length > 1 ? 's' : ''} found` + (names.length ? `; the track list names ${names.length}${names.length !== sp.tunes.length ? ' (they differ, so check the change points)' : ''}` : '') + ':');
  // Top-level fields are the ones Studio's importer reads (title … beats); recording/analysis keep the rest.
  const base = require('path').basename(file);
  const rec = { format: 'tune-studio-module', version: 2, file: base, audio: base, listed: names,
    title: meta.title || null, artist: meta.artist || null, album: meta.album || null, track: meta.track || null, composer: meta.composer || null, source: meta.source || null,
    duration: Math.round(x.length / SR * 100) / 100, key: r.key[0] ? r.key[0].name : null, meter: r.meter.label, beatsPerBar: r.meter.beatsPerBar,
    beats: B.map(t => Math.round(t * 1000) / 1000),
    recording: { title: meta.title || null, artist: meta.artist || null, composer: meta.composer || null, album: meta.album || null, track: meta.track || null, source: meta.source || null, askedFor: meta.askedFor || null, possibleMismatch: !!meta.possibleMismatch, tunes: meta.tunes || names },
    analysis: { script: 'studio-cli.js', date: new Date().toISOString(), seconds: Math.round(x.length / SR * 10) / 10, key: r.key[0] ? r.key[0].name : null, tuningCents: Math.round(r.tuning),
      meter: r.meter, tempoEvery10s: tl },
    tunes: [] };
  sp.tunes.forEach((tu, k) => {
    const res = tu.res, nm = names[k] || 'Tune ' + (k + 1);
    const notes = r.notes.filter(n => n.t0 >= B[tu.lo] && n.t0 < (B[tu.hi] || x.length / SR)), kk = TLA.key(notes, null)[0];
    say(`\n  == ${nm} · ${fmt(B[tu.lo])}–${fmt(B[Math.min(tu.hi, B.length - 1)])} · key ${kk ? kk.name : '?'} · one time through = ${res.T} beats · form ${res.form.map(p => p.label + '(' + p.phrases.join(' ') + ')').join(' ')}`);
    if (res.lagInfo) say(`     pass length search (lag : share that repeats): ${res.lagInfo.top.join('  ')}`);
    res.passes.forEach((p, j) => {
      say(`     ${ord(j + 1)}: ${fmt(B[p.beat])}–${fmt(B[Math.min(p.end, B.length - 1)])} · ${Math.round(p.bpm)} beats/min · ${p.octave ? (p.octave < 0 ? 'down ' : 'up ') + Math.abs(p.octave) + ' octave' : 'same octave as the 1st'} · match to 1st ${p.sim.toFixed(2)}${p.sure ? '' : ' (weak: counted, not heard)'}${p.full ? '' : ' (cut short)'}`);
      p.parts.forEach((q, i) => {
        const nxt = p.parts[i + 1] ? p.parts[i + 1].beat : p.end, len = nxt - q.beat;
        say(`        ${q.label} at ${fmt(B[q.beat])} · ${len} beats · phrases ${q.phrases.join('+')}  ${q.phrases.map(n => '[' + ('x'.repeat(n).match(new RegExp('.{1,' + r.meter.beatsPerBar + '}', 'g')) || []).join(' ') + ']').join(' ')}`);
      });
    });
    const t3 = v => Math.round(v * 1000) / 1000, at = i => t3(B[Math.min(i, B.length - 1)]);
    rec.tunes.push({ name: nm, start: at(tu.lo), end: at(tu.hi), key: kk ? kk.name : null, passLength: res.T, T: res.T,
      form: res.form.map(q => q.label + '(' + q.phrases.join(' ') + ')').join(' '), formParts: res.form.map(q => ({ label: q.label, phrases: q.phrases.slice() })),
      parts: res.passes.flatMap((p, j) => p.parts.map(q => ({ label: q.label, pass: j, start: at(q.beat), phrases: q.phrases.slice() }))),
      passes: res.passes.map(p => ({ start: at(p.beat), end: at(p.end), startBeat: p.beat, bpm: Math.round(p.bpm * 10) / 10, octave: p.octave || 0, sim: Math.round(p.sim * 100) / 100, sure: !!p.sure, full: !!p.full,
        parts: p.parts.map((q, i) => ({ label: q.label, start: at(q.beat), startBeat: q.beat, beats: (p.parts[i + 1] ? p.parts[i + 1].beat : p.end) - q.beat, phrases: q.phrases.slice() })) })) });
  });
  album.push(rec);
}
say('Tune Studio report');
files.forEach(track);
if (files.length > 1) {
  say('\n#### Album summary (album order; tunes in set order)');
  album.forEach((a, i) => { say(`${i + 1}. ${a.tunes.map(t => `${t.name} [${fmt(t.start)}, ${t.passes.length}x, ${t.T} beats, ${t.passes.length ? Math.round(t.passes[0].bpm) : '?'}/min]`).join(' / ')}${a.listed.length && a.listed.length !== a.tunes.length ? `  ← list has ${a.listed.length}` : ''}`); });
}
if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(files.length === 1 ? album[0] : album, null, 1) + '\n');
if (opt.json) console.log(JSON.stringify(files.length === 1 ? album[0] : album)); else if (!opt.out) console.log(out.join('\n'));
}

#!/usr/bin/env node
// Scores Tune Studio's analysis against tests/truth.json on the real recordings.
// node tests/run-tests.js [audio folder, default ~/Desktop/tune-studio] [--only id,id] [--json out.json]
// Checks per track: the number of tunes found; the meter and number of parts where known. Lady of the Lake also: the pass length found with no form
// given, the number of times through with the form given, and the octave drop after the first time through.
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { analyzeTrack, parseAnyForm } = require('../studio-cli.js');
const args = process.argv.slice(2), opt = {}; const pos = [];
for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i]; else pos.push(args[i]);
const dir = pos[0] || path.join(process.env.HOME || '', 'Desktop/tune-studio'), SR = 22050;
const truth = JSON.parse(fs.readFileSync(path.join(__dirname, 'truth.json'), 'utf8'));
const only = opt.only ? opt.only.split(',') : null;
function decode(file) {
  const d = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  if (d.status !== 0) return null;
  const b = d.stdout; return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 4)));
}
let pass = 0, total = 0; const rows = [], out = [];
const check = (row, name, ok, got) => { total++; if (ok) pass++; row.push(`${ok ? 'ok  ' : 'MISS'} ${name}: ${got}`); return ok; };
for (const t of truth.tracks) {
  if (only && !only.includes(t.id)) continue;
  const file = path.join(dir, t.file), x = fs.existsSync(file) ? decode(file) : null, row = [];
  if (!x) { rows.push(`${t.id}: audio missing (${file})`); continue; }
  const a = analyzeTrack(x, SR, null), tunes = a.sp.tunes, rec = { id: t.id, tunes: tunes.length, cuts: tunes.map(u => +a.B[u.lo].toFixed(1)) };
  if (t.tunes) check(row, 'tunes', tunes.length === t.tunes, `${tunes.length} found, ${t.tunes} known` + (tunes.length > 1 ? ` (starts ${rec.cuts.map(c => c + 's').join(', ')})` : ''));
  if (t.meter) {
    const m = a.r.meter; rec.meter = m;
    check(row, 'meter', m.beatsPerBar === t.meter.beatsPerBar && m.compound === t.meter.compound && (t.meter.swung === undefined || m.swung === t.meter.swung), `${m.label} (known ${t.meter.beatsPerBar} a bar${t.meter.compound ? ', split in 3' : ''}${t.meter.swung ? ', swung' : ''})`);
  }
  if (t.minParts) {
    const labels = new Set(tunes[0].res.passes.length ? tunes[0].res.passes[0].parts.map(q => q.label) : []); rec.parts = [...labels].join('');
    check(row, 'parts in one time through', labels.size >= t.minParts, `${labels.size} (${rec.parts}), at least ${t.minParts} expected`);
  }
  if (t.passLength) {
    const T = tunes[0].res.T; rec.T = T;
    check(row, 'pass length, no form', Math.abs(T - t.passLength) <= 1, `${T} beats, ${t.passLength} known`);
  }
  if (t.form) {
    const f = analyzeTrack(x, SR, [parseAnyForm(t.form)]), ps = f.sp.tunes.flatMap(u => u.res.passes);
    rec.passes = ps.map(p => ({ t: +f.B[p.beat].toFixed(1), bpm: Math.round(p.bpm), octave: p.octave }));
    check(row, 'times through, with form', f.sp.tunes.length === 1 && ps.length >= t.passesWithForm[0] && ps.length <= t.passesWithForm[1], `${ps.length} in ${f.sp.tunes.length} tune(s), ${t.passesWithForm.join('-')} expected`);
    if (t.octaveDropAfterFirst) {
      const later = ps.slice(1), down = later.filter(p => p.octave === -1).length;
      check(row, 'octave drop after the first time through', ps.length > 1 && ps[0].octave === 0 && down >= later.length / 2, `octaves ${ps.map(p => p.octave).join(' ')}`);
    }
  }
  rows.push(`${t.id}\n  ` + row.join('\n  ')); out.push(rec);
}
console.log(rows.join('\n'));
console.log(`\nScore: ${pass} of ${total} checks`);
if (opt.json) fs.writeFileSync(opt.json, JSON.stringify({ pass, total, tracks: out }, null, 1));

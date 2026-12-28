const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js');
const TLA = vm.runInContext('TLA', ctx);
const synth = require('./synth');
let fails = 0; const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + ' ' + info); if (!ok) fails++; };

function evalCase(label, opts) {
  const s = synth(opts);
  const t0 = Date.now();
  const r = TLA.analyze([s.L, s.R], s.sr, {});
  const ms = Date.now() - t0;
  const truth = s.truth;
  // tempo: allow the pulse
  check(label + ' tempo', Math.abs(r.bpm - truth.bpm) / truth.bpm < 0.04, `bpm=${r.bpm.toFixed(1)} true=${truth.bpm} (${ms} ms for ${(s.L.length / s.sr).toFixed(0)} s)`);
  // beat F-measure within 70 ms
  const est = Array.from(r.beats), tb = truth.beats;
  let hit = 0, errs = []; const used = new Set();
  for (const b of tb) { let bi = -1, bd = 1; est.forEach((e, i) => { const d = Math.abs(e - b); if (d < bd && !used.has(i)) { bd = d; bi = i; } }); if (bd < 0.07) { hit++; used.add(bi); errs.push(est[bi] - b); } }
  const P = hit / est.length, Rc = hit / tb.length, F = 2 * P * Rc / (P + Rc || 1);
  errs.sort((a, b) => a - b); const med = errs[errs.length >> 1] || 0;
  check(label + ' beats', F > 0.9, `F=${F.toFixed(2)} (${est.length} found, ${tb.length} true), median offset ${(med * 1000).toFixed(0)} ms`);
  // downbeat
  const db = TLA.downbeat(Array.from(r.beatIdx), r.low, r.chroma, truth.per);
  const ones = est.filter((_, i) => i % truth.per === db.phase);
  let dh = 0; for (const d of truth.downbeats) if (ones.some(o => Math.abs(o - d) < 0.07)) dh++;
  check(label + ' downbeats', dh / truth.downbeats.length > 0.85, `${dh}/${truth.downbeats.length} bar starts right, conf=${db.conf.toFixed(2)}`);
  // tuning
  check(label + ' tuning', Math.abs(r.tuning - (opts.cents || 0)) < 6, `found ${r.tuning.toFixed(1)} cents, true ${opts.cents || 0}`);
  // notes: for each true note, is there a detected note of same pitch overlapping its middle?
  let nh = 0; for (const n of truth.notes) { const mid = (n.t0 + n.t1) / 2; if (r.notes.some(d => d.t0 <= mid && d.t1 >= mid && d.midi === n.midi)) nh++; }
  const prec = r.notes.filter(d => truth.notes.some(n => n.midi === d.midi && d.t0 < n.t1 && d.t1 > n.t0)).length / Math.max(1, r.notes.length);
  check(label + ' notes', nh / truth.notes.length > 0.8 && prec > 0.8, `${nh}/${truth.notes.length} true notes found, ${(prec * 100).toFixed(0)}% of ${r.notes.length} detected are right`);
  check(label + ' key', /^D major|^B minor/.test(r.key[0].name), r.key.map(k => k.name + ' ' + k.r.toFixed(2)).join(', '));
  return r;
}
evalCase('reel 112', { bpm: 112 });
evalCase('reel 96 +30c', { bpm: 96, cents: 30, seed: 3 });
evalCase('fast 124 -20c', { bpm: 124, cents: -20, seed: 11 });
evalCase('waltz 3/4', { bpm: 132, per: 3, sub: 2, seed: 5 });
console.log('fingers:', [55, 57, 62, 66, 69, 72, 73, 76, 81, 84].map(m => TLA.noteName(m) + '=' + (TLA.finger(m) || {}).label).join('  '));
process.exit(fails ? 1 : 0);

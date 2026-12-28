// Name-that-tune test: 2000 made-up ABC tunes, then a sloppy "hummed" memo of one of them.
const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js', 'tunes.js');
const TLA = vm.runInContext('TLA', ctx), TLT = vm.runInContext('TLT', ctx);
let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const LET = 'CDEFGABcdefgab';
function randTune(k) {
  // reel-like: 8-bar A and B, eighth notes, stepwise with leaps
  let pos = 7 + Math.floor(rnd() * 4); const bar = () => { let b = ''; for (let i = 0; i < 8; i++) { pos = Math.max(0, Math.min(LET.length - 1, pos + [-2, -1, -1, 1, 1, 2, 3, -3, 0][Math.floor(rnd() * 9)])); b += LET[pos]; if (i === 3) b += ' '; } return b; };
  const A = Array.from({ length: 8 }, bar), B = Array.from({ length: 8 }, bar);
  return `|:${A.join('|')}:|\n|:${B.join('|')}:|`;
}
const keys = ['Dmajor', 'Gmajor', 'Amajor', 'Edorian', 'Adorian', 'Bminor', 'Emajor', 'Fmajor'];
let csv = 'tune_id,setting_id,name,type,meter,mode,abc\n';
const tunes = [];
for (let k = 1; k <= 2000; k++) { const abc = randTune(k), key = keys[k % keys.length]; tunes.push({ abc, key }); csv += `${k},${k},"Tune ${k}",reel,4/4,${key},"${abc}"\n`; }
let t0 = Date.now(); const idx = TLT.buildIndex(csv); const buildMs = Date.now() - t0;
console.log(`index: ${idx.items.length} tunes, ${idx.all.length} intervals, ${buildMs} ms; form of tune 1: ${idx.items[0].form.map(f => f.label + f.bars).join(' ')}`);
const sr = 44100;
function hum(notes, durs, opts) {
  const unit = opts.unit, trans = opts.trans, x = [];
  let ph = 0;
  for (let i = 0; i < notes.length; i++) {
    if (opts.drop && rnd() < opts.drop) continue;
    const f = 440 * Math.pow(2, (notes[i] + trans - 69 + (rnd() - 0.5) * opts.sloppy / 100) / 12);
    const n = Math.round(durs[i] * unit * (0.85 + 0.3 * rnd()) * sr);
    for (let j = 0; j < n; j++) {
      const vib = 1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * j / sr);
      ph += 2 * Math.PI * f * vib / sr;
      const env = Math.min(1, j / 400, (n - j) / 400);
      x.push(0.3 * env * (Math.sin(ph) + 0.4 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph)) + 0.01 * (rnd() - 0.5));
    }
  }
  return Float32Array.from(x);
}
function identify(x) {
  const { x: m, rate } = TLA.toMono([x], sr);
  const ft = TLA.features(m, rate);
  const envZ = TLA.zscore(ft.env, Math.round(ft.fps * 0.75));
  const p = TLA.pitch(m, rate, ft.rms, null, { fmin: 75, hpf: 60 });
  const nl = TLA.notes(p.f0, p.conf, ft.fps, envZ, TLA.tuning(p.f0, p.conf));
  const q = TLT.intervals(nl.map(n => n.midi));
  return { res: TLT.match(idx, q, { top: 10 }), n: nl.length, q: q.length };
}
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + ' ' + info); if (!ok) fails++; };
const cases = [
  { name: 'hummed A part, low, sloppy', tune: 137, from: 0, bars: 4, trans: -12, sloppy: 40, drop: 0.05, unit: 0.16 },
  { name: 'whistled B part, high', tune: 1501, from: 64, bars: 4, trans: 12, sloppy: 25, drop: 0.03, unit: 0.12 },
  { name: 'fiddle pitch, middle of A', tune: 777, from: 24, bars: 4, trans: 0, sloppy: 15, drop: 0, unit: 0.14 },
  { name: 'hummed, transposed a 4th, 3 bars', tune: 42, from: 8, bars: 3, trans: -7, sloppy: 40, drop: 0.08, unit: 0.18 },
  { name: 'very sloppy (60 cents), 6 bars', tune: 1999, from: 0, bars: 6, trans: -12, sloppy: 60, drop: 0.1, unit: 0.16 }
];
for (const c of cases) {
  const p = TLT.parseABC(tunes[c.tune - 1].abc, tunes[c.tune - 1].key);
  const a = c.from, b = Math.min(p.notes.length, a + c.bars * 8);
  t0 = Date.now(); const r = identify(hum(p.notes.slice(a, b), p.durs.slice(a, b), c)); const ms = Date.now() - t0;
  const rank = r.res.findIndex(x => x.name === 'Tune ' + c.tune) + 1;
  check(c.name, rank === 1, `rank ${rank || '>10'} (${r.n} notes heard, top: ${r.res.slice(0, 3).map(x => x.name + ' ' + x.score.toFixed(2)).join(', ')}) ${ms} ms`);
}
process.exit(fails ? 1 : 0);

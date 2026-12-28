const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js'); const TLA = vm.runInContext('TLA', ctx);
const synth = require('./synth');
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + ' ' + info); if (!ok) fails++; };
function run(label, form, seed) {
  const s = synth({ bpm: 110, form, seed });
  const r = TLA.analyze([s.L, s.R], s.sr, {});
  const per = 2, db = TLA.downbeat(Array.from(r.beatIdx), r.low, r.chroma, per);
  const B = Array.from(r.beats), bars = [];
  for (let i = db.phase; i + per < B.length; i += per) bars.push({ a: B[i], b: B[i + per] });
  const g = TLA.guessForm(bars, r.notes, r.chroma, r.fps);
  const got = g.map(p => p.label + '@' + p.bar).join(' ');
  // truth: bar index of each part start in the found bar list
  const want = s.truth.partStarts.map(p => { const t = s.truth.downbeats[p.bar]; const i = bars.findIndex(b => Math.abs(b.a - t) < 0.08); return p.label + '@' + i; }).join(' ');
  check(label, got === want, `\n   guessed ${got}\n   true    ${want}`);
}
run('AABB x2', [['A', 8], ['A', 8], ['B', 8], ['B', 8], ['A', 8], ['A', 8], ['B', 8], ['B', 8]], 21);
run('AABBCC', [['A', 8], ['A', 8], ['B', 8], ['B', 8], ['C', 8], ['C', 8]], 4);
run('crooked A9 B7', [['A', 9], ['A', 9], ['B', 7], ['B', 7], ['A', 9], ['A', 9]], 9);
run('16-bar AB', [['A', 16], ['B', 16], ['A', 16], ['B', 16]], 13);
process.exit(fails ? 1 : 0);

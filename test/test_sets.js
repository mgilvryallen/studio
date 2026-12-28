// Sets: two and three tunes back to back. Does it find where each tune starts, and each tune's passes?
const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js'); const TLA = vm.runInContext('TLA', ctx);
const { set } = require('./synth_oldtime');
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (info ? ' ' + info : '')); if (!ok) fails++; };
const AABB = [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']];
const P = (bpm, k, oct) => Array.from({ length: k }, () => ({ bpm, oct: oct || 0 }));
function run(label, tunes) {
  const s = set(tunes), T0 = Date.now();
  const r = TLA.analyze([s.L, s.R], s.sr, {});
  const B = Array.from(r.beats), bv = TLA.beatVectors(Array.from(r.beatIdx), r.f0, r.conf, r.chroma, r.tuning);
  const out = TLA.splitTunes(bv, B, {});
  const got = out.tunes.map(t => B[t.res.passes.length ? t.res.passes[0].beat : t.lo]);
  const want = s.truth.tunes.map(t => t.start);
  check(label + ': tunes found', got.length === want.length && got.every((t, i) => Math.abs(t - want[i]) < 0.1), `${got.length} at ${got.map(t => t.toFixed(1)).join(' ')} | true ${want.map(t => t.toFixed(1)).join(' ')} | low points ${Array.from(out.novelty).map(v => v.toFixed(1)).join('').length ? '' : ''}`);
  out.tunes.forEach((t, i) => {
    const tr = s.truth.tunes[i]; if (!tr) return;
    const ps = t.res.passes.map(p => B[p.beat]);
    const okP = ps.length === tr.passStarts.length && ps.every((x, j) => Math.abs(x - tr.passStarts[j]) < 0.1);
    const lens = t.res.form.map(p => p.label + p.phrases.reduce((a, b) => a + b, 0)).join(' '), wl = tr.form.map(p => p.label + p.phrases.reduce((a, b) => a + b, 0)).join(' ');
    check(`${label}: tune ${i + 1} passes and form`, okP && lens === wl, `${ps.length} passes (${ps.map(x => x.toFixed(1)).join(' ')}; true ${tr.passStarts.map(x => x.toFixed(1)).join(' ')}) · ${lens} (true ${wl}) · ${t.res.passes.map(p => Math.round(p.bpm)).join('/')}`);
  });
  console.log('   novelty by block: ' + Array.from(out.novelty).map(v => v < 0.3 ? '_' : v < 0.6 ? '-' : '^').join('') + ' · ' + ((Date.now() - T0) / 1000).toFixed(1) + ' s');
}
run('Two reels, G then D', [{ seed: 3, form: AABB, passes: P(112, 3) }, { seed: 4, transpose: -5, form: AABB, passes: P(112, 3) }]);
run('Two reels, same key, same length', [{ seed: 13, form: AABB, passes: P(110, 3) }, { seed: 14, form: AABB, passes: P(110, 3) }]);
run('Three tunes: crooked, then faster, then a jig', [{ seed: 5, passes: P(104, 2) }, { seed: 6, transpose: 2, form: AABB, passes: P(124, 3) }, { seed: 7, transpose: -5, sub: 3, form: AABB, passes: P(118, 3) }]);
run('Single tune (no false splits)', [{ seed: 9, form: AABB, passes: P(112, 4) }]);
run('Single tune with octave drop and speed-up', [{ seed: 8, passes: [{ bpm: 104, oct: 0 }, { bpm: 104, oct: 0 }, { bpm: 132, oct: -12 }, { bpm: 133, oct: -12 }] }]);
process.exit(fails ? 1 : 0);

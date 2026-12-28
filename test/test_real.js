// Harder made-up recordings shaped by what real tracks did on the Mac mini (Dec 28):
// repetitive tunes (16-beat cycles look like a pass), loud banjo hiding the fiddle's octave drop,
// a tune that slows down at the end (was split off as a second tune), a single long tune with variations.
const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js'); const TLA = vm.runInContext('TLA', ctx);
const synth = require('./synth_oldtime'), { set } = synth;
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (info ? ' ' + info : '')); if (!ok) fails++; };
const AABB = [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']], LADY = [['A', [4, 5, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']];
const P = (bpm, k, oct) => Array.from({ length: k }, () => ({ bpm, oct: oct || 0 }));
function an(s) { const r = TLA.analyze([s.L, s.R], s.sr, {}); const B = Array.from(r.beats); return { r, B, bv: TLA.beatVectors(Array.from(r.beatIdx), r.f0, r.conf, r.chroma, r.tuning, r.cen, r.spec) }; }
function single(label, o) {
  const s = synth(Object.assign({ sr: 22050 }, o)), { B, bv } = an(s);
  const res = TLA.findPasses(bv, B, {});
  const want = s.truth.passStarts, got = res.passes.map(p => B[p.beat]);
  check(label + ': pass length', res.T === s.truth.beatsPerPass, `${res.T} beats (true ${s.truth.beatsPerPass})` + (res.lagInfo ? ' · ' + res.lagInfo.top.join(' ') : ''));
  check(label + ': times through', got.length === want.length && got.every((t, i) => Math.abs(t - want[i]) < 0.1), `${got.length} (true ${want.length})`);
  check(label + ': octave per pass', res.passes.every((p, i) => (p.octave || (p.lower ? -1 : 0)) * 12 === (s.truth.oct[i] || 0)), res.passes.map(p => p.octave + (p.lower ? 'L' : '')).join(' ') + ' (true ' + s.truth.oct.map(v => v / 12).join(' ') + ')');
  const sp = TLA.splitTunes(bv, B, {});
  check(label + ': stays one tune', sp.tunes.length === 1, sp.tunes.length + ' tunes · ' + Array.from(sp.novelty).map(v => v < 0.3 ? '_' : v < 0.6 ? '-' : '^').join(''));
}
single('Repetitive AABB, varied every pass', { seed: 41, form: AABB, repeat: true, vary: 0.12, varyAll: true, jitter: 0.02, passes: P(112, 4) });
single('Repetitive crooked Lady shape', { seed: 42, form: LADY, repeat: true, vary: 0.1, varyAll: true, jitter: 0.02, passes: [...P(104, 2), ...P(132, 3, -12)] });
single('Loud banjo, quiet fiddle drops an octave', { seed: 43, banjoGain: 2.5, fiddleGain: 0.6, vary: 0.08, passes: [...P(104, 2), ...P(130, 3, -12)] });
single('Same tune slows down at the end', { seed: 44, form: AABB, vary: 0.15, varyAll: true, jitter: 0.025, passes: [...P(118, 3), ...P(98, 2)] });
single('Long single tune, 7 passes, varied', { seed: 45, form: AABB, repeat: true, vary: 0.18, varyAll: true, jitter: 0.025, passes: P(116, 7) });
// sets with similar tunes (same key, both repetitive)
function aset(label, tunes) {
  const s = set(tunes), { B, bv } = an(s);
  const sp = TLA.splitTunes(bv, B, {}); const got = sp.tunes.map(t => B[t.res.passes.length ? t.res.passes[0].beat : t.lo]), want = s.truth.tunes.map(t => t.start);
  check(label, got.length === want.length && got.every((t, i) => Math.abs(t - want[i]) < 0.15), `${got.length} tunes at ${got.map(t => t.toFixed(1)).join(' ')} (true ${want.map(t => t.toFixed(1)).join(' ')}) · ${Array.from(sp.novelty).map(v => v < 0.3 ? '_' : v < 0.6 ? '-' : '^').join('')}`);
}
aset('Set of three repetitive reels, same key', [{ seed: 51, form: AABB, repeat: true, vary: 0.1, varyAll: true, passes: P(114, 3) }, { seed: 52, form: AABB, repeat: true, vary: 0.1, varyAll: true, passes: P(114, 3) }, { seed: 53, form: AABB, repeat: true, vary: 0.1, varyAll: true, passes: P(114, 3) }]);
aset('Set of two, played twice each', [{ seed: 54, form: AABB, vary: 0.1, varyAll: true, passes: P(110, 2) }, { seed: 55, form: AABB, transpose: -5, vary: 0.1, varyAll: true, passes: P(112, 2) }]);
aset('Three tunes, same key, shared cadences, twice each', [{ seed: 61, form: AABB, repeat: true, shareEnd: 5, vary: 0.1, varyAll: true, passes: P(112, 2) }, { seed: 62, form: AABB, repeat: true, shareEnd: 5, vary: 0.1, varyAll: true, passes: P(113, 2) }, { seed: 63, form: AABB, repeat: true, shareEnd: 5, vary: 0.1, varyAll: true, passes: P(112, 2) }]);
aset('Jig then two reels, loud banjo', [{ seed: 64, sub: 3, form: AABB, banjoGain: 2, vary: 0.1, varyAll: true, passes: P(116, 3) }, { seed: 65, form: AABB, banjoGain: 2, transpose: 2, vary: 0.1, varyAll: true, passes: P(112, 2) }, { seed: 66, form: AABB, banjoGain: 2, vary: 0.1, varyAll: true, passes: P(112, 3) }]);
process.exit(fails ? 1 : 0);

// Whole-recording analysis on a synthetic old-time duet shaped like Lady of the Lake:
// AABB with a crooked A (phrases 4,5,4,4 beats), two passes high, then down an octave and faster.
const load = require('./load'), vm = require('vm');
const ctx = load('fft.js', 'analysis.js'); const TLA = vm.runInContext('TLA', ctx);
const synth = require('./synth_oldtime');
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (info ? ' ' + info : '')); if (!ok) fails++; };
function run(label, opts, typedForm) {
  const s = synth(opts); const T0 = Date.now();
  const r = TLA.analyze([s.L, s.R], s.sr, {});
  const B = Array.from(r.beats);
  // beat accuracy
  let hit = 0; for (const t of s.truth.beats) if (B.some(b => Math.abs(b - t) < 0.05)) hit++;
  const extra = B.filter(b => b > s.truth.beats[0] - 0.1 && b < s.truth.end + 0.1 && !s.truth.beats.some(t => Math.abs(b - t) < 0.05)).length;
  check(label + ': beats', hit / s.truth.beats.length > 0.95 && extra < 4, `${hit}/${s.truth.beats.length} found, ${extra} extra`);
  const bv = TLA.beatVectors(Array.from(r.beatIdx), r.f0, r.conf, r.chroma, r.tuning);
  const form = typedForm ? TLA.parsePhraseForm(typedForm) : null;
  const res = TLA.findPasses(bv, B, { form });
  const want = s.truth.passStarts;
  const got = res.passes.map(p => B[p.beat]);
  const startsOk = got.length === want.length && got.every((t, i) => Math.abs(t - want[i]) < 0.08);
  check(label + ': times through', startsOk, `found ${got.length} (want ${want.length}) at ${got.map(t => t.toFixed(2)).join(' ')} | true ${want.map(t => t.toFixed(2)).join(' ')}` + (res.lagInfo ? ' | lags ' + res.lagInfo.top.join(' ') : ''));
  const fstr = res.form.map(p => p.label + '(' + p.phrases.join(' ') + ')').join(' ');
  const lens = res.form.map(p => p.label + p.phrases.reduce((a, b) => a + b, 0)).join(' ');
  const wantLens = s.truth.form.map(p => p.label + p.phrases.reduce((a, b) => a + b, 0)).join(' ');
  check(label + ': part lengths in beats', lens === wantLens, `${lens} (true ${wantLens}) · ${fstr}`);
  const bpmOk = res.passes.every((p, i) => !s.truth.bpm[i] || Math.abs(p.bpm - s.truth.bpm[i]) / s.truth.bpm[i] < 0.04);
  check(label + ': tempo per pass', bpmOk, res.passes.map(p => Math.round(p.bpm)).join(' ') + ' (true ' + s.truth.bpm.join(' ') + ')');
  const octOk = res.passes.every((p, i) => p.octave * 12 === s.truth.oct[i]);
  check(label + ': octave per pass', octOk, res.passes.map(p => p.octave).join(' ') + ' (true ' + s.truth.oct.map(o => o / 12).join(' ') + ')');
  // part starts
  const tp = s.truth.partStarts; const gp = res.passes.flatMap(p => p.parts.map(q => ({ label: q.label, t: B[q.beat] })));
  const partsOk = gp.length === tp.length && gp.every((q, i) => q.label === tp[i].label && Math.abs(q.t - tp[i].t) < 0.08);
  check(label + ': part starts', partsOk, `${gp.length}/${tp.length}` + (partsOk ? '' : ' first bad: ' + JSON.stringify(gp.find((q, i) => !tp[i] || Math.abs(q.t - tp[i].t) >= 0.08))));
  console.log('   ' + ((Date.now() - T0) / 1000).toFixed(1) + ' s for ' + (s.L.length / s.sr).toFixed(0) + ' s of audio');
}
run('Lady-shaped, auto', {});
run('Lady-shaped, typed form', { seed: 5 }, 'A(4 5 4 4) A B(4 4 4 4) B');
run('Straight AABB 16/16, steady', { seed: 3, form: [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']], passes: [{ bpm: 116, oct: 0 }, { bpm: 117, oct: 0 }, { bpm: 118, oct: 0 }] });
run('Harder: banjo intro, sloppier, varied, tempo ramps up', { seed: 8, introBeats: 4, jitter: 0.025, vary: 0.12, ramp: 6, passes: [{ bpm: 100, oct: 0 }, { bpm: 102, oct: 0 }, { bpm: 128, oct: -12 }, { bpm: 131, oct: -12 }] });
run('Harder, typed form', { seed: 9, introBeats: 4, jitter: 0.025, vary: 0.12, ramp: 6, passes: [{ bpm: 100, oct: 0 }, { bpm: 102, oct: 0 }, { bpm: 128, oct: -12 }, { bpm: 131, oct: -12 }] }, 'A(4 5 4 4) A B(4 4 4 4) B');
run('AABB 16/16, octave drop and faster, 6 passes', { seed: 21, introBeats: 2, jitter: 0.02, vary: 0.1, ramp: 4, form: [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']], passes: [{ bpm: 110, oct: 0 }, { bpm: 111, oct: 0 }, { bpm: 140, oct: -12 }, { bpm: 141, oct: -12 }, { bpm: 142, oct: -12 }, { bpm: 112, oct: 0 }] });
run('Crooked B too: A(4 4 4 4) B(4 4 6 4), slower 88 to 120', { seed: 31, jitter: 0.02, vary: 0.08, form: [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 6, 4]], ['B']], passes: [{ bpm: 88, oct: 0 }, { bpm: 90, oct: 0 }, { bpm: 120, oct: -12 }] });
process.exit(fails ? 1 : 0);

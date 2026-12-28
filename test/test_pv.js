const load = require('./load');
const ctx = load('fft.js', 'pv.js');
const vm = require('vm');
const Stretcher = vm.runInContext('Stretcher', ctx);
const sr = 44100;
function tone(f, sec, amp = 0.5) { const n = Math.round(sec * sr), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr); return x; }
function run(st, sec) { const n = Math.round(sec * sr), L = new Float32Array(n), R = new Float32Array(n); for (let o = 0; o < n; o += 128) { const m = Math.min(128, n - o); const a = new Float32Array(m), b = new Float32Array(m); st.render(a, b, m); L.set(a, o); R.set(b, o); } return [L, R]; }
function freqOf(x, a, b) { // zero-crossing estimate refined
  let zc = 0, first = -1, lastz = -1;
  for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) { const fr = i - 1 + (-x[i - 1]) / (x[i] - x[i - 1]); if (first < 0) first = fr; lastz = fr; zc++; }
  return (zc - 1) * sr / (lastz - first);
}
function rms(x, a, b) { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); }
let fails = 0; const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + ' ' + info); if (!ok) fails++; };

// 1. identity: speed 1, pitch 0 reproduces input after a fixed delay
{
  const n = sr * 2, x = new Float32Array(n);
  let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * 330 * i / sr) + 0.2 * Math.sin(2 * Math.PI * 1234.5 * i / sr) + 0.1 * rnd();
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(1, 0);
  const [y] = run(st, 1.9);
  let best = 0, bestLag = 0; // find lag
  for (let lag = 0; lag < 3000; lag++) { let s = 0; for (let i = 20000; i < 24000; i++) s += y[i] * x[i - lag]; if (s > best) { best = s; bestLag = lag; } }
  let err = 0, sig = 0; for (let i = 10000; i < 80000; i++) { const e = y[i] - x[i - bestLag]; err += e * e; sig += x[i - bestLag] ** 2; }
  const snr = 10 * Math.log10(sig / err);
  check('identity at 1x', snr > 40, `lag=${bestLag} snr=${snr.toFixed(1)}dB`);
  // playhead accuracy: now() should match (outputIndex - lag)/sr
  const st2 = new Stretcher(sr); st2.setSource(x, x); st2.setRate(1, 0); run(st2, 1.0);
  const t = st2.now(); check('playhead at 1x', Math.abs(t - (1.0 * sr - bestLag) / sr) < 0.02, `now=${t.toFixed(4)} expect=${((sr - bestLag) / sr).toFixed(4)}`);
}
// 2. half speed keeps pitch, doubles duration
{
  const x = tone(440, 3);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(0.5, 0);
  const [y] = run(st, 5);
  const f = freqOf(y, sr, 4 * sr);
  check('half speed pitch', Math.abs(f - 440) < 1, `f=${f.toFixed(2)}`);
  const lvl = rms(y, sr, 4 * sr); check('half speed level', Math.abs(lvl - 0.5 / Math.SQRT2) < 0.03, `rms=${lvl.toFixed(3)}`);
  check('half speed position', Math.abs(st.now() - 2.5) < 0.05, `now=${st.now().toFixed(3)}`);
}
// 3. pitch up two semitones at full speed
{
  const x = tone(440, 3);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(1, 2);
  const [y] = run(st, 2.5);
  const f = freqOf(y, sr / 2, 2 * sr);
  check('pitch +2', Math.abs(f - 440 * Math.pow(2, 2 / 12)) < 1, `f=${f.toFixed(2)} want ${(440 * Math.pow(2, 2 / 12)).toFixed(2)}`);
  check('pitch +2 position', Math.abs(st.now() - 2.5) < 0.05, `now=${st.now().toFixed(3)}`);
}
// 4. slow and down: 0.6x, -3 semitones, 25 cents
{
  const x = tone(660, 4);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(0.6, -3.25);
  const [y] = run(st, 5);
  const want = 660 * Math.pow(2, -3.25 / 12), f = freqOf(y, sr, 4 * sr);
  check('0.6x -3.25 st', Math.abs(f - want) < 1, `f=${f.toFixed(2)} want ${want.toFixed(2)}`);
  check('0.6x position', Math.abs(st.now() - 3) < 0.06, `now=${st.now().toFixed(3)}`);
}
// 5. loop wraps and stays inside
{
  const x = tone(440, 6);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(0.75, 0); st.setLoop(true, 1.0, 2.0, false); st.seek(1.0);
  let wraps = 0, minT = 9, maxT = 0;
  for (let k = 0; k < 600; k++) { const a = new Float32Array(128), b = new Float32Array(128); st.render(a, b, 128); while (st.events.length) if (st.events.shift() === 'wrap') wraps++; const t = st.now(); if (k > 20) { minT = Math.min(minT, t); maxT = Math.max(maxT, t); } }
  // 600*128/44100 = 1.74 s output at 0.75x = 1.3 s source -> 1 wrap
  check('loop wraps', wraps === 1 && minT > 0.95 && maxT < 2.06, `wraps=${wraps} range=${minT.toFixed(3)}-${maxT.toFixed(3)}`);
}
// 6. echo gap leaves silence the length of the loop
{
  const x = tone(440, 6);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(1, 0); st.setLoop(true, 1.0, 2.0, true); st.seek(1.0);
  const [y] = run(st, 3.2);
  const a = rms(y, Math.round(0.2 * sr), Math.round(0.9 * sr)), g = rms(y, Math.round(1.2 * sr), Math.round(1.9 * sr)), b = rms(y, Math.round(2.2 * sr), Math.round(2.9 * sr));
  check('echo gap', a > 0.3 && g < 0.01 && b > 0.3, `play=${a.toFixed(3)} gap=${g.toFixed(4)} again=${b.toFixed(3)}`);
}
// 7. stereo stays stereo: left-only signal stays left
{
  const n = sr * 2, L = tone(500, 2), R = new Float32Array(n);
  const st = new Stretcher(sr); st.setSource(L, R); st.setRate(0.7, 1);
  const [yl, yr] = run(st, 2);
  check('stereo separation', rms(yr, sr / 2, sr * 1.5) < 0.01 * rms(yl, sr / 2, sr * 1.5), `L=${rms(yl, sr / 2, sr * 1.5).toFixed(3)} R=${rms(yr, sr / 2, sr * 1.5).toFixed(5)}`);
}
// 8. speed: real-time factor
{
  const x = tone(440, 30);
  const st = new Stretcher(sr); st.setSource(x, x); st.setRate(0.5, 3);
  const t0 = Date.now(); run(st, 20); const ms = Date.now() - t0;
  check('cpu', ms < 4000, `${ms} ms for 20 s of output (${(20000 / ms).toFixed(0)}x real time)`);
}
process.exit(fails ? 1 : 0);

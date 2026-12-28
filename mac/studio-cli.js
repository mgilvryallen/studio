#!/usr/bin/env node
// Tune Studio analysis from the command line. Needs Node and ffmpeg. Built by mac/build-cli.py from src/.
'use strict';
// Radix-2 complex FFT, in place. re/im are Float64Array or Float32Array of length n (power of 2).
// Shared by the player (AudioWorklet) and the analysis worker.
class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0, x = i;
      for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos(2 * Math.PI * i / n);
      this.sin[i] = Math.sin(2 * Math.PI * i / n);
    }
  }
  // inverse=false: X_k = sum x_j e^{-2pi i jk/n}. inverse=true: includes 1/n scaling.
  transform(re, im, inverse) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = this.cos[t], wi = sgn * this.sin[t];
          const a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) { const s = 1 / n; for (let i = 0; i < n; i++) { re[i] *= s; im[i] *= s; } }
  }
}
if (typeof module !== 'undefined') module.exports = { FFT };

// Analysis for the tune learner: beats, bars, pitch, notes, key, tuning.
// Runs in a Web Worker on the whole recording, and on the page for small redos.
const TLA = (function () {
  const RATE_TARGET = 12000, N = 512, HOP = 128;
  const NAMES_SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const NAMES_FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

  // Mix to mono and decimate to about 12 kHz with a windowed-sinc low-pass.
  function toMono(chs, sr) {
    const d = Math.max(1, Math.round(sr / RATE_TARGET)), rate = sr / d;
    const n = chs[0].length, m = Math.floor(n / d);
    const out = new Float32Array(m);
    const taps = d === 1 ? 1 : 8 * d + 1, half = (taps - 1) >> 1, h = new Float64Array(taps);
    if (d === 1) h[0] = 1; else {
      const fc = 0.45 / d; let s = 0;
      for (let i = 0; i < taps; i++) { const k = i - half; const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k); const w = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (taps - 1)); h[i] = sinc * w; s += h[i]; }
      for (let i = 0; i < taps; i++) h[i] /= s;
    }
    const nc = chs.length, g = 1 / nc;
    for (let j = 0; j < m; j++) {
      const c = j * d; let acc = 0;
      const lo = Math.max(0, c - half), hi = Math.min(n - 1, c + half);
      for (let ch = 0; ch < nc; ch++) { const x = chs[ch]; for (let i = lo; i <= hi; i++) acc += x[i] * h[i - c + half]; }
      out[j] = acc * g;
    }
    return { x: out, rate };
  }

  // Short-time spectra -> onset strength, low-band onset strength, chroma.
  function features(x, rate, onProgress) {
    const fft = new FFT(N), nf = Math.max(1, Math.floor((x.length - N) / HOP) + 1), hb = N / 2;
    const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const env = new Float32Array(nf), low = new Float32Array(nf), rms = new Float32Array(nf);
    const chroma = new Float32Array(nf * 12);
    const re = new Float64Array(N), im = new Float64Array(N);
    let prev = new Float64Array(hb), cur = new Float64Array(hb);
    const lowBin = Math.round(260 * N / rate);
    const pcOf = new Int8Array(hb).fill(-1);
    for (let k = 1; k < hb; k++) { const f = k * rate / N; if (f > 95 && f < 2200) pcOf[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; }
    for (let f = 0; f < nf; f++) {
      const o = f * HOP; let e = 0;
      for (let i = 0; i < N; i++) { const v = x[o + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      rms[f] = Math.sqrt(e / N);
      fft.transform(re, im, false);
      let flux = 0, lf = 0;
      for (let k = 1; k < hb; k++) {
        const mg = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        const lm = Math.log(1 + 100 * mg); cur[k] = lm;
        const dd = lm - prev[k];
        if (dd > 0) { flux += dd; if (k <= lowBin) lf += dd; }
        const pc = pcOf[k]; if (pc >= 0) chroma[f * 12 + pc] += mg;
      }
      env[f] = flux; low[f] = lf;
      const t = prev; prev = cur; cur = t;
      if (onProgress && (f & 2047) === 0) onProgress(f / nf);
    }
    if (nf > 1) { env[0] = env[1]; low[0] = low[1]; }
    return { env, low, chroma, rms, fps: rate / HOP, offset: (N / 2) / rate, nf };
  }

  function zscore(a, win) {
    // subtract a moving average (win frames), divide by std
    const n = a.length, out = new Float32Array(n), cs = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + a[i];
    let s2 = 0;
    for (let i = 0; i < n; i++) { const lo = Math.max(0, i - win), hi = Math.min(n, i + win + 1); out[i] = a[i] - (cs[hi] - cs[lo]) / (hi - lo); s2 += out[i] * out[i]; }
    const sd = Math.sqrt(s2 / Math.max(1, n)) || 1;
    for (let i = 0; i < n; i++) out[i] /= sd;
    return out;
  }

  // Tempo from the autocorrelation of onset strength, with a soft preference near `prefer` bpm.
  function tempo(envZ, fps, prefer) {
    prefer = prefer || 110;
    const n = envZ.length, minL = Math.floor(fps * 60 / 260), maxL = Math.min(Math.ceil(fps * 60 / 40), Math.floor(n / 3));
    const ac = new Float64Array(2 * maxL + 3);
    const e = new Float32Array(n); for (let i = 0; i < n; i++) e[i] = Math.max(0, envZ[i]);
    for (let L = 1; L < ac.length && L < n; L++) { let s = 0; for (let i = 0; i + L < n; i++) s += e[i] * e[i + L]; ac[L] = s / (n - L); }
    let best = -1, bestL = 0; const cand = [];
    for (let L = minL; L <= maxL; L++) {
      const bpm = 60 * fps / L, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / prefer) / 0.9, 2));
      const v = w * (ac[L] + 0.5 * ac[2 * L] + 0.25 * (ac[2 * L - 1] + ac[2 * L + 1]));
      cand.push([v, L]);
      if (v > best) { best = v; bestL = L; }
    }
    if (!bestL) return { bpm: prefer, period: fps * 60 / prefer, conf: 0 };
    // parabolic refinement on ac
    let L = bestL; const a = ac[L - 1], b = ac[L], c = ac[L + 1], den = a - 2 * b + c;
    const refined = den < 0 ? L + 0.5 * (a - c) / den : L;
    return { bpm: 60 * fps / refined, period: refined };
  }

  // Dynamic-programming beat tracker (Ellis 2007).
  function beats(envZ, fps, period, tight) {
    tight = tight || 120;
    const n = envZ.length, score = new Float64Array(n), back = new Int32Array(n).fill(-1);
    const P = period, lo = Math.round(P / 2), hi = Math.round(2 * P);
    for (let t = 0; t < n; t++) {
      let best = -Infinity, bp = -1;
      for (let p = t - hi; p <= t - lo; p++) {
        if (p < 0) continue;
        const r = Math.log((t - p) / P), v = score[p] - tight * r * r;
        if (v > best) { best = v; bp = p; }
      }
      score[t] = envZ[t] + (bp >= 0 && best > 0 ? best : 0);
      back[t] = bp >= 0 && best > 0 ? bp : -1;
    }
    // best end within the last period
    let end = n - 1, bv = -Infinity;
    for (let t = Math.max(0, n - Math.round(P)); t < n; t++) if (score[t] > bv) { bv = score[t]; end = t; }
    const idx = [];
    for (let t = end; t >= 0; t = back[t]) idx.push(t);
    idx.reverse();
    // drop leading beats in silence-ish (before music starts)
    return idx;
  }

  // For a beat grid, pick which beat in each bar is beat one.
  // Uses chord change across each beat and low-band (bass) attacks.
  function downbeat(beatIdx, low, chroma, per) {
    const nb = beatIdx.length;
    if (per < 2 || nb < per * 3) return { phase: 0, conf: 0, scores: [0] };
    const vec = (a, b) => { const v = new Float64Array(12); for (let f = a; f < b; f++) for (let k = 0; k < 12; k++) v[k] += chroma[f * 12 + k]; return v; };
    const cosd = (u, v) => { let s = 0, a = 0, b = 0; for (let k = 0; k < 12; k++) { s += u[k] * v[k]; a += u[k] * u[k]; b += v[k] * v[k]; } return a && b ? 1 - s / Math.sqrt(a * b) : 0; };
    // bass attack at each beat
    const lo = new Float64Array(nb);
    for (let i = 0; i < nb; i++) { let m = 0; for (let f = Math.max(0, beatIdx[i] - 2); f <= Math.min(low.length - 1, beatIdx[i] + 2); f++) m = Math.max(m, low[f]); lo[i] = m; }
    let ls = 0; for (let i = 0; i < nb; i++) ls += lo[i]; const lmean = ls / nb || 1;
    const harm = new Array(per).fill(0), bass = new Array(per).fill(0);
    for (let ph = 0; ph < per; ph++) {
      // bars starting at this phase; chords tend to hold inside a bar and change between bars
      const bars = [], en = [];
      for (let i = ph; i + per < nb; i += per) { const v = vec(beatIdx[i], beatIdx[i + per]); let e = 0; for (let k = 0; k < 12; k++) e += v[k]; en.push(e / (beatIdx[i + per] - beatIdx[i] || 1)); bars.push(v); }
      const med = en.slice().sort((a, b) => a - b)[en.length >> 1] || 0;
      let d = 0, cnt = 0;
      for (let k = 1; k < bars.length; k++) if (en[k - 1] > 0.4 * med && en[k] > 0.4 * med) { d += cosd(bars[k - 1], bars[k]); cnt++; }
      harm[ph] = cnt ? d / cnt : 0;
      let b = 0, c = 0; for (let i = ph; i < nb; i += per) { b += lo[i]; c++; }
      bass[ph] = c ? b / c / lmean : 0;
    }
    const z = a => { const mu = a.reduce((p, q) => p + q, 0) / a.length; const sd = Math.sqrt(a.reduce((p, q) => p + (q - mu) * (q - mu), 0) / a.length) || 1; return a.map(v => (v - mu) / sd); };
    const hz = z(harm), bz = z(bass);
    // Prior: tunes start on beat one (a pickup falls between beats), so the first beat with music
    // gets a bonus. Chord and bass cues are weak in tests, so this prior counts for about as much.
    const ben = []; for (let i = 0; i + 1 < nb; i++) { const v = vec(beatIdx[i], beatIdx[i + 1]); let e = 0; for (let k = 0; k < 12; k++) e += v[k]; ben.push(e / Math.max(1, beatIdx[i + 1] - beatIdx[i])); }
    const bmed = ben.slice().sort((a, b) => a - b)[ben.length >> 1] || 0;
    let first = 0; while (first < ben.length - 1 && ben[first] < 0.35 * bmed) first++;
    const sc = hz.map((v, i) => 0.6 * v + 0.4 * bz[i] + (i === first % per ? 1.2 : 0));
    let best = 0; for (let p = 1; p < per; p++) if (sc[p] > sc[best]) best = p;
    const sorted = sc.slice().sort((a, b) => b - a);
    return { phase: best, conf: sorted[0] - sorted[1], scores: sc, harm, bass, first };
  }

  // YIN pitch track, one value per HOP (same frame rate as the onset features).
  function pitch(x0, rate, rmsArr, onProgress, opt) {
    opt = opt || {};
    // 2nd-order high-pass, default 170 Hz: the fiddle's lowest note is G3 (196 Hz); this keeps bass guitar out.
    // For a hummed or sung memo pass {fmin: 75, hpf: 60}.
    const x = new Float32Array(x0.length);
    { const w = 2 * Math.PI * (opt.hpf || 170) / rate, cw = Math.cos(w), al = Math.sin(w) / (2 * 0.707);
      const b0 = (1 + cw) / 2, b1 = -(1 + cw), b2 = b0, a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < x0.length; i++) { const v = x0[i]; const y = (b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; } }
    const W = Math.round(rate * (opt.fmin && opt.fmin < 150 ? 0.035 : 0.025)), tMin = Math.floor(rate / 1700), tMax = Math.ceil(rate / (opt.fmin || 180));
    const nf = Math.max(1, Math.floor((x.length - N) / HOP) + 1);
    const f0 = new Float32Array(nf), conf = new Float32Array(nf);
    const d = new Float64Array(tMax + 2);
    // loudness gate relative to the loud parts of the recording
    const sortedR = Array.from(rmsArr).sort((a, b) => a - b), loud = sortedR[Math.floor(sortedR.length * 0.95)] || 0, gate = loud * 0.06;
    for (let f = 0; f < nf; f++) {
      if (rmsArr[f] < gate) continue;
      const o = f * HOP + ((N - W - tMax) >> 1);
      if (o < 0 || o + W + tMax + 1 >= x.length) continue;
      d[0] = 1; let run = 0, found = -1;
      for (let tau = 1; tau <= tMax + 1; tau++) {
        let s = 0; for (let j = 0; j < W; j++) { const v = x[o + j] - x[o + j + tau]; s += v * v; }
        run += s; d[tau] = run > 0 ? s * tau / run : 1;
      }
      // global minimum, then the shortest period whose dip is nearly as deep (avoids octave-down errors)
      let bt = tMin; for (let tau = tMin + 1; tau <= tMax; tau++) if (d[tau] < d[bt]) bt = tau;
      if (d[bt] > 0.4) continue;
      const lim = Math.max(0.2, d[bt] + 0.12);
      for (let tau = tMin; tau <= bt; tau++) {
        if (d[tau] < lim && d[tau] <= d[tau - 1] && d[tau] <= d[tau + 1]) { found = tau; break; }
      }
      if (found < 0) found = bt;
      const a = d[found - 1], b = d[found], c = d[found + 1], den = a - 2 * b + c;
      const t = den > 0 ? found + 0.5 * (a - c) / den : found;
      f0[f] = rate / t; conf[f] = Math.max(0, 1 - b);
      if (onProgress && (f & 4095) === 0) onProgress(f / nf);
    }
    return { f0, conf };
  }

  const midiOf = (f, cents) => 69 + 12 * Math.log2(f / 440) - (cents || 0) / 100;

  // How far the recording sits from A440, in cents (-50..50).
  function tuning(f0, conf) {
    const dev = [];
    for (let i = 0; i < f0.length; i++) if (f0[i] > 0 && conf[i] > 0.8) { const m = midiOf(f0[i]); dev.push((m - Math.round(m)) * 100); }
    if (dev.length < 20) return 0;
    // circular mean handles values near +-50
    let s = 0, c = 0; for (const v of dev) { const a = v / 100 * 2 * Math.PI; s += Math.sin(a); c += Math.cos(a); }
    return Math.atan2(s, c) / (2 * Math.PI) * 100;
  }

  // Turn the pitch track into notes. Splits repeated notes at strong attacks (bow changes).
  function notes(f0, conf, fps, envZ, cents, t0Frame, t1Frame) {
    const a = Math.max(0, t0Frame || 0), b = Math.min(f0.length, t1Frame || f0.length);
    const m = new Float32Array(b - a).fill(NaN);
    for (let i = a; i < b; i++) if (f0[i] > 0 && conf[i] > 0.6) m[i - a] = midiOf(f0[i], cents);
    // median of 5 over voiced neighbours
    const sm = new Float32Array(m.length).fill(NaN);
    for (let i = 0; i < m.length; i++) {
      if (isNaN(m[i])) continue;
      const w = []; for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < m.length && !isNaN(m[j])) w.push(m[j]);
      w.sort((p, q) => p - q); sm[i] = w[w.length >> 1];
    }
    const out = []; let cur = null, gap = 0;
    const close = () => { if (cur && cur.n >= 4) { cur.cents = Math.round(cur.dev / cur.n * 100); delete cur.dev; delete cur.n; out.push(cur); } cur = null; };
    for (let i = 0; i < sm.length; i++) {
      const v = sm[i], fr = i + a;
      if (isNaN(v)) { if (cur && ++gap > 3) close(); continue; }
      gap = 0;
      const r = Math.round(v);
      const attack = envZ && fr > 0 && fr < envZ.length - 1 && envZ[fr] > 2.2 && envZ[fr] >= envZ[fr - 1] && envZ[fr] >= envZ[fr + 1];
      if (cur && (Math.abs(v - cur.midi) > 0.65 || (attack && cur.n >= 4))) close();
      if (!cur) cur = { midi: r, t0: fr / fps, t1: fr / fps, n: 0, dev: 0 };
      cur.t1 = (fr + 1) / fps; cur.n++; cur.dev += v - cur.midi;
    }
    close();
    return out;
  }

  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function key(noteList, chroma) {
    const h = new Float64Array(12);
    let tot = 0; for (const n of noteList) { h[((n.midi % 12) + 12) % 12] += n.t1 - n.t0; tot += n.t1 - n.t0; }
    if (chroma) { // add the whole mix (bass and chords carry the key better than a melody alone)
      const c = new Float64Array(12); let ct = 0;
      for (let i = 0; i < chroma.length; i++) { c[i % 12] += chroma[i]; ct += chroma[i]; }
      if (ct > 0) for (let k = 0; k < 12; k++) h[k] += c[k] / ct * (tot || 1);
    }
    const corr = (prof, r) => { let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += h[i]; my += prof[i]; } mx /= 12; my /= 12; let s = 0, sx = 0, sy = 0; for (let i = 0; i < 12; i++) { const dx = h[(i + r) % 12] - mx, dy = prof[i] - my; s += dx * dy; sx += dx * dx; sy += dy * dy; } return sx && sy ? s / Math.sqrt(sx * sy) : 0; };
    const res = [];
    for (let r = 0; r < 12; r++) { res.push({ tonic: r, mode: 'major', r: corr(MAJ, r) }); res.push({ tonic: r, mode: 'minor', r: corr(MIN, r) }); }
    res.sort((p, q) => q.r - p.r);
    const flatKeys = { major: [5, 10, 3, 8, 1], minor: [2, 7, 0, 5, 10] };
    for (const k of res) { k.flats = flatKeys[k.mode].includes(k.tonic); k.name = (k.flats ? NAMES_FLAT : NAMES_SHARP)[k.tonic] + ' ' + k.mode; }
    return res;
  }

  function noteName(midi, flats) { const pc = ((midi % 12) + 12) % 12; return (flats ? NAMES_FLAT : NAMES_SHARP)[pc] + (Math.floor(midi / 12) - 1); }

  // First-position fiddle fingering, standard GDAE tuning.
  const STRINGS = [{ n: 'G', m: 55 }, { n: 'D', m: 62 }, { n: 'A', m: 69 }, { n: 'E', m: 76 }];
  const FING = ['open', 'low 1', '1', 'low 2', 'high 2', '3', 'high 3', '4'];
  function finger(midi) {
    if (midi < 55) return null;
    let s = 0; for (let i = 3; i >= 0; i--) if (midi >= STRINGS[i].m) { s = i; break; }
    const d = midi - STRINGS[s].m;
    if (d < FING.length) return { string: STRINGS[s].n, finger: FING[d], label: STRINGS[s].n + ' ' + FING[d] };
    return { string: 'E', finger: 'shift', label: 'E, shift up' };
  }

  function peaks(x, nb) {
    const out = new Float32Array(nb * 2), step = x.length / nb;
    for (let b = 0; b < nb; b++) {
      let mn = 0, mx = 0; const a = Math.floor(b * step), e = Math.min(x.length, Math.floor((b + 1) * step));
      for (let i = a; i < e; i++) { const v = x[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      out[2 * b] = mn; out[2 * b + 1] = mx;
    }
    return out;
  }

  // Guess the form: where parts start and which are the same, from bar-by-bar melody and harmony.
  // bars: [{a,b}] in seconds on the regular grid. Returns [{label, bar}] (bar = index into bars).
  function guessForm(bars, noteList, chroma, fps) {
    const nb = bars.length; if (nb < 8) return [];
    const V = bars.map(br => {
      const v = new Float64Array(12);
      for (const n of noteList) { const o = Math.min(br.b, n.t1) - Math.max(br.a, n.t0); if (o > 0) v[((n.midi % 12) + 12) % 12] += o; }
      const c = new Float64Array(12); let ct = 0;
      for (let f = Math.floor(br.a * fps); f < Math.min(chroma.length / 12, Math.ceil(br.b * fps)); f++) for (let k = 0; k < 12; k++) { c[k] += chroma[f * 12 + k]; ct += chroma[f * 12 + k]; }
      let vt = 0; for (let k = 0; k < 12; k++) vt += v[k];
      for (let k = 0; k < 12; k++) v[k] = (vt ? v[k] / vt : 0) + (ct ? 0.4 * c[k] / ct : 0);
      return v;
    });
    const cos = (u, w) => { let s2 = 0, a = 0, b = 0; for (let k = 0; k < 12; k++) { s2 += u[k] * w[k]; a += u[k] * u[k]; b += w[k] * w[k]; } return a && b ? s2 / Math.sqrt(a * b) : 0; };
    const sim = (i, j, L) => { if (j + L > nb) return -1; let t = 0; for (let k = 0; k < L; k++) t += cos(V[i + k], V[j + k]); return t / L; };
    // skip silent intro bars
    const en = V.map(v => v.reduce((p, q) => p + q, 0));
    let s0 = 0; while (s0 < nb - 1 && en[s0] < 0.3) s0++;
    const parts = [], firstOf = {}; let s = s0, letter = 0;
    while (s < nb - 2) {
      let bestL = 0, bestS = 0;
      for (let L = 4; L <= 16; L++) {
        const v = sim(s, s + L, L) + (L === 8 ? 0.04 : L === 16 || L === 4 ? 0.01 : 0);
        if (v > bestS) { bestS = v; bestL = L; }
      }
      // does it match a part we already have?
      let label = null;
      for (const [lab, at] of Object.entries(firstOf)) {
        const L = parts.find(p => p.label === lab).len;
        if (sim(at, s, Math.min(L, nb - s)) > 0.82) { label = lab; bestL = L; bestS = Math.max(bestS, 0.82); break; }
      }
      let L = bestS > 0.8 ? bestL : 0;
      if (!L && !label) {
        // no immediate repeat: take the longest stretch that comes back later (16-bar AB tunes, through-composed parts)
        for (let LL = 16; LL >= 4; LL--) {
          let r = 0; for (let j = s + LL; j + LL <= nb; j++) r = Math.max(r, sim(s, j, LL));
          if (r > 0.85) { L = LL; break; }
        }
      }
      if (!L) L = 8;
      if (!label) { label = String.fromCharCode(65 + Math.min(25, letter++)); firstOf[label] = s; }
      parts.push({ label, bar: s, len: L });
      const repeats = sim(s, s + L, L) > 0.8;
      if (repeats && s + L < nb) parts.push({ label, bar: s + L, len: L });
      s += repeats ? 2 * L : L;
    }
    return parts.filter(p => p.bar < nb).map(p => ({ label: p.label, bar: p.bar }));
  }


  // ---------- whole-recording analysis: tempo that changes, times through, parts and phrases ----------

  // Beat period (in frames) for every frame, allowed to drift and to jump (old-time bands often speed up
  // when they drop an octave). Windowed autocorrelation, then a Viterbi path over candidate periods.
  function tempoCurve(envZ, fps, prefer) {
    prefer = prefer || 115;
    const n = envZ.length, win = Math.min(n, Math.round(fps * 5)), hop = Math.max(1, Math.round(fps * 0.5));
    const minL = Math.floor(fps * 60 / 230), maxL = Math.min(Math.ceil(fps * 60 / 55), Math.floor(win / 2) - 2);
    const e = new Float32Array(n); for (let i = 0; i < n; i++) e[i] = Math.max(0, envZ[i]);
    const nw = Math.max(1, Math.floor((n - win) / hop) + 1), nL = maxL - minL + 1;
    if (nL < 3) { const tp = tempo(envZ, fps, prefer); return { per: new Float32Array(n).fill(tp.period), centers: [n / 2], perW: [tp.period] }; }
    const V = []; const ac = new Float64Array(2 * maxL + 3);
    for (let w = 0; w < nw; w++) {
      const o = w * hop, end = Math.min(n, o + win);
      for (let L = 1; L < ac.length; L++) { let s = 0; for (let i = o; i + L < end; i++) s += e[i] * e[i + L]; ac[L] = s / Math.max(1, end - o - L); }
      const v = new Float64Array(nL); let mx = 1e-9;
      for (let L = minL; L <= maxL; L++) {
        const bpm = 60 * fps / L, wp = Math.exp(-0.5 * Math.pow(Math.log2(bpm / prefer) / 0.8, 2));
        const val = wp * (ac[L] + 0.5 * (ac[2 * L] || 0) + 0.25 * ((ac[2 * L - 1] || 0) + (ac[2 * L + 1] || 0)));
        v[L - minL] = val; if (val > mx) mx = val;
      }
      for (let k = 0; k < nL; k++) v[k] /= mx;
      V.push(v);
    }
    // Viterbi: small changes cost a little, any jump costs at most JUMP
    const JUMP = 0.9, SLOPE = 6;
    const lg = new Float64Array(nL); for (let k = 0; k < nL; k++) lg[k] = Math.log2(minL + k);
    let sc = Float64Array.from(V[0]); const back = [];
    for (let w = 1; w < nw; w++) {
      const nsc = new Float64Array(nL), bk = new Int32Array(nL);
      let gBest = -Infinity, gArg = 0; for (let k = 0; k < nL; k++) if (sc[k] > gBest) { gBest = sc[k]; gArg = k; }
      for (let k = 0; k < nL; k++) {
        let best = gBest - JUMP, arg = gArg;
        const lo = Math.max(0, k - 12), hi = Math.min(nL - 1, k + 12);
        for (let j = lo; j <= hi; j++) { const v = sc[j] - Math.min(JUMP, SLOPE * Math.abs(lg[k] - lg[j])); if (v > best) { best = v; arg = j; } }
        nsc[k] = best + V[w][k]; bk[k] = arg;
      }
      back.push(bk); sc = nsc;
    }
    let k = 0; for (let j = 1; j < nL; j++) if (sc[j] > sc[k]) k = j;
    const path = new Int32Array(nw); path[nw - 1] = k;
    for (let w = nw - 1; w > 0; w--) path[w - 1] = back[w - 1][path[w]];
    const perW = [], centers = [];
    for (let w = 0; w < nw; w++) {
      const kk = path[w], v = V[w]; let L = minL + kk;
      if (kk > 0 && kk < nL - 1) { const a = v[kk - 1], b = v[kk], c = v[kk + 1], den = a - 2 * b + c; if (den < 0) L += 0.5 * (a - c) / den; }
      perW.push(L); centers.push(w * hop + win / 2);
    }
    const per = new Float32Array(n);
    for (let i = 0, w = 0; i < n; i++) {
      while (w < nw - 1 && centers[w + 1] <= i) w++;
      if (i <= centers[0]) per[i] = perW[0]; else if (w >= nw - 1) per[i] = perW[nw - 1];
      else { const f = (i - centers[w]) / (centers[w + 1] - centers[w]); per[i] = perW[w] * (1 - f) + perW[w + 1] * f; }
    }
    return { per, centers, perW };
  }

  // Dynamic-programming beat tracker with a period that changes over time.
  function beatsVar(envZ, fps, per, tight) {
    tight = tight || 120;
    const n = envZ.length, score = new Float64Array(n), back = new Int32Array(n).fill(-1);
    for (let t = 0; t < n; t++) {
      const P = per[t], lo = Math.round(P / 2), hi = Math.round(2 * P);
      let best = -Infinity, bp = -1;
      for (let p = Math.max(0, t - hi); p <= t - lo; p++) {
        const r = Math.log((t - p) / P), v = score[p] - tight * r * r;
        if (v > best) { best = v; bp = p; }
      }
      score[t] = envZ[t] + (bp >= 0 && best > 0 ? best : 0);
      back[t] = bp >= 0 && best > 0 ? bp : -1;
    }
    let end = n - 1, bv = -Infinity;
    for (let t = Math.max(0, n - Math.round(per[n - 1])); t < n; t++) if (score[t] > bv) { bv = score[t]; end = t; }
    const idx = []; for (let t = end; t >= 0; t = back[t]) idx.push(t);
    return idx.reverse();
  }

  // Beats that follow the tempo: a first pass from the tempo curve, then a second pass whose period
  // comes from the beats themselves (sharpens where a tempo jump lands). factor 2 or 0.5 halves/doubles.
  function trackBeats(envZ, fps, prefer, factor, tight) {
    const tc = tempoCurve(envZ, fps, prefer);
    const per = Float32Array.from(tc.per, v => v * (factor || 1));
    let idx = beatsVar(envZ, fps, per, tight);
    if (idx.length > 8) {
      const per2 = new Float32Array(envZ.length);
      const ibi = []; for (let i = 1; i < idx.length; i++) ibi.push(idx[i] - idx[i - 1]);
      const loc = idx.map((_, i) => { const w = ibi.slice(Math.max(0, i - 4), Math.min(ibi.length, i + 4)).sort((a, b) => a - b); return w[w.length >> 1]; });
      for (let t = 0, j = 0; t < per2.length; t++) { while (j < idx.length - 1 && idx[j + 1] <= t) j++; per2[t] = loc[j]; }
      idx = beatsVar(envZ, fps, per2, tight);
    }
    return { idx, curve: tc };
  }

  // One 24-number picture per beat: melody pitch classes in each half of the beat (octave-blind, so a
  // pass played down an octave still matches), plus a little of the whole mix. Also the median melody pitch.
  // A drone: one exact note (an open string ringing under the tune) holding an outsized share of the
  // confident pitch frames. Returns its MIDI number, or NaN.
  function droneNote(f0, conf, cents) {
    const h = new Map(); let tot = 0;
    for (let f = 0; f < f0.length; f++) if (f0[f] > 0 && conf[f] > 0.55) { const m = Math.round(midiOf(f0[f], cents)); h.set(m, (h.get(m) || 0) + 1); tot++; }
    let top = NaN, tc = 0; for (const [m, c] of h) if (c > tc) { tc = c; top = m; }
    return tot > 200 && tc / tot > 0.3 ? top : NaN;
  }

  function beatVectors(beatIdx, f0, conf, chroma, cents) {
    const nb = beatIdx.length, D = 24, F = [], notes = [], midi = new Float32Array(Math.max(0, nb - 1)).fill(NaN), voiced = new Float32Array(Math.max(0, nb - 1));
    const nfr = chroma.length / 12;
    // the melody's pitch per beat leaves out a drone: with an open G ringing most of the time, the
    // median would sit on the drone whatever octave the tune is in
    const drone = droneNote(f0, conf, cents);
    for (let i = 0; i + 1 < nb; i++) {
      const a = beatIdx[i], b = beatIdx[i + 1], mid = (a + b) >> 1, v = new Float64Array(D);
      const ms = []; let vc = 0;
      for (let f = a; f < b && f < f0.length; f++) {
        if (f0[f] > 0 && conf[f] > 0.55) { const m = midiOf(f0[f], cents); const pc = ((Math.round(m) % 12) + 12) % 12; v[(f < mid ? 0 : 12) + pc] += conf[f]; if (!(Math.abs(m - drone) < 0.5)) ms.push(m); vc++; }
      }
      const mix = new Float64Array(D); let mt = 0;
      for (let f = a; f < b && f < nfr; f++) for (let k = 0; k < 12; k++) { const c = chroma[f * 12 + k]; mix[(f < mid ? 0 : 12) + k] += c; mt += c; }
      let vt = 0; for (let k = 0; k < D; k++) vt += v[k];
      for (let k = 0; k < D; k++) v[k] = (vt ? v[k] / vt : 0) + (mt ? 0.35 * mix[k] / mt : 0);
      let nn = 0; for (let k = 0; k < D; k++) nn += v[k] * v[k]; nn = Math.sqrt(nn) || 1;
      for (let k = 0; k < D; k++) v[k] /= nn;
      F.push(v); voiced[i] = vc / Math.max(1, b - a);
      notes.push(Float32Array.from(ms));
      if (ms.length > 2) { ms.sort((p, q) => p - q); midi[i] = ms[ms.length >> 1]; }
    }
    return { F, midi, voiced, notes, drone };
  }

  // "A(4 5 4 4) A B(4 4 4 4) B": phrase lengths in beats; a bare letter repeats that part's phrases.
  // Also "A17 A17 B16 B16" with a trailing b for beats ("A17b"). Returns [{label, phrases}] or null.
  function parsePhraseForm(txt, beatsPerPhrase) {
    txt = String(txt || '').toUpperCase(); beatsPerPhrase = beatsPerPhrase || 4;
    if (!/[\(\[]/.test(txt) && !/\d\s*B\b/.test(txt)) return null;
    const out = [], known = {}, re = /([A-Z])\s*(?:[\(\[]([\d\s,+]+)[\)\]]|(\d+)\s*B\b)?/g; let r;
    while ((r = re.exec(txt))) {
      const lab = r[1]; let ph = null;
      if (r[2]) ph = r[2].split(/[\s,+]+/).filter(Boolean).map(Number).filter(v => v > 0);
      else if (r[3]) { const tot = +r[3]; ph = []; let left = tot; while (left > 0) { const k = left - beatsPerPhrase < beatsPerPhrase && left - beatsPerPhrase > 0 ? left : Math.min(beatsPerPhrase, left); ph.push(k); left -= k; } }
      if (ph && ph.length) known[lab] = ph;
      if (!known[lab]) continue;
      out.push({ label: lab, phrases: known[lab].slice() });
    }
    return out.length ? out : null;
  }
  const formBeats = f => f.reduce((a, p) => a + p.phrases.reduce((x, y) => x + y, 0), 0);
  function splitPhrases(beats, bpp) { // 17 -> [4,4,4,5]
    bpp = bpp || 4; const out = []; let left = beats;
    while (left > 0) { if (left < 2 * bpp && left > bpp) { out.push(left); break; } out.push(Math.min(bpp, left)); left -= bpp; }
    return out;
  }

  // Find the times through. bv: from beatVectors. beatT: beat times (s). opts.form: [{label, phrases}] to trust.
  function findPasses(bv, beatT, opts) {
    opts = opts || {};
    const F = bv.F, n = F.length, bpb = opts.beatsPerBar || 2, bpp = opts.beatsPerPhrase || 2 * bpb;
    const cos = (i, j) => { const u = F[i], w = F[j]; let s = 0; for (let k = 0; k < 24; k++) s += u[k] * w[k]; return s; };
    const ok = i => bv.voiced[i] > 0.15;
    const seg = (i, j, L) => { let t = 0, c = 0; for (let k = 0; k < L; k++) { if (i + k >= n || j + k >= n) { c++; continue; } if (!ok(i + k) || !ok(j + k)) { c++; continue; } t += cos(i + k, j + k); c++; } return c ? t / c : 0; };
    // where the music starts: first run of 4 voiced beats
    let ms = 0; while (ms < n - 4 && !(ok(ms) && ok(ms + 1) && ok(ms + 2) && ok(ms + 3))) ms++;
    let me = n - 1; while (me > ms && !ok(me)) me--;
    // pass length
    let T = opts.form ? formBeats(opts.form) : 0, lagInfo = null;
    if (!T) {
      const maxL = Math.min(260, Math.floor((me - ms) / 1.5)), S = [];
      // a beat of slack, so a dropped or doubled beat doesn't hide a repeat
      for (let L = 12; L <= maxL; L++) { let s = 0, c = 0, hit = 0; for (let i = ms; i + L + 1 <= me; i++) { if (!ok(i) || !ok(i + L)) continue; const v0 = cos(i, i + L), v = Math.max(v0, ok(i + L - 1) ? cos(i, i + L - 1) : 0, ok(i + L + 1) ? cos(i, i + L + 1) : 0); s += v0; c++; if (v > 0.8) hit++; } S.push({ L, s: c ? s / c : 0, cov: c ? hit / c : 0 }); }
      // the pass is the shortest lag that nearly everything repeats at
      const best = S.reduce((a, b) => b.cov > a.cov ? b : a, { cov: -1 });
      // whole multiples of the best lag (its doubling chain) stay in at a lower share: in a short recording a
      // whole time through repeats only once or twice, so it covers less than a part that repeats every pass
      const chain = x => [2, 4, 8].some(k => Math.abs(x.L - k * best.L) <= 2);
      const cand = S.filter(x => x.cov >= 0.85 * best.cov || (chain(x) && x.cov >= 0.6 * best.cov));
      // local maxima only
      const peak = x => { const i = S.indexOf(x); return (!S[i - 1] || S[i - 1].cov <= x.cov) && (!S[i + 1] || S[i + 1].cov <= x.cov); };
      const pk = cand.filter(peak);
      // The music repeats at every part, every time through and every two times through about as well
      // (a part's lag already lines A up with A and B with B, and drones make all lags look alike), so the
      // strongest lags form a chain (17, 33, 66, 132 in an AABB tune of 17-beat parts). Similarity alone
      // can't pick the level: take the one nearest 64 beats (AABB of 8-bar parts at two beats a bar,
      // usual for reels, jigs, hornpipes, polkas and old-time tunes), on a log scale so 96 or 128 still win
      // when nothing near 64 repeats.
      const near = x => Math.abs(Math.log2(x.L / (32 * bpb))); // 32 bars: 64 beats in 2, 96 in 3
      T = pk.length ? pk.reduce((a, b) => near(b) < near(a) - 0.05 || (Math.abs(near(b) - near(a)) <= 0.05 && b.cov > a.cov) ? b : a).L : (best.L || 32);
      // the slack blurs the peak over a beat or two: settle on the exact lag that matches best
      { let bt = T, bs = -1; for (const x of S) if (Math.abs(x.L - T) <= 2 && x.cov >= 0.9 * (S.find(y => y.L === T) || { cov: 0 }).cov && x.s > bs) { bs = x.s; bt = x.L; } T = bt; }
      // a peak at T/2 that is almost as good means T is two passes
      lagInfo = { T, cov: (S.find(x => x.L === T) || {}).cov, top: S.slice().sort((a, b) => b.cov - a.cov).slice(0, 6).map(x => x.L + ':' + x.cov.toFixed(2)) };
    }
    // part layout within a pass
    const templates = [];
    if (opts.form) templates.push(opts.form);
    else {
      const q = Math.round(T / 4);
      for (let a = q - 3; a <= q + 3; a++) { const b = (T - 2 * a) / 2; if (b >= 4 && Number.isInteger(b)) templates.push([{ label: 'A', phrases: splitPhrases(a, bpp) }, { label: 'A', phrases: splitPhrases(a, bpp) }, { label: 'B', phrases: splitPhrases(b, bpp) }, { label: 'B', phrases: splitPhrases(b, bpp) }]); }
      const s6 = Math.round(T / 6);
      for (let a = s6 - 2; a <= s6 + 2; a++) for (let b = s6 - 2; b <= s6 + 2; b++) { const c = (T - 2 * a - 2 * b) / 2; if (c >= 4 && Number.isInteger(c) && Math.abs(c - s6) <= 2) templates.push(['A', 'A', 'B', 'B', 'C', 'C'].map((l, i) => ({ label: l, phrases: splitPhrases([a, a, b, b, c, c][i], bpp) }))); }
      const h = Math.round(T / 2);
      for (let a = h - 2; a <= h + 2; a++) templates.push([{ label: 'A', phrases: splitPhrases(a, bpp) }, { label: 'B', phrases: splitPhrases(T - a, bpp) }]);
      // tunes with more parts (Grigsby's has 5 or 6): equal parts, each played twice or once, filling T
      const L = 'ABCDEFGH';
      for (let np = 4; np <= 6; np++) { const a = Math.round(T / (2 * np)); if (a >= 6 && 2 * np * a === T) templates.push(Array.from({ length: 2 * np }, (_, i) => ({ label: L[i >> 1], phrases: splitPhrases(a, bpp) }))); }
      for (let np = 3; np <= 8; np++) { const a = T / np; if (a >= 8 && Number.isInteger(a)) templates.push(Array.from({ length: np }, (_, i) => ({ label: L[i], phrases: splitPhrases(a, bpp) }))); }
    }
    const partLens = tp => tp.map(p => p.phrases.reduce((x, y) => x + y, 0));
    const tplScore = (tp, s) => {
      const lens = partLens(tp), offs = []; let o = s; for (const l of lens) { offs.push(o); o += l; }
      let tot = 0, cnt = 0;
      let dt = 0, dc = 0;
      for (let k = 0; k < tp.length; k++) for (let j = 0; j < k; j++) if (tp[j].label === tp[k].label) { tot += seg(offs[j], offs[k], Math.min(lens[j], lens[k])); cnt++; break; }
      // with more than two parts, also ask that different parts sound different (else any cut into equal parts fits)
      if (tp.length > 4) { for (let k = 1; k < tp.length; k++) if (tp[k].label !== tp[k - 1].label) { const v = seg(offs[k - 1], offs[k], Math.min(lens[k - 1], lens[k])); if (v === v) { dt += v; dc++; } } }
      const base = cnt ? tot / cnt : 0.55; // no internal repeat (AB): a neutral score
      return tp.length > 4 && dc ? base - 0.5 * Math.max(0, dt / dc - 0.55) - 0.03 : base;
    };
    // pick start and layout together; tunes usually start right where the music starts
    let best = { v: -Infinity };
    const sEnd = Math.min(n - 1, ms + (opts.form ? T : Math.round(T / 2)));
    for (let s = Math.max(0, ms - 2); s <= sEnd; s++) for (const tp of templates) {
      const v = tplScore(tp, s) - 0.25 * Math.max(0, s - ms) / T - (opts.form ? 0 : 0.02 * (tp.length === 2 ? 1 : 0));
      if (v > best.v) best = { v, s, tp };
    }
    const tpl = best.tp || [{ label: 'A', phrases: splitPhrases(T, bpp) }], s0 = best.s || ms, lens = partLens(tpl);
    // each later time through: search near where it should start, matching against the first
    const passes = []; let s = s0;
    while (s < me - 4) {
      let bs = s, bv2 = -1;
      if (passes.length) {
        for (let d = -4; d <= 4; d++) { const c = s + d; if (c <= passes[passes.length - 1].beat) continue; const v = seg(s0, c, Math.min(T, n - c)); if (v > bv2 + 0.01 || (Math.abs(v - bv2) <= 0.01 && Math.abs(d) < Math.abs(bs - s))) { bv2 = v; bs = c; } }
        if (bv2 < 0.55) bs = s; // doesn't sound like the first time through: keep counting the form from where it should be
      } else bv2 = 1;
      // place parts, letting each settle by a beat against its first appearance
      const parts = []; let o = bs;
      tpl.forEach((p, k) => {
        let at = o;
        if (passes.length && bv2 >= 0.55) { const ref = passes[0].parts[k] ? passes[0].parts[k].beat : null; if (ref !== null) { let bb = at, bvv = -1; for (let d = -1; d <= 1; d++) { const v = seg(ref, at + d, lens[k]); if (v > bvv + 0.02) { bvv = v; bb = at + d; } } at = bb; } }
        if (at < n) parts.push({ label: p.label, beat: at, phrases: p.phrases.slice() });
        o = at + lens[k];
      });
      const end = Math.min(n, o);
      passes.push({ beat: bs, end, sim: bv2, sure: bv2 >= 0.55, parts, full: o <= n });
      s = o;
    }
    // tempo and octave per pass
    for (const p of passes) {
      const ibi = []; for (let i = p.beat + 1; i <= Math.min(p.end, beatT.length - 1); i++) ibi.push(beatT[i] - beatT[i - 1]);
      ibi.sort((a, b) => a - b); p.bpm = ibi.length ? 60 / ibi[ibi.length >> 1] : 0;
      // register of each time through: the median of every confident melody pitch in it (drone left out),
      // against the 1st time through. Beat-by-beat differences were too sparse to trust once the tempo changes.
      // A whole-octave drop shows as only 5-9 semitones here: the low octave's bottom notes fall under the pitch
      // floor (180 Hz) or onto the drone note, so they drop out and pull the median back up. Hence 4.5 when a
      // drone was found; without one keep the old 8 (album tracks have no truth for octaves yet).
      const reg = q => { const a = []; for (let j = q.beat; j < Math.min(q.end, n); j++) if (bv.notes && bv.notes[j]) for (const m of bv.notes[j]) a.push(m); a.sort((x, y) => x - y); return a.length >= 20 ? a[a.length >> 1] : NaN; };
      if (passes[0].register === undefined) passes[0].register = reg(passes[0]);
      p.register = p === passes[0] ? passes[0].register : reg(p);
      const md = p.register - passes[0].register;
      p.octave = !(Math.abs(md) >= (bv.drone === bv.drone ? 4.5 : 8)) ? 0 : Math.sign(md) * Math.max(1, Math.round(Math.abs(md) / 12));
      // With no drone, also take the beat-by-beat comparison (melody pitch of each beat against the same beat
      // of the 1st time through), which catches drops that the register median misses when the banjo's
      // notes sit in the middle. (Port note, Dec 28: added in the page; not yet run on the mini's real tracks.)
      if (!p.octave && !(bv.drone === bv.drone) && p !== passes[0]) {
        const d = [], p0 = passes[0];
        for (let j = 0; j < T && p.beat + j < n && p0.beat + j < n; j++) { const a = bv.midi[p.beat + j], b = bv.midi[p0.beat + j]; if (a === a && b === b) d.push(a - b); }
        d.sort((a, b) => a - b); const mb = d.length >= 16 ? d[d.length >> 1] : 0;
        if (Math.abs(mb) >= 8) p.octave = Math.round(mb / 12);
      }
      const ms2 = []; for (let j = p.beat; j < p.end; j++) if (bv.midi[j] === bv.midi[j]) ms2.push(bv.midi[j]); ms2.sort((a, b) => a - b);
      p.pitch = ms2.length ? ms2[ms2.length >> 1] : NaN;
    }
    return { T, start: s0, form: tpl, passes, musicStart: ms, musicEnd: me, score: best.v, lagInfo };
  }


  // findPasses on a stretch of beats [lo, hi). Beat numbers in the result are for the whole recording.
  function findPassesIn(bv, beatT, lo, hi, opts) {
    const sub = { F: bv.F.slice(lo, hi), midi: bv.midi.slice(lo, hi), voiced: bv.voiced.slice(lo, hi), notes: bv.notes && bv.notes.slice(lo, hi), drone: bv.drone };
    const res = findPasses(sub, beatT.slice(lo, hi + 1), opts);
    const sh = v => v + lo;
    res.start = sh(res.start); res.musicStart = sh(res.musicStart); res.musicEnd = sh(res.musicEnd);
    for (const p of res.passes) { p.beat = sh(p.beat); p.end = sh(p.end); for (const q of p.parts) q.beat = sh(q.beat); }
    res.lo = lo; res.hi = hi;
    return res;
  }

  // Where a set moves from one tune to the next. Within a tune, material keeps coming back (each time
  // through); across a change it doesn't. In 8-beat blocks: for the blocks around each point, how well do
  // they match anything on the other side of it (anywhere in the track), against how well they match
  // something on their own side? A tune change is where that ratio drops well below 1.
  // Matches are graded, not yes/no, and searched over the whole track: a tune with a long time through
  // (four parts, or beats counted at double speed) may not repeat within a couple of minutes' window.
  // Returns [{lo, hi, res}] one per tune, res from findPasses. opts.forms: [form or null] per tune.
  function splitTunes(bv, beatT, opts) {
    opts = opts || {};
    const F = bv.F, n = F.length, K = 8, nb = Math.floor(n / K);
    const ok = i => i >= 0 && i < n && bv.voiced[i] > 0.15;
    const cos = (i, j) => { const u = F[i], w = F[j]; let s = 0; for (let k = 0; k < 24; k++) s += u[k] * w[k]; return s; };
    // a block's match to another, over its voiced beats; NaN if either is mostly unvoiced
    const seg = (i, j) => { let t = 0, c = 0; for (let k = 0; k < K; k++) if (ok(i + k) && ok(j + k)) { t += cos(i + k, j + k); c++; } return c >= K / 2 ? t / c : NaN; };
    // best match between blocks, allowing any beat offset (a time through needn't be a multiple of 8)
    const S = []; for (let a = 0; a < nb; a++) S.push(new Float32Array(nb).fill(NaN));
    for (let a = 0; a < nb; a++) for (let b = a + 1; b < nb; b++) {
      let best = NaN; for (let d = -4; d <= 4; d++) { const j = b * K + d; if (j < 0 || j + K > n) continue; const v = seg(a * K, j); if (v === v && !(v <= best)) best = v; }
      S[a][b] = S[b][a] = best;
    }
    const maxIn = (k, lo, hi) => { let m = NaN; for (let q = lo; q < hi; q++) { const v = S[k][q]; if (Math.abs(q - k) >= 2 && v === v && !(v <= m)) m = v; } return m; };
    const W = 16, MIN = opts.minBlocks || 8, CUT = 0.8, REJOIN = 0.9, h = new Float32Array(nb).fill(1);
    for (let b = MIN; b <= nb - MIN; b++) {
      let cross = 0, own = 0, c = 0;
      for (let k = Math.max(0, b - W); k < Math.min(nb, b + W); k++) {
        const before = k < b, x = before ? maxIn(k, b, nb) : maxIn(k, 0, b), w = before ? maxIn(k, 0, b) : maxIn(k, b, nb);
        if (x === x && w === w) { cross += x; own += w; c++; }
      }
      h[b] = c && own > 0 ? cross / own : 1;
    }
    // changes: low points below CUT, the lowest first, at least MIN blocks apart
    const cands = [];
    for (let b = MIN; b <= nb - MIN; b++) if (h[b] <= CUT && h[b] <= h[b - 1] && h[b] <= (b + 1 < nb ? h[b + 1] : 1)) cands.push(b);
    const cuts = [];
    for (const b of cands.sort((x, y) => h[x] - h[y])) if (cuts.every(c => Math.abs(c - b) >= MIN)) cuts.push(b);
    cuts.sort((a, b) => a - b);
    // rejoin: a "new tune" that opens the way the tune before it opened is that tune coming round again
    // (a set that changes little between times through can dip below CUT at each new time through)
    const opening = (s0, c, e) => { let t = 0, w = 0, k0 = 0; for (let k = s0; k < Math.min(s0 + 4, c); k++) { let m = NaN; for (let q = c; q < Math.min(e, c + 6); q++) { const v = S[k][q]; if (v === v && !(v <= m)) m = v; } const o = maxIn(k, s0, c); if (m === m && o === o) { t += m; w += o; k0++; } } return k0 >= 2 && w > 0 ? t / w : 0; };
    for (let i = 0; i < cuts.length;) { const s0 = i ? cuts[i - 1] : 0, e = i + 1 < cuts.length ? cuts[i + 1] : nb; if (opening(s0, cuts[i], e) >= REJOIN) cuts.splice(i, 1); else i++; }
    if (opts.cuts) { cuts.length = 0; for (const c of opts.cuts) cuts.push(c / K); } // beats given by hand
    // each tune: find its passes, letting the start settle a few beats either side of the rough cut
    const tunes = []; let lo = 0;
    // The block low point can sit a few blocks off the real change. Settle each cut to the beat: the change
    // is where 8-beat stretches just before it stop turning up after it (each keeps its best match on its
    // own side), and those just after it don't turn up before. (Port note, Dec 28: added in the page.)
    const refine = c => {
      const segE = (i, j) => { let t = 0, m = 0; for (let k = 0; k < K; k++) if (ok(i + k) && ok(j + k)) { t += cos(i + k, j + k); m++; } return m >= K / 2 ? t / m : 0; };
      const lo0 = Math.max(K, c - 48), hi0 = Math.min(n - 2 * K, c + 48), iLo = Math.max(0, lo0 - 32), iHi = Math.min(n - K, hi0 + 24);
      if (hi0 <= lo0) return c;
      const sim = {}; for (let i = iLo; i <= iHi; i++) { const row = new Float32Array(n); for (let j = 0; j + K <= n; j++) row[j] = Math.abs(j - i) >= K ? segE(i, j) : 0; sim[i] = row; }
      const mx = (row, a, b) => { let m = 0; for (let j = Math.max(0, a); j < Math.min(n, b); j++) if (row[j] > m) m = row[j]; return m; };
      let best = c, bs = -1;
      for (let x = lo0; x <= hi0; x++) {
        let sc = 0, cnt = 0;
        for (let i = x - 32; i <= x - K; i++) { if (!sim[i]) continue; const own = mx(sim[i], 0, x - K + 1), other = mx(sim[i], x, n); if (own > 0) { cnt++; if (other < 0.8 * own) sc++; } }
        for (let i = x; i <= x + 24; i++) { if (!sim[i]) continue; const own = mx(sim[i], x, n), other = mx(sim[i], 0, x - K + 1); if (own > 0) { cnt++; if (other < 0.8 * own) sc++; } }
        const v = cnt ? sc / cnt : 0;
        if (v > bs + 1e-9 || (Math.abs(v - bs) <= 1e-9 && Math.abs(x - c) < Math.abs(best - c))) { bs = v; best = x; }
      }
      return best;
    };
    const bounds = cuts.map(c => opts.cuts ? Math.round(c * K) : refine(Math.round(c * K)));
    for (let t = 0; t <= bounds.length; t++) {
      const hi = t < bounds.length ? Math.min(n, bounds[t] + 12) : n;
      const from = t === 0 ? 0 : Math.max(lo, lo - 12);
      const form = opts.forms ? opts.forms[t] || null : null;
      const res = findPassesIn(bv, beatT, from, hi, { form, beatsPerBar: opts.beatsPerBar, beatsPerPhrase: opts.beatsPerPhrase });
      tunes.push({ lo: t === 0 ? 0 : res.start, res, form });
      if (t < bounds.length) lo = bounds[t];
    }
    // A tune's first beat: before it, the beats belong to the last tune and don't match the same beat one
    // time through later; from it on, they do. So take the earliest beat near the found start where the
    // beat-by-beat match with the next time through holds up. (Port note, Dec 28: added in the page.)
    for (let t = 1; t < tunes.length; t++) {
      const r0 = tunes[t].res, p0 = r0.passes[0], T = r0.T; if (!p0 || !T) continue;
      const pr = i => (i >= 0 && i + T < n && ok(i) && ok(i + T)) ? cos(i, i + T) : 0;
      const run = i => { let v = 0; for (let k = 0; k < 8; k++) v += pr(i + k); return v / 8; };
      let ref = 0; for (let k = 16; k < 48; k++) ref += pr(p0.beat + k); ref /= 32;
      if (!(ref > 0.5)) continue;
      const lo2 = Math.max(tunes[t - 1].res.passes.length ? tunes[t - 1].res.passes[0].beat + 8 : 0, p0.beat - 16);
      for (let i = lo2; i <= p0.beat + 16; i++) if (run(i) >= 0.8 * ref && pr(i) >= 0.6 * ref) { tunes[t].exact = i; break; }
    }
    // tidy: each tune runs from its first time through to the next tune's first time through
    for (let t = 0; t < tunes.length; t++) if (tunes[t].exact !== undefined && tunes[t].res.passes.length) tunes[t].res.passes[0].beat = tunes[t].exact;
    for (let t = 0; t < tunes.length; t++) {
      const start = t === 0 ? 0 : tunes[t].res.passes.length ? tunes[t].res.passes[0].beat : tunes[t].lo;
      const end = t + 1 < tunes.length ? (tunes[t + 1].res.passes.length ? tunes[t + 1].res.passes[0].beat : tunes[t + 1].lo) : n;
      tunes[t].lo = start; tunes[t].hi = end;
    }
    for (const tu of tunes) tu.res = findPassesIn(bv, beatT, tu.lo, tu.hi, { form: tu.form, beatsPerBar: opts.beatsPerBar, beatsPerPhrase: opts.beatsPerPhrase });
    // if a tune's first time through settled a beat or two after where it was cut, give those beats back to the tune before
    for (let t = 1; t < tunes.length; t++) { const f = tunes[t].res.passes[0]; if (f && f.beat > tunes[t].lo && f.beat - tunes[t].lo <= 8) { tunes[t - 1].hi = tunes[t].lo = f.beat; tunes[t - 1].res = findPassesIn(bv, beatT, tunes[t - 1].lo, tunes[t - 1].hi, { form: tunes[t - 1].form, beatsPerBar: opts.beatsPerBar, beatsPerPhrase: opts.beatsPerPhrase }); tunes[t].res.lo = f.beat; } }
    return { tunes, novelty: h, blocks: K };
  }

  // Meter from the beat grid. Grouping in 3 or 2: accents and bass coming round every 3 beats against every 4,
  // and (when beat vectors are given) the melody repeating at 12/24/72 beats (bars of 3) against 8/16/32
  // (bars of 2). Subdivision: onset energy at a beat's thirds against its quarters (jigs, slip jigs), and in
  // bars of 2 energy late in the beat but not early (2/3 but not 1/3) means swung, as in a schottis, not a jig.
  // Calibrated on: 7 slip jigs, 1 waltz, 2 polskas/springleik, 2 schottises, 1 set of jigs and ~20 reels.
  function meter(beatIdx, envZ, low, bv) {
    const at = (a, x) => { const i = Math.floor(x), t = x - i; return i + 1 < a.length ? a[i] * (1 - t) + a[i + 1] * t : 0; };
    const pk = (x, d) => { let m = -1e9; for (let k = Math.round(x - d * 0.06); k <= Math.round(x + d * 0.06); k++) if (envZ[k] > m) m = envZ[k]; return Math.max(0, m); };
    let e12 = 0, e13 = 0, e23 = 0, e14 = 0; const acc = [], bas = [];
    for (let i = 0; i + 1 < beatIdx.length; i++) {
      const a = beatIdx[i], d = beatIdx[i + 1] - a;
      e12 += pk(a + d / 2, d); e13 += pk(a + d / 3, d); e23 += pk(a + 2 * d / 3, d); e14 += pk(a + d / 4, d);
      let m = -1e9, mb = 0; for (let f = a - 2; f <= a + 2; f++) if (envZ[f] > m) m = envZ[f];
      for (let f = a; f < a + d * 0.3; f++) mb += low[f] || 0; acc.push(m); bas.push(mb);
    }
    const contrast = (x, g) => {
      const mu = x.reduce((p, q) => p + q, 0) / (x.length || 1), sd = Math.sqrt(x.reduce((p, q) => p + (q - mu) ** 2, 0) / (x.length || 1)) || 1;
      let tot = 0, n = 0;
      for (let w = 0; w + 32 <= x.length; w += 16) { const ph = new Array(g).fill(0), pc = new Array(g).fill(0); for (let i = w; i < w + 32; i++) { ph[i % g] += x[i]; pc[i % g]++; } const ms = ph.map((v, k) => v / pc[k]); tot += (Math.max(...ms) - Math.min(...ms)) / sd; n++; }
      return n ? tot / n : 0;
    };
    const g3 = contrast(acc, 3) + contrast(bas, 3), g4 = contrast(acc, 4) + contrast(bas, 4), accent = g3 / (g4 || 1);
    let rep3 = NaN, rep2 = NaN;
    if (bv) {
      const F = bv.F, n = F.length, ok = i => bv.voiced[i] > 0.15;
      const cov = L0 => { let best = 0; for (const L of [L0 - 1, L0, L0 + 1]) { let c = 0, h = 0; for (let i = 0; i + L < n; i++) { if (!ok(i) || !ok(i + L)) continue; let s = 0; for (let k = 0; k < 24; k++) s += F[i][k] * F[i + L][k]; c++; if (s > 0.8) h++; } if (c) best = Math.max(best, h / c); } return best; };
      rep3 = Math.max(...[12, 24, 72].map(cov)); rep2 = Math.max(...[8, 16, 32].map(cov));
    }
    const score3 = Math.log(Math.max(accent, 1e-3)) + (rep3 === rep3 ? Math.log((rep3 + 0.02) / (rep2 + 0.02)) : 0);
    const beatsPerBar = score3 > 0 ? 3 : 2;
    const thirds = e14 > 0 ? (e13 + e23) / 2 / e14 : 9, late = e13 > 0 ? e23 / e13 : 9;
    const swung = beatsPerBar === 2 && thirds >= 1.3 && late >= 2.5, compound = thirds >= 1.3 && !swung;
    const label = beatsPerBar === 3 ? (compound ? '9/8 (slip jig)' : '3/4 (waltz, polska, springleik; 3/2 if the beat heard is a half note)')
      : compound ? '6/8 (jig)' : swung ? '4/4 swung (schottis, hornpipe)' : '2/4 or 4/4 (reel, hornpipe, polka)';
    return { beatsPerBar, compound, swung, label, grouping3: +score3.toFixed(2), thirds: +thirds.toFixed(2), late: +late.toFixed(2) };
  }

  // Whole pipeline, used by the worker.
  function analyze(chs, sr, opts, onProgress) {
    opts = opts || {};
    const prog = (stage, f) => onProgress && onProgress(stage, f);
    const { x, rate } = toMono(chs, sr); prog('mono', 1);
    const ft = features(x, rate, f => prog('spectra', f));
    const envZ = zscore(ft.env, Math.round(ft.fps * 0.75));
    const tb = trackBeats(envZ, ft.fps, opts.prefer || 115, 1, opts.tight);
    const bi = tb.idx;
    const ibi = []; for (let i = 1; i < bi.length; i++) ibi.push(bi[i] - bi[i - 1]); ibi.sort((a, b) => a - b);
    const tp = { bpm: ibi.length ? 60 * ft.fps / ibi[ibi.length >> 1] : 110 };
    const p = pitch(x, rate, ft.rms, f => prog('pitch', f));
    const tune = tuning(p.f0, p.conf);
    const nl = notes(p.f0, p.conf, ft.fps, envZ, tune);
    const k = key(nl, ft.chroma);
    // the melody's repeats (12/24/72 beats against 8/16/32) help tell bars of 3 from bars of 2, as in studio-cli
    const mt = meter(bi, envZ, ft.low, beatVectors(Array.from(bi), p.f0, p.conf, ft.chroma, tune));
    return {
      rate, x, fps: ft.fps, offset: ft.offset, bpm: tp.bpm,
      beats: Float64Array.from(bi, i => i / ft.fps + ft.offset), beatIdx: Int32Array.from(bi),
      envZ, low: ft.low, chroma: ft.chroma, f0: p.f0, conf: p.conf,
      tuning: tune, notes: nl, key: k.slice(0, 3), meter: mt, tempoCurve: Float32Array.from(tb.curve.perW), tempoHop: tb.curve.centers.length > 1 ? tb.curve.centers[1] - tb.curve.centers[0] : 1
    };
  }

  return { meter, findPassesIn, splitTunes, tempoCurve, beatsVar, trackBeats, beatVectors, parsePhraseForm, formBeats, splitPhrases, findPasses, toMono, features, zscore, tempo, beats, downbeat, guessForm, pitch, tuning, notes, key, noteName, finger, peaks, analyze, midiOf, NAMES_SHARP, NAMES_FLAT };
})();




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

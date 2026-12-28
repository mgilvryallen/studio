// Stretcher: real-time slow-down and pitch shift for a decoded recording.
// Phase vocoder with identity phase locking (Laroche & Dolson), stereo kept
// coherent by driving both channels from the phase of their sum. Pitch shift is
// a stretch followed by resampling. Loops are sample accurate because this
// object owns the read position.
class Stretcher {
  constructor(sr, N) {
    N = N || 2048;
    this.sr = sr; this.N = N; this.Hs = N >> 2; this.h = N >> 1;
    this.fft = new FFT(N);
    this.win = new Float64Array(N);
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    this.norm = 1 / 1.5; // Hann analysis x Hann synthesis at 75% overlap
    const hb = this.h + 1;
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.Lr = new Float64Array(hb); this.Li = new Float64Array(hb);
    this.Rr = new Float64Array(hb); this.Ri = new Float64Array(hb);
    this.mag = new Float64Array(hb); this.phi = new Float64Array(hb);
    this.prevPhi = new Float64Array(hb);
    this.syn = new Float64Array(hb); this.synNew = new Float64Array(hb);
    this.peakOf = new Int32Array(hb); this.prevE = 0; this.prevHi = 0;
    this.ola = [new Float64Array(N), new Float64Array(N)];
    this.RING = 1 << 15;
    this.ring = [new Float32Array(this.RING), new Float32Array(this.RING)];
    this.MAPN = this.RING / this.Hs;
    this.srcMap = new Float64Array(this.MAPN);
    this.L = null; this.R = null; this.len = 0;
    this.speed = 1; this.pf = 1;
    this.loopOn = false; this.loopA = 0; this.loopB = 0; this.echo = false;
    this.beats = null; this.beatOne = null; this.click = false; this.clickPhase = 0; this.clickAmp = 0; this.clickHz = 1000; this.lastSrc = -1;
    this.events = [];
    this.seek(0);
  }
  setSource(L, R) { this.L = L; this.R = R || L; this.len = L.length; this.seek(0); }
  setRate(speed, semitones) {
    this.speed = Math.min(2, Math.max(0.1, speed));
    this.pf = Math.pow(2, (semitones || 0) / 12);
  }
  setLoop(on, aSec, bSec, echo) {
    this.loopOn = !!on && bSec > aSec + 0.05;
    this.loopA = Math.max(0, Math.round(aSec * this.sr));
    this.loopB = Math.min(this.len, Math.round(bSec * this.sr));
    this.echo = !!echo;
  }
  seek(sec) {
    this.pos = Math.max(0, sec * this.sr);
    this.prevC = Math.floor(this.pos);
    this.ola[0].fill(0); this.ola[1].fill(0);
    this.ring[0].fill(0); this.ring[1].fill(0);
    this.srcMap.fill(this.pos);
    this.wIdx = 0; this.rp = 1;
    this.fresh = true; this.gap = 0; this.ended = false; this.lastSrc = -1;
  }
  get Ha() { return this.Hs * this.speed / this.pf; }
  // Source time (seconds) of what is coming out now. NaN during an echo gap.
  now() {
    const blk = Math.floor(this.rp / this.Hs);
    const base = this.srcMap[blk % this.MAPN];
    return (base + (this.rp - blk * this.Hs) * this.Ha / this.Hs) / this.sr;
  }
  pushBlock(src) {
    const Hs = this.Hs, M = this.RING - 1;
    const o0 = this.ola[0], o1 = this.ola[1];
    for (let j = 0; j < Hs; j++) {
      const w = (this.wIdx + j) & M;
      this.ring[0][w] = o0[j]; this.ring[1][w] = o1[j];
    }
    this.srcMap[(this.wIdx / Hs) % this.MAPN] = src;
    this.wIdx += Hs;
    o0.copyWithin(0, Hs); o1.copyWithin(0, Hs);
    o0.fill(0, this.N - Hs); o1.fill(0, this.N - Hs);
  }
  frame() {
    const N = this.N, h = this.h, Hs = this.Hs;
    if (this.gap > 0 || this.ended || !this.L) {
      this.pushBlock(this.ended ? this.len : NaN);
      if (this.gap > 0) { this.gap -= Hs; if (this.gap <= 0) { this.gap = 0; this.fresh = true; } }
      return;
    }
    const c = Math.floor(this.pos);
    let da = c - this.prevC; if (da < 1) da = 1;
    const re = this.re, im = this.im, w = this.win, L = this.L, R = this.R, len = this.len;
    const start = c - h;
    for (let j = 0; j < N; j++) {
      const i = start + j;
      if (i >= 0 && i < len) { re[j] = L[i] * w[j]; im[j] = R[i] * w[j]; }
      else { re[j] = 0; im[j] = 0; }
    }
    this.fft.transform(re, im, false);
    const Lr = this.Lr, Li = this.Li, Rr = this.Rr, Ri = this.Ri, mag = this.mag, phi = this.phi;
    for (let k = 0; k <= h; k++) {
      const nk = (N - k) & (N - 1);
      Lr[k] = 0.5 * (re[k] + re[nk]); Li[k] = 0.5 * (im[k] - im[nk]);
      Rr[k] = 0.5 * (im[k] + im[nk]); Ri[k] = -0.5 * (re[k] - re[nk]);
      const sr = Lr[k] + Rr[k], si = Li[k] + Ri[k];
      mag[k] = sr * sr + si * si;
      phi[k] = Math.atan2(si, sr);
    }
    const syn = this.syn, nsyn = this.synNew, prev = this.prevPhi;
    // Transients (bow attacks, picked notes): a sudden rise in high-frequency energy resets the phases
    // to the original ones, so attacks stay crisp instead of smearing when slowed down.
    let e = 0, hi = 0; for (let k = 1; k <= h; k++) { e += mag[k]; if (k > h >> 3) hi += mag[k]; }
    const attack = this.keepAttacks !== false && this.speed / this.pf < 0.98 && hi > 4 * this.prevHi && e > 1.5 * this.prevE && e > 1e-6;
    this.prevE = e; this.prevHi = hi;
    if (this.fresh || attack) {
      for (let k = 0; k <= h; k++) nsyn[k] = phi[k];
      this.fresh = false;
    } else {
      // peaks of the sum spectrum
      const peakOf = this.peakOf; let np = 0, last = -1;
      const TWO_PI = 2 * Math.PI;
      for (let k = 1; k < h; k++) {
        if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-14) {
          const omega = TWO_PI * k / N;
          let d = phi[k] - prev[k] - omega * da;
          d -= TWO_PI * Math.round(d / TWO_PI);
          nsyn[k] = syn[k] + (omega + d / da) * Hs;
          // assign bins between last peak and this one
          if (last < 0) { for (let b = 0; b < k; b++) peakOf[b] = k; }
          else { const mid = (last + k) >> 1; for (let b = last + 1; b < k; b++) peakOf[b] = b <= mid ? last : k; }
          peakOf[k] = k; last = k; np++;
        }
      }
      if (np === 0) {
        for (let k = 0; k <= h; k++) {
          const omega = TWO_PI * k / N;
          let d = phi[k] - prev[k] - omega * da;
          d -= TWO_PI * Math.round(d / TWO_PI);
          nsyn[k] = syn[k] + (omega + d / da) * Hs;
        }
      } else {
        for (let b = last + 1; b <= h; b++) peakOf[b] = last;
        for (let k = 0; k <= h; k++) {
          const p = peakOf[k];
          if (p !== k) nsyn[k] = nsyn[p] + (phi[k] - phi[p]);
        }
      }
    }
    for (let k = 0; k <= h; k++) { prev[k] = phi[k]; syn[k] = nsyn[k]; }
    // rotate both channels by the same phase change and pack L + iR
    for (let k = 0; k <= h; k++) {
      let yLr = Lr[k], yLi = Li[k], yRr = Rr[k], yRi = Ri[k];
      if (k > 0 && k < h) {
        const d = nsyn[k] - phi[k], cs = Math.cos(d), sn = Math.sin(d);
        const a = yLr * cs - yLi * sn; yLi = yLr * sn + yLi * cs; yLr = a;
        const b = yRr * cs - yRi * sn; yRi = yRr * sn + yRi * cs; yRr = b;
        const nk = N - k;
        re[nk] = yLr + yRi; im[nk] = yRr - yLi;
      }
      re[k] = yLr - yRi; im[k] = yLi + yRr;
    }
    this.fft.transform(re, im, true);
    const o0 = this.ola[0], o1 = this.ola[1], g = this.norm;
    for (let j = 0; j < N; j++) { const ww = w[j] * g; o0[j] += re[j] * ww; o1[j] += im[j] * ww; }
    this.pushBlock(c - h * da / Hs);
    this.prevC = c;
    this.pos += this.Ha;
    if (this.loopOn && this.pos >= this.loopB) {
      const over = this.pos - this.loopB;
      this.pos = this.loopA + Math.min(over, Math.max(0, this.loopB - this.loopA - 1));
      this.prevC = Math.floor(this.pos);
      this.events.push('wrap');
      if (this.echo) this.gap = Math.round((this.loopB - this.loopA) / this.speed * this.pf);
      else this.fresh = true;
    } else if (!this.loopOn && this.pos >= this.len + h) {
      this.ended = true; this.events.push('ended');
    }
  }
  render(out0, out1, n) {
    const M = this.RING - 1, r0 = this.ring[0], r1 = this.ring[1], pf = this.pf;
    if (this.click && this.beats) this.clickCheck();
    for (let s = 0; s < n; s++) {
      const i = Math.floor(this.rp), t = this.rp - i;
      while (this.wIdx <= i + 2) this.frame();
      const a = (i - 1) & M, b = i & M, c = (i + 1) & M, d = (i + 2) & M;
      let y0 = r0[a], y1 = r0[b], y2 = r0[c], y3 = r0[d];
      let v0 = ((((0.5 * (y3 - y0) + 1.5 * (y1 - y2)) * t + (y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3)) * t + 0.5 * (y2 - y0)) * t + y1);
      y0 = r1[a]; y1 = r1[b]; y2 = r1[c]; y3 = r1[d];
      let v1 = ((((0.5 * (y3 - y0) + 1.5 * (y1 - y2)) * t + (y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3)) * t + 0.5 * (y2 - y0)) * t + y1);
      if (this.clickAmp > 1e-4) {
        const cl = this.clickAmp * Math.sin(this.clickPhase);
        this.clickPhase += 2 * Math.PI * this.clickHz / this.sr;
        this.clickAmp *= 0.9985;
        v0 += cl; v1 += cl;
      }
      out0[s] = v0; if (out1) out1[s] = v1;
      this.rp += pf;
    }
  }
  clickCheck() {
    const t = this.now();
    if (!(t >= 0)) { this.lastSrc = -1; return; }
    const last = this.lastSrc; this.lastSrc = t;
    if (last < 0 || t <= last || t - last > 0.3) return;
    const B = this.beats;
    // binary search first beat > last
    let lo = 0, hi = B.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (B[m] <= last) lo = m + 1; else hi = m; }
    if (lo < B.length && B[lo] <= t) {
      const one = this.beatOne && this.beatOne[lo];
      this.clickHz = one ? 1600 : 1000; this.clickAmp = one ? 0.35 : 0.22; this.clickPhase = 0;
    }
  }
}
if (typeof module !== 'undefined') module.exports = { Stretcher };

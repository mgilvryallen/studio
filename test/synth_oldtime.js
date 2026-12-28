// Synthetic old-time fiddle + banjo duet, for testing whole-recording analysis.
// opts.form: [['A',[4,5,4,4]], ['A'], ['B',[4,4,4,4]], ['B']]  (phrase lengths in beats; a bare letter repeats that part)
// opts.passes: [{bpm, oct}] one per time through; oct -12 drops the fiddle an octave.
module.exports = function synthOldTime(opts = {}) {
  const sr = opts.sr || 22050;
  const formIn = opts.form || [['A', [4, 5, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']];
  const phr = {}; const form = formIn.map(([l, p]) => { if (p) phr[l] = p; return { label: l, phrases: phr[l] }; });
  const passes = opts.passes || [{ bpm: 104, oct: 0 }, { bpm: 104, oct: 0 }, { bpm: 132, oct: -12 }, { bpm: 133, oct: -12 }, { bpm: 134, oct: -12 }];
  let seed = opts.seed || 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tr = opts.transpose || 0, sub = opts.sub || 4;
  const scale = [67, 69, 71, 72, 74, 76, 78, 79, 81, 83].map(m => m + tr); // G major from G4, moved by transpose
  const chordOf = { A: [[43, 50, 55], [43, 50, 55], [48, 52, 55], [50, 54, 57]], B: [[48, 52, 55], [43, 50, 55], [50, 54, 57], [43, 50, 55]] };
  for (const k in chordOf) chordOf[k] = chordOf[k].map(c => c.map(m => m + tr));
  const beatsPerPass = form.reduce((a, f) => a + f.phrases.reduce((x, y) => x + y, 0), 0);
  const lead = opts.lead == null ? 0.6 : opts.lead;
  let total = lead + (opts.noEnd ? 0.5 : 3); for (const p of passes) total += beatsPerPass * 60 / p.bpm * 1.02;
  const n = Math.ceil(total * sr), L = new Float32Array(n), R = new Float32Array(n);
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  function tone(t, dur, m, amp, harm, pan, attack, decay, bright) {
    const s0 = Math.round(t * sr), len = Math.round(dur * sr), f = hz(m), w = 2 * Math.PI * f / sr;
    for (let i = Math.max(0, -s0); i < len && s0 + i < n; i++) {
      const tt = i / sr; let env = Math.min(1, tt / attack) * Math.exp(-tt / decay);
      if (i > len - 0.008 * sr) env *= Math.max(0, (len - i) / (0.008 * sr));
      let v = 0; for (let h = 1; h <= harm; h++) { if (f * h > sr * 0.45) break; v += Math.sin(w * h * i + h * 0.7) * Math.pow(bright, h - 1); }
      v *= amp * env; L[s0 + i] += v * (1 - pan); R[s0 + i] += v * pan;
    }
  }
  // fixed melody for each (part, beat-in-part, sixteenth)
  const mel = {}; let cur = 4;
  const rep8 = opts.repeat; // repetitive tunes: second half of each part echoes the first, A and B share a closing phrase
  const melAt = (lab, k, s) => { if (rep8) { const len = (form.find(f => f.label === lab) || form[0]).phrases.reduce((a, b) => a + b, 0); if (len - k <= 4) { lab = 'END'; k = 4 - (len - k); } else if (k >= 8) k = k - 8; } const key = lab + '_' + k + '_' + s; if (lab === 'END' && opts.shareEnd) { let h = opts.shareEnd * 7919 + k * 131 + s * 17; h = (h * 16807) % 2147483647; return scale[2 + (h % 6)]; } if (!(key in mel)) { cur = Math.max(0, Math.min(scale.length - 1, cur + Math.floor(rnd() * 5) - 2)); mel[key] = scale[cur]; } return mel[key]; };
  const truth = { beats: [], passStarts: [], partStarts: [], bpm: [], oct: [], beatsPerPass, form };
  let t = lead;
  const jit = opts.jitter || 0.012, vary = opts.vary || 0, bg = opts.banjoGain || 1, fg = opts.fiddleGain || 1;
  // banjo vamp before the tune
  for (let b = 0; b < (opts.introBeats || 0); b++) { const p0 = 60 / passes[0].bpm; tone(t, p0 * 0.45, 55, 0.3, 9, 0.35, 0.002, 0.18, 0.75); tone(t + p0 * 0.5, p0 * 0.4, 62, 0.14, 7, 0.4, 0.002, 0.1, 0.7); tone(t + p0 * 0.75, p0 * 0.25, 79, 0.1, 6, 0.4, 0.002, 0.08, 0.7); t += p0; }
  truth.introEnd = t;
  let prevBpm = passes[0].bpm;
  passes.forEach((ps, pi) => {
    truth.passStarts.push(t); truth.bpm.push(ps.bpm); truth.oct.push(ps.oct);
    let beatInPass = 0; const from = opts.ramp ? prevBpm : ps.bpm;
    form.forEach(fp => {
      truth.partStarts.push({ label: fp.label, t, pass: pi });
      let k = 0;
      fp.phrases.forEach(len => {
        for (let b = 0; b < len; b++, k++) {
          const bpmNow = beatInPass < (opts.ramp || 0) ? from + (ps.bpm - from) * beatInPass / opts.ramp : ps.bpm; beatInPass++;
          const pulse = 60 / bpmNow;
          const drift = 1 + 0.015 * Math.sin(truth.beats.length / 9);
          const bt = t; truth.beats.push(bt);
          const ch = chordOf[fp.label] ? chordOf[fp.label][Math.floor(k / 4) % 4] : chordOf.A[0];
          // banjo: bum (melody-ish pluck on the beat), ditty (brush + thumb string on the and)
          tone(bt + (rnd() - 0.5) * 0.01, pulse * 0.45, ch[2] + 12, 0.32 * bg, 9, 0.35, 0.002, 0.18, 0.75);
          tone(bt + pulse * 0.5, pulse * 0.4, ch[1] + 12, 0.14 * bg, 7, 0.4, 0.002, 0.1, 0.7);
          tone(bt + pulse * 0.52, pulse * 0.4, ch[2] + 12, 0.12, 7, 0.4, 0.002, 0.1, 0.7);
          tone(bt + pulse * 0.75, pulse * 0.25, 79, 0.1, 6, 0.4, 0.002, 0.08, 0.7); // 5th string
          // fiddle: four notes a beat, some tied in pairs, bowed attack
          for (let s = 0; s < sub; s++) {
            let m = melAt(fp.label, k, s) + ps.oct;
            if (vary && (pi > 0 || opts.varyAll) && rnd() < vary) m += [2, -1, 3, -2][Math.floor(rnd() * 4)];
            const tie = s % 2 === 0 && s + 1 < sub && melAt(fp.label, k, s) === melAt(fp.label, k, s + 1);
            if (s % 2 === 1 && melAt(fp.label, k, s) === melAt(fp.label, k, s - 1)) continue;
            const nt = bt + s * pulse / sub + (rnd() - 0.5) * 2 * jit, dur = pulse / sub * (tie ? 2 : 1) * 0.96;
            tone(nt, dur, m, 0.26 * fg, 10, 0.65, 0.015, 0.9, 0.8);
          }
          t += pulse * drift;
        }
      });
    });
    prevBpm = ps.bpm;
  });
  if (!opts.noEnd) { tone(t, 1.6, 67 + tr + passes[passes.length - 1].oct, 0.3, 10, 0.65, 0.02, 1.2, 0.8); tone(t, 1.6, 55 + tr, 0.3, 9, 0.35, 0.002, 0.5, 0.75); } // last note
  truth.end = t;
  if (opts.noNoise) return { sr, L, R, truth };
  // light room noise
  for (let i = 0; i < n; i++) { const v = (rnd() - 0.5) * 0.004; L[i] += v; R[i] += v; }
  return { sr, L, R, truth };
};

// A set: tunes one after another with no gap. tunes: [opts for each]. Shared: sr, seed.
module.exports.set = function synthSet(tunes, shared = {}) {
  const sr = shared.sr || 22050, parts = [], truth = { tunes: [] };
  let off = shared.lead == null ? 0.6 : shared.lead;
  const segs = tunes.map((o, i) => {
    const last = i === tunes.length - 1;
    const s = module.exports(Object.assign({ sr, lead: 0, noEnd: !last, noNoise: true }, o));
    return s;
  });
  let total = off; segs.forEach((s, i) => { total += i === segs.length - 1 ? s.L.length / sr : s.truth.end; });
  const n = Math.ceil(total * sr) + 1, L = new Float32Array(n), R = new Float32Array(n);
  segs.forEach((s, i) => {
    const o = Math.round(off * sr), len = i === segs.length - 1 ? s.L.length : Math.min(s.L.length, Math.round(s.truth.end * sr) + Math.round(0.05 * sr));
    for (let j = 0; j < len && o + j < n; j++) { L[o + j] += s.L[j]; R[o + j] += s.R[j]; }
    truth.tunes.push({ start: off, end: off + s.truth.end, passStarts: s.truth.passStarts.map(t => t + off), bpm: s.truth.bpm, oct: s.truth.oct, beatsPerPass: s.truth.beatsPerPass, form: s.truth.form });
    off += s.truth.end;
  });
  let seed = 99; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < n; i++) { const v = (rnd() - 0.5) * 0.004; L[i] += v; R[i] += v; }
  return { sr, L, R, truth };
};

// Make a synthetic reel: fiddle melody in eighth notes over guitar boom-chuck.
module.exports = function synthReel(opts = {}) {
  const sr = opts.sr || 44100, bpm = opts.bpm || 112, bars = opts.bars || 16, detune = opts.cents || 0;
  const pulse = 60 / bpm, per = opts.per || 2; // pulses per bar
  const sub = opts.sub || 4; // notes per pulse (4 = eighths in a reel counted in 2)
  let seed = opts.seed || 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const scale = [62, 64, 66, 67, 69, 71, 73, 74, 76, 78, 79, 81, 83];
  const chords = [[50, 54, 57], [43, 47, 50], [50, 54, 57], [45, 49, 52]]; // D G D A (roots low)
  const lead = opts.lead || 0.25;
  const total = lead + (opts.form ? opts.form.reduce((a, f) => a + f[1], 0) : bars) * per * pulse * 1.03 + 1.0;
  const n = Math.ceil(total * sr), L = new Float32Array(n), R = new Float32Array(n);
  const hz = m => 440 * Math.pow(2, (m - 69) / 12 + detune / 1200);
  function addTone(t, dur, m, amp, harm, pan, attack, decay) {
    const s0 = Math.round(t * sr), len = Math.round(dur * sr), f = hz(m);
    for (let i = 0; i < len && s0 + i < n; i++) {
      const tt = i / sr; let env = Math.min(1, tt / attack) * Math.exp(-tt / decay);
      if (i > len - 0.01 * sr) env *= (len - i) / (0.01 * sr);
      let v = 0; for (let h = 1; h <= harm; h++) v += Math.sin(2 * Math.PI * f * h * tt + h) / h;
      v *= amp * env; L[s0 + i] += v * (1 - pan); R[s0 + i] += v * pan;
    }
  }
  const truth = { beats: [], downbeats: [], notes: [], per, bpm, partStarts: [] };
  let t = lead, idx = 0, cur = 6;
  // optional form: [['A',8],['A',8],['B',9]...]; each part letter gets a fixed melody
  const form = opts.form, partMel = {};
  const barPlan = [];
  if (form) for (const [lab, len] of form) { truth.partStarts.push({ label: lab, bar: barPlan.length }); for (let k = 0; k < len; k++) barPlan.push([lab, k]); }
  const nbars = form ? barPlan.length : bars;
  for (let b = 0; b < nbars; b++) {
    const ch = form ? chords[(barPlan[b][0].charCodeAt(0) + barPlan[b][1]) % 4] : chords[b % 4];
    for (let p = 0; p < per; p++) {
      const drift = 1 + 0.02 * Math.sin(2 * Math.PI * (b * per + p) / (bars * per));
      const pt = t; truth.beats.push(pt); if (p === 0) truth.downbeats.push(pt);
      // guitar: bass note on beat one, chord on the others, plus chord on the and
      if (p === 0) addTone(pt, pulse * 0.9, ch[0] - 12 + 12, 0.35, 4, 0.3, 0.004, 0.25);
      else addTone(pt, pulse * 0.9, ch[0] + 7 - 12 + 12, 0.25, 4, 0.3, 0.004, 0.25);
      for (const m of ch) addTone(pt + pulse / 2, pulse * 0.4, m + 12, 0.08, 5, 0.25, 0.003, 0.12);
      for (let s = 0; s < sub; s++) {
        const jit = (rnd() - 0.5) * 0.016, nt = pt + s * pulse / sub + jit;
        // melody random walk, repeated notes sometimes
        let m;
        if (form) {
          const [lab, k] = barPlan[b], key = lab + k + '_' + p + '_' + s;
          if (!(key in partMel)) { const step = Math.floor(rnd() * 5) - 2; cur = Math.max(0, Math.min(scale.length - 1, cur + step)); partMel[key] = scale[cur]; }
          m = partMel[key];
        } else { const step = Math.floor(rnd() * 5) - 2; cur = Math.max(0, Math.min(scale.length - 1, cur + step)); m = scale[cur]; }
        const dur = pulse / sub * 0.95;
        addTone(nt, dur, m, 0.3, 7, 0.6, 0.012, 0.6);
        truth.notes.push({ t0: nt, t1: nt + dur, midi: m });
      }
      t += pulse * drift;
    }
  }
  return { sr, L, R, truth };
};

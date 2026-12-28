// Analysis worker. Loaded after fft.js and analysis.js in one blob.
self.onmessage = e => {
  const d = e.data;
  if (d.type !== 'analyze') return;
  try {
    let last = 0;
    const r = TLA.analyze(d.chs, d.sr, d.opts || {}, (stage, f) => {
      const now = Date.now(); if (now - last > 150) { last = now; self.postMessage({ type: 'progress', stage, f }); }
    });
    const transfer = [r.x.buffer, r.envZ.buffer, r.low.buffer, r.chroma.buffer, r.f0.buffer, r.conf.buffer, r.beats.buffer, r.beatIdx.buffer];
    self.postMessage({ type: 'done', r }, transfer);
  } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
};

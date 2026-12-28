// Tune index worker. Loaded after fft.js, analysis.js and tunes.js in one blob.
let IDX = null;
const post = (m, tr) => self.postMessage(m, tr || []);
// Two listens: voice range (humming, singing) and fiddle range (a recording with a band under it).
function heardNotes(chs, sr) {
  const { x, rate } = TLA.toMono(chs, sr);
  const ft = TLA.features(x, rate);
  const envZ = TLA.zscore(ft.env, Math.round(ft.fps * 0.75));
  return [{ fmin: 75, hpf: 60 }, {}].map(o => { const p = TLA.pitch(x, rate, ft.rms, null, o); return TLA.notes(p.f0, p.conf, ft.fps, envZ, TLA.tuning(p.f0, p.conf)).map(n => n.midi); });
}
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^the\s+|,\s*the$/g, '').replace(/[^a-z0-9 ]/g, '').trim();
self.onmessage = e => {
  const d = e.data;
  try {
    if (d.type === 'load') { IDX = { items: d.items, all: d.all, offs: d.offs }; post({ type: 'ready', count: IDX.items.length }); }
    else if (d.type === 'build') {
      let last = 0;
      const ix = TLT.buildIndex(d.text, f => { const now = Date.now(); if (now - last > 200) { last = now; post({ type: 'progress', f }); } });
      IDX = ix;
      const all = ix.all.slice(), offs = ix.offs.slice();
      post({ type: 'built', items: ix.items, all, offs, count: ix.items.length }, [all.buffer, offs.buffer]);
    }
    else if (d.type === 'identify') {
      let best = { heard: [], results: [] };
      for (const midi of heardNotes(d.chs, d.sr)) {
        const res = IDX ? TLT.match(IDX, TLT.intervals(midi), { top: 12 }) : [];
        if (!best.results.length || (res[0] && res[0].score > best.results[0].score)) best = { heard: midi, results: res };
      }
      post({ type: 'identified', heard: best.heard, results: best.results, id: d.id });
    }
    else if (d.type === 'match') { post({ type: 'identified', heard: d.midi, results: IDX ? TLT.match(IDX, TLT.intervals(d.midi), { top: 12 }) : [], id: d.id }); }
    else if (d.type === 'search') {
      const q = norm(d.q); if (!IDX || !q) { post({ type: 'found', results: [] }); return; }
      const words = q.split(/\s+/), out = [], seen = new Set();
      for (const it of IDX.items) { const n = norm(it.name); if (words.every(w => n.includes(w))) { const k = it.id || n; if (seen.has(k)) continue; seen.add(k); out.push(it); if (out.length >= 30) break; } }
      out.sort((a, b) => (norm(a.name).startsWith(q) ? 0 : 1) - (norm(b.name).startsWith(q) ? 0 : 1));
      post({ type: 'found', results: out });
    }
  } catch (err) { post({ type: 'error', message: String(err && err.message || err) }); }
};

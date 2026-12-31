// Tune Studio page logic. Globals FFT, Stretcher and TLA come from the inline scripts above.
(function () {
  'use strict';
  const $ = s => document.querySelector(s), $$ = s => Array.from(document.querySelectorAll(s));
  const fmt = t => { if (!(t >= 0)) t = 0; const m = Math.floor(t / 60), s = t - 60 * m; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const S = {
    ctx: null, node: null, worker: null, workletReady: null,
    id: null, name: '', dur: 0, sr: 44100, peaksSrc: null,
    playing: false, pos: 0, posCt: 0, echoGap: false,
    speed: 1, semis: 0, cents: 0,
    loop: { a: 0, b: 0, on: false }, echo: false, click: false,
    an: null, beats: [], periodFrames: 0, per: 2, sub: 4, oneIdx: 0, oneManual: false,
    labels: [], cols: 8, loops: [], pick: null, pickTime: 0,
    trainer: { on: false, count: 0 }, taps: [], tapping: false, lastBar: -1,
    parts: [], tuneW: null, tuneCount: 0, rec: null,
    passInfo: null, passSel: 0, formTyped: null, beatOpt: { factor: 1, prefer: 0 }, mapPick: null, mapPickTime: 0,
    tunes: [], tuneSel: 0, wantTune: null, albumView: 'sets', openAlbum: null
  };

  // ---------- storage ----------
  const DB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error('no indexedDB'));
        const r = indexedDB.open('tune-learner', 3);
        r.onupgradeneeded = () => { const d = r.result; for (const n of ['files', 'sessions', 'tunedata', 'albums']) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: 'id' }); };
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => rej(r.error);
      });
    },
    mem: null, // when the browser keeps nothing (no IndexedDB), keep things for this visit only
    memTx(store, fn) { this.mem = this.mem || {}; const m = this.mem[store] = this.mem[store] || new Map(); const api = { get: id => ({ result: m.get(id) }), put: v => { m.set(v.id, v); return { result: v.id }; }, delete: id => { m.delete(id); return {}; }, getAll: () => ({ result: [...m.values()] }) }; const out = fn(api); return Promise.resolve(out && typeof out === 'object' && 'result' in out ? out.result : out); },
    async tx(store, mode, fn) {
      let d; try { d = await this.open(); } catch (e) { return this.memTx(store, fn); }
      return new Promise((res, rej) => { const t = d.transaction(store, mode), s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); });
    },
    get(store, id) { return this.tx(store, 'readonly', s => s.get(id)); },
    put(store, v) { return this.tx(store, 'readwrite', s => s.put(v)); },
    del(store, id) { return this.tx(store, 'readwrite', s => s.delete(id)); },
    all(store) { return this.tx(store, 'readonly', s => s.getAll()); }
  };
  let saveTimer = 0;
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 500); }
  function flushSave() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; saveNow(); } } // before closing or switching recordings
  function saveNow() {
    saveTimer = 0;
    {
      if (!S.id) return;
      saveTune();
      const st = { id: S.id, name: S.name, dur: Math.round(S.dur * 100) / 100, updated: Date.now(), beatsT: S.beats.length ? S.beats.map(t => Math.round(t * 1000) / 1000) : (S.savedBeats || []), speed: S.speed, semis: S.semis, cents: S.cents, loop: S.loop, echo: S.echo, per: S.per, sub: S.sub, oneIdx: S.oneIdx, oneManual: S.oneManual, beatNudge: S.beatNudge || 0, periodFrames: S.periodFrames, labels: S.labels, cols: S.cols, loops: S.loops, parts: S.parts, passInfo: S.passInfo, passSel: S.passSel, formTyped: S.formTyped, beatOpt: S.beatOpt, tunes: S.tunes, tuneSel: S.tuneSel, keyName: S.an && S.an.key[0] ? S.an.key[0].name : (S.keyName || ''), module: S.module || undefined, rhythm: $('#rhythm').value, tr: [$('#trStart').value, $('#trStep').value, $('#trEvery').value, $('#trEnd').value] };
      DB.put('sessions', st).then(() => syncSoon()).catch(() => {});
    }
  }

  async function showLibrary() {
    let files = [];
    try { files = await DB.all('files'); } catch (e) { return; }
    files.sort((a, b) => (b.opened || 0) - (a.opened || 0));
    const ul = $('#lib ul'); ul.innerHTML = '';
    $('#lib').classList.toggle('hide', !files.length);
    for (const f of files) {
      const li = document.createElement('li');
      const sp = document.createElement('span'); sp.textContent = f.name; li.appendChild(sp);
      const op = document.createElement('button'); op.textContent = 'Open'; op.onclick = () => openBlob(f.blob, f.name, f.id); li.appendChild(op);
      const rm = document.createElement('button'); rm.textContent = 'Remove'; rm.onclick = async () => { await DB.del('files', f.id); await DB.del('sessions', f.id); tomb(f.id); showLibrary(); }; li.appendChild(rm);
      ul.appendChild(li);
    }
  }

  // ---------- audio setup ----------
  function blobURL(id, mime) { return URL.createObjectURL(new Blob([$('#src-fft').textContent, '\n', ...id.map(i => $(i).textContent + '\n')], { type: mime })); }
  async function ensureAudio() {
    if (!S.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      S.ctx = new AC({ latencyHint: 'interactive' });
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
      S.workletReady = (S.ctx.audioWorklet ? S.ctx.audioWorklet.addModule(blobURL(['#src-pv', '#src-worklet'], 'application/javascript')).then(() => {
        S.node = new AudioWorkletNode(S.ctx, 'tune-learner', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        S.node.connect(S.ctx.destination);
        S.node.port.onmessage = e => onWorklet(e.data);
      }) : Promise.reject(new Error('no AudioWorklet'))).catch(() => fallbackEngine());
    }
    await S.workletReady;
  }
  // Where AudioWorklet can't load (some embedded frames), run the same engine on the page.
  function fallbackEngine() {
    const st = new Stretcher(S.ctx.sampleRate); let playing = false, n = 0;
    const sp = S.ctx.createScriptProcessor(2048, 1, 2);
    const report = () => onWorklet({ type: 'pos', t: st.now(), ct: S.ctx.currentTime });
    sp.onaudioprocess = e => {
      const a = e.outputBuffer.getChannelData(0), b = e.outputBuffer.getChannelData(1);
      if (!playing || !st.L) { a.fill(0); b.fill(0); return; }
      st.render(a, b, a.length);
      while (st.events.length) { const ev = st.events.shift(); if (ev === 'ended') playing = false; onWorklet({ type: ev }); }
      // this block plays a little later than now; report as if at its start
      onWorklet({ type: 'pos', t: st.now() - a.length / S.ctx.sampleRate * S.speed, ct: S.ctx.currentTime + a.length / S.ctx.sampleRate });
      n++;
    };
    sp.connect(S.ctx.destination);
    const port = { postMessage(d) {
      switch (d.type) {
        case 'load': st.setSource(d.L, d.R); playing = false; break;
        case 'play': playing = true; if (st.ended) st.seek(st.loopOn ? st.loopA / st.sr : 0); break;
        case 'pause': playing = false; report(); break;
        case 'seek': st.seek(d.t); report(); break;
        case 'rate': st.setRate(d.speed, d.semis); break;
        case 'loop': st.setLoop(d.on, d.a, d.b, d.echo); break;
        case 'beats': st.beats = d.beats; st.beatOne = d.one; break;
        case 'click': st.click = !!d.on; break;
      }
    } };
    S.node = { port, fallback: true, keep: sp };
  }
  const post = m => S.node && S.node.port.postMessage(m);
  function onWorklet(d) {
    if (d.type === 'pos') { S.echoGap = !(d.t >= 0); if (!S.echoGap) { S.pos = d.t; S.posCt = d.ct; } }
    else if (d.type === 'wrap') onWrap();
    else if (d.type === 'ended') { S.playing = false; updatePlay(); }
  }
  function decode(buf) {
    return new Promise((res, rej) => { const p = S.ctx.decodeAudioData(buf, res, rej); if (p && p.then) p.then(res, rej); });
  }

  async function openBlob(blob, name, id, tune) {
    flushSave();
    id = id || (name + '|' + blob.size);
    $('#openBtn').textContent = 'Opening…'; $('#openMsg').textContent = '';
    try {
      await ensureAudio();
      const buf = await decode(await blob.arrayBuffer());
      stop();
      S.id = id; S.name = name; S.dur = buf.duration; S.sr = buf.sampleRate;
      const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      S.peaksSrc = quickMono(L, R);
      const l1 = L.slice(), r1 = R ? R.slice() : null;
      if (S.node.fallback) post({ type: 'load', L: l1, R: r1 }); else S.node.port.postMessage({ type: 'load', L: l1, R: r1 }, r1 ? [l1.buffer, r1.buffer] : [l1.buffer]);
      startAnalysis(R ? [L.slice(), R.slice()] : [L.slice()], buf.sampleRate);
      // reset per-file state, then apply any saved session
      Object.assign(S, { keyName: '', module: null, rhythmSaved: false, savedBeats: null, an: null, beats: [], periodFrames: 0, passInfo: null, passSel: 0, formTyped: null, beatOpt: { factor: 1, prefer: 0 }, mapPick: null, lastBeat: -2, tunes: [], tuneSel: 0, oneIdx: 0, oneManual: false, labels: [], loops: [], parts: [], partsSaved: false, pick: null, pos: 0, posCt: S.ctx.currentTime, speed: 1, semis: 0, cents: 0, echo: false, lastBar: -1 });
      S.loop = { a: 0, b: S.dur, on: false }; BARS = [];
      let sess = null; try { sess = await DB.get('sessions', id); } catch (e) {}
      if (!sess) { try { const all = await DB.all('sessions'), nm = name.toLowerCase(); const m = all.find(x => x.name && x.name.toLowerCase() === nm && Math.abs((x.dur || 0) - buf.duration) < 0.5); if (m) { sess = Object.assign({}, m, { id }); } } catch (e) {} }
      if (sess) applySession(sess);
      S.wantTune = tune === undefined ? null : tune;
      try { const old = await DB.get('files', id); await DB.put('files', { id, name, size: blob.size, type: blob.type, added: old ? old.added : Date.now(), opened: Date.now(), blob }); } catch (e) {}
      $('#name').textContent = name; $('#keyPill').textContent = ''; $('#tempoPill').textContent = '';
      $('#start').classList.add('hide'); $('header.app').classList.add('hide'); $('#player').classList.remove('hide'); $('#bar').classList.remove('hide');
      sendRate(); sendLoop(); post({ type: 'seek', t: S.loop.on ? S.loop.a : 0 }); post({ type: 'click', on: S.click });
      sizeCanvases(); renderAll();
    } catch (e) {
      $('#openMsg').textContent = 'Could not read that file (' + (e && e.message || e) + '). An m4a, mp3 or wav usually works.';
    } finally { $('#openBtn').textContent = 'Open recordings'; }
  }
  function quickMono(L, R) { // ~2000 points a second, enough for drawing
    const d = Math.max(1, Math.floor(S.sr / 2000)), n = Math.floor(L.length / d), x = new Float32Array(n);
    for (let i = 0; i < n; i++) { let mx = 0; for (let j = i * d, e = j + d; j < e; j++) { const v = R ? (L[j] + R[j]) * 0.5 : L[j]; if (Math.abs(v) > Math.abs(mx)) mx = v; } x[i] = mx; }
    return { x, rate: S.sr / d };
  }
  function applySession(s) {
    S.speed = s.speed || 1; S.semis = s.semis || 0; S.cents = s.cents || 0; S.echo = !!s.echo;
    if (s.loop) S.loop = { a: s.loop.a, b: s.loop.b, on: S.loopSwitch };
    S.per = s.per || 2; S.sub = s.sub || 4; S.oneIdx = s.oneIdx || 0; S.oneManual = !!s.oneManual; S.beatNudge = s.beatNudge || 0; showNudge(); S.periodFrames = s.periodFrames || 0;
    S.labels = s.labels || []; S.cols = s.cols || 8; S.loops = s.loops || []; S.parts = s.parts || []; S.partsSaved = !!s.parts && !!s.passInfo;
    S.passInfo = s.passInfo || null; S.passSel = s.passSel || 0; S.formTyped = s.formTyped || null; S.beatOpt = s.beatOpt || { factor: 1, prefer: 0 };
    S.keyName = s.keyName || ''; S.module = s.module || null;
    S.tunes = s.tunes || []; S.tuneSel = s.tuneSel || 0; S.savedBeats = s.beatsT && s.beatsT.length ? s.beatsT : null;
    if (s.rhythm) { $('#rhythm').value = s.rhythm; S.rhythmSaved = true; }
    if (s.tr) ['#trStart', '#trStep', '#trEvery', '#trEnd'].forEach((k, i) => $(k).value = s.tr[i]);
  }

  function startAnalysis(chs, sr) {
    if (S.worker) S.worker.terminate();
    $('#progressWrap').classList.remove('hide'); $('#progress i').style.width = '0';
    const w = new Worker(blobURL(['#src-analysis', '#src-worker'], 'application/javascript'));
    S.worker = w;
    const stages = { mono: [0, 5], spectra: [5, 45], pitch: [45, 100] };
    w.onmessage = e => {
      const d = e.data;
      if (d.type === 'progress') { const [a, b] = stages[d.stage] || [0, 100]; $('#progress i').style.width = (a + (b - a) * d.f).toFixed(0) + '%'; }
      else if (d.type === 'done') { onAnalysis(d.r); w.terminate(); S.worker = null; }
      else if (d.type === 'error') { $('#progressText').textContent = 'Could not analyse this one: ' + d.message; }
    };
    w.postMessage({ type: 'analyze', chs, sr }, chs.map(c => c.buffer));
  }
  function onAnalysis(r) {
    S.an = r; S.beatBase = null;
    $('#progressWrap').classList.add('hide');
    S.periodFrames = r.fps * 60 / r.bpm;
    if (S.savedBeats) { S.beats = S.savedBeats.slice(); S.savedBeats = null; if (r.beatIdx && r.beatIdx.length === S.beats.length) r.beatIdx = Int32Array.from(S.beats.map(t => Math.max(0, Math.round((t - r.offset) * r.fps)))); } // the same beat grid on every device, so saved parts and loops line up
    else if (S.beatOpt.factor !== 1 || S.beatOpt.prefer) rebeat(); // you corrected the beats last time
    else S.beats = Array.from(r.beats);
    if (!S.oneManual) autoOne();
    if (r.meter && !S.rhythmSaved) { // a fresh recording: take the rhythm the analysis heard
      const m = r.meter, v = m.beatsPerBar === 3 ? (m.compound ? '3,3' : '3,2') : (m.compound ? '2,3' : '2,4');
      $('#rhythm').value = v; [S.per, S.sub] = v.split(',').map(Number); if (!S.oneManual) autoOne();
    }
    if (!S.tunes.length || !S.partsSaved) { findTunes(); }
    else { if (S.wantTune !== null) { selectTune(S.wantTune, true); S.wantTune = null; } else loadTune(S.tuneSel); gridChanged(); }
    const k = r.key[0];
    $('#keyPill').textContent = k ? k.name.replace(' major', '').replace(' minor', 'm') + (r.key[1] ? ' or ' + r.key[1].name.replace(' major', '').replace(' minor', 'm') : '') : '';
    tuneButton();
    gridChanged();
  }
  function tuneButton() {
    const r = S.an; const b = $('#fixTune');
    if (!r || Math.abs(r.tuning) < 8) { b.classList.add('hide'); return; }
    const c = Math.round(r.tuning);
    b.textContent = `Recording is ${Math.abs(c)}¢ ${c > 0 ? 'sharp' : 'flat'}: tune to A440`;
    b.classList.remove('hide');
  }
  // Beats follow the tempo through the recording (a pass that speeds up keeps its grid).
  // beatOpt.factor 2 = beats were twice too fast, 0.5 = twice too slow; prefer = a tapped tempo.
  function rebeat() {
    const r = S.an; if (!r) return;
    const o = S.beatOpt, tb = TLA.trackBeats(r.envZ, r.fps, o.prefer || 115, o.factor || 1, o.prefer ? 160 : undefined);
    r.beatIdx = Int32Array.from(tb.idx);
    S.beats = tb.idx.map(i => i / r.fps + r.offset); S.beatNudge = 0; S.beatBase = null; showNudge();
    const d = []; for (let i = 1; i < tb.idx.length; i++) d.push(tb.idx[i] - tb.idx[i - 1]); d.sort((a, b) => a - b);
    if (d.length) S.periodFrames = d[d.length >> 1];
  }
  function autoOne() {
    const r = S.an; if (!r || S.beats.length < 2) return;
    const db = TLA.downbeat(Array.from(r.beatIdx), r.low, r.chroma, S.per);
    S.oneIdx = db.phase;
  }

  // ---------- beat grid, bars ----------
  function gridBars() { // the regular grid from beat one and beats per bar
    const B = S.beats, per = S.per; if (B.length < per + 1) return [];
    const f = ((S.oneIdx % per) + per) % per, out = [];
    for (let i = f, n = 1; i < B.length; i += per, n++) {
      const end = i + per < B.length ? B[i + per] : Math.min(S.dur, B[B.length - 1] + (B[B.length - 1] - B[B.length - 2]) * (i + per - B.length + 1));
      out.push({ n, a: B[i], b: end, bi: i, beats: per });
    }
    return out;
  }
  function bars() {
    const B = S.beats, per = S.per;
    if (!S.parts.length || B.length < 2) return gridBars();
    // Parts: each starts on a beat; bars run in groups of `per` beats from there. A short last bar is fine (crooked tunes).
    const P = S.parts.slice().sort((x, y) => x.beat - y.beat), out = [], last = B.length - 1;
    const tEnd = i => i < B.length ? B[i] : Math.min(S.dur, B[last] + (B[last] - B[last - 1]) * (i - last));
    let n = 1;
    P.forEach((p, k) => {
      const stop = k + 1 < P.length ? P[k + 1].beat : partEnd(p);
      // phrases (in beats) start fresh bars, so a 5-beat phrase reads as 2 + 2 + 1
      const ph = phrasesOf(p, stop - p.beat); let j = 0, i = p.beat;
      ph.forEach((len, q) => {
        const pe = Math.min(stop, i + len);
        for (let x = i; x < pe; x += per, j++) { const e = Math.min(pe, x + per); out.push({ n: n++, a: B[x], b: tEnd(e), bi: x, beats: e - x, part: k, label: p.label, first: j === 0, phrase: q, pass: p.pass }); }
        i = pe;
      });
    });
    return out;
  }
  function partEnd(p) { // a part with nothing after it ends where its time through ends
    const pi = S.passInfo && S.passInfo.passes[p.pass];
    return Math.min(S.beats.length - 1, pi ? pi.end : S.beats.length - 1);
  }
  function phrasesOf(p, len) { // phrase lengths that add up to the part's real length
    const bpp = 2 * S.per;
    let ph = p.phrases && p.phrases.length ? p.phrases.slice() : TLA.splitPhrases(len, bpp);
    let tot = ph.reduce((a, b) => a + b, 0);
    while (tot > len && ph.length) { const cut = Math.min(ph[ph.length - 1], tot - len); ph[ph.length - 1] -= cut; tot -= cut; if (!ph[ph.length - 1]) ph.pop(); }
    if (tot < len) { const extra = len - tot; if (extra < bpp && ph.length) ph[ph.length - 1] += extra; else ph.push(...TLA.splitPhrases(extra, bpp)); }
    return ph.filter(v => v > 0);
  }
  let BARS = [];
  function gridChanged() {
    BARS = bars();
    const one = new Uint8Array(S.beats.length);
    for (const b of BARS) one[b.bi] = 1;
    post({ type: 'beats', beats: Float64Array.from(S.beats), one });
    const bpm = S.an ? 60 * S.an.fps / S.periodFrames : 0;
    const pb = S.passInfo ? S.passInfo.passes.map(p => p.bpm).filter(v => v > 0) : [];
    const lo = pb.length ? Math.min(...pb) : bpm, hi = pb.length ? Math.max(...pb) : bpm;
    $('#tempoPill').textContent = !bpm ? '' : hi - lo > 4 ? Math.round(lo) + '–' + Math.round(hi) + ' beats/min' : Math.round(bpm) + ' beats/min';
    renderGrid(); renderOverviewCache(); renderNotes(); renderMap(); saveSoon();
  }
  function barAt(t) { for (let i = BARS.length - 1; i >= 0; i--) if (t >= BARS[i].a - 1e-3) return t < BARS[i].b ? i : -1; return -1; }
  function beatAt(t) { const B = S.beats; let lo = 0, hi = B.length - 1; if (!B.length || t < B[0]) return -1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (B[m] <= t) lo = m; else hi = m - 1; } return lo; }
  function nearestBeat(t) { let bi = -1, bd = 1e9; S.beats.forEach((b, i) => { const d = Math.abs(b - t); if (d < bd) { bd = d; bi = i; } }); return bi; }
  function subGrid() { // all note-grid times
    const B = S.beats, g = [];
    for (let i = 0; i + 1 < B.length; i++) for (let j = 0; j < S.sub; j++) g.push(B[i] + j * (B[i + 1] - B[i]) / S.sub);
    if (B.length) g.push(B[B.length - 1]);
    return g;
  }
  function snapTo(t, list) { let best = t, bd = 1e9; for (const v of list) { const d = Math.abs(v - t); if (d < bd) { bd = d; best = v; } } return best; }
  function stepFrom(t, dir, mode) {
    if (mode === 'ms' || !S.beats.length) return t + dir * 0.02;
    const list = mode === 'beat' ? S.beats : subGrid();
    if (dir > 0) { for (const v of list) if (v > t + 1e-3) return v; return t; }
    for (let i = list.length - 1; i >= 0; i--) if (list[i] < t - 1e-3) return list[i]; return t;
  }

  // ---------- transport ----------
  function curTime() {
    if (!S.ctx) return 0;
    if (S.echoGap) return S.loop.a;
    let t = S.pos;
    if (S.playing) {
      const lat = (S.ctx.outputLatency || S.ctx.baseLatency || 0);
      t += (S.ctx.currentTime - S.posCt) * S.speed - lat * S.speed;
      if (S.loop.on && t > S.loop.b) t = S.loop.b;
    }
    return clamp(t, 0, S.dur);
  }
  async function play() {
    if (S.ctx && S.ctx.state !== 'running') S.ctx.resume(); // inside the tap, before any await (iPhone)
    await ensureAudio();
    if (S.ctx.state !== 'running') await S.ctx.resume();
    S.playing = true; S.posCt = S.ctx.currentTime; post({ type: 'play' }); updatePlay();
  }
  function stop() { if (S.playing) { S.playing = false; post({ type: 'pause' }); updatePlay(); } }
  function toggle() { S.playing ? stop() : play(); }
  function updatePlay() { $('#play').textContent = S.playing ? 'Pause' : 'Play'; }
  function seek(t) { t = clamp(t, 0, S.dur); S.pos = t; S.posCt = S.ctx ? S.ctx.currentTime : 0; S.echoGap = false; post({ type: 'seek', t }); }
  function sendRate() {
    post({ type: 'rate', speed: S.speed, semis: S.semis + S.cents / 100 });
    $('#speed').value = Math.round(S.speed * 100); $('#speedVal').textContent = Math.round(S.speed * 100) + '%'; $('#speedMini').textContent = Math.round(S.speed * 100) + '%';
    $('#semiVal').textContent = (S.semis > 0 ? '+' : '') + S.semis; $('#cents').value = S.cents; $('#centsVal').textContent = (S.cents > 0 ? '+' : '') + S.cents + '¢';
    $$('#speedChips button').forEach(b => b.classList.toggle('on', +b.dataset.v === Math.round(S.speed * 100)));
    saveSoon();
  }
  function sendLoop() {
    post({ type: 'loop', on: S.loop.on, a: S.loop.a, b: S.loop.b, echo: S.echo });
    $('#loopBtn').classList.toggle('on', S.loop.on); $('#echoBtn').classList.toggle('on', S.echo);
    const ba = barAt(S.loop.a + 0.01), bb = barAt(S.loop.b - 0.01);
    let txt = fmt(S.loop.a) + '–' + fmt(S.loop.b);
    if (ba >= 0 && bb >= 0 && Math.abs(BARS[ba].a - S.loop.a) < 0.03 && Math.abs(BARS[bb].b - S.loop.b) < 0.03) txt = (ba === bb ? 'bar ' + BARS[ba].n : 'bars ' + BARS[ba].n + '–' + BARS[bb].n) + ' · ' + txt;
    $('#loopText').textContent = S.loop.on ? 'Loop ' + txt : 'Loop off';
    renderGridSel(); renderMapSel(); renderNotes(); saveSoon();
  }
  // The Loop switch (in the bar at the bottom) decides whether a passage repeats; it's kept across recordings.
  S.loopSwitch = (() => { try { return localStorage.getItem('studioLoop') !== 'off'; } catch (e) { return true; } })();
  function setLoopSwitch(on) { S.loopSwitch = on; try { localStorage.setItem('studioLoop', on ? 'on' : 'off'); } catch (e) {} }
  function setLoop(a, b, jump) {
    if (b < a) [a, b] = [b, a];
    if (b - a < 0.08) b = a + 0.08;
    S.loop = { a: clamp(a, 0, S.dur), b: clamp(b, 0, S.dur), on: S.loopSwitch };
    sendLoop();
    const t = curTime();
    if (jump !== false && (!S.playing || t < S.loop.a - 0.05 || t > S.loop.b)) seek(S.loop.a);
  }
  // Tap a passage (a time through, part, phrase, bar, beat or saved loop): it plays from its start.
  function tapPlay(a, b) { setLoop(a, b, false); seek(S.loop.a); if (!S.playing) play(); }
  function onWrap() {
    if (!S.trainer.on) return;
    const T = S.trainer; T.count++;
    const every = Math.max(1, +$('#trEvery').value || 2), step = (+$('#trStep').value || 5) / 100, end = (+$('#trEnd').value || 100) / 100;
    const atGoal = S.speed >= end - 1e-6;
    if (!atGoal && T.count % every === 0) { S.speed = Math.min(end, S.speed + step); sendRate(); if (S.speed >= end - 1e-6) T.goalAt = T.count; }
    else if (atGoal && $('#trWalk').checked && T.count - (T.goalAt || 0) >= every) {
      // move on: next stretch of the same length, back to the start speed
      const len = S.loop.b - S.loop.a;
      let a = S.loop.b, b = Math.min(S.dur, S.loop.b + len);
      const ba = barAt(S.loop.a + 0.01), bb = barAt(S.loop.b - 0.01);
      if (ba >= 0 && bb >= 0) { const nb = bb - ba + 1; if (bb + 1 < BARS.length) { a = BARS[bb + 1].a; b = BARS[Math.min(BARS.length - 1, bb + nb)].b; } }
      if (b - a > 0.2 && a < S.dur - 0.2) { S.speed = (+$('#trStart').value || 60) / 100; sendRate(); S.loop = { a, b, on: true }; sendLoop(); T.goalAt = 0; T.count = 0; }
      else { T.on = false; $('#trBtn').textContent = 'Start trainer'; $('#trBtn').classList.remove('on'); $('#trInfo').textContent = 'Reached the end of the recording.'; return; }
    }
    $('#trInfo').textContent = `${T.count} loops · now ${Math.round(S.speed * 100)}%` + (S.speed >= end - 1e-6 ? ($('#trWalk').checked ? ' · at your goal, moving on soon' : ' · reached your goal') : '');
  }
  // ---------- drawing ----------
  const ov = $('#overview'), roll = $('#roll');
  let ovCache = null;
  function sizeCanvases() {
    const dpr = window.devicePixelRatio || 1;
    for (const c of [ov, roll]) { const r = c.getBoundingClientRect(); c.width = Math.max(10, Math.round(r.width * dpr)); c.height = Math.max(10, Math.round(r.height * dpr)); }
    renderOverviewCache();
  }
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function renderOverviewCache() {
    if (!S.peaksSrc || !S.dur) return;
    const W = ov.width, H = ov.height; ovCache = ovCache || document.createElement('canvas'); ovCache.width = W; ovCache.height = H;
    const g = ovCache.getContext('2d'); g.clearRect(0, 0, W, H);
    const x = S.peaksSrc.x, per = x.length / W, mid = H / 2;
    // bar lines and line starts
    if (BARS.length) {
      g.fillStyle = css('--line');
      for (const b of BARS) g.fillRect(Math.round(b.a / S.dur * W), 0, 1, H);
      g.fillStyle = css('--acc'); g.font = (11 * (window.devicePixelRatio || 1)) + 'px -apple-system, system-ui, sans-serif';
      if (S.parts.length) { let lastPass = -1; for (const b of BARS) { if (!b.first) continue; const X = Math.round(b.a / S.dur * W), np = b.pass !== undefined && b.pass !== lastPass; lastPass = b.pass; g.fillRect(X, 0, np ? 3 : 2, H); g.fillText((np ? (b.pass + 1) + '·' : '') + b.label, X + 3, 12 * (window.devicePixelRatio || 1)); } }
      else for (let i = 0; i < BARS.length; i += S.cols) { const X = Math.round(BARS[i].a / S.dur * W); g.fillRect(X, 0, 2, H); g.fillText(lineLabel(i / S.cols), X + 3, 12 * (window.devicePixelRatio || 1)); }
    }
    if (S.tunes.length > 1) { g.fillStyle = css('--acc2'); S.tunes.forEach((t, k) => { if (!k) return; const X = Math.round(bT(t.lo) / S.dur * W); g.fillRect(X - 2, 0, 4, H); }); }
    g.fillStyle = css('--ink'); g.globalAlpha = 0.75;
    for (let px = 0; px < W; px++) {
      let mn = 0, mx = 0; const a = Math.floor(px * per), e = Math.min(x.length, Math.floor((px + 1) * per) + 1);
      for (let i = a; i < e; i++) { const v = x[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      g.fillRect(px, mid - mx * mid * 0.95, 1, Math.max(1, (mx - mn) * mid * 0.95));
    }
    g.globalAlpha = 1;
  }
  let drag = null;
  function drawOverview(t) {
    const g = ov.getContext('2d'), W = ov.width, H = ov.height;
    g.clearRect(0, 0, W, H);
    if (ovCache) g.drawImage(ovCache, 0, 0);
    const X = s => s / S.dur * W;
    const L = drag && drag.moved && drag.kind === 'sel' ? { a: Math.min(drag.a, drag.b), b: Math.max(drag.a, drag.b), on: true } : S.loop;
    if (L.on) { g.fillStyle = css('--loop'); g.fillRect(X(L.a), 0, X(L.b) - X(L.a), H); g.fillStyle = css('--acc'); g.fillRect(X(L.a), 0, 2, H); g.fillRect(X(L.b) - 2, 0, 2, H); }
    g.fillStyle = css('--acc'); g.fillRect(Math.round(X(t)) - 1, 0, 2, H);
  }
  function drawRoll(t) {
    const r = S.an, g = roll.getContext('2d'), W = roll.width, H = roll.height, dpr = window.devicePixelRatio || 1;
    g.clearRect(0, 0, W, H);
    if (!r) return;
    let a, b; if (S.loop.on) { a = S.loop.a; b = S.loop.b; } else { a = Math.max(0, t - 3); b = Math.min(S.dur, a + 6); }
    if (b - a < 0.2) return;
    const nl = r.notes.filter(n => n.t1 > a && n.t0 < b);
    let lo = 200, hi = 0; for (const n of nl) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    if (lo > hi) { lo = 62; hi = 81; }
    lo += S.semis; hi += S.semis; lo -= 2; hi += 2; if (hi - lo < 12) { const c = (hi + lo) / 2; lo = Math.floor(c - 6); hi = lo + 12; }
    const X = s => (s - a) / (b - a) * W, Y = m => H - (m - lo) / (hi - lo) * H;
    const flats = r.key[0] && r.key[0].flats;
    g.font = (10 * dpr) + 'px -apple-system, system-ui, sans-serif'; g.textBaseline = 'middle';
    for (let m = Math.ceil(lo); m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12, nat = [0, 2, 4, 5, 7, 9, 11].includes(pc);
      g.fillStyle = css('--line'); g.globalAlpha = nat ? 0.9 : 0.35; g.fillRect(0, Math.round(Y(m)), W, 1); g.globalAlpha = 1;
      if (nat) { g.fillStyle = css('--mute'); g.fillText(TLA.noteName(m, flats), 3, Y(m) - 6 * dpr); }
    }
    g.fillStyle = css('--line');
    for (const bar of BARS) if (bar.a >= a && bar.a <= b) g.fillRect(Math.round(X(bar.a)), 0, 1, H);
    g.fillStyle = css('--acc2'); g.globalAlpha = 0.55;
    for (const n of nl) { const m = n.midi + S.semis; g.fillRect(X(n.t0), Y(m) - 3 * dpr, Math.max(2, X(n.t1) - X(n.t0)), 6 * dpr); }
    g.globalAlpha = 1; g.fillStyle = css('--ink');
    const f0 = r.f0, cf = r.conf, fps = r.fps, sh = S.semis - 0; // pitch line as heard
    for (let i = Math.max(0, Math.floor(a * fps)); i < Math.min(f0.length, Math.ceil(b * fps)); i++) {
      if (!(f0[i] > 0) || cf[i] < 0.5) continue;
      const m = TLA.midiOf(f0[i], r.tuning) + sh; if (m < lo || m > hi) continue;
      g.fillRect(X(i / fps), Y(m) - dpr, 1.5 * dpr, 2 * dpr);
    }
    if (t >= a && t <= b) { g.fillStyle = css('--acc'); g.fillRect(Math.round(X(t)) - 1, 0, 2, H); }
  }
  function lineLabel(li) { return S.labels[li] || String(li + 1); }
  function renderGrid() {
    const gEl = $('#grid'); gEl.innerHTML = ''; gEl.style.setProperty('--cols', S.cols); S.lastBar = -1;
    $('#cols').value = S.cols;
    renderPartList();
    if (!BARS.length) { gEl.innerHTML = '<span class="hint" style="grid-column:1/-1">' + (S.an ? 'No steady beat found. Use Tap along.' : 'Bars appear once the beats are found.') + '</span>'; return; }
    let col = 0, li = 0;
    const label = (text, i0, i1) => {
      const lb = document.createElement('button'); lb.className = 'lab'; lb.textContent = text;
      lb.title = 'Loop this line'; lb.onclick = () => { tapPlay(BARS[i0].a, BARS[i1].b); S.pick = null; };
      gEl.appendChild(lb);
    };
    for (let i = 0; i < BARS.length; i++) {
      const br = BARS[i];
      const newPart = S.parts.length && br.first;
      if (newPart || col === S.cols || i === 0) {
        if (i > 0 && col < S.cols) for (; col < S.cols; col++) gEl.appendChild(document.createElement('span')); // fill row
        col = 0;
        let i1 = i; while (i1 + 1 < BARS.length && i1 + 1 - i < S.cols && !(S.parts.length && BARS[i1 + 1].first)) i1++;
        if (S.parts.length) { let e = i; while (e + 1 < BARS.length && !BARS[e + 1].first) e++; label(newPart ? br.label : '…', newPart ? i : i, newPart ? e : i1); }
        else label(lineLabel(li++), i, i1);
      }
      const b = document.createElement('button'); b.className = 'bar'; b.textContent = br.n + (br.beats < S.per ? '·' : ''); b.dataset.i = i;
      if (br.beats < S.per) b.title = br.beats + ' beat' + (br.beats > 1 ? 's' : '') + ' (short bar)';
      b.onclick = () => tapBar(i);
      gEl.appendChild(b); col++;
    }
    renderGridSel();
  }
  // ---------- parts ----------
  function renderPartList() {
    const box = $('#partList'); if (!box) return; box.innerHTML = '';
    S.parts.forEach((p, k) => {
      const bi = BARS.findIndex(b => b.part === k && b.first), nb = BARS.filter(b => b.part === k).length;
      const row = document.createElement('div'); row.className = 'row tight';
      const lab = document.createElement('input'); lab.type = 'text'; lab.value = p.label; lab.style.width = '46px'; lab.onchange = () => { p.label = lab.value.trim().toUpperCase() || p.label; gridChanged(); };
      const info = document.createElement('span'); info.className = 'hint grow'; info.textContent = (bi >= 0 ? 'bar ' + BARS[bi].n + ', ' : '') + nb + ' bars · ' + fmt(S.beats[p.beat] || 0);
      const mk = (t, f, title) => { const b = document.createElement('button'); b.textContent = t; b.title = title; b.onclick = f; return b; };
      row.append(lab, info,
        mk('◀', () => movePart(k, -1), 'Start one beat earlier'), mk('▶', () => movePart(k, 1), 'Start one beat later'),
        mk('Loop', () => { const bs = BARS.filter(b => b.part === k); if (bs.length) tapPlay(bs[0].a, bs[bs.length - 1].b); }, 'Play this part'),
        mk('✕', () => { S.parts.splice(k, 1); gridChanged(); sendLoop(); }, 'Remove this part start'));
      box.appendChild(row);
    });
    if (S.parts.length) { const add = document.createElement('button'); add.textContent = 'Add a part start at the playhead'; add.onclick = () => { const i = nearestBeat(curTime()); if (i >= 0 && !S.parts.some(p => p.beat === i)) { const prev = S.parts.filter(p => p.beat < i).pop(); S.parts.push({ label: '?', beat: i, pass: prev ? prev.pass : 0 }); S.parts.sort((x, y) => x.beat - y.beat); gridChanged(); } }; box.appendChild(add); }
  }
  function movePart(k, d) {
    const p = S.parts[k], lo = k > 0 ? S.parts[k - 1].beat + 1 : 0, hi = k + 1 < S.parts.length ? S.parts[k + 1].beat - 1 : S.beats.length - 2;
    p.beat = clamp(p.beat + d, lo, hi); gridChanged(); sendLoop();
  }
  // Forms: "A(4 5 4 4) A B(4 4 4 4) B" (phrases in beats), or "A8 A8 B9 B9" / "AABB 16" (bars).
  function parseForm(txt, defBars) {
    const ph = TLA.parsePhraseForm(txt, 2 * S.per); if (ph) return ph;
    txt = String(txt).trim().toUpperCase(); const m = txt.match(/^([A-Z\s]+?)\s*(\d+)$/); if (m && !/\d/.test(m[1])) { defBars = +m[2]; txt = m[1]; }
    // a bare letter keeps the length that part has now ("A B C D A F" after "A B C D E F" keeps F's 14 bars)
    const known = {}; if (!m) (S.passInfo && S.passInfo.form || []).forEach(f => { if (!known[f.label]) known[f.label] = f.phrases.slice(); });
    const out = []; const re = /([A-Z])\s*(\d+)?/g; let r;
    while ((r = re.exec(txt))) { if (!r[2] && known[r[1]]) { out.push({ label: r[1], phrases: known[r[1]].slice() }); continue; } const bars = r[2] ? +r[2] : defBars; if (bars > 0) out.push({ label: r[1], phrases: TLA.splitPhrases(bars * S.per, 2 * S.per) }); }
    return out;
  }
  function formText(form) {
    const seen = {};
    return form.map(f => { const k = f.label, ph = f.phrases.join(' '); if (seen[k] === ph) return k; seen[k] = ph; return k + '(' + ph + ')'; }).join(' ');
  }
  function beatFrames() {
    const r = S.an; if (r.beatIdx && r.beatIdx.length === S.beats.length) return Array.from(r.beatIdx);
    return S.beats.map(t => Math.max(0, Math.round((t - r.offset) * r.fps)));
  }
  // ---------- tunes in a track (sets) ----------
  // Each tune keeps its own beat range, form, times through and parts; S.parts/S.passInfo hold the one shown.
  function saveTune() { const t = S.tunes[S.tuneSel]; if (t) Object.assign(t, { parts: S.parts, passInfo: S.passInfo, formTyped: S.formTyped, passSel: S.passSel }); }
  function loadTune(k) {
    const t = S.tunes[k]; if (!t) return;
    S.tuneSel = k; S.parts = t.parts || []; S.passInfo = t.passInfo || null; S.formTyped = t.formTyped || null; S.passSel = t.passSel || 0; S.mapPick = null;
    $('#formIn').value = S.passInfo && S.passInfo.form ? formText(S.passInfo.form) : '';
  }
  function selectTune(k, quiet) {
    saveTune(); loadTune(k); gridChanged();
    const t = S.tunes[k], p = S.passInfo && S.passInfo.passes[0];
    if (p) setLoop(bT(p.beat), bT(p.end), !quiet); else if (t) setLoop(bT(t.lo), bT(t.hi), !quiet);
  }
  function tuneFromRes(res, name) {
    return { name, auto: true, lo: res.lo, hi: res.hi, formTyped: null, passSel: 0,
      passInfo: { T: res.T, form: res.form, passes: res.passes.map(p => ({ beat: p.beat, end: p.end, bpm: p.bpm, octave: p.octave, full: p.full, sim: p.sim })) },
      parts: res.passes.flatMap((p, k) => p.parts.map(q => ({ label: q.label, beat: q.beat, phrases: q.phrases.slice(), pass: k }))) };
  }
  // names for this track from an album's track list, if it's in one
  async function listedNames(id) {
    let albums = []; try { albums = await DB.all('albums'); } catch (e) {}
    for (const a of albums) { const i = a.tracks.indexOf(id); if (i >= 0 && a.list && a.list[i]) return a.list[i]; }
    return [];
  }
  function splitAll(r, beats, per) {
    const bv = TLA.beatVectors(beats.length === r.beatIdx.length ? Array.from(r.beatIdx) : beats.map(t => Math.max(0, Math.round((t - r.offset) * r.fps))), r.f0, r.conf, r.chroma, r.tuning);
    return TLA.splitTunes(bv, beats, { beatsPerBar: per, beatsPerPhrase: 2 * per });
  }
  async function findTunes(cuts) {
    const r = S.an; if (!r || S.beats.length < 12) return;
    const id = S.id, names = await listedNames(id); if (S.id !== id) return;
    let sp;
    if (cuts) { const bv = TLA.beatVectors(beatFrames(), r.f0, r.conf, r.chroma, r.tuning); sp = TLA.splitTunes(bv, S.beats, { beatsPerBar: S.per, beatsPerPhrase: 2 * S.per, cuts }); }
    else sp = splitAll(r, S.beats, S.per);
    const old = S.tunes;
    // a name you gave stays with the tune that starts in the same place
    const mine = lo => old.find(o => !o.auto && Math.abs(o.lo - lo) <= 8);
    S.tunes = sp.tunes.map((t, k) => { const m = mine(t.res.lo), tu = tuneFromRes(t.res, (m && m.name) || names[k] || 'Tune ' + (k + 1)); if (m) tu.auto = false; return tu; });
    const want = S.wantTune !== null ? clamp(S.wantTune, 0, S.tunes.length - 1) : 0; S.wantTune = null;
    loadTune(want); gridChanged();
    const p = S.passInfo && S.passInfo.passes[0]; if (p && (want || !S.loop.on)) setLoop(bT(p.beat), bT(p.end), false);
    sendLoop();
  }
  function renderTunes() {
    const box = $('#tuneChips'); if (!box) return; box.innerHTML = '';
    const many = S.tunes.length > 1;
    $('#tuneRow').classList.toggle('hide', !S.an);
    $('#tuneHead').textContent = !S.tunes.length ? '' : many ? S.tunes.length + ' tunes in this track' : 'One tune in this track';
    S.tunes.forEach((t, k) => {
      const b = document.createElement('button'); b.className = 'pass' + (k === S.tuneSel ? ' on' : '');
      b.innerHTML = '<b>' + (k + 1) + '. ' + esc(t.name) + '</b> <span>' + fmt(bT(t.lo)) + '</span>';
      b.title = 'Show and loop ' + t.name; b.onclick = () => { if (k !== S.tuneSel) selectTune(k); };
      box.appendChild(b);
    });
    $('#tuneName').value = S.tunes[S.tuneSel] ? S.tunes[S.tuneSel].name : '';
    $('#tuneJoin').disabled = S.tuneSel >= S.tunes.length - 1;
  }
  function tuneCuts() { return S.tunes.slice(1).map(t => t.lo); }

  // Find the times through and lay the form over each one. form null = work it out.
  function layout(form, quiet) {
    const r = S.an; if (!r || S.beats.length < 12) return;
    const bv = TLA.beatVectors(beatFrames(), r.f0, r.conf, r.chroma, r.tuning), tu = S.tunes[S.tuneSel];
    const lo = tu ? clamp(tu.lo, 0, bv.F.length - 1) : 0, hi = tu ? clamp(tu.hi, lo + 1, bv.F.length) : bv.F.length;
    const res = TLA.findPassesIn(bv, S.beats, lo, hi, { form: form && form.length ? form : null, beatsPerBar: S.per, beatsPerPhrase: 2 * S.per });
    S.passInfo = { T: res.T, form: res.form, passes: res.passes.map(p => ({ beat: p.beat, end: p.end, bpm: p.bpm, octave: p.octave, full: p.full, sim: p.sim })) };
    S.parts = res.passes.flatMap((p, k) => p.parts.map(q => ({ label: q.label, beat: q.beat, phrases: q.phrases.slice(), pass: k })));
    S.passSel = 0; S.mapPick = null;
    $('#formIn').value = formText(res.form);
    saveTune(); gridChanged();
    if (!quiet || !S.loop.on) { const p = S.passInfo.passes[0]; if (p) setLoop(S.beats[p.beat], S.beats[Math.min(S.beats.length - 1, p.end)], false); }
    sendLoop();
  }
  function applyForm(form) { if (form.length) { S.formTyped = form; layout(form); } }
  function guessParts() { S.formTyped = null; layout(null); }

  // ---------- map: times through, parts, phrases, beats ----------
  const ORD = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
  const octWord = o => o < 0 ? (o === -1 ? 'down an octave' : 'down ' + -o + ' octaves') : o > 0 ? (o === 1 ? 'up an octave' : 'up ' + o + ' octaves') : '';
  function passSummary() {
    const P = S.passInfo ? S.passInfo.passes : []; if (!P.length) return '';
    const groups = [];
    P.forEach((p, k) => { const g = groups[groups.length - 1]; if (g && g.oct === p.octave && Math.abs(g.bpm - p.bpm) / g.bpm < 0.06) { g.to = k; g.list.push(p.bpm); } else groups.push({ from: k, to: k, oct: p.octave, bpm: p.bpm, list: [p.bpm] }); });
    const parts = groups.map(g => { const m = g.list.slice().sort((a, b) => a - b)[g.list.length >> 1]; return (g.from === g.to ? ORD(g.from + 1) : ORD(g.from + 1) + '–' + ORD(g.to + 1)) + (g.oct ? ' ' + octWord(g.oct) : '') + ' at about ' + Math.round(m) + ' beats/min'; });
    const last = P[P.length - 1];
    return P.length + (P.length === 1 ? ' time through' : ' times through') + (last && !last.full ? ' (the last one cut short)' : '') + '. ' + parts.join('; ') + '.';
  }
  function formSummary(parts) {
    // A 17 beats (4 5 4 4) ×2 · B 16 ×2
    const out = []; let i = 0;
    while (i < parts.length) { let j = i; while (j + 1 < parts.length && parts[j + 1].label === parts[i].label) j++; const p = parts[i]; out.push(p.label + ' ' + p.len + ' beats' + (p.ph.length > 1 ? ' (' + p.ph.join('+') + ')' : '') + (j > i ? ' ×' + (j - i + 1) : '')); i = j + 1; }
    return out.join(' · ');
  }
  function passParts(k) {
    const P = S.parts.map((p, i) => ({ p, i })).sort((x, y) => x.p.beat - y.p.beat);
    return P.filter(x => x.p.pass === k).map(x => {
      const idx = P.findIndex(y => y.i === x.i), nxt = P[idx + 1];
      const end = nxt ? nxt.p.beat : partEnd(x.p), len = Math.max(1, end - x.p.beat);
      return { label: x.p.label, beat: x.p.beat, end, len, ph: phrasesOf(x.p, len), k: x.i };
    });
  }
  const bT = i => i < S.beats.length ? S.beats[i] : S.dur;
  function renderMap() {
    const box = $('#map'), chips = $('#passChips'); if (!box) return;
    renderTunes();
    box.innerHTML = ''; chips.innerHTML = '';
    const PI = S.passInfo;
    if (!PI || !PI.passes.length) { $('#passSummary').textContent = S.an ? 'No repeats found yet. Type the form below, or fix the beats first.' : 'Appears once the beats are found.'; return; }
    $('#passSummary').textContent = passSummary();
    S.passSel = clamp(S.passSel, 0, PI.passes.length - 1);
    PI.passes.forEach((p, k) => {
      const b = document.createElement('button'); b.className = 'pass' + (k === S.passSel ? ' on' : '');
      b.innerHTML = '<b>' + ORD(k + 1) + '</b> <span>' + (p.bpm ? Math.round(p.bpm) + '/min' : '') + (p.octave ? ' · ' + (p.octave < 0 ? 'low' : 'high') : '') + '</span>';
      b.title = 'Show and loop the ' + ORD(k + 1) + ' time through';
      b.onclick = () => { S.passSel = k; S.mapPick = null; renderMap(); tapPlay(bT(p.beat), bT(p.end)); };
      chips.appendChild(b);
    });
    const parts = passParts(S.passSel), per = S.per;
    const info = document.createElement('div'); info.className = 'hint mapinfo';
    info.textContent = formSummary(parts) + ' · ' + parts.reduce((a, p) => a + p.len, 0) + ' beats this time through';
    box.appendChild(info);
    const odd = parts.some(p => p.ph.some(v => v % (2 * per)));
    parts.forEach((p, ri) => {
      const row = document.createElement('div'); row.className = 'mrow';
      const lab = document.createElement('button'); lab.className = 'mlab';
      const nth = parts.slice(0, ri + 1).filter(q => q.label === p.label).length;
      lab.innerHTML = p.label + '<sub>' + nth + '</sub>'; lab.title = 'Loop this part (' + p.len + ' beats)';
      lab.onclick = () => { S.mapPick = null; tapPlay(bT(p.beat), bT(p.end)); };
      row.appendChild(lab);
      const phs = document.createElement('div'); phs.className = 'mphs';
      let i = p.beat;
      p.ph.forEach((len, q) => {
        const g = document.createElement('div'); g.className = 'mph' + (len % (2 * per) ? ' odd' : '');
        const hd = document.createElement('button'); hd.className = 'mhd'; hd.textContent = len; hd.title = 'Loop this phrase (' + len + ' beats)';
        const a = i, e = Math.min(p.end, i + len);
        hd.onclick = () => { S.mapPick = null; tapPlay(bT(a), bT(e)); };
        const cells = document.createElement('div'); cells.className = 'mcells';
        for (let x = a, c = 0; x < e; x++, c++) {
          if (c && c % per === 0) { const gap = document.createElement('i'); gap.className = 'mbar'; cells.appendChild(gap); }
          const cell = document.createElement('button'); cell.className = 'mb' + (c % per === 0 ? ' one' : ''); cell.dataset.b = x; cell.title = 'Beat ' + (c + 1) + ' of ' + len + ' · ' + fmt(bT(x));
          cell.onclick = () => tapBeat(x);
          cells.appendChild(cell);
        }
        g.append(hd, cells); phs.appendChild(g); i = e;
      });
      row.appendChild(phs); box.appendChild(row);
    });
    if (odd) { const h = document.createElement('div'); h.className = 'hint'; h.textContent = 'A phrase with an odd number of beats is outlined. If the extra beat sits in a different phrase, type it below, like A(4 5 4 4).'; box.appendChild(h); }
    renderMapSel();
  }
  function tapBeat(x) {
    if (S.mapPick !== null && Date.now() - S.mapPickTime < 10000 && S.mapPick !== x) {
      const a = Math.min(S.mapPick, x), b = Math.max(S.mapPick, x); S.mapPick = null; tapPlay(bT(a), bT(b + 1));
    } else { S.mapPick = x; S.mapPickTime = Date.now(); tapPlay(bT(x), bT(x + 1)); }
    renderMapSel();
  }
  function renderMapSel() {
    $$('#map .mb').forEach(el => {
      const x = +el.dataset.b, a = bT(x), b = bT(x + 1);
      el.classList.toggle('sel', S.loop.on && a >= S.loop.a - 0.03 && b <= S.loop.b + 0.03);
      el.classList.toggle('pick', S.mapPick === x);
    });
  }
  function renderGridSel() {
    $$('#grid .bar').forEach(el => {
      const bar = BARS[+el.dataset.i]; if (!bar) return;
      el.classList.toggle('sel', S.loop.on && bar.a >= S.loop.a - 0.03 && bar.b <= S.loop.b + 0.03);
      el.classList.toggle('pick', S.pick === +el.dataset.i);
    });
  }
  function tapBar(i) {
    if (S.pick !== null && Date.now() - S.pickTime < 10000 && S.pick !== i) {
      const a = Math.min(S.pick, i), b = Math.max(S.pick, i); S.pick = null; tapPlay(BARS[a].a, BARS[b].b);
    } else { S.pick = i; S.pickTime = Date.now(); tapPlay(BARS[i].a, BARS[i].b); }
    renderGridSel();
  }

  // ---------- notes, text, ABC ----------
  function loopNotes() {
    const r = S.an; if (!r) return [];
    const a = S.loop.on ? S.loop.a : 0, b = S.loop.on ? S.loop.b : S.dur;
    return r.notes.filter(n => { const m = (n.t0 + n.t1) / 2; return m >= a && m < b; });
  }
  const flatsNow = () => { const r = S.an; if (!r || !r.key[0]) return false; const k = r.key[0]; if (!S.semis) return k.flats; const t = (((k.tonic + S.semis) % 12) + 12) % 12; return (k.mode === 'major' ? [5, 10, 3, 8, 1] : [2, 7, 0, 5, 10]).includes(t); };
  function renderNotes() {
    const box = $('#notes'); box.innerHTML = '';
    if (!S.an) { box.innerHTML = '<span class="hint">Working…</span>'; return; }
    const nl = loopNotes(), flats = flatsNow(), fing = $('#showFing').checked, cents = $('#showCents').checked;
    if (!S.loop.on) { box.innerHTML = '<span class="hint">Make a loop to see its notes.</span>'; return; }
    if (!nl.length) { box.innerHTML = '<span class="hint">No clear melody notes found in this loop.</span>'; return; }
    let lastBar = barAt(nl[0].t0 + 0.02);
    for (const n of nl) {
      const bi = barAt((n.t0 + n.t1) / 2);
      if (bi !== lastBar) { const s = document.createElement('span'); s.className = 'bl'; s.textContent = '|'; box.appendChild(s); lastBar = bi; }
      const m = n.midi + S.semis, el = document.createElement('span'); el.className = 'n' + (Math.abs(n.cents) > 25 ? ' off' : '');
      el.dataset.t0 = n.t0; el.dataset.t1 = n.t1;
      const f = TLA.finger(m);
      el.innerHTML = '<b></b>' + (fing ? '<small class="f"></small>' : '') + (cents ? '<small class="c"></small>' : '');
      el.querySelector('b').textContent = TLA.noteName(m, flats).replace(/-?\d+$/, '');
      if (fing) el.querySelector('.f').textContent = f ? f.label : 'low';
      if (cents) el.querySelector('.c').textContent = (n.cents > 0 ? '+' : '') + n.cents + '¢';
      el.title = TLA.noteName(m, flats) + (f ? ', ' + f.label : '');
      el.onclick = () => seek(n.t0);
      box.appendChild(el);
    }
  }
  function notesText() {
    const nl = loopNotes(), flats = flatsNow(); let out = '|', lastBar = nl.length ? barAt(nl[0].t0 + 0.02) : -1;
    for (const n of nl) { const bi = barAt((n.t0 + n.t1) / 2); if (bi !== lastBar) { out += ' |'; lastBar = bi; } out += ' ' + TLA.noteName(n.midi + S.semis, flats).replace(/-?\d+$/, '').replace('♯', '#').replace('♭', 'b'); }
    return out + ' |';
  }
  const SHARP_ORDER = [5, 0, 7, 2, 9, 4, 11], FLAT_ORDER = [11, 4, 9, 2, 7, 0, 5];
  function keySig(tonic, mode) { // returns map pc->'^' or '_' for altered letters
    const majT = mode === 'minor' ? (tonic + 3) % 12 : tonic;
    const sharps = [0, 7, 2, 9, 4, 11, 6, 1].indexOf(majT), flats = [0, 5, 10, 3, 8, 1, 6, 11].indexOf(majT);
    const sig = {};
    if (sharps >= 0 && (flats < 0 || sharps <= flats)) for (let i = 0; i < sharps; i++) sig[SHARP_ORDER[i]] = '^';
    else for (let i = 0; i < flats; i++) sig[FLAT_ORDER[i]] = '_';
    return sig;
  }
  function abc() {
    const r = S.an; if (!r || !BARS.length) return '';
    const nl = loopNotes(); if (!nl.length) return '';
    const k = r.key[0], tonic = (((k.tonic + S.semis) % 12) + 12) % 12, flats = flatsNow();
    const sig = keySig(tonic, k.mode);
    const per = S.per, sub = S.sub, upb = per * sub;
    const meter = { '2,4': '4/4', '2,3': '6/8', '3,3': '9/8', '3,2': '3/4', '2,2': '2/4', '4,2': '4/4' }[per + ',' + sub] || '4/4';
    // global note-grid index from bar 1
    const f = ((S.oneIdx % per) + per) % per, B = S.beats;
    const gridIdx = t => { let bi = 0; while (bi + 1 < B.length && B[bi + 1] <= t) bi++; const span = (B[bi + 1] || B[bi] + 0.5) - B[bi]; return (bi - f) * sub + Math.round((t - B[bi]) / span * sub); };
    const ev = nl.map(n => ({ u: gridIdx(n.t0), e: gridIdx(n.t1), m: n.midi + S.semis }));
    for (let i = 0; i < ev.length; i++) { if (i + 1 < ev.length) ev[i].e = Math.min(Math.max(ev[i].e, ev[i].u + 1), ev[i + 1].u); if (ev[i].e <= ev[i].u) ev[i].e = ev[i].u + 1; }
    const clean = ev.filter((e, i) => i === 0 || e.u > ev[i - 1].u);
    const letters = flats ? ['C', 'D', 'D', 'E', 'E', 'F', 'G', 'G', 'A', 'A', 'B', 'B'] : ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
    const NATPC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    let out = '', u = Math.floor(clean[0].u / upb) * upb, barState = {}, barsOnLine = 0;
    const pitch = (m) => {
      const pc = ((m % 12) + 12) % 12, L = letters[pc], oct = Math.floor(m / 12) - 1;
      const alter = pc - NATPC[L]; // -1,0,1
      const want = alter > 0 ? '^' : alter < 0 ? '_' : '=';
      const keyAcc = sig[NATPC[L]] || '=';
      const key = L + oct, cur = barState[key] !== undefined ? barState[key] : keyAcc;
      let acc = ''; if (want !== cur) { acc = want; barState[key] = want; }
      let s = oct >= 5 ? L.toLowerCase() : L;
      if (oct >= 6) s += "'".repeat(oct - 5); if (oct <= 3) s += ','.repeat(4 - oct);
      return acc + s;
    };
    const len = n => n === 1 ? '' : String(n);
    const mod = (v, m) => ((v % m) + m) % m;
    const emit = (txt, n) => { // split at bar lines with ties; space between beats so notes beam by beat
      while (n > 0) {
        const room = upb - mod(u, upb), take = Math.min(room, n);
        out += txt + len(take) + (n > take && txt !== 'z' ? '-' : '');
        u += take; n -= take;
        if (mod(u, upb) === 0) { out += ' |'; barState = {}; out += (++barsOnLine % 4 === 0) ? '\n' : ' '; }
        else if (mod(u, sub) === 0) out += ' ';
      }
    };
    for (const e of clean) {
      if (e.u > u) emit('z', e.u - u);
      emit(pitch(e.m), e.e - e.u);
    }
    const head = `X:1\nT:${S.name.replace(/\.[^.]+$/, '')} (by ear, rough)\nM:${meter}\nL:1/8\nK:${(flats ? TLA.NAMES_FLAT : TLA.NAMES_SHARP)[tonic].replace('♯', '#').replace('♭', 'b')}${k.mode === 'minor' ? 'm' : ''}\n`;
    return head + out.replace(/ +\n/g, '\n').trim() + '\n';
  }

  // ---------- main loop ----------
  function frame() {
    if (S.dur) {
      const t = curTime();
      drawOverview(t);
      $('#clock').textContent = S.echoGap ? 'your turn…' : fmt(t) + ' / ' + fmt(S.dur);
      const bi = barAt(t);
      const cb = S.playing || S.pos ? beatAt(t) : -1;
      if (cb !== S.lastBeat) { S.lastBeat = cb; const old = document.querySelector('#map .mb.now'); if (old) old.classList.remove('now'); const el = document.querySelector(`#map .mb[data-b="${cb}"]`); if (el) el.classList.add('now'); }
      if (bi !== S.lastBar) { S.lastBar = bi; $$('#grid .bar.now').forEach(e => e.classList.remove('now')); const el = document.querySelector(`#grid .bar[data-i="${bi}"]`); if (el) el.classList.add('now'); }
      if ($('#notesCard').open) {
        drawRoll(t);
        $$('#notes .n').forEach(el => el.classList.toggle('cur', S.playing && t >= +el.dataset.t0 && t < +el.dataset.t1));
      }
    }
    requestAnimationFrame(frame);
  }
  function renderAll() { sendRate(); sendLoop(); renderGrid(); renderMap(); renderOverviewCache(); renderNotes(); renderLoops(); }

  // ---------- events ----------
  $('#openBtn').onclick = () => $('#file').click();
  $('#file').onchange = e => { const fl = Array.from(e.target.files || []); e.target.value = ''; if (fl.length) intake(fl); };
  const drop = $('#drop');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files.length) intake(e.dataTransfer.files); });
  $('#backBtn').onclick = () => $('#closeBtn').onclick();
  $('#closeBtn').onclick = () => { flushSave(); stop(); S.dur = 0; S.id = null; $('#player').classList.add('hide'); $('#bar').classList.add('hide'); $('#start').classList.remove('hide'); $('header.app').classList.remove('hide'); showLibrary(); };

  $('#play').onclick = toggle;
  $('#toA').onclick = () => seek(S.loop.on ? S.loop.a : 0);
  const moveBar = dir => { const t = curTime(); let bi = barAt(t); if (bi < 0) { seek(t + dir * 2); return; } bi = clamp(bi + dir, 0, BARS.length - 1); seek(BARS[bi].a); };
  $('#back').onclick = () => moveBar(-1); $('#fwd').onclick = () => moveBar(1);
  const markA = () => { const mode = $('#nudgeStep').value, t = curTime(); let a = mode === 'ms' || !S.beats.length ? t : snapTo(t, mode === 'beat' ? S.beats : subGrid()); let b = S.loop.b > a + 0.1 ? S.loop.b : Math.min(S.dur, a + 4); setLoop(a, b, false); };
  const markB = () => { const mode = $('#nudgeStep').value, t = curTime(); let b = mode === 'ms' || !S.beats.length ? t : snapTo(t, mode === 'beat' ? S.beats : subGrid()); let a = S.loop.a < b - 0.1 ? S.loop.a : Math.max(0, b - 4); setLoop(a, b, false); if (S.playing) seek(a); };
  $('#setA').onclick = markA; $('#setB').onclick = markB;
  $('#loopBtn').onclick = () => { setLoopSwitch(!S.loop.on); S.loop.on = S.loopSwitch; if (S.loop.on && S.loop.b - S.loop.a < 0.1) { const t = curTime(); S.loop = { a: t, b: Math.min(S.dur, t + 4), on: true }; } sendLoop(); };
  $('#echoBtn').onclick = () => { S.echo = !S.echo; sendLoop(); };
  $('#clickBtn').onclick = () => { S.click = !S.click; $('#clickBtn').classList.toggle('on', S.click); post({ type: 'click', on: S.click }); };
  $$('[data-nudge]').forEach(b => b.onclick = () => {
    const [which, d] = b.dataset.nudge.split(','), mode = $('#nudgeStep').value;
    const a = which === 'a' ? stepFrom(S.loop.a, +d, mode) : S.loop.a, e = which === 'b' ? stepFrom(S.loop.b, +d, mode) : S.loop.b;
    if (e - a >= 0.08) setLoop(a, e, which === 'a');
  });
  $('#speed').oninput = e => { S.speed = +e.target.value / 100; sendRate(); };
  for (const v of [50, 60, 70, 75, 80, 90, 100]) { const b = document.createElement('button'); b.textContent = v + '%'; b.dataset.v = v; b.onclick = () => { S.speed = v / 100; sendRate(); }; $('#speedChips').appendChild(b); }
  $('#semiDown').onclick = () => { S.semis = Math.max(-12, S.semis - 1); sendRate(); renderNotes(); };
  $('#semiUp').onclick = () => { S.semis = Math.min(12, S.semis + 1); sendRate(); renderNotes(); };
  $('#cents').oninput = e => { S.cents = +e.target.value; sendRate(); };
  $('#fixTune').onclick = () => { S.cents = -Math.round(S.an.tuning); sendRate(); };

  $('#rhythm').onchange = e => { const [p, s] = e.target.value.split(',').map(Number); const oldPer = S.per; S.per = p; S.sub = s; if (p !== oldPer) { S.oneManual = false; autoOne(); } gridChanged(); sendLoop(); };
  const shiftParts = d => { if (!S.parts.length) return false; const ok = S.parts.every(p => p.beat + d >= 0 && p.beat + d < S.beats.length - 1); if (ok) S.parts.forEach(p => p.beat += d); return true; };
  $('#oneHere').onclick = () => {
    const t = curTime(), i = nearestBeat(t); if (i < 0) return;
    if (S.parts.length) { const bi = barAt(t); if (bi >= 0) { const d = i - BARS[bi].bi; if (Math.abs(d) < S.per) shiftParts(d); } }
    S.oneIdx = i; S.oneManual = true; gridChanged(); sendLoop();
  };
  // Nudge every beat earlier or later by one note of the grid (1/sub of a beat: a 16th in a reel or hornpipe)
  function nudgeBeats(d) {
    if (S.beats.length < 2) return;
    if (!S.beatBase || S.beatBase.length !== S.beats.length) { S.beatBase = S.beats.slice(); S.baseNudge = S.beatNudge || 0; } // nudges count from here, so ◀ undoes ▶ exactly
    const B = S.beatBase, n = B.length, k = (S.beatNudge || 0) + d - S.baseNudge, f = k / S.sub;
    S.beats = B.map((t, i) => { const gap = k > 0 ? (i + 1 < n ? B[i + 1] - t : t - B[i - 1]) : (i > 0 ? t - B[i - 1] : B[1] - t); return Math.max(0, Math.min(S.dur, t + f * gap)); });
    if (S.an) S.an.beatIdx = Int32Array.from(S.beats.map(t => Math.max(0, Math.round((t - S.an.offset) * S.an.fps))));
    S.beatNudge = (S.beatNudge || 0) + d; showNudge(); gridChanged(); sendLoop();
  }
  function showNudge() { const el = $('#nudgeInfo'); if (!el) return; const v = S.beatNudge || 0, note = { 4: '16th', 3: '8th', 2: '8th' }[S.sub] || '1/' + S.sub + ' beat'; el.textContent = v ? 'beats moved ' + Math.abs(v) + ' × ' + note + (v < 0 ? ' earlier' : ' later') : ''; }
  $('#nudgeL').onclick = () => nudgeBeats(-1);
  $('#nudgeR').onclick = () => nudgeBeats(1);
  $('#shiftL').onclick = () => { if (!shiftParts(-1)) S.oneIdx -= 1; S.oneManual = true; gridChanged(); sendLoop(); };
  $('#shiftR').onclick = () => { if (!shiftParts(1)) S.oneIdx += 1; S.oneManual = true; gridChanged(); sendLoop(); };
  const refit = () => { if (S.tunes.length > 1) findTunes(); else if (S.parts.length || S.passInfo) layout(S.formTyped, true); else gridChanged(); };
  $('#halfT').onclick = () => { if (!S.an) return; const t = S.beats[((S.oneIdx % S.per) + S.per) % S.per]; S.beatOpt.factor = (S.beatOpt.factor || 1) * 2; rebeat(); S.oneIdx = Math.max(0, nearestBeat(t)); refit(); };
  $('#dblT').onclick = () => { if (!S.an) return; const t = S.beats[((S.oneIdx % S.per) + S.per) % S.per]; S.beatOpt.factor = (S.beatOpt.factor || 1) / 2; rebeat(); S.oneIdx = Math.max(0, nearestBeat(t)); refit(); };
  $('#cols').onchange = e => { S.cols = +e.target.value; renderGrid(); renderOverviewCache(); saveSoon(); };
  $('#nameLines').onclick = () => { const box = $('#namesBox'); box.classList.toggle('hide'); $('#namesIn').value = S.labels.join(''); if (!box.classList.contains('hide')) $('#namesIn').focus(); };
  $('#namesOk').onclick = () => { S.labels = $('#namesIn').value.replace(/\s+/g, '').toUpperCase().split('').filter(Boolean); $('#namesBox').classList.add('hide'); renderGrid(); renderOverviewCache(); saveSoon(); };
  $('#guessParts').onclick = () => guessParts();
  $$('[data-form]').forEach(b => b.onclick = () => applyForm(parseForm(b.dataset.form, 8)));
  $('#formOk').onclick = () => { const f = parseForm($('#formIn').value, 8); if (f.length) applyForm(f); };
  $('#clearParts').onclick = () => { S.parts = []; S.passInfo = null; gridChanged(); sendLoop(); };
  $('#formIn').addEventListener('keydown', e => { if (e.key === 'Enter') $('#formOk').click(); });
  $('#tuneName').onchange = () => { const t = S.tunes[S.tuneSel]; if (t) { t.name = $('#tuneName').value.trim() || t.name; t.auto = false; renderTunes(); saveNow(); tuneNamed(t.name, { key: t.keyName || (S.an && S.an.key[0] ? S.an.key[0].name : ''), type: TYPE_OF[$('#rhythm').value], link: '', from: S.name }); } };
  $('#tuneHere').onclick = () => { if (!S.an) return; const b = nearestBeat(curTime()); if (b < 0) return; const c = tuneCuts().filter(x => Math.abs(x - b) > 8); c.push(b); c.sort((x, y) => x - y); S.wantTune = c.indexOf(b) + 1; findTunes(c); };
  $('#tuneJoin').onclick = () => { if (S.tuneSel >= S.tunes.length - 1) return; const c = tuneCuts(); c.splice(S.tuneSel, 1); S.wantTune = S.tuneSel; findTunes(c); };
  $('#tuneFind').onclick = () => { S.wantTune = 0; findTunes(); };
  // tap along
  $('#tapMode').onclick = () => { S.tapping = !S.tapping; S.taps = []; $('#tapBox').classList.toggle('hide', !S.tapping); $('#tapInfo').textContent = ''; };
  $('#tapDone').onclick = () => { S.tapping = false; $('#tapBox').classList.add('hide'); };
  function tap() {
    if (!S.playing) { $('#tapInfo').textContent = 'Start playback first.'; return; }
    // time taps by the clock (works across loop wraps), turn into recording time with the speed
    const w = S.ctx.currentTime, T = S.taps;
    if (T.length && w - T[T.length - 1].w > 3) T.length = 0;
    T.push({ w, t: curTime() });
    $('#tapInfo').textContent = T.length + ' taps';
    if (T.length >= 8 && S.an) {
      const d = []; for (let i = 1; i < T.length; i++) { const v = T[i].w - T[i - 1].w; if (v > 0.15 && v < 3) d.push(v); }
      if (d.length < 5) return;
      d.sort((p, q) => p - q); const period = d[d.length >> 1] * S.speed;
      S.beatOpt = { factor: 1, prefer: 60 / period }; rebeat();
      S.oneIdx = Math.max(0, nearestBeat(T[0].t)); S.oneManual = true;
      if (S.parts.length) { const i0 = S.oneIdx; layout(S.formTyped, true); } else gridChanged(); sendLoop();
      $('#tapInfo').textContent = T.length + ' taps · ' + Math.round(60 / period) + ' beats/min · grid updated';
    }
  }
  $('#tapbtn').addEventListener('pointerdown', e => { e.preventDefault(); tap(); });
  // notes
  $('#showFing').onchange = renderNotes; $('#showCents').onchange = renderNotes;
  const copy = async txt => { try { await navigator.clipboard.writeText(txt); return true; } catch (e) { return false; } };
  $('#copyNotes').onclick = async () => { const t = notesText(); const ok = await copy(t); $('#copyNotes').textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => $('#copyNotes').textContent = 'Copy notes', 1500); if (!ok) { $('#abc').value = t; $('#abc').classList.remove('hide'); } };
  $('#abcBtn').onclick = async () => { const t = abc(); const ta = $('#abc'); ta.value = t || 'Needs a loop and a beat grid.'; ta.classList.remove('hide'); if (t) { const ok = await copy(t); $('#abcBtn').textContent = ok ? 'ABC copied' : 'ABC'; setTimeout(() => $('#abcBtn').textContent = 'ABC', 1500); } };
  // trainer
  $('#trBtn').onclick = () => {
    S.trainer.on = !S.trainer.on; S.trainer.count = 0; S.trainer.goalAt = 0;
    $('#trBtn').textContent = S.trainer.on ? 'Stop trainer' : 'Start trainer'; $('#trBtn').classList.toggle('on', S.trainer.on);
    if (S.trainer.on) { S.speed = (+$('#trStart').value || 60) / 100; sendRate(); if (!S.loop.on) { S.loop.on = true; sendLoop(); } seek(S.loop.a); play(); $('#trInfo').textContent = 'Starting at ' + Math.round(S.speed * 100) + '%'; }
    saveSoon();
  };
  ['#trStart', '#trStep', '#trEvery', '#trEnd'].forEach(k => $(k).onchange = saveSoon);
  // saved loops
  function renderLoops() {
    const box = $('#loops'); box.innerHTML = '';
    S.loops.forEach((l, i) => {
      const row = document.createElement('div'); row.className = 'row tight';
      const go = document.createElement('button'); go.className = 'grow'; go.style.textAlign = 'left';
      go.textContent = (i < 9 ? (i + 1) + '. ' : '') + l.name + '  ·  ' + fmt(l.a) + '–' + fmt(l.b) + (l.speed ? '  ·  ' + Math.round(l.speed * 100) + '%' : '');
      go.onclick = () => useLoop(i);
      const rm = document.createElement('button'); rm.textContent = '✕'; rm.title = 'Delete'; rm.onclick = () => { S.loops.splice(i, 1); renderLoops(); saveSoon(); };
      row.append(go, rm); box.appendChild(row);
    });
  }
  function useLoop(i) { const l = S.loops[i]; if (!l) return; if (l.speed) { S.speed = l.speed; sendRate(); } tapPlay(l.a, l.b); }
  $('#saveLoop').onclick = () => {
    if (!S.loop.on) return;
    let name = $('#loopName').value.trim();
    if (!name) { const ba = barAt(S.loop.a + 0.01), bb = barAt(S.loop.b - 0.01); name = ba >= 0 && bb >= 0 ? (ba === bb ? 'Bar ' + BARS[ba].n : 'Bars ' + BARS[ba].n + '–' + BARS[bb].n) : 'Loop ' + (S.loops.length + 1); }
    S.loops.push({ name, a: S.loop.a, b: S.loop.b, speed: S.speed }); $('#loopName').value = ''; renderLoops(); saveSoon();
  };
  // overview pointer
  const tAt = e => { const r = ov.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * S.dur; };
  const pxPerSec = () => ov.getBoundingClientRect().width / (S.dur || 1);
  ov.addEventListener('pointerdown', e => {
    if (!S.dur) return; ov.setPointerCapture(e.pointerId);
    const t = tAt(e), near = 14 / pxPerSec();
    // grab a loop end, then a part line, else start a new selection
    if (S.loop.on && Math.abs(t - S.loop.a) < near) drag = { kind: 'a', x: e.clientX, moved: false };
    else if (S.loop.on && Math.abs(t - S.loop.b) < near) drag = { kind: 'b', x: e.clientX, moved: false };
    else { const k = S.parts.findIndex(p => Math.abs((S.beats[p.beat] || -9) - t) < near); drag = k >= 0 ? { kind: 'part', k, x: e.clientX, moved: false } : { kind: 'sel', x: e.clientX, a: t, b: t, moved: false }; }
  });
  ov.addEventListener('pointermove', e => {
    if (!drag) return; if (Math.abs(e.clientX - drag.x) > 6) drag.moved = true; if (!drag.moved) return;
    const t = tAt(e), mode = $('#nudgeStep').value, snap = v => (mode === 'ms' || !S.beats.length) ? v : snapTo(v, mode === 'beat' ? S.beats : subGrid());
    if (drag.kind === 'sel') drag.b = t;
    else if (drag.kind === 'a') { const v = snap(t); if (v < S.loop.b - 0.08) { S.loop.a = v; post({ type: 'loop', on: true, a: S.loop.a, b: S.loop.b, echo: S.echo }); } }
    else if (drag.kind === 'b') { const v = snap(t); if (v > S.loop.a + 0.08) { S.loop.b = v; post({ type: 'loop', on: true, a: S.loop.a, b: S.loop.b, echo: S.echo }); } }
    else if (drag.kind === 'part') { const i = nearestBeat(t), k = drag.k, lo = k > 0 ? S.parts[k - 1].beat + 1 : 0, hi = k + 1 < S.parts.length ? S.parts[k + 1].beat - 1 : S.beats.length - 2; if (i >= 0) { S.parts[k].beat = clamp(i, lo, hi); BARS = bars(); renderOverviewCache(); } }
  });
  ov.addEventListener('pointerup', e => {
    if (!drag) return; const d = drag; drag = null;
    if (d.kind === 'a' || d.kind === 'b') { if (d.moved) sendLoop(); else seek(tAt(e)); return; }
    if (d.kind === 'part') { if (d.moved) { gridChanged(); sendLoop(); } else seek(tAt(e)); return; }
    if (d.moved) { let a = Math.min(d.a, d.b), b = Math.max(d.a, d.b); if (S.beats.length) { a = snapTo(a, S.beats); b = snapTo(b, S.beats); } if (b - a < 0.1) b = a + 0.5; setLoopSwitch(true); tapPlay(a, b); }
    else { const t = tAt(e); if (S.loop.on && (t < S.loop.a || t > S.loop.b)) { setLoopSwitch(false); S.loop.on = false; sendLoop(); } seek(t); }
  });
  ov.addEventListener('pointercancel', () => { drag = null; });
  // keys
  document.addEventListener('keydown', e => {
    if (!S.dur || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    const k = e.key;
    if (k === ' ') { e.preventDefault(); toggle(); }
    else if (k === '[') markA(); else if (k === ']') markB();
    else if (k === 'l' || k === 'L') $('#loopBtn').click();
    else if (k === 'e' || k === 'E') $('#echoBtn').click();
    else if (k === 't' || k === 'T') { if (S.tapping) tap(); }
    else if (k === 'ArrowUp') { e.preventDefault(); S.speed = Math.min(1.25, Math.round(S.speed * 100 + 5) / 100); sendRate(); }
    else if (k === 'ArrowDown') { e.preventDefault(); S.speed = Math.max(0.25, Math.round(S.speed * 100 - 5) / 100); sendRate(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); moveBar(-1); } else if (k === 'ArrowRight') { e.preventDefault(); moveBar(1); }
    else if (k === 'Home') { e.preventDefault(); $('#toA').click(); }
    else if (/^[1-9]$/.test(k)) useLoop(+k - 1);
  });
  window.addEventListener('resize', () => { if (S.dur) sizeCanvases(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveSoon(); });

  // ---------- tune data, name that tune, search ----------
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function tuneWorker() {
    if (S.tuneW) return S.tuneW;
    const w = new Worker(blobURL(['#src-analysis', '#src-tunes', '#src-tuneworker'], 'application/javascript'));
    w.onmessage = e => onTune(e.data); S.tuneW = w; return w;
  }
  async function loadTuneData() {
    try { const d = await DB.get('tunedata', 'index'); if (d && d.items) { tuneWorker().postMessage({ type: 'load', items: d.items, all: new Int8Array(d.all), offs: new Uint32Array(d.offs) }); S.tuneSource = d.source; } } catch (e) {}
  }
  let tuneCb = null;
  function onTune(d) {
    if (d.type === 'ready') { S.tuneCount = d.count; $('#dataPill').textContent = d.count.toLocaleString() + ' tunes' + (S.tuneSource ? ' from ' + S.tuneSource : ''); }
    else if (d.type === 'progress') { $('#dataProg').classList.remove('hide'); $('#progress2 i').style.width = Math.round(d.f * 100) + '%'; }
    else if (d.type === 'built') {
      S.tuneCount = d.count; $('#dataProg').classList.add('hide');
      $('#dataPill').textContent = d.count.toLocaleString() + ' tunes from ' + S.tuneSource;
      $('#dataInfo').textContent = d.count ? 'Ready. Kept in this browser.' : 'No tunes found in that file. It needs ABC (X:, T:, K: lines) or a CSV with an abc column.';
      DB.put('tunedata', { id: 'index', items: d.items, all: d.all.buffer, offs: d.offs.buffer, source: S.tuneSource, date: Date.now() }).catch(() => {});
    }
    else if (d.type === 'identified' || d.type === 'found') { if (tuneCb) { const f = tuneCb; tuneCb = null; f(d); } }
    else if (d.type === 'error') { $('#dataInfo').textContent = 'Problem: ' + d.message; if (tuneCb) { const f = tuneCb; tuneCb = null; f({ results: [], heard: [], error: d.message }); } }
  }
  function buildFrom(text, source) { S.tuneSource = source; $('#dataInfo').textContent = 'Reading tunes…'; tuneWorker().postMessage({ type: 'build', text }); }
  $('#dataBtn').onclick = () => $('#dataFile').click();
  $('#dataFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) buildFrom(await f.text(), f.name); };
  $('#fetchSession').onclick = async () => {
    $('#dataInfo').textContent = 'Fetching The Session’s tunes (about 25 MB)…';
    for (const br of ['main', 'master']) {
      try { const r = await fetch('https://media.githubusercontent.com/media/adactio/TheSession-data/' + br + '/csv/tunes.csv'); if (r.ok) { buildFrom(await r.text(), 'The Session'); return; } } catch (e) {}
    }
    $('#dataInfo').textContent = 'This page can’t fetch it from here. Download tunes.csv from github.com/adactio/TheSession-data (csv folder), then use Load ABC or CSV file.';
  };
  const titleCase = s2 => String(s2 || '').replace(/(^|\s)\S/g, c => c.toUpperCase());
  function resultsHTML(res, opts) {
    if (!res.length) return '<p class="hint">' + (S.tuneCount ? 'No good match. Try a longer or clearer bit of the tune.' : 'Load tune data first (below).') + '</p>';
    const top = res[0].score;
    return res.map((r, i) => {
      const conf = Math.round(r.score * 100), weak = r.score < 0.55 || (i === 0 && res[1] && res[1].score > top - 0.08);
      const form = (r.form || []).map(f => f.label + f.bars).join(' ');
      const yt = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(r.name + ' ' + (r.type || 'fiddle'));
      return '<div class="row tight" style="border-bottom:1px solid var(--line);padding:4px 0"><span class="grow"><b>' + esc(r.name) + '</b> <span class="hint">' + esc([titleCase(r.type), r.key, form].filter(Boolean).join(' · ')) + ' · ' + conf + '% match' + (i === 0 && weak ? ' (close call)' : '') + '</span></span>' +
        (r.id ? '<a href="https://thesession.org/tunes/' + encodeURIComponent(r.id) + '" target="_blank" rel="noopener">The Session</a>' : '') +
        ' <a href="' + yt + '" target="_blank" rel="noopener">YouTube</a>' +
        (opts && opts.useForm && form ? ' <button data-useform="' + esc(form) + '">Use its form</button>' : '') + '</div>';
    }).join('');
  }
  function bindUseForm(box) { box.querySelectorAll('[data-useform]').forEach(b => b.onclick = () => { applyForm(parseForm(b.dataset.useform, 8)); $('#formIn').scrollIntoView && $('#formIn').scrollIntoView({ block: 'center' }); }); }
  function heardText(midi) { return midi.slice(0, 24).map(m => TLA.noteName(m).replace(/-?\d+$/, '')).join(' ') + (midi.length > 24 ? ' …' : ''); }
  function identifyChannels(chs, sr) {
    $('#nttOut').innerHTML = '<p class="hint">Listening…</p>';
    tuneCb = d => {
      const box = $('#nttOut');
      box.innerHTML = (d.heard.length ? '<p class="hint">Heard: ' + esc(heardText(d.heard)) + '</p>' : '<p class="hint">No clear melody heard. Try closer to the mic, or hum on "doo".</p>') + resultsHTML(d.results, { useForm: !!S.dur });
      bindUseForm(box);
    };
    tuneWorker().postMessage({ type: 'identify', chs, sr }, chs.map(c => c.buffer));
  }
  async function identifyBlob(blob) {
    try { await ensureAudio(); const buf = await decode(await blob.arrayBuffer()); const chs = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c).slice()); identifyChannels(chs, buf.sampleRate); }
    catch (e) { $('#nttOut').innerHTML = '<p class="hint">Could not read that recording: ' + esc(e && e.message || e) + '</p>'; }
  }
  $('#memoBtn').onclick = () => $('#memoFile').click();
  $('#memoFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) identifyBlob(f); };
  $('#recBtn').onclick = async () => {
    if (S.rec) { S.rec.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { $('#recInfo').textContent = 'Recording isn’t available here. Use Open a voice memo.'; return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
      const rec = new MediaRecorder(stream), chunks = []; S.rec = rec;
      rec.ondataavailable = ev => chunks.push(ev.data);
      rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); S.rec = null; clearTimeout(rec.timer); $('#recBtn').textContent = 'Record'; $('#recInfo').textContent = ''; identifyBlob(new Blob(chunks, { type: rec.mimeType })); };
      rec.start(); $('#recBtn').textContent = 'Stop'; $('#recInfo').textContent = 'Recording… 5 to 15 seconds is plenty';
      rec.timer = setTimeout(() => rec.state === 'recording' && rec.stop(), 30000);
    } catch (e) { $('#recInfo').textContent = 'No microphone here (' + (e && e.name || e) + '). Use Open a voice memo.'; }
  };
  $('#whichBtn').onclick = () => {
    const nl = loopNotes(), box = $('#whichOut');
    if (!S.loop.on || nl.length < 6) { box.innerHTML = '<p class="hint">Loop a few bars of melody first.</p>'; return; }
    box.innerHTML = '<p class="hint">Looking…</p>';
    tuneCb = d => { box.innerHTML = resultsHTML(d.results, { useForm: true }); bindUseForm(box); };
    tuneWorker().postMessage({ type: 'match', midi: nl.map(n => n.midi) });
  };
  function findLinks(q) {
    const e2 = encodeURIComponent(q);
    return [['YouTube', 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q + ' fiddle')], ['The Session', 'https://thesession.org/tunes/search?q=' + e2], ['Slippery Hill (old-time field recordings)', 'https://www.slippery-hill.com/search/node?keys=' + e2], ['Internet Archive', 'https://archive.org/search?query=' + e2 + '&mediatype=audio'], ['Spotify', 'https://open.spotify.com/search/' + e2]]
      .map(([n, u]) => '<a href="' + u + '" target="_blank" rel="noopener">' + esc(n) + '</a>').join(' · ');
  }
  $('#findBtn').onclick = () => {
    const q = $('#findIn').value.trim(); if (!q) return;
    const box = $('#findOut'); box.innerHTML = '<p>Search for “' + esc(q) + '”: ' + findLinks(q) + '</p>';
    if (S.tuneCount) {
      tuneCb = d => { if (d.results.length) box.innerHTML += '<p class="hint">In your tune data:</p>' + d.results.slice(0, 8).map(r => '<div class="row tight"><span class="grow"><b>' + esc(r.name) + '</b> <span class="hint">' + esc([titleCase(r.type), r.key, (r.form || []).map(f => f.label + f.bars).join(' ')].filter(Boolean).join(' · ')) + '</span></span>' + (r.id ? '<a href="https://thesession.org/tunes/' + encodeURIComponent(r.id) + '" target="_blank" rel="noopener">The Session</a>' : '') + '</div>').join(''); };
      tuneWorker().postMessage({ type: 'search', q });
    }
  };
  $('#findIn').addEventListener('keydown', e => { if (e.key === 'Enter') $('#findBtn').click(); });

  // ---------- fetch from my Mac (Tune Fetch service over Tailscale) ----------
  const macConf = () => { try { return JSON.parse(localStorage.getItem('tl-mac') || '{}'); } catch (e) { return {}; } };
  const macURL = (path, params) => { const c = macConf(); const u = new URL(path, c.addr.replace(/\/?$/, '/')); for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v); if (c.key) u.searchParams.set('token', c.key); return u.toString(); };
  const macErr = e => /Failed to fetch|NetworkError|Load failed|CSP|blocked/i.test(String(e && e.message || e))
    ? 'Couldn’t reach your Mac. Check Tailscale is on here, the Mac mini is awake, and you’re using your own copy of this page (inside Claude it can’t reach other addresses).'
    : String(e && e.message || e);
  async function macCheck() {
    const c = macConf(); if (!c.addr) { $('#macPill').textContent = 'not set up'; return; }
    try {
      const r = await fetch(macURL('health')); const d = await r.json();
      const missing = [!d.ytdlp && 'yt-dlp', !d.ffmpeg && 'ffmpeg'].filter(Boolean);
      $('#macPill').textContent = missing.length ? 'Mac needs ' + missing.join(' and ') : 'connected' + (d.model_ready ? ' · ' + d.model : ' · no model');
    } catch (e) { $('#macPill').textContent = 'not reachable'; $('#macOut').innerHTML = '<p class="hint">' + esc(macErr(e)) + '</p>'; }
  }
  $('#macAddr').value = macConf().addr || ''; $('#macKey').value = macConf().key || '';
  $('#macSave').onclick = () => { try { localStorage.setItem('tl-mac', JSON.stringify({ addr: $('#macAddr').value.trim(), key: $('#macKey').value.trim() })); } catch (e) {} macCheck(); };
  $('#macGo').onclick = async () => {
    const q = $('#macIn').value.trim(), box = $('#macOut'); if (!q) return;
    if (!macConf().addr) { box.innerHTML = '<p class="hint">Enter your Mac’s address and key in Settings below first.</p>'; $('#macSet').open = true; return; }
    box.innerHTML = '<p class="hint">Looking… (the model and searches can take 10 to 40 seconds)</p>';
    try {
      const r = await fetch(macURL('search', { q })); const d = await r.json();
      if (!r.ok) throw new Error(d.error || r.status);
      const head = (d.note ? '<p class="hint">' + esc(d.note) + '</p>' : '') + (d.queries && d.queries.length ? '<p class="hint">Searched: ' + esc(d.queries.join(' · ')) + '</p>' : '');
      if (!d.results.length) { box.innerHTML = head + '<p class="hint">Nothing found. Try other words or a link.</p>'; return; }
      box.innerHTML = head + d.results.map((x, i) => '<div class="row tight" style="border-bottom:1px solid var(--line);padding:4px 0"><span class="grow"><b>' + esc(x.title) + '</b> <span class="hint">' + esc([x.by, x.minutes ? x.minutes + ' min' : '', x.source].filter(Boolean).join(' · ')) + '</span></span><a href="' + esc(x.url) + '" target="_blank" rel="noopener">See</a> <button data-mi="' + i + '">Open</button></div>').join('');
      box.querySelectorAll('[data-mi]').forEach(b => b.onclick = async () => {
        const x = d.results[+b.dataset.mi]; b.textContent = 'Fetching…'; b.disabled = true;
        try {
          const ar = await fetch(macURL('audio', { url: x.url }));
          if (!ar.ok) { let m = ar.status; try { m = (await ar.json()).error; } catch (e) {} throw new Error(m); }
          const blob = await ar.blob();
          await openBlob(blob, (decodeURIComponent(ar.headers.get('X-Title') || '') || x.title) + '.m4a');
        } catch (e) { b.textContent = 'Open'; b.disabled = false; box.insertAdjacentHTML('afterbegin', '<p class="hint">' + esc(macErr(e)) + '</p>'); }
      });
    } catch (e) { box.innerHTML = '<p class="hint">' + esc(macErr(e)) + '</p>'; }
  };
  $('#macIn').addEventListener('keydown', e => { if (e.key === 'Enter') $('#macAsk').click(); });
  macCheck();

  // ---------- My tunes: the Tunes app's list (same site, same browser storage, same private gist) ----------
  // Works when this page lives on the same site as Tunes (mgilvryallen.github.io). The GitHub token stays
  // where the Tunes app keeps it; this page only uses it to talk to GitHub, as Tunes does.
  const TUNES_KEY = 'tuneBrotherTunes', TUNES_SYNC = 'tunesSync', TUNES_FILE = 'tunes-sync.json';
  const KEYN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MINE = { tunes: [], newLevels: false, filter: null, remote: false };
  const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const statusList = () => LEVELS.map(l => [storeKey(l.id), l.emoji + ' ' + l.name]);
  async function gh(path, token, opts) {
    const r = await fetch('https://api.github.com' + path, Object.assign({}, opts || {}, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' } }));
    if (!r.ok) throw new Error(r.status === 401 ? 'GitHub didn’t accept the Tunes app’s token.' : 'GitHub said ' + r.status + '.');
    return r.json();
  }
  async function readGist(conf) {
    const g = await gh('/gists/' + conf.gistId, conf.token); const f = g.files[TUNES_FILE];
    let txt = f ? f.content : '{}'; if (f && f.truncated) txt = await (await fetch(f.raw_url)).text();
    return JSON.parse(txt || '{}');
  }
  const mergeTunes = (a, b) => { const m = new Map(); [...a, ...b].forEach(t => { if (!t || !t.id) return; const e = m.get(t.id); if (!e || (t.updated || 0) >= (e.updated || 0)) m.set(t.id, t); }); return [...m.values()]; };
  async function loadMine() {
    const local = lsGet(TUNES_KEY) || [], conf = lsGet(TUNES_SYNC);
    MINE.tunes = local; MINE.remote = false;
    let remoteData = null;
    if (conf && conf.token && conf.gistId) { try { remoteData = await readGist(conf); MINE.tunes = mergeTunes(local, remoteData.tunes || []); MINE.remote = true; } catch (e) { $('#mineHint').textContent = 'Couldn’t reach your synced list (' + e.message + '). Showing what’s on this device.'; } }
    MINE.newLevels = (remoteData && remoteData.version >= 4) || MINE.tunes.some(t => ['seed', 'sprout', 'rooted'].includes(t.status));
    MINE.tunes.forEach(t => { if (!MINE.newLevels && t.status === 'getting') t.status = 'learning'; });
    const card = $('#mineCard');
    if (!MINE.tunes.length) { card.classList.add('hide'); return; }
    card.classList.remove('hide');
    $('#minePill').textContent = MINE.tunes.length + ' tunes' + (MINE.remote ? ' · synced' : '');
    renderMine();
  }
  function renderMine() {
    const sl = statusList();
    if (!MINE.filter || !sl.concat([['all']]).some(([k]) => k === MINE.filter)) MINE.filter = sl[0][0];
    $('#mineFilter').innerHTML = [...sl, ['all', 'All']].map(([k, l]) => '<button data-mf="' + k + '"' + (MINE.filter === k ? ' class="on"' : '') + '>' + esc(l) + ' (' + (k === 'all' ? MINE.tunes.length : MINE.tunes.filter(t => t.status === k).length) + ')</button>').join('');
    $('#mineFilter').querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { MINE.filter = b.dataset.mf; renderMine(); });
    const list = MINE.tunes.filter(t => MINE.filter === 'all' || t.status === MINE.filter).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
    $('#mineOut').innerHTML = list.length ? list.map(t => {
      const key = t.key === null || t.key === undefined ? '' : KEYN[t.key] + (t.mode && t.mode !== 'major' ? ' ' + t.mode : '');
      const abc = (t.links || []).find(l => l.abc);
      return '<div class="row tight" style="border-bottom:1px solid var(--line);padding:4px 0"><span class="grow"><b>' + esc(t.name) + '</b> <span class="hint">' + esc([key, t.type].filter(Boolean).join(' · ')) + '</span></span>' +
        '<select data-ms="' + esc(t.id) + '">' + sl.map(([k, l]) => '<option value="' + k + '"' + (t.status === k ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>' +
        ' <button data-mopen="' + esc(t.name) + '">Open</button>' + (abc && S.dur ? ' <button data-mform="' + esc(t.id) + '">Use its form</button>' : '') + '</div>';
    }).join('') : '<p class="hint">None here.</p>';
    const byId = id => MINE.tunes.find(t => t.id === id);
    $('#mineOut').querySelectorAll('[data-ms]').forEach(sel => sel.onchange = () => setMineStatus(sel.dataset.ms, sel.value));
    $('#mineOut').querySelectorAll('[data-mopen]').forEach(b => b.onclick = () => openTunePage(b.dataset.mopen));
    showWaiting();
    $('#mineOut').querySelectorAll('[data-mfind]').forEach(b => b.onclick = () => {
      const t = byId(b.dataset.mfind), q = t.name + (t.type && t.type !== 'other' ? ' ' + t.type : '') + ' fiddle';
      askMini(q, t.name);
    });
    $('#mineOut').querySelectorAll('[data-mform]').forEach(b => b.onclick = () => {
      const t = byId(b.dataset.mform), l = t.links.find(x => x.abc), key = t.key === null ? 'D' : KEYN[t.key] + ' ' + (t.mode || 'major');
      const form = TLT.formFromSections(TLT.parseABC(l.abc.replace(/^[A-Za-z]:.*$/gm, ''), key).sections);
      if (form.length) applyForm(form);
    });
  }
  async function setMineStatus(id, status) {
    const now = Date.now();
    // this device: the Tunes app reads this on its next start
    const local = lsGet(TUNES_KEY) || []; const lt = local.find(t => t.id === id);
    if (lt) { lt.status = status; lt.updated = now; try { localStorage.setItem(TUNES_KEY, JSON.stringify(local)); } catch (e) {} }
    const mt = MINE.tunes.find(t => t.id === id); if (mt) { mt.status = status; mt.updated = now; }
    renderMine();
    // the synced copy: change only this tune's status, keep everything else in the gist as it is
    const conf = lsGet(TUNES_SYNC); if (!conf || !conf.token || !conf.gistId) return;
    try {
      const data = await readGist(conf); const rt = (data.tunes || []).find(t => t.id === id);
      if (!rt && !lt) return;
      if (rt) { if ((rt.updated || 0) > now) return; rt.status = status; rt.updated = now; } else data.tunes = [...(data.tunes || []), lt];
      data.synced = new Date().toISOString();
      await gh('/gists/' + conf.gistId, conf.token, { method: 'PATCH', body: JSON.stringify({ files: { [TUNES_FILE]: { content: JSON.stringify(data, null, 1) } } }) });
      $('#minePill').textContent = MINE.tunes.length + ' tunes · synced';
    } catch (e) { $('#mineHint').textContent = 'Saved on this device; sync failed (' + e.message + '). The Tunes app will sync it next time it opens.'; }
  }
  $('#mineRefresh').onclick = loadMine;
  $('#mineIndex').onclick = () => {
    const blocks = MINE.tunes.map((t, i) => { const l = (t.links || []).find(x => x.abc); if (!l) return ''; const key = t.key === null || t.key === undefined ? 'C' : KEYN[t.key] + ' ' + (t.mode || 'major');
      const body = l.abc.replace(/^[XTRMLK]:.*$/gm, '').trim();
      return 'X:' + (i + 1) + '\nT:' + t.name + '\nR:' + (t.type || '') + '\nK:' + key + '\n' + body + '\n'; }).filter(Boolean);
    if (!blocks.length) { $('#mineHint').textContent = 'None of your tunes have dots yet, so there’s nothing to match against.'; return; }
    buildFrom(blocks.join('\n'), 'your tunebook');
  };
  window.__TLmine = { set: setMineStatus, load: loadMine };

  loadTuneData();
  // ---------- albums ----------
  const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const fileId = f => f.name + '|' + f.size;
  function analyseFile(blob) { // decode and analyse without opening (for a whole album)
    return new Promise(async (res, rej) => {
      try {
        await ensureAudio();
        const buf = await decode(await blob.arrayBuffer());
        const chs = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c).slice());
        const w = new Worker(blobURL(['#src-analysis', '#src-worker'], 'application/javascript'));
        w.onmessage = e => { const d = e.data; if (d.type === 'done') { w.terminate(); res({ r: d.r, dur: buf.duration }); } else if (d.type === 'error') { w.terminate(); rej(new Error(d.message)); } };
        w.postMessage({ type: 'analyze', chs, sr: buf.sampleRate }, chs.map(c => c.buffer));
      } catch (e) { rej(e); }
    });
  }
  async function showAlbums() {
    let albums = []; try { albums = await DB.all('albums'); } catch (e) {}
    albums.sort((a, b) => (b.made || 0) - (a.made || 0));
    const box = $('#albumList'); box.innerHTML = '';
    for (const a of albums) {
      const open = S.openAlbum === a.id;
      const head = document.createElement('div'); head.className = 'row tight';
      const go = document.createElement('button'); go.className = 'grow'; go.style.textAlign = 'left';
      go.innerHTML = '<b>' + esc(a.name) + '</b> <span class="hint">' + a.tracks.length + ' tracks</span>';
      go.onclick = () => { S.openAlbum = open ? null : a.id; showAlbums(); };
      head.appendChild(go); box.appendChild(head);
      if (open) box.appendChild(await albumView(a));
    }
  }
  async function albumView(a) {
    const wrap = document.createElement('div'); wrap.className = 'albumv';
    const sess = await Promise.all(a.tracks.map(id => DB.get('sessions', id).catch(() => null)));
    const files = await Promise.all(a.tracks.map(id => DB.get('files', id).catch(() => null)));
    const tunesOf = i => { const s = sess[i], list = (a.list && a.list[i]) || []; if (s && s.tunes && s.tunes.length) return s.tunes.map((t, k) => ({ name: t.auto && list[k] ? list[k] : t.name, k, found: true, passes: t.passInfo ? t.passInfo.passes.length : 0 })); return list.map((n, k) => ({ name: n, k, found: false })); };
    const trackName = i => (files[i] && files[i].name || (sess[i] && sess[i].name) || (a.names && a.names[i]) || 'Track ' + (i + 1)).replace(/\.[a-z0-9]+$/i, '');
    const openTune = (i, k) => { const f = files[i]; if (f) openBlob(f.blob, f.name, f.id, k); else findFile(i, k); };
    // a track synced from another device: its audio isn't here yet, so pick the file (from iCloud Drive)
    const findFile = (i, k) => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'audio/*,video/*,.m4a,.mp3,.wav,.aac,.flac';
      inp.onchange = async () => { const fl = inp.files[0]; if (!fl) return; const id = a.tracks[i]; await DB.put('files', { id, name: fl.name, size: fl.size, type: fl.type, added: Date.now(), opened: Date.now(), blob: fl }); openBlob(fl, fl.name, id, k); };
      inp.click();
    };
    const ctl = document.createElement('div'); ctl.className = 'row tight';
    const v1 = document.createElement('button'); v1.textContent = 'By set'; v1.className = S.albumView === 'sets' ? 'on' : '';
    const v2 = document.createElement('button'); v2.textContent = 'Album order'; v2.className = S.albumView === 'flat' ? 'on' : '';
    v1.onclick = () => { S.albumView = 'sets'; showAlbums(); }; v2.onclick = () => { S.albumView = 'flat'; showAlbums(); };
    const all = document.createElement('button'); all.textContent = 'Find the tunes in every track';
    const info = document.createElement('span'); info.className = 'hint';
    all.onclick = async () => {
      all.disabled = true;
      for (let i = 0; i < a.tracks.length; i++) {
        if (sess[i] && sess[i].tunes && sess[i].tunes.length) continue;
        const f = files[i]; if (!f) continue;
        info.textContent = 'Listening to track ' + (i + 1) + ' of ' + a.tracks.length + '…';
        try {
          const { r, dur } = await analyseFile(f.blob), beats = Array.from(r.beats), per = r.meter ? r.meter.beatsPerBar : 2, sp = splitAll(r, beats, per), list = (a.list && a.list[i]) || [];
          const tunes = sp.tunes.map((t, k) => tuneFromRes(t.res, list[k] || 'Tune ' + (k + 1)));
          const old = sess[i] || { id: f.id };
          await DB.put('sessions', Object.assign(old, { id: f.id, name: f.name, dur: Math.round(dur * 100) / 100, updated: Date.now(), beatsT: beats.map(t => Math.round(t * 1000) / 1000), tunes, tuneSel: 0, parts: tunes[0] ? tunes[0].parts : [], passInfo: tunes[0] ? tunes[0].passInfo : null }));
        } catch (e) { info.textContent = 'Track ' + (i + 1) + ': ' + (e && e.message || e); }
      }
      info.textContent = ''; showAlbums(); syncSoon();
    };
    ctl.append(v1, v2, all, info); wrap.appendChild(ctl);
    const list = document.createElement('div');
    if (S.albumView === 'flat') {
      let n = 0; const ol = document.createElement('ol'); ol.className = 'tunelist';
      a.tracks.forEach((id, i) => tunesOf(i).forEach(t => { n++; const li = document.createElement('li'); const b = document.createElement('button'); b.className = 'link'; b.textContent = t.name; b.onclick = () => openTune(i, t.k); const h = document.createElement('span'); h.className = 'hint'; h.textContent = ' track ' + (i + 1) + (t.found ? ' · ' + t.passes + '×' : ''); li.append(b, h); ol.appendChild(li); }));
      if (!n) list.innerHTML = '<p class="hint">No tunes yet. Paste the track list below, or find the tunes in every track.</p>'; else list.appendChild(ol);
    } else {
      a.tracks.forEach((id, i) => {
        const d = document.createElement('div'); d.className = 'settrack';
        const hd = document.createElement('div'); hd.className = 'row tight';
        const t = document.createElement('b'); t.className = 'grow'; t.textContent = (i + 1) + '. ' + trackName(i) + (files[i] ? '' : ' (not on this device)');
        const up = document.createElement('button'); up.textContent = '↑'; up.title = 'Earlier in the album'; up.disabled = !i;
        const dn = document.createElement('button'); dn.textContent = '↓'; dn.title = 'Later in the album'; dn.disabled = i === a.tracks.length - 1;
        const mv = async dir => { const j = i + dir; [a.tracks[i], a.tracks[j]] = [a.tracks[j], a.tracks[i]]; if (a.list) { while (a.list.length <= Math.max(i, j)) a.list.push([]); [a.list[i], a.list[j]] = [a.list[j], a.list[i]]; } a.updated = Date.now(); await DB.put('albums', a); syncSoon(); showAlbums(); };
        up.onclick = () => mv(-1); dn.onclick = () => mv(1);
        hd.append(t, up, dn); d.appendChild(hd);
        const tl = tunesOf(i), row = document.createElement('div'); row.className = 'row tight';
        if (!tl.length) { const b = document.createElement('button'); b.textContent = 'Open'; b.onclick = () => openTune(i); row.appendChild(b); }
        tl.forEach(x => { const b = document.createElement('button'); b.textContent = (x.k + 1) + '. ' + x.name + (x.found ? '' : ' ?'); b.title = x.found ? x.passes + ' times through' : 'Not listened to yet'; b.onclick = () => openTune(i, x.k); row.appendChild(b); });
        d.appendChild(row); list.appendChild(d);
      });
    }
    wrap.appendChild(list);
    const det = document.createElement('details'); det.innerHTML = '<summary class="hint">Track list and album settings</summary>';
    const ta = document.createElement('textarea'); ta.placeholder = 'One line per track, tunes split by " / ", like:\n1. Sir George MacKenzie / Monaghan Twig / Seán Sa Cheo';
    ta.value = (a.list || []).map((l, i) => (i + 1) + '. ' + l.join(' / ')).join('\n');
    const row2 = document.createElement('div'); row2.className = 'row tight';
    const nm = document.createElement('input'); nm.type = 'text'; nm.value = a.name; nm.className = 'grow';
    const save = document.createElement('button'); save.textContent = 'Save names';
    save.onclick = async () => { a.name = nm.value.trim() || a.name; a.list = ta.value.split(/\r?\n/).map(l => l.replace(/^\s*\d+[\.\)]?\s*/, '').trim()).filter(Boolean).map(l => l.split(/\s+\/\s+/)); a.updated = Date.now(); await DB.put('albums', a); syncSoon(); showAlbums(); };
    const del = document.createElement('button'); del.textContent = 'Delete album'; del.title = 'The recordings stay in Recent recordings';
    del.onclick = async () => { await DB.del('albums', a.id); tomb(a.id); S.openAlbum = null; showAlbums(); syncSoon(); };
    row2.append(nm, save, del); det.append(ta, row2); wrap.appendChild(det);
    return wrap;
  }
  async function makeAlbum(fileList) {
    const fl = Array.from(fileList).sort((x, y) => natural(x.name, y.name)); if (!fl.length) return;
    const ids = [];
    for (const f of fl) { const id = fileId(f); ids.push(id); try { const old = await DB.get('files', id); await DB.put('files', { id, name: f.name, size: f.size, type: f.type, added: old ? old.added : Date.now(), opened: old ? old.opened : 0, blob: f }); } catch (e) {} }
    const name = $('#albumName').value.trim() || 'Album ' + new Date().toLocaleDateString();
    const a = { id: 'al' + Date.now(), name, tracks: ids, names: fl.map(f => f.name), list: [], made: Date.now() };
    a.updated = Date.now(); await DB.put('albums', a); syncSoon(); $('#albumName').value = ''; S.openAlbum = a.id; showAlbums(); showLibrary();
    return a;
  }
  $('#albumBtn').onclick = () => $('#albumFiles').click();
  $('#albumFiles').onchange = async e => { await makeAlbum(e.target.files); e.target.value = ''; };
  ctx_expose();
  function ctx_expose() { window.__TLalb = { makeAlbum, showAlbums, analyseFile }; }
  // ---------- sync across devices ----------
  // Tune Studio's own file in the private gist the Tunes app already syncs to (same token, never sent anywhere
  // but GitHub). It carries what you've made: each recording's beats, tunes, forms, parts and loops, and your
  // albums. Not the audio: open the file on each device (iCloud Drive works); it's matched by name and length.
  const SYNC_FILE = 'tune-studio.json', TOMB_KEY = 'tuneStudioDeleted', SYNC_AT = 'tuneStudioSyncedAt';
  // In the Mac app (mac/app), the same record lives in iCloud Drive › Tune Studio as studio-data.json, next to
  // the audio and the mini's modules, so both Macs share recordings and everything made from them, with no token.
  const MACAPP = location.protocol === 'studio:' && window.webkit && webkit.messageHandlers && webkit.messageHandlers.studioMac;
  const MAC_DATA = 'studio-data.json';
  const macCall = (op, a) => MACAPP.postMessage(Object.assign({ op }, a || {}));
  const libURL = name => 'lib/' + encodeURIComponent(name) + '?t=' + Date.now();
  const syncConf = () => { if (MACAPP) return { mac: true }; const c = lsGet(TUNES_SYNC); return c && c.token && c.gistId ? c : null; };
  function tomb(id) { const t = lsGet(TOMB_KEY) || {}; t[id] = Date.now(); try { localStorage.setItem(TOMB_KEY, JSON.stringify(t)); } catch (e) {} }
  let syncTimer = 0, syncing = null, syncAgain = false;
  function syncSoon() { if (!syncConf()) return; if (syncing) { syncAgain = true; return; } clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), 4000); }
  function syncPill(txt) { const p = $('#syncPill'); if (p) p.textContent = txt; }
  async function syncNow() {
    const conf = syncConf();
    if (!conf) { syncPill('this device only'); const h = $('#syncSetMsg'); if (h) h.textContent = 'Not set up on this device yet: paste your GitHub token above and press Connect.'; if ($('#syncSet')) $('#syncSet').open = true; return false; }
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        syncPill('syncing…');
        let txt = '', f = null;
        if (conf.mac) { const r = await fetch(libURL(MAC_DATA)); txt = r.ok ? await r.text() : ''; f = txt ? {} : null; }
        else { const g = await gh('/gists/' + conf.gistId, conf.token); f = g.files[SYNC_FILE]; txt = f ? f.content : ''; if (f && f.truncated) txt = await (await fetch(f.raw_url)).text(); }
        const remote = txt ? JSON.parse(txt) : {};
        const R = { app: 'tune-studio', version: 1, sessions: remote.sessions || {}, albums: remote.albums || {}, deleted: Object.assign({}, remote.deleted || {}, lsGet(TOMB_KEY) || {}) };
        let changedRemote = !f, changedLocal = false;
        for (const [store, key] of [['sessions', 'sessions'], ['albums', 'albums']]) {
          const local = await DB.all(store);
          const L = new Map(local.map(x => [x.id, x]));
          for (const [id, rec] of Object.entries(R[key])) {
            const del = R.deleted[id];
            if (del && (rec.updated || 0) <= del) { delete R[key][id]; changedRemote = true; if (L.has(id)) { await DB.del(store, id); changedLocal = true; } continue; }
            const l = L.get(id);
            if (!l || (rec.updated || 0) > (l.updated || 0)) { if (!(S.id === id && store === 'sessions')) { await DB.put(store, rec); changedLocal = true; } }
          }
          for (const l of local) {
            const del = R.deleted[l.id]; if (del && (l.updated || 0) <= del) { await DB.del(store, l.id); changedLocal = true; continue; }
            const r = R[key][l.id];
            if (!r || (l.updated || 0) > (r.updated || 0)) { R[key][l.id] = l; changedRemote = true; }
          }
        }
        { // history cards: newer card wins, per tune
          const LH = lsGet(HIST_KEY) || {}; R.history = remote.history || {}; let lc = false;
          for (const [k, c] of Object.entries(R.history)) if (!LH[k] || (c.updated || 0) > (LH[k].updated || 0)) { LH[k] = c; lc = true; }
          for (const [k, c] of Object.entries(LH)) if (!R.history[k] || (c.updated || 0) > (R.history[k].updated || 0)) { R.history[k] = c; changedRemote = true; }
          if (lc) lsSet(HIST_KEY, LH);
          R.index = await writeIndex(); if (JSON.stringify(R.index) !== JSON.stringify(remote.index || {})) changedRemote = true;
        }
        if (changedRemote) { if (conf.mac) await macCall('write', { name: MAC_DATA, text: JSON.stringify(R) }); else await gh('/gists/' + conf.gistId, conf.token, { method: 'PATCH', body: JSON.stringify({ files: { [SYNC_FILE]: { content: JSON.stringify(R) } } }) }); }
        if (conf.mac) { const n = await macLibrary(R.deleted); if (n.got) changedLocal = true; }
        try { localStorage.setItem(SYNC_AT, String(Date.now())); localStorage.setItem(TOMB_KEY, '{}'); } catch (e) {}
        syncPill('synced ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
        if (changedLocal && !S.dur) { showAlbums(); showLibrary(); }
        return true;
      } catch (e) { syncPill('sync failed: ' + (e && e.message || e)); return false; }
      finally { syncing = null; if (syncAgain) { syncAgain = false; syncSoon(); } }
    })();
    return syncing;
  }
  $('#syncBtn').onclick = () => syncNow();
  // Mac app: recordings live in the iCloud folder. Bring in any this Mac doesn't have (with the mini's map if
  // there is one and no map here yet), and put any recording opened here into the folder for the other Mac.
  const AUDIO_RE = /\.(m4a|mp3|wav|aac|flac|ogg|opus|webm|mp4|mov|caf|aif|aiff)$/i;
  const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',', 2)[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  async function macLibrary(deleted) {
    const list = await macCall('list'), files = await DB.all('files'), sessIds = new Set((await DB.all('sessions')).map(x => x.id));
    const have = new Set(files.map(f => f.id)), names = new Set(list.map(x => x.name)), mods = {};
    list.filter(x => /\.tune\.json$/i.test(x.name)).forEach(x => { mods[x.name.replace(/\.tune\.json$/i, '').toLowerCase()] = x.name; });
    const todo = list.filter(x => AUDIO_RE.test(x.name) && !have.has(x.name + '|' + x.size) && !(deleted && deleted[x.name + '|' + x.size] >= x.mtime));
    let got = 0, sent = 0;
    for (const x of todo) {
      syncPill('getting ' + (got + 1) + ' of ' + todo.length + '…');
      try {
        const r = await fetch(libURL(x.name)); if (!r.ok) continue;
        const blob = await r.blob(), id = x.name + '|' + blob.size, mname = mods[x.name.replace(/\.[a-z0-9]+$/i, '').toLowerCase()];
        if (mname && !sessIds.has(id)) { const mod = await (await fetch(libURL(mname))).json(); await importModule(mod, blob, x.name); }
        else await DB.put('files', { id, name: x.name, size: blob.size, type: blob.type || 'audio/mp4', added: Date.now(), opened: 0, blob });
        got++;
      } catch (e) { (window.__macLibErrors = window.__macLibErrors || []).push(x.name + ': ' + (e && e.message || e)); }
    }
    for (const f of files) {
      if (!f.blob || names.has(f.name) || f.size > 150e6) continue;
      syncPill('saving ' + f.name + ' to iCloud…');
      try { await macCall('write', { name: f.name, b64: await toB64(f.blob) }); sent++; } catch (e) {}
    }
    if (got) { showAlbums(); showLibrary(); }
    return { got, sent };
  }
  if (MACAPP) {
    const h = $('#syncHint'); if (h) h.textContent = 'This Mac app keeps your recordings, maps, loops and albums in iCloud Drive › Tune Studio, so your other Mac sees the same ones. The Mac mini puts the tunes it fetches there too.';
    if ($('#syncSet')) $('#syncSet').classList.add('hide');
    const v = $('#ver'); if (v) v.textContent += ' · Mac app';
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  }
  $('#syncConnect').onclick = async () => {
    const token = $('#syncTok').value.trim(), msg = $('#syncSetMsg'); if (!token) { msg.textContent = 'Paste a GitHub token first.'; return; }
    msg.textContent = 'Looking for your Tunes sync gist…';
    try {
      const user = await gh('/user', token); let found = null;
      for (let page = 1; page <= 5 && !found; page++) {
        const gs = await gh('/gists?per_page=100&page=' + page, token); if (!gs.length) break;
        found = gs.find(g => g.files && g.files[TUNES_FILE]) || gs.find(g => g.files && g.files[SYNC_FILE]);
      }
      if (!found) { msg.textContent = 'No Tunes sync gist on ' + user.login + '’s account. Set up Sync in the Tunes app first (same token), then try again.'; return; }
      try { localStorage.setItem(TUNES_SYNC, JSON.stringify(Object.assign({}, lsGet(TUNES_SYNC) || {}, { token, gistId: found.id, login: user.login }))); } catch (e) {}
      $('#syncTok').value = ''; msg.textContent = 'Connected as ' + user.login + '.';
      await loadMine(); await syncNow();
    } catch (e) { msg.textContent = 'Couldn’t connect: ' + (e && e.message || e) + (/accept/.test(String(e && e.message)) ? ' Check the token is right and has the gist permission.' : ''); }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden && syncConf()) { clearTimeout(syncTimer); syncNow(); } });
/*LINK*/
  loadMine();
  window.__TLsync = { syncNow, tomb, DB, importModule, macLibrary: MACAPP ? macLibrary : null };
  showAlbums();
  showLibrary();
  syncPill(syncConf() ? 'ready' : 'this device only'); if (syncConf()) syncNow();
  writeIndex(); route();
  if ('serviceWorker' in navigator && onPages) navigator.serviceWorker.register('sw.js').catch(() => {});
  requestAnimationFrame(frame);
  window.__TL = S; window.__TLdo = { openBlob, applyForm, parseForm, formText, bars: () => BARS, passParts }; // for debugging in the console
})();

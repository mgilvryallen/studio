  // ---------- Studio and Tunes together ----------
  // Inlined into app.js by build.py (at the LINK mark), so it shares the page's helpers.
  // Levels: one list both apps read. On mgilvryallen.github.io it comes from /levels.js; this copy is the fallback.
  const LEVELS = (window.TUNE_LEVELS && window.TUNE_LEVELS.list) || [
    { id: 'seed', name: 'Seed', emoji: '🌱', old: 'tolearn' },
    { id: 'sprout', name: 'Sprout', emoji: '🌿', old: 'learning' },
    { id: 'rooted', name: 'Rooted', emoji: '🌳', old: 'solid' }
  ];
  const FROM_OLD = { tolearn: 'seed', learning: 'sprout', getting: 'sprout', solid: 'rooted' };
  const levelOf = s => FROM_OLD[s] || (LEVELS.some(l => l.id === s) ? s : 'sprout');
  const levelInfo = s => LEVELS.find(l => l.id === levelOf(s));
  // Until the Tunes app moves to the new names (its sync file says version 4), Studio writes the old ones,
  // so an older copy of Tunes never turns a Rooted tune back into a learning one.
  const storeKey = lvl => MINE.newLevels ? lvl : (LEVELS.find(l => l.id === lvl) || {}).old || lvl;
  const onPages = /(^|\.)github\.io$/.test(location.hostname);
  const appLink = (app, hash) => onPages ? '../' + app + '/#' + hash : '';
  const HIST_KEY = 'studioHistory', INDEX_KEY = 'studioIndex', AUTO_KEY = 'studioAutoAdd', QUEUED_KEY = 'studioQueued', QSINCE_KEY = 'studioQueueSince';
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  // Names match across the apps: case, accents, apostrophes, a leading "The" and a trailing tune type don't count
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '').replace(/ the$/, '')
    .replace(/ (reel|jig|hornpipe|polka|waltz|schottische|schottis|polska|slip jig|march|breakdown|rag)$/, '').trim();
  const isPlaceholder = n => !n || /^tune \d+$/i.test(n);

  // ---------- history cards ----------
  // Shipped cards (src/history.js) under the synced ones, which win when newer.
  const SHIPPED_AT = Date.UTC(2026, 11, 28);
  // One name often covers several tunes (Garfield's Blackberry Blossom, Farewell to Ireland). A card's id is its
  // normalized name, plus "~variant" when it's one of several; "variant" is the short lineage line shown beside it.
  const cardId = c => norm(c.title) + (c.variant ? '~' + norm(c.variant) : '');
  const shipped = {}; (window.STUDIO_HISTORY_LIST || []).forEach(c => { shipped[cardId(c)] = Object.assign({ updated: SHIPPED_AT, shipped: true, id: cardId(c) }, c); });
  { const h = lsGet(HIST_KEY) || {}; let add = false; for (const k in shipped) if (!h[k]) { h[k] = shipped[k]; add = true; } if (add) lsSet(HIST_KEY, h); } // so they sync to Tunes
  function histAll() { return Object.assign({}, shipped, lsGet(HIST_KEY) || {}); }
  function cardsFor(name) { const h = histAll(), k = norm(name); return Object.keys(h).filter(id => id === k || id.startsWith(k + '~')).map(id => Object.assign({ id }, h[id])); }
  // the card for this tune: the variant you picked, or the only card by that name
  function histFor(name, variant) { const cs = cardsFor(name); if (variant) return cs.find(c => c.id === variant) || null; return cs.length === 1 ? cs[0] : null; }
  function histPut(card) { if (!card || !card.title) return; const h = lsGet(HIST_KEY) || {}, k = cardId(card); h[k] = Object.assign({}, card, { id: k, updated: card.updated || Date.now() }); lsSet(HIST_KEY, h); syncSoon(); }
  function histHtml(c) {
    if (!c) return '<p class="hint">No history card for this tune yet.</p>';
    const line = (l, v) => v ? '<p><span class="label">' + l + '</span> ' + esc(v) + '</p>' : '';
    return '<div class="hist">' +
      line('Composer:', c.composer || (c.trad ? 'Traditional' : '')) + line('Earliest source:', c.earliest) + line('Region:', c.region) +
      (c.history ? '<p>' + esc(c.history) + '</p>' : '') +
      (c.guesses && c.guesses.length ? '<p class="hint">Not certain: ' + c.guesses.map(esc).join(' ') + '</p>' : '') +
      (c.sources && c.sources.length ? '<p class="hint">Sources: ' + c.sources.map(s => /^https:\/\//.test(s.url || '') ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label || s.url) + '</a>' : esc(s.label || '')).join(' · ') + '</p>' : '') +
      '</div>';
  }

  // ---------- what's in Studio ----------
  async function studioTunes() { // every named tune in every recording on this device (synced ones included)
    let sess = []; try { sess = await DB.all('sessions'); } catch (e) {}
    const out = [];
    for (const s of sess) (s.tunes || []).forEach((t, k) => { if (!isPlaceholder(t.name)) out.push({ name: t.name, key: norm(t.name), sid: s.id, k, s, t }); });
    return out;
  }
  async function writeIndex() { // for the Tunes app on this device: which of its tunes Studio has, and their loops
    const idx = {};
    for (const x of await studioTunes()) {
      const e = idx[x.key] = idx[x.key] || { name: x.name, recordings: [], loops: [] };
      e.recordings.push({ id: x.sid, name: x.s.name, k: x.k, variant: x.t.variant || '' });
      const bt = x.s.beatsT || [], a = bt[x.t.lo], b = bt[Math.min(bt.length - 1, x.t.hi)];
      (x.s.loops || []).forEach(l => { if (a === undefined || (l.a >= a - 1 && l.b <= b + 1)) e.loops.push({ name: l.name, a: l.a, b: l.b, rec: x.s.name }); });
    }
    lsSet(INDEX_KEY, { updated: Date.now(), tunes: idx });
    return idx;
  }

  // ---------- writing to the Tunes app's list ----------
  // Same as setMineStatus: this device's copy first, then only the changed tune in the synced copy.
  const newTuneId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const today = () => new Date().toISOString().slice(0, 10);
  async function putTunesTune(tune) {
    tune.updated = Date.now();
    const local = lsGet(TUNES_KEY) || [], i = local.findIndex(t => t.id === tune.id);
    if (i >= 0) local[i] = tune; else local.push(tune);
    lsSet(TUNES_KEY, local);
    const j = MINE.tunes.findIndex(t => t.id === tune.id); if (j >= 0) MINE.tunes[j] = tune; else MINE.tunes.push(tune);
    const conf = lsGet(TUNES_SYNC); if (!conf || !conf.token || !conf.gistId) return 'device';
    try {
      const data = await readGist(conf); data.tunes = data.tunes || [];
      const k = data.tunes.findIndex(t => t.id === tune.id);
      if (k >= 0 && (data.tunes[k].updated || 0) > tune.updated) return 'newer';
      if (k >= 0) data.tunes[k] = tune; else data.tunes.push(tune);
      data.synced = new Date().toISOString();
      await gh('/gists/' + conf.gistId, conf.token, { method: 'PATCH', body: JSON.stringify({ files: { [TUNES_FILE]: { content: JSON.stringify(data, null, 1) } } }) });
      return 'synced';
    } catch (e) { return 'device'; }
  }
  const tunesTuneFor = name => MINE.tunes.find(t => norm(t.name) === norm(name));
  const TYPE_OF = { '2,4': 'reel', '2,3': 'jig', '3,3': 'slip jig', '3,2': 'waltz' };
  const keyNum = k => { const m = String(k || '').match(/^([A-G])([#b♯♭]?)/); if (!m) return null; const pc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (/[#♯]/.test(m[2]) ? 1 : /[b♭]/.test(m[2]) ? -1 : 0); return (pc + 12) % 12; };
  const modeOf = k => /minor|\bm\b|m$/i.test(String(k || '').replace(/major/i, '')) && !/mix/i.test(k) ? 'minor' : /dor/i.test(k) ? 'dorian' : /mix/i.test(k) ? 'mixolydian' : 'major';
  async function addToTunes(name, f) {
    f = f || {};
    if (isPlaceholder(name) || tunesTuneFor(name)) return null;
    const t = { id: newTuneId(), name, key: keyNum(f.key), mode: f.key ? modeOf(f.key) : 'major', type: f.type || 'other', tunings: [], styles: f.styles || [], status: storeKey('sprout'),
      author: f.composer || '', link: f.link || '', notes: 'Added from Studio' + (f.from ? ' (' + f.from + ')' : '') + '.', links: [], added: today(), updated: Date.now() };
    await putTunesTune(t); return t;
  }
  const autoAdd = () => (lsGet(AUTO_KEY) === null ? true : !!lsGet(AUTO_KEY));
  async function tuneNamed(name, f) { if (autoAdd()) { const t = await addToTunes(name, f); if (t) { renderMine(); if ($('#mineHint')) $('#mineHint').textContent = name + ' is now in Tunes as ' + levelInfo('sprout').name + '.'; } } writeIndex(); }

  // ---------- the tune page (drill-in) ----------
  let pageName = null;
  async function openTunePage(name) {
    flushSave(); pageName = name;
    const page = $('#tunePage'); if (!page) return;
    $('#start').classList.add('hide'); $('#player').classList.add('hide'); $('#bar').classList.add('hide'); $('header.app').classList.add('hide');
    page.classList.remove('hide'); window.scrollTo(0, 0);
    if (location.hash !== '#tune=' + encodeURIComponent(name)) history.replaceState(null, '', '#tune=' + encodeURIComponent(name));
    await renderTunePage();
  }
  function closeTunePage() { $('#tunePage').classList.add('hide'); pageName = null; if (/^#tune=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); $('#start').classList.remove('hide'); $('header.app').classList.remove('hide'); }
  async function renderTunePage() {
    const name = pageName, body = $('#tunePageBody'); if (!name || !body) return;
    const mine = tunesTuneFor(name), recs = (await studioTunes()).filter(x => x.key === norm(name)), cards = cardsFor(name);
    const variant = (mine && mine.variant) || (recs.find(r => r.t.variant) || { t: {} }).t.variant || '', hist = histFor(name, variant);
    const lvl = mine ? levelInfo(mine.status) : null;
    const rec0 = recs[0], keyName = (rec0 && (rec0.t.keyName || rec0.s.keyName)) || (rec0 && rec0.s.module && rec0.s.module.key) || '';
    const kn = mine && mine.key !== null && mine.key !== undefined ? KEYN[mine.key] : keyName ? keyName.split(' ')[0] : '';
    let files = {}; for (const r of recs) { try { const f = await DB.get('files', r.sid); if (f) files[r.sid] = f; } catch (e) {} }
    const loops = []; recs.forEach(r => { const bt = r.s.beatsT || [], a = bt[r.t.lo], b = bt[Math.min(bt.length - 1, r.t.hi)]; (r.s.loops || []).forEach((l, i) => { if (a === undefined || (l.a >= a - 1 && l.b <= b + 1)) loops.push({ r, l, i }); }); });
    const abcLink = mine && (mine.links || []).find(l => l.abc);
    body.innerHTML =
      '<h2 class="page-title">' + esc(name) + '</h2>' +
      (cards.length > 1 ? '<div class="card sub same"><b>Same name, different tunes</b><p class="hint">' + (hist ? 'This one: ' + esc(hist.variant || hist.region || '') + '. ' : 'Which one is yours? ') + 'Tap one to mark it.</p>' +
        cards.map(c => '<div class="row tight"><button data-var="' + esc(c.id) + '"' + (hist && hist.id === c.id ? ' class="on"' : '') + '>' + esc(c.variant || c.title) + '</button><span class="hint grow">' + esc([c.region, c.composer || (c.trad ? 'trad' : '')].filter(Boolean).join(' · ')) + '</span></div>').join('') + '</div>' : '') +
      (mine ? '<div class="row tight levels">' + LEVELS.map(l => '<button data-lvl="' + l.id + '"' + (lvl && lvl.id === l.id ? ' class="on"' : '') + '>' + l.emoji + ' ' + esc(l.name) + '</button>').join('') +
        (appLink('tunes', '') ? ' <a href="' + esc(appLink('tunes', 'tune=' + encodeURIComponent(mine.id))) + '">Open in Tunes ›</a>' : '') + '</div>'
        : '<p class="hint">Not in your Tunes list yet. <button id="tpAdd">Add it as ' + levelInfo('sprout').emoji + ' ' + levelInfo('sprout').name + '</button></p>') +
      (mine ? '<p class="page-meta">' + esc([kn ? kn + (mine.mode && mine.mode !== 'major' ? ' ' + mine.mode : '') : '', mine.type !== 'other' ? mine.type : '', (mine.tunings || []).join(' or '), mine.author].filter(Boolean).join(' · ')) + '</p>' : '') +
      '<div class="card sub"><b>Recordings</b>' + (recs.length ? recs.map((r, i) => '<div class="row tight"><span class="grow">' + esc(r.s.name.replace(/\.[a-z0-9]+$/i, '')) + (r.s.tunes.length > 1 ? ' <span class="hint">tune ' + (r.k + 1) + ' of ' + r.s.tunes.length + '</span>' : '') + '</span>' +
        (files[r.sid] ? '<button data-rec="' + i + '" class="go">Open</button>' : '<button data-find="' + i + '">Find the file</button>') + '</div>').join('') : '<p class="hint">None yet. Open a recording, or ask your Mac mini for one below.</p>') +
        (loops.length ? '<p class="label">Loops</p>' + loops.map((x, i) => '<div class="row tight"><span class="grow">' + esc(x.l.name || 'Loop') + ' <span class="hint">' + fmt(x.l.a) + '–' + fmt(x.l.b) + '</span></span>' + (files[x.r.sid] ? '<button data-loop="' + i + '">Play</button>' : '') + '</div>').join('') : '') +
        (macConf().addr ? '<div class="row tight"><button id="tpAsk">Ask the mini for a recording</button></div>' : '') + '</div>' +
      '<div class="card sub"><b>Dots</b><div id="tpDots">' + (abcLink ? '<div id="tpMusic"></div><div class="row tight"><button id="tpPlay" class="go">Play</button><label class="hint"><input type="checkbox" id="tpChords" checked> Chords</label><select id="tpSpeed"><option value="0.6">60%</option><option value="0.8">80%</option><option value="1" selected>100%</option></select></div><p class="hint" id="tpSynthMsg"></p>'
        : '<p class="hint">No dots in Tunes for this one.</p>') + '<div class="row tight"><button id="tpFindDots">' + (abcLink ? 'Other settings on The Session' : 'Find dots on The Session') + '</button></div><div id="tpSessionOut"></div></div></div>' +
      '<div class="card sub"><b>For your Tunes list</b><div id="tpFill"></div></div>' +
      (kn && appLink('drone', '') ? '<p><a class="drone-pill" href="' + esc(appLink('drone', 'key=' + encodeURIComponent(kn) + '&oct=3')) + '">Drone in <b>' + esc(kn) + '</b> ›</a></p>' : '') +
      '<div class="card sub"><b>History</b>' + (hist ? histHtml(hist) : cards.length > 1 ? '<p class="hint">' + cards.length + ' tunes share this name. Mark yours above to see its history.</p>' : histHtml(null)) + '</div>';
    body.querySelectorAll('[data-var]').forEach(b => b.onclick = async () => { await setVariant(name, b.dataset.var, recs, mine); renderTunePage(); });
    body.querySelectorAll('[data-lvl]').forEach(b => b.onclick = async () => { await setMineStatus(mine.id, storeKey(b.dataset.lvl)); renderTunePage(); });
    const add = $('#tpAdd'); if (add) add.onclick = async () => { await addToTunes(name, { key: kn, type: rec0 ? TYPE_OF[rec0.s.rhythm] : '', composer: hist && hist.composer, from: 'tune page' }); renderMine(); renderTunePage(); };
    body.querySelectorAll('[data-rec]').forEach(b => b.onclick = () => { const r = recs[+b.dataset.rec], f = files[r.sid]; closeTunePage(); openBlob(f.blob, f.name, f.id, r.k); });
    body.querySelectorAll('[data-find]').forEach(b => b.onclick = () => { const r = recs[+b.dataset.find]; pickFileFor(r.sid, f => { closeTunePage(); openBlob(f, f.name, r.sid, r.k); }); });
    body.querySelectorAll('[data-loop]').forEach(b => b.onclick = async () => { const x = loops[+b.dataset.loop], f = files[x.r.sid]; closeTunePage(); await openBlob(f.blob, f.name, f.id, x.r.k); S.loop = { a: x.l.a, b: x.l.b, on: true }; if (x.l.speed) S.speed = x.l.speed; sendRate(); sendLoop(); renderAll(); });
    const ask = $('#tpAsk'); if (ask) ask.onclick = () => askMini(name + (mine && mine.type && mine.type !== 'other' ? ' ' + mine.type : ''), name);
    if (abcLink) drawDots(mine, abcLink);
    $('#tpFindDots').onclick = () => sessionSearch(name, mine);
    renderFill(name, mine, rec0, kn, hist);
  }
  // Marks which same-name tune this is, on every Studio recording of it and on the Tunes entry
  async function setVariant(name, id, recs, mine) {
    for (const r of recs) { const s = await DB.get('sessions', r.sid); if (!s || !s.tunes[r.k]) continue; s.tunes[r.k].variant = id; s.updated = Date.now(); await DB.put('sessions', s); if (S.id === s.id && S.tunes[r.k]) S.tunes[r.k].variant = id; }
    if (mine) await putTunesTune(Object.assign({}, mine, { variant: id }));
    writeIndex(); syncSoon();
  }
  function pickFileFor(id, done) {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'audio/*,video/*,.m4a,.mp3,.wav,.aac,.flac';
    inp.onchange = async () => { const fl = inp.files[0]; if (!fl) return; await DB.put('files', { id, name: fl.name, size: fl.size, type: fl.type, added: Date.now(), opened: Date.now(), blob: fl }); done(fl); };
    inp.click();
  }

  // Filling in what Tunes keeps: Studio offers what it heard, you confirm each one
  function renderFill(name, mine, rec0, kn, hist) {
    const box = $('#tpFill'); if (!box) return;
    if (!mine) { box.innerHTML = '<p class="hint">Add it to Tunes first.</p>'; return; }
    const heard = { key: rec0 && (rec0.t.keyName || rec0.s.keyName || (rec0.s.module && rec0.s.module.key)) || '', type: rec0 && (rec0.t.type || (rec0.s.module && rec0.s.module.type) || TYPE_OF[rec0.s.rhythm]) || '',
      form: rec0 && rec0.t.passInfo && rec0.t.passInfo.form ? formText(rec0.t.passInfo.form) : '', author: hist ? (hist.composer || (hist.trad ? 'Trad' : '')) : '' };
    const rows = [];
    const hk = keyNum(heard.key);
    if (hk !== null && hk !== mine.key) rows.push(['key', 'Key', mine.key === null || mine.key === undefined ? 'none' : KEYN[mine.key], heard.key]);
    if (heard.type && heard.type !== mine.type) rows.push(['type', 'Type', mine.type, heard.type]);
    if (heard.author && !mine.author) rows.push(['author', 'Composer', 'none', heard.author]);
    const formNote = heard.form && !(mine.notes || '').includes('Form: ' + heard.form);
    if (formNote) rows.push(['form', 'Form', (mine.notes || '').match(/Form: [^\n]*/) ? 'another' : 'none', heard.form]);
    const guessTuning = kn === 'A' ? 'AEAE' : kn === 'D' || kn === 'G' ? 'GDAE' : kn === 'C' || kn === 'F' ? 'GDAE' : 'GDAE';
    box.innerHTML = (rows.length ? rows.map((r, i) => '<div class="row tight"><span class="grow"><span class="label">' + r[1] + '</span> Tunes has ' + esc(r[2]) + '; Studio heard <b>' + esc(r[3]) + '</b></span><button data-fill="' + i + '">Use it</button></div>').join('') : '<p class="hint">Key, type and form match what Studio heard.</p>') +
      (!(mine.tunings || []).length ? '<div class="row tight"><span class="grow"><span class="label">Tuning</span> Which tuning do you play it in? My guess is ' + guessTuning + '.</span></div><div class="row tight">' +
        ['GDAE', 'AEAE', 'ADAE', 'AEAC♯', 'GDGD', 'DDAD'].map(t => '<button data-tun="' + t + '"' + (t === guessTuning ? ' class="on"' : '') + '>' + t + '</button>').join('') + '</div>' : '');
    box.querySelectorAll('[data-fill]').forEach(b => b.onclick = async () => {
      const r = rows[+b.dataset.fill], t = Object.assign({}, mine);
      if (r[0] === 'key') { t.key = keyNum(r[3]); t.mode = modeOf(r[3]); }
      else if (r[0] === 'type') t.type = r[3];
      else if (r[0] === 'author') t.author = r[3];
      else if (r[0] === 'form') t.notes = ((t.notes || '').replace(/\n?Form: [^\n]*/, '') + '\nForm: ' + r[3]).trim();
      await putTunesTune(t); renderTunePage();
    });
    box.querySelectorAll('[data-tun]').forEach(b => b.onclick = async () => { const t = Object.assign({}, mine, { tunings: [b.dataset.tun] }); await putTunesTune(t); renderTunePage(); });
  }

  // ---------- dots, synth and chords (abcjs, as in Tunes) ----------
  let abcjsP = null;
  function loadAbcjs() {
    if (window.ABCJS) return Promise.resolve(window.ABCJS);
    return abcjsP = abcjsP || new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = onPages ? '../tunes/abcjs-basic-min.js' : 'https://cdn.jsdelivr.net/npm/abcjs@6.7.0/dist/abcjs-basic-min.js';
      s.onload = () => window.ABCJS ? res(window.ABCJS) : rej(new Error('abcjs did not load'));
      s.onerror = () => { abcjsP = null; rej(new Error('couldn’t load the music library')); };
      document.head.appendChild(s);
    });
  }
  function fullAbc(t, abc) {
    if (/^K:/m.test(abc)) return /^X:/m.test(abc) ? abc : 'X:1\n' + abc;
    const k = t.key === null || t.key === undefined ? 'D' : KEYN[t.key] + (t.mode && t.mode !== 'major' ? ' ' + t.mode : '');
    const m = { jig: '6/8', 'slip jig': '9/8', waltz: '3/4', mazurka: '3/4', 'three-two': '3/2', polka: '2/4', slide: '12/8' }[t.type] || '4/4';
    return 'X:1\nT:' + t.name + '\nM:' + m + '\nL:1/8\nK:' + k + '\n' + abc;
  }
  let synthCtl = null;
  async function drawDots(t, link) {
    const msg = $('#tpSynthMsg');
    try {
      const A = await loadAbcjs(), abc = fullAbc(t, link.abc);
      const vo = A.renderAbc('tpMusic', abc, { responsive: 'resize', add_classes: true, paddingleft: 0, paddingright: 0 })[0];
      $('#tpPlay').onclick = async () => {
        try {
          if (synthCtl) { synthCtl.stop(); synthCtl = null; $('#tpPlay').textContent = 'Play'; return; }
          await ensureAudio();
          const sp = +$('#tpSpeed').value, syn = new A.synth.CreateSynth();
          await syn.init({ audioContext: S.ctx, visualObj: vo, millisecondsPerMeasure: vo.millisecondsPerMeasure() / sp, options: { program: 40, chordsOff: !$('#tpChords').checked } });
          await syn.prime(); syn.start(); synthCtl = syn; $('#tpPlay').textContent = 'Stop';
        } catch (e) { msg.textContent = 'Couldn’t play it: ' + (e && e.message || e); }
      };
    } catch (e) { if (msg) msg.textContent = 'Dots need the music library, which ' + (e && e.message || e) + '.'; }
  }

  // The Session, straight from this device (its web API; never its data dump)
  async function sessionSearch(name, mine) {
    const out = $('#tpSessionOut'); out.innerHTML = '<p class="hint">Looking…</p>';
    try {
      const r = await fetch('https://thesession.org/tunes/search?q=' + encodeURIComponent(name) + '&format=json&perpage=8'); const d = await r.json();
      const list = (d.tunes || []).slice(0, 8);
      if (!list.length) { out.innerHTML = '<p class="hint">Nothing on The Session by that name.</p>'; return; }
      out.innerHTML = list.map((x, i) => '<div class="row tight"><span class="grow"><b>' + esc(x.name) + '</b> <span class="hint">' + esc(x.type || '') + '</span></span><button data-ts="' + i + '">Settings</button></div>').join('');
      out.querySelectorAll('[data-ts]').forEach(b => b.onclick = async () => {
        const x = list[+b.dataset.ts]; out.innerHTML = '<p class="hint">Getting settings…</p>';
        const td = await (await fetch('https://thesession.org/tunes/' + x.id + '?format=json')).json();
        const sets = (td.settings || []).slice(0, 6);
        out.innerHTML = sets.map((st, i) => '<div class="row tight"><span class="grow">Setting ' + (i + 1) + ' <span class="hint">' + esc(st.key || '') + '</span></span><button data-show="' + i + '">Show</button></div><div id="tpSet' + i + '"></div>').join('') +
          '<p class="hint">From <a href="https://thesession.org/tunes/' + x.id + '" target="_blank" rel="noopener">The Session</a>.</p>';
        out.querySelectorAll('[data-show]').forEach(bb => bb.onclick = async () => {
          const i = +bb.dataset.show, st = sets[i], holder = $('#tpSet' + i);
          holder.innerHTML = '<div id="tpSetMusic' + i + '"></div><div class="row tight"><button id="tpSave' + i + '" class="go">Save these dots to Tunes</button></div>';
          try { const A = await loadAbcjs(); A.renderAbc('tpSetMusic' + i, 'X:1\nT:' + td.name + '\nR:' + (td.type || '') + '\nM:' + ({ jig: '6/8', 'slip jig': '9/8', waltz: '3/4', polka: '2/4', slide: '12/8', mazurka: '3/4', 'three-two': '3/2' }[td.type] || '4/4') + '\nL:1/8\nK:' + (st.key || 'D') + '\n' + st.abc, { responsive: 'resize' }); } catch (e) {}
          $('#tpSave' + i).onclick = async () => {
            let t = tunesTuneFor(name) || await addToTunes(name, { type: td.type, from: 'The Session dots' }); t = Object.assign({}, t);
            t.links = (t.links || []).filter(l => !(l.tune === td.id && l.setting === st.id)).concat([{ tune: td.id, setting: st.id, number: i + 1, name: td.name, abc: st.abc }]);
            if (!t.type || t.type === 'other') t.type = td.type || t.type;
            await putTunesTune(t); renderMine(); renderTunePage();
          };
        });
      });
    } catch (e) { out.innerHTML = '<p class="hint">Couldn’t reach The Session (' + esc(e && e.message || e) + ').</p>'; }
  }

  // ---------- tune modules from the Mac mini ----------
  // A module is a JSON file next to its audio (mac/MODULE.md on the mini says the format; this reads
  // the fields it is expected to have and ignores the rest). Importing skips the slow analysis of the structure.
  const meterRhythm = m => { const s = String(m || '').toLowerCase(); if (/9\/8|slip/.test(s)) return '3,3'; if (/6\/8|12\/8|jig|slide/.test(s)) return '2,3'; if (/3\/4|waltz|mazurka|polska|3\/2/.test(s)) return '3,2'; return '2,4'; };
  function moduleToSession(mod, id, fileName, dur) {
    const rhythm = mod.rhythm || meterRhythm(mod.meter || mod.type), per = mod.beatsPerBar || +rhythm.split(',')[0];
    const tunes = mod.tunes || mod.tunesInTrack || [];
    const mb = Array.isArray(mod.beats) ? mod.beats : mod.analysis && Array.isArray(mod.analysis.beats) ? mod.analysis.beats : null; // version 1 kept them under analysis
    let beats = mb && mb.length > 8 ? mb.slice() : null;
    if (!beats) { // a grid from each pass's start, end and tempo
      beats = [];
      tunes.forEach(t => (t.passes || []).forEach(p => { const bpm = p.bpm || p.tempo || t.bpm || mod.bpm || 120, st = +p.start, en = +p.end; if (!(en > st)) return; const n = Math.max(1, Math.round((en - st) * bpm / 60)), d = (en - st) / n; for (let i = 0; i < n; i++) { const x = st + i * d; if (!beats.length || x > beats[beats.length - 1] + d * 0.5) beats.push(Math.round(x * 1000) / 1000); } }));
      if (!beats.length) throw new Error('the module has no beats or times through');
    }
    beats.sort((a, b) => a - b);
    const bi = t => { let lo = 0, hi = beats.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; } return Math.abs(beats[hi] - t) < Math.abs(beats[lo] - t) ? hi : lo; };
    const partsForm = t => Array.isArray(t.formParts) && t.formParts.length ? t.formParts.map(q => ({ label: q.label, phrases: q.phrases.slice() })) : typeof t.form === 'string' ? (TLA.parsePhraseForm(t.form, 2 * per) || null) : Array.isArray(t.form) ? t.form : null;
    const st = tunes.map((t, k) => {
      const passes = (t.passes || []).map(p => ({ beat: bi(+p.start), end: bi(+p.end), bpm: p.bpm || p.tempo || 0, octave: p.octave || 0, full: p.full !== false, sure: p.sure !== false, sim: p.sim === undefined ? 1 : p.sim }));
      const lo = passes.length ? passes[0].beat : bi(+t.start || 0), hi = passes.length ? passes[passes.length - 1].end : bi(+t.end || dur);
      const form = partsForm(t) || [];
      const parts = (t.parts || []).map(q => ({ label: q.label, beat: bi(+q.start), phrases: (q.phrases || []).slice(), pass: q.pass || 0 }));
      return { name: t.name || t.title || 'Tune ' + (k + 1), auto: false, lo, hi, formTyped: form.length ? form : null, passSel: 0, keyName: t.key || mod.key || '', type: t.type || '',
        passInfo: passes.length ? { T: t.passLength || t.T || passes[0].end - passes[0].beat, form, passes } : null, parts, composer: t.composer || '', source: t.source || '' };
    });
    return { id, name: fileName, dur: Math.round((mod.duration || dur) * 100) / 100, updated: Date.now(), beatsT: beats, per, sub: +rhythm.split(',')[1], rhythm, oneIdx: 0, oneManual: false,
      tunes: st, tuneSel: 0, parts: st[0] ? st[0].parts : [], passInfo: st[0] ? st[0].passInfo : null, keyName: mod.key || '', loops: [], labels: [],
      module: { mismatch: !!(mod.recording && mod.recording.possibleMismatch), askedFor: mod.recording && mod.recording.askedFor || '', title: mod.title || '', artist: mod.artist || '', album: mod.album || '', track: mod.track || 0, composer: mod.composer || '', source: mod.source || mod.url || '', key: mod.key || '', meter: mod.meter || '', type: mod.type || '' } };
  }
  async function importModule(mod, blob, fileName) {
    const id = fileName + '|' + blob.size;
    let dur = mod.duration;
    if (!dur) { await ensureAudio(); dur = (await decode(await blob.arrayBuffer())).duration; }
    const sess = moduleToSession(mod, id, fileName, dur);
    const old = await DB.get('files', id).catch(() => null);
    await DB.put('files', { id, name: fileName, size: blob.size, type: blob.type || 'audio/mp4', added: old ? old.added : Date.now(), opened: Date.now(), blob });
    await DB.put('sessions', sess);
    if (mod.history) (Array.isArray(mod.history) ? mod.history : [mod.history]).forEach(histPut);
    (mod.tunes || mod.tunesInTrack || []).forEach(t => t.history && histPut(Object.assign({ title: t.name }, t.history)));
    if (mod.album) { // put it in its album, at its track number
      const albums = await DB.all('albums').catch(() => []);
      let a = albums.find(x => norm(x.name) === norm(mod.album));
      if (!a) a = { id: 'al' + Date.now(), name: mod.album, tracks: [], names: [], list: [], made: Date.now() };
      if (!a.tracks.includes(id)) {
        let i = a.tracks.length; if (mod.track) { i = 0; while (i < a.tracks.length && (a.trackNo && a.trackNo[i] || 999) < mod.track) i++; }
        a.trackNo = a.trackNo || a.tracks.map(() => 999);
        a.tracks.splice(i, 0, id); a.names.splice(i, 0, fileName); (a.list = a.list || []).splice(i, 0, sess.tunes.map(t => t.name)); a.trackNo.splice(i, 0, mod.track || 999);
      }
      a.updated = Date.now(); await DB.put('albums', a);
    }
    // a recording the mini wasn't sure is the tune asked for: keep it, but don't put its names in Tunes
    if (!sess.module.mismatch) for (const t of sess.tunes) await tuneNamed(t.name, { key: t.keyName, type: t.type || TYPE_OF[sess.rhythm], composer: t.composer || mod.composer, link: t.source || mod.source || mod.url, from: 'the Mac mini' });
    syncSoon();
    return sess;
  }
  async function importFiles(fl) {
    const files = Array.from(fl), jsons = files.filter(f => /\.json$/i.test(f.name)), audio = files.filter(f => !/\.json$/i.test(f.name));
    const base = n => n.replace(/\.tune\.json$/i, '').replace(/\.[a-z0-9]+$/i, '').toLowerCase();
    const msg = $('#importMsg'); let done = 0; const errs = []; const used = new Set();
    for (const j of jsons) {
      try {
        const mod = JSON.parse(await j.text());
        const want = base(mod.audio || mod.file || j.name), au = audio.find(a => base(a.name) === want) || audio.find(a => base(a.name) === base(j.name));
        if (!au) { errs.push(j.name + ': choose its audio file too'); continue; }
        msg.textContent = 'Importing ' + (mod.title || au.name) + '…';
        const ss = await importModule(mod, au, au.name); done++; used.add(au);
        if (ss.module.mismatch) errs.push((mod.title || au.name) + ': the mini wasn\u2019t sure this is ' + (ss.module.askedFor || 'the tune asked for') + ', so its tunes stay unnamed');
      } catch (e) { errs.push(j.name + ': ' + (e && e.message || e)); }
    }
    importFiles.used = used;
    msg.textContent = (done ? 'Imported ' + done + (done > 1 ? ' tracks.' : ' track.') : '') + (errs.length ? ' ' + errs.join('; ') : '');
    return used;
    showAlbums(); showLibrary(); writeIndex();
  }
  // One way in: whatever is opened or dropped. Modules (.json) come in with their audio, already mapped;
  // one recording opens; several make an album, named from what their file names share (rename it there).
  async function intake(files) {
    let fl = Array.from(files);
    if (fl.some(f => /\.json$/i.test(f.name))) { const used = await importFiles(fl) || new Set(); fl = fl.filter(f => !/\.json$/i.test(f.name) && !used.has(f)); if (!fl.length) return; }
    if (fl.length === 1) return openBlob(fl[0], fl[0].name);
    const names = fl.map(f => f.name.replace(/\.[a-z0-9]+$/i, '').replace(/^\s*\d+[\s._-]*/, ''));
    let pre = names.reduce((a, n) => { let i = 0; while (i < a.length && a[i] === n[i]) i++; return a.slice(0, i); });
    pre = pre.replace(/[\s._-]+$/, '');
    $('#albumName').value = pre.length >= 4 ? pre : '';
    await makeAlbum(fl);
    $('#openMsg').textContent = fl.length + ' tracks are a new album below. Rename it there; "Find the tunes in every track" maps them all.';
  }
  if ($('#importBtn')) { $('#importBtn').onclick = () => $('#importFiles').click(); $('#importFiles').onchange = async e => { await importFiles(e.target.files); e.target.value = ''; }; }

  // ---------- ask the mini (the tunefetch endpoint on the Mac) ----------
  // POST studio/request?q=… starts a job (fetch, map, write a module); GET studio/jobs lists them;
  // GET studio/file?id=…&kind=audio|module gets the results. See mac/STUDIO-API.md.
  let jobsTimer = 0;
  async function askMini(q, name) {
    if (!macConf().addr) { const o = $('#macOut'); if (o) o.innerHTML = '<p class="hint">Enter your Mac’s address and key in Settings here first.</p>'; if ($('#macSet')) $('#macSet').open = true; $('#macCard') && $('#macCard').scrollIntoView && $('#macCard').scrollIntoView({ block: 'start' }); return false; }
    try {
      const r = await fetch(macURL('studio/request', { q, name: name || q }), { method: 'POST' });
      if (r.status === 404) throw new Error('your Mac’s Tune Fetch doesn’t take Studio requests yet');
      if (!r.ok) { let m = r.status; try { m = (await r.json()).error; } catch (e) {} throw new Error(m); }
      const q2 = lsGet(QUEUED_KEY) || {}; q2[norm(name || q)] = Date.now(); lsSet(QUEUED_KEY, q2);
      showJobs(); return true;
    } catch (e) { const o = $('#macJobs'); if (o) o.innerHTML = '<p class="hint">' + esc(macErr(e)) + '</p>'; return false; }
  }
  async function showJobs() {
    const box = $('#macJobs'); if (!box || !macConf().addr) return;
    clearTimeout(jobsTimer);
    try {
      const r = await fetch(macURL('studio/jobs')); if (r.status === 404) { box.innerHTML = ''; return; }
      const d = await r.json(), jobs = (d.jobs || []).slice(0, 12);
      box.innerHTML = jobs.length ? '<p class="label">On the mini</p>' + jobs.map((j, i) => '<div class="row tight"><span class="grow"><b>' + esc(j.title || j.q) + '</b> <span class="hint">' + esc(j.status + (j.error ? ': ' + j.error : '') + (j.possibleMismatch ? ' · may not be the tune asked for' : '') + (j.warning ? ' · ' + j.warning : '')) + '</span></span>' + (j.status === 'done' ? '<button data-imp="' + i + '" class="go">Import</button>' : '') + '</div>').join('') : '';
      box.querySelectorAll('[data-imp]').forEach(b => b.onclick = async () => {
        const j = jobs[+b.dataset.imp]; b.textContent = 'Importing…'; b.disabled = true;
        try {
          const mod = await (await fetch(macURL('studio/file', { id: j.id, kind: 'module' }))).json();
          const ar = await fetch(macURL('studio/file', { id: j.id, kind: 'audio' })); if (!ar.ok) throw new Error('audio ' + ar.status);
          const blob = await ar.blob(), fname = mod.audio || ((mod.title || j.q) + '.m4a');
          await importModule(mod, blob, fname); b.textContent = 'Imported'; showAlbums(); showLibrary();
        } catch (e) { b.textContent = 'Import'; b.disabled = false; box.insertAdjacentHTML('afterbegin', '<p class="hint">' + esc(macErr(e)) + '</p>'); }
      });
      const pending = jobs.some(j => j.status !== 'done' && j.status !== 'failed');
      if (showJobs.pending && !pending) importAllFromMini();
      showJobs.pending = pending;
      if (pending) jobsTimer = setTimeout(showJobs, 15000);
    } catch (e) { box.innerHTML = ''; }
  }
  // everything the mini has made (its index.json), skipping what's already here
  async function importAllFromMini() {
    const msg = $('#macAllMsg');
    if (!macConf().addr) { msg.textContent = 'Enter your Mac’s address and key in Settings below first.'; $('#macSet').open = true; return; }
    try {
      msg.textContent = 'Asking the mini…';
      const r = await fetch(macURL('studio/library'));
      if (r.status === 404) throw new Error('your Mac’s Tune Fetch needs updating for this');
      if (!r.ok) { let m = r.status; try { m = (await r.json()).error; } catch (e) {} throw new Error(m); }
      const items = (await r.json()).items || [], have = new Set((await DB.all('files')).map(f => f.name));
      const todo = items.filter(it => it.audio && !have.has(it.audio)); let done = 0; const errs = [];
      if (!todo.length) { msg.textContent = ''; return; }
      for (const it of todo) {
        msg.textContent = 'Getting ' + (done + errs.length + 1) + ' of ' + todo.length + ': ' + (it.title || it.audio) + '…';
        try {
          const mr = await fetch(macURL('studio/file', { module: it.module, kind: 'module' })); if (!mr.ok) throw new Error('module ' + mr.status);
          const mod = await mr.json();
          const ar = await fetch(macURL('studio/file', { module: it.module, kind: 'audio' })); if (!ar.ok) throw new Error('audio ' + ar.status);
          await importModule(mod, await ar.blob(), it.audio); done++;
        } catch (e) { errs.push((it.title || it.audio) + ': ' + macErr(e)); }
      }
      msg.textContent = 'Got ' + done + ' of ' + todo.length + '.' + (errs.length ? ' Not got: ' + errs.slice(0, 3).join('; ') + (errs.length > 3 ? ' and ' + (errs.length - 3) + ' more' : '') : '');
      showAlbums(); showLibrary(); writeIndex();
    } catch (e) { msg.textContent = macErr(e); }
  }
  if ($('#macAll')) $('#macAll').onclick = importAllFromMini;
  if (macConf().addr) setTimeout(() => { importAllFromMini().catch(() => {}); }, 1500);
  if ($('#macAsk')) $('#macAsk').onclick = () => { const q = $('#macIn').value.trim(); if (q) askMini(q, q); };

  // Tunes marked Seed or Sprout that Studio has no recording of yet: waiting here, and asked for on the mini
  async function showWaiting() {
    const box = $('#mineWaiting'); if (!box) return;
    const have = new Set((await studioTunes()).map(x => x.key)), queued = lsGet(QUEUED_KEY) || {};
    const wait = MINE.tunes.filter(t => ['seed', 'sprout'].includes(levelOf(t.status)) && !have.has(norm(t.name))).sort((a, b) => (b.updated || 0) - (a.updated || 0));
    box.innerHTML = wait.length ? '<p class="label">Waiting for a recording (' + wait.length + ')</p>' + wait.slice(0, 30).map((t, i) => '<div class="row tight"><span class="grow">' + levelInfo(t.status).emoji + ' <a href="#tune=' + encodeURIComponent(t.name) + '">' + esc(t.name) + '</a>' + (queued[norm(t.name)] ? ' <span class="hint">asked the mini</span>' : '') + '</span>' + (macConf().addr && !queued[norm(t.name)] ? '<button data-wask="' + i + '">Ask the mini</button>' : '') + '</div>').join('') : '';
    box.querySelectorAll('[data-wask]').forEach(b => b.onclick = async () => { const t = wait[+b.dataset.wask]; b.disabled = true; if (await askMini(t.name + (t.type && t.type !== 'other' ? ' ' + t.type : ''), t.name)) showWaiting(); else b.disabled = false; });
    // tunes you mark from now on are asked for by themselves (not the whole backlog)
    if (!lsGet(QSINCE_KEY)) { lsSet(QSINCE_KEY, Date.now()); return; }
    if (!macConf().addr) return;
    const since = lsGet(QSINCE_KEY);
    for (const t of wait) if ((t.updated || 0) > since && !queued[norm(t.name)]) { if (!(await askMini(t.name + (t.type && t.type !== 'other' ? ' ' + t.type : ''), t.name))) break; }
  }

  // ---------- routes: #tune=Name opens that tune's page (Tunes links here) ----------
  function route() { const m = location.hash.match(/^#tune=(.+)$/); if (m) openTunePage(decodeURIComponent(m[1])); else if (pageName) closeTunePage(); }
  window.addEventListener('hashchange', route);
  if ($('#tpBack')) $('#tpBack').onclick = closeTunePage;
  if ($('#tuneAbout')) $('#tuneAbout').onclick = () => { const t = S.tunes[S.tuneSel]; if (t && !isPlaceholder(t.name)) { $('#closeBtn').onclick(); openTunePage(t.name); } };
  if ($('#autoAdd')) { $('#autoAdd').checked = autoAdd(); $('#autoAdd').onchange = () => lsSet(AUTO_KEY, $('#autoAdd').checked); }
  window.__TLlink = { norm, LEVELS, levelOf, storeKey, addToTunes, putTunesTune, openTunePage, closeTunePage, moduleToSession, importModule, importFiles, histFor, histPut, writeIndex, showWaiting, askMini, studioTunes };
  showJobs();

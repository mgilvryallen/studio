// Tune index and "name that tune". Generic: builds an index from any ABC you load
// (a .abc collection, your own tunebook, or a CSV export with an abc column). No data ships with the app.
const TLT = (function () {
  const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const MODE_SHIFT = { major: 0, ionian: 0, mixolydian: 7, dorian: 2, minor: 9, aeolian: 9, phrygian: 4, lydian: 5, locrian: 11 };
  const SHARP_ORDER = 'FCGDAEB', FLAT_ORDER = 'BEADGCF';

  // ---------- CSV ----------
  function parseCSV(text, onRow) {
    let i = 0, field = '', row = [], q = false; const n = text.length;
    while (i < n) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
        field += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === ',') { row.push(field); field = ''; i++; continue; }
      if (c === '\n' || c === '\r') { row.push(field); field = ''; if (c === '\r' && text[i + 1] === '\n') i++; i++; if (row.length > 1 || row[0] !== '') onRow(row); row = []; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); onRow(row); }
  }

  // ---------- key signatures ----------
  // key like "D", "Dmajor", "Ador", "Edorian", "Gm", "Bb mix", "F#m"
  function keyAccidentals(key) {
    const m = String(key || 'C').trim().match(/^([A-Ga-g])([#b♯♭]?)\s*([A-Za-z]*)/);
    if (!m) return {};
    let tonic = LETTER_PC[m[1].toUpperCase()] + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0);
    let mode = (m[3] || '').toLowerCase();
    let shift = 0;
    if (mode === 'm' || mode.startsWith('min') || mode.startsWith('aeo')) shift = 9;
    else if (mode.startsWith('mix')) shift = 7; else if (mode.startsWith('dor')) shift = 2;
    else if (mode.startsWith('phr')) shift = 4; else if (mode.startsWith('lyd')) shift = 5; else if (mode.startsWith('loc')) shift = 11;
    const major = ((tonic - shift) % 12 + 12) % 12;
    const sharpsFor = [0, 7, 2, 9, 4, 11, 6, 1], flatsFor = [0, 5, 10, 3, 8, 1, 6, 11];
    const s = sharpsFor.indexOf(major), f = flatsFor.indexOf(major), acc = {};
    // spelling preference: letter with b => flats
    if (f >= 0 && (s < 0 || m[2] === 'b' || m[2] === '♭' || (f < s && m[2] !== '#'))) for (let k = 0; k < f; k++) acc[FLAT_ORDER[k]] = -1;
    else for (let k = 0; k < s; k++) acc[SHARP_ORDER[k]] = 1;
    return acc;
  }

  // ---------- ABC melody ----------
  // Returns { notes: [midi...], durs: [units...], bars: [index of first note of each bar], sections: [{bars, repeat}] }
  function parseABC(body, key) {
    let acc = keyAccidentals(key);
    const notes = [], durs = [], barStarts = [0];
    let barAcc = {}, i = 0; const s = body; const n = s.length;
    let lastNote = -1, broken = 0;
    // structure: count bars between section marks
    const sections = []; let secBars = 0, secRepeat = false, barHasNotes = false, chordStart = -1, e1Start = -1, e1Len = 0;
    const endBar = () => { if (barHasNotes) { secBars++; barStarts.push(notes.length); } barHasNotes = false; barAcc = {}; };
    const endSection = (rep) => {
      // with 1st/2nd endings the 2nd ending replaces the 1st on the repeat: play length = total - 1st ending
      if (e1Len > 0 && secBars > e1Len) { sections.push({ bars: secBars - e1Len, repeat: true }); secBars = 0; secRepeat = false; e1Len = 0; e1Start = -1; return; }
      if (e1Start >= 0) return; // still inside a 1st ending: the section closes after the 2nd
      if (secBars > 0) sections.push({ bars: secBars, repeat: rep || secRepeat }); secBars = 0; secRepeat = false; };
    while (i < n) {
      const c = s[i];
      if (c === '%') { while (i < n && s[i] !== '\n') i++; continue; }
      if (c === '"') { i++; while (i < n && s[i] !== '"') i++; i++; continue; } // chord symbol / annotation
      if (c === '!' || c === '+') { const j = s.indexOf(c, i + 1); if (j > i && j - i < 40 && !/\n/.test(s.slice(i, j))) { i = j + 1; continue; } i++; continue; }
      if (c === '{') { const j = s.indexOf('}', i); i = j > 0 ? j + 1 : i + 1; continue; } // grace notes
      if (c === '[' && /[A-Za-z]:/.test(s.substr(i + 1, 2))) { // inline field
        const j = s.indexOf(']', i); const f = s.slice(i + 1, j > 0 ? j : n);
        if (f[0] === 'K') acc = keyAccidentals(f.slice(2));
        i = j > 0 ? j + 1 : n; continue;
      }
      if (/[A-Za-z]/.test(c) && s[i + 1] === ':' && (i === 0 || s[i - 1] === '\n')) { // header line inside body
        const j = s.indexOf('\n', i); const f = s.slice(i, j > 0 ? j : n);
        if (c === 'K') acc = keyAccidentals(f.slice(2));
        i = j > 0 ? j + 1 : n; continue;
      }
      if (c === '[' && /[\^_=A-Ga-g]/.test(s[i + 1] || '')) { chordStart = notes.length; i++; continue; }
      if (c === ']' && chordStart >= 0) { if (notes.length > chordStart + 1) { notes.length = chordStart + 1; durs.length = chordStart + 1; } chordStart = -1; i++; continue; }
      if (c === '|' || c === ':' || (c === '[' && /[|:12]/.test(s[i + 1] || ''))) {
        let j = i, tok = '';
        while (j < n && /[|:\[\]]/.test(s[j])) tok += s[j++];
        let ending = '';
        while (j < n && /[0-9,\-]/.test(s[j]) && (tok.endsWith('|') || tok.endsWith('[') || ending)) ending += s[j++];
        i = j;
        const isBar = /\|/.test(tok) || tok === '::';
        const repEnd = /:\||::|:\]/.test(tok) || /^:+$/.test(tok) && tok.length > 1;
        const repStart = /\|:|::|\[:/.test(tok);
        if (isBar) endBar();
        if (repEnd) { endSection(true); }
        else if (isBar && repStart) endSection(false);
        else if (/\|\||\|\]|\[\|/.test(tok)) endSection(false);
        if (repStart) secRepeat = true;
        if (ending) { if (ending[0] === '1') e1Start = secBars; else if (e1Start >= 0) { e1Len = secBars - e1Start; e1Start = -1; } }
        continue;
      }
      if (c === 'z' || c === 'x' || c === 'Z') { i++; while (i < n && /[0-9\/]/.test(s[i])) i++; continue; }
      if (c === '>' || c === '<') { broken = c === '>' ? 1 : -1; if (durs.length) durs[durs.length - 1] *= c === '>' ? 1.5 : 0.5; i++; continue; }
      // note: accidentals, letter, octave marks, length
      if (/[\^_=]/.test(c) || /[A-Ga-g]/.test(c)) {
        let a = null, j = i;
        while (s[j] === '^' || s[j] === '_' || s[j] === '=') { a = (a === null ? 0 : a) + (s[j] === '^' ? 1 : s[j] === '_' ? -1 : 0); if (s[j] === '=') a = 0; j++; }
        const L = s[j];
        if (!L || !/[A-Ga-g]/.test(L)) { i = j + 1; continue; }
        j++;
        let oct = L === L.toLowerCase() ? 5 : 4;
        while (s[j] === "'" || s[j] === ',') { oct += s[j] === "'" ? 1 : -1; j++; }
        let num = '', den = 1;
        while (j < n && /[0-9]/.test(s[j])) num += s[j++];
        let d = num ? +num : 1;
        while (s[j] === '/') { j++; let dd = ''; while (j < n && /[0-9]/.test(s[j])) dd += s[j++]; den *= dd ? +dd : 2; }
        d /= den;
        const U = L.toUpperCase(), barKey = U + oct;
        let alt;
        if (a !== null) { alt = a; barAcc[barKey] = a; } else alt = barKey in barAcc ? barAcc[barKey] : (acc[U] || 0);
        const midi = 12 * (oct + 1) + LETTER_PC[U] + alt;
        if (broken) { d *= broken > 0 ? 0.5 : 1.5; broken = 0; }
        if (s[j] === '-') { j++; if (lastNote === midi && durs.length) { durs[durs.length - 1] += d; i = j; continue; } }
        notes.push(midi); durs.push(d); lastNote = midi; barHasNotes = true;
        i = j; continue;
      }
      if (c === '(' && /[2-9]/.test(s[i + 1] || '')) { i += 2; continue; }
      i++;
    }
    endBar(); endSection(false);
    return { notes, durs, bars: barStarts, sections };
  }

  // Part form from ABC sections, e.g. [{label:'A',bars:8},{label:'A',bars:8},{label:'B',bars:8},...]
  function formFromSections(sections) {
    const out = []; let letter = 0;
    for (const sc of sections) {
      const lab = String.fromCharCode(65 + Math.min(letter, 25));
      out.push({ label: lab, bars: sc.bars });
      if (sc.repeat) out.push({ label: lab, bars: sc.bars });
      letter++;
    }
    return out;
  }

  // ---------- melody sequences ----------
  // Merge repeated pitches (bowed or hummed repeats are unreliable) and take intervals clamped to +-12.
  function intervals(notes) {
    const out = []; let prev = null;
    for (const m of notes) { if (prev !== null && m !== prev) { let d = m - prev; while (d > 12) d -= 12; while (d < -12) d += 12; out.push(d); } prev = m; }
    return out;
  }

  // ---------- index ----------
  // Entries come from either an .abc file (X: blocks) or a CSV with abc/name/type/mode columns.
  function buildIndex(text, onProgress) {
    const items = [], seqs = [];
    const add = (meta, body, key) => {
      try {
        const p = parseABC(body, key);
        if (p.notes.length < 8) return;
        const iv = intervals(p.notes);
        if (meta.id && items.length && items[items.length - 1].id === meta.id && items[items.length - 1].settings >= 2) return; // keep 2 settings per tune
        if (meta.id && items.length && items[items.length - 1].id === meta.id) items[items.length - 1].settings++;
        items.push({ id: meta.id || '', name: meta.name || 'Untitled', type: meta.type || '', key: key || '', meter: meta.meter || '', form: formFromSections(p.sections), first: p.notes[0], settings: 1 });
        seqs.push(Int8Array.from(iv));
      } catch (e) { /* skip unreadable tune */ }
    };
    const head = text.slice(0, 2000);
    if (/^\s*X:/m.test(head) && !/^[^\n]*,[^\n]*abc/i.test(head.split('\n')[0])) {
      // ABC file: split on X:
      const blocks = text.split(/^X:.*$/m);
      blocks.forEach((b, bi) => {
        const name = (b.match(/^T:(.*)$/m) || [])[1], key = (b.match(/^K:(.*)$/m) || [])[1] || 'C', type = (b.match(/^R:(.*)$/m) || [])[1], meter = (b.match(/^M:(.*)$/m) || [])[1];
        const ki = b.search(/^K:.*$/m); if (ki < 0) return;
        const body = b.slice(b.indexOf('\n', ki) + 1);
        add({ name: name && name.trim(), type: type && type.trim(), meter: meter && meter.trim() }, body, key.trim());
        if (onProgress && bi % 500 === 0) onProgress(bi / blocks.length);
      });
    } else {
      let cols = null, count = 0;
      const est = Math.max(1, text.length / 600);
      parseCSV(text, row => {
        if (!cols) { cols = {}; row.forEach((h, k) => cols[h.trim().toLowerCase()] = k); return; }
        const g = k => (cols[k] !== undefined ? row[cols[k]] : '') || '';
        const body = g('abc'); if (!body) return;
        const mode = g('mode') || g('key');
        add({ id: g('tune_id') || g('id'), name: g('name') || g('title'), type: g('type') || g('rhythm'), meter: g('meter') }, body, mode);
        if (onProgress && ++count % 1000 === 0) onProgress(Math.min(0.99, count / est));
      });
    }
    // pack
    let total = 0; for (const q of seqs) total += q.length;
    const all = new Int8Array(total), offs = new Uint32Array(seqs.length + 1);
    let o = 0; seqs.forEach((q, k) => { offs[k] = o; all.set(q, o); o += q.length; }); offs[seqs.length] = o;
    return { items, all, offs };
  }

  // ---------- matching ----------
  // Query intervals vs each tune: 3-gram prefilter, then local alignment that forgives
  // dropped or extra notes and intervals off by a semitone (common when humming).
  function match(index, query, opts) {
    opts = opts || {}; const top = opts.top || 10;
    const q = query, nq = q.length; if (nq < 4) return [];
    const { all, offs, items } = index, nt = items.length;
    const key3 = (a, b, c) => ((a + 12) * 625 + (b + 12) * 25 + (c + 12));
    const qgrams = new Set(); for (let k = 0; k + 2 < nq; k++) qgrams.add(key3(q[k], q[k + 1], q[k + 2]));
    const pre = new Float32Array(nt);
    for (let t = 0; t < nt; t++) {
      let hits = 0; const a = offs[t], b = offs[t + 1];
      for (let k = a; k + 2 < b; k++) if (qgrams.has(key3(all[k], all[k + 1], all[k + 2]))) hits++;
      pre[t] = hits;
    }
    const order = Array.from({ length: nt }, (_, t) => t).sort((x, y) => pre[y] - pre[x]).slice(0, Math.min(nt, opts.candidates || 600));
    const H = new Float32Array(nq + 1), Hp = new Float32Array(nq + 1);
    const sub = (x, y) => x === y ? 2 : Math.abs(x - y) === 1 ? 0.6 : (Math.sign(x) === Math.sign(y) && Math.abs(x - y) === 2 ? 0 : -1.2);
    const res = [];
    for (const t of order) {
      const a = offs[t], b = offs[t + 1]; let best = 0;
      Hp.fill(0);
      for (let k = a; k < b; k++) {
        const y = all[k]; H[0] = 0;
        for (let i = 1; i <= nq; i++) {
          let v = Hp[i - 1] + sub(q[i - 1], y);
          const up = Hp[i] - 1.4, left = H[i - 1] - 1.4;
          if (up > v) v = up; if (left > v) v = left; if (v < 0) v = 0;
          H[i] = v; if (v > best) best = v;
        }
        Hp.set(H);
      }
      res.push({ t, score: best / (2 * Math.min(nq, Math.max(8, b - a))) });
    }
    res.sort((x, y) => y.score - x.score);
    // one result per tune id or name
    const seen = new Set(), out = [];
    for (const r of res) { const it = items[r.t]; const k = it.id || it.name.toLowerCase(); if (seen.has(k)) continue; seen.add(k); out.push(Object.assign({ score: r.score }, it)); if (out.length >= top) break; }
    return out;
  }

  return { parseCSV, parseABC, keyAccidentals, formFromSections, intervals, buildIndex, match };
})();
if (typeof module !== 'undefined') module.exports = { TLT };

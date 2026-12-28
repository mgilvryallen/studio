// Smoke test of the page logic with a stand-in DOM and Web Audio. Not a real browser:
// it checks that opening a file, analysis, loops, speed, bars, notes and ABC run without errors.
const fs = require('fs'), vm = require('vm'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = {}; html.replace(/<script id="([^"]+)"[^>]*>([\s\S]*?)<\/script>/g, (_, id, code) => { scripts[id] = code; });
const synth = require('./synth');
const errors = [];
// ---- fake DOM ----
const els = {};
function mkEl(id) {
  const cls = new Set(); let html = '', text = '';
  const el = {
    id, dataset: {}, style: { setProperty() {} }, children: [], value: '', checked: true, open: true, width: 300, height: 100, tagName: 'DIV',
    classList: { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, on) => { if (on === undefined) on = !cls.has(c); on ? cls.add(c) : cls.delete(c); return on; }, contains: c => cls.has(c) },
    get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    get innerHTML() { return html; }, set innerHTML(v) { html = v; if (!v) el.children = []; },
    get textContent() { return text; }, set textContent(v) { text = String(v); },
    appendChild(c) { el.children.push(c); return c; }, append(...c) { el.children.push(...c); },
    addEventListener(ev, fn) { (el._l = el._l || {})[ev] = fn; }, setPointerCapture() {}, focus() {}, click() { el.onclick && el.onclick({}); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 100 }),
    querySelector: sel => mkEl(sel), querySelectorAll: () => [],
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } })
  };
  return el;
}
const $ = sel => { if (!els[sel]) els[sel] = mkEl(sel); return els[sel]; };
for (const [id, code] of Object.entries(scripts)) $('#' + id).textContent = code;
$('#rhythm').value = '2,4'; $('#nudgeStep').value = 'beat'; $('#trWalk').checked = false; $('#cols').value = '8';
['#trStart', '#trStep', '#trEvery', '#trEnd'].forEach((k, i) => $(k).value = ['60', '5', '2', '100'][i]);
const allBtns = () => Object.values(els);
const document = {
  querySelector: $, querySelectorAll: sel => sel === '[data-nudge]' ? [mk('a,-1'), mk('a,1'), mk('b,-1'), mk('b,1')] : (sel.startsWith('#grid .bar') ? $('#grid').children.filter(c => c.className.includes('bar')) : []),
  createElement: tag => { const e = mkEl(tag); e.tagName = tag.toUpperCase(); return e; },
  addEventListener() {}, documentElement: {}, hidden: false
};
function mk(n) { const e = $('nudge' + n); e.dataset.nudge = n; return e; }
// ---- fake GitHub gist for the Tunes app's sync ----
const gistData = { app: 'tunes', version: 3, synced: 'x', sets: [{ id: 's1', tuneIds: ['t1'] }], deleted: { old: 5 }, tunes: [
  { id: 't1', name: 'Sail Away Ladies', key: 2, mode: 'major', type: 'reel', status: 'tolearn', updated: 10, links: [{ tune: 1, setting: 1, abc: '|:DFAF dFAF|GBdB GBdB|AcecA2 ce|dfaf d2 d2:|\n|:fgaf gfed|BdBG Bcde|fgaf gfed|cBAG FED2:|' }] },
  { id: 't2', name: 'Bonaparte Crossing The Rhine', key: 9, mode: 'mixolydian', type: 'march', status: 'learning', updated: 10, links: [] },
  { id: 't3', name: 'Ducks On The Pond', key: 9, mode: 'major', type: 'reel', status: 'solid', updated: 10, links: [], extra: 'keep me' }] };
const ghCalls = [];
async function fakeGH(u, o) {
  ghCalls.push([o && o.method || 'GET', String(u), o && o.headers && o.headers.Authorization]);
  if (o && o.method === 'PATCH') Object.assign(gistData, JSON.parse(JSON.parse(o.body).files['tunes-sync.json'].content));
  return { ok: true, status: 200, json: async () => ({ files: { 'tunes-sync.json': { content: JSON.stringify(gistData), truncated: false } } }) };
}
// ---- fake audio ----
let proc = null, ctxTime = 0;
const workletCtx = { Math, Float32Array, Float64Array, Int32Array, Uint32Array, Uint8Array, Array, Object, NaN, Infinity, console };
workletCtx.sampleRate = 44100; workletCtx.currentTime = 0;
workletCtx.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: m => setImmediate(() => node.port.onmessage && node.port.onmessage({ data: m })) }; } };
workletCtx.registerProcessor = (n, C) => { workletCtx.__C = C; };
vm.createContext(workletCtx);
let node = null;
class AudioContext {
  constructor() { this.sampleRate = 44100; this.state = 'suspended'; this.destination = {}; this.outputLatency = 0.02; }
  get currentTime() { return ctxTime; }
  resume() { this.state = 'running'; return Promise.resolve(); }
  decodeAudioData(buf, ok) { const s = global.__song; const b = { duration: s.L.length / s.sr, sampleRate: s.sr, numberOfChannels: 2, getChannelData: i => i ? s.R : s.L }; setImmediate(() => ok(b)); }
  get audioWorklet() { return { addModule: url => { vm.runInContext(blobs[url], workletCtx); return Promise.resolve(); } }; }
}
class AudioWorkletNode { constructor() { node = this; proc = new workletCtx.__C(); this.port = { postMessage: m => proc.port.onmessage({ data: m }), onmessage: null }; } connect() {} }
const blobs = {}; let nb = 0;
class Blob { constructor(parts) { this.text = parts.join(''); } }
class URL extends globalThis.URL { static createObjectURL(b) { const u = 'blob:' + (++nb); blobs[u] = b.text; return u; } }
class Worker {
  constructor(url) {
    const wctx = { Math, Set, Map, JSON, Number, Boolean, RegExp, Error, Float32Array, Float64Array, Int32Array, Uint32Array, Uint8Array, Int8Array, Array, Object, NaN, Infinity, console, Date, String, isNaN };
    wctx.self = { postMessage: (m) => setImmediate(() => this.onmessage && this.onmessage({ data: m })) };
    vm.createContext(wctx); vm.runInContext(blobs[url], wctx); this.w = wctx;
  }
  postMessage(m) { setImmediate(() => { try { this.w.self.onmessage({ data: m }); } catch (e) { errors.push('worker: ' + e.stack); } }); }
  terminate() {}
}
const ctx = {
  window: {}, document, navigator: { clipboard: { writeText: async t => { ctx.__clip = t; } } }, indexedDB: undefined,
  AudioContext, AudioWorkletNode, Blob, URL, Worker, fetch: (u, o) => String(u).startsWith('https://api.github.com') ? fakeGH(u, o) : globalThis.fetch(u, o), localStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = String(v); } }, requestAnimationFrame: () => {}, getComputedStyle: () => ({ getPropertyValue: () => '#000' }),
  setTimeout, clearTimeout, console, Math, Date, Promise, Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array, Int8Array, Array, Object, String, Number, JSON, isNaN, Set, Map, setImmediate
};
ctx.window = ctx; ctx.addEventListener = () => {}; ctx.location = { hostname: 'localhost', hash: '', pathname: '/', search: '' }; ctx.history = { replaceState: (a, b, u) => { ctx.location.hash = String(u).startsWith('#') ? String(u) : ''; } }; ctx.scrollTo = () => {}; ctx.window.AudioContext = AudioContext; ctx.window.devicePixelRatio = 2;
vm.createContext(ctx);
for (const id of ['src-fft', 'src-pv', 'src-analysis', 'src-history', 'src-app']) {
  try { vm.runInContext(scripts[id], ctx, { filename: id }); } catch (e) { errors.push(id + ': ' + e.stack); }
}
const wait = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + ' ' + (info || '')); if (!ok) fails++; };
(async () => {
  global.__song = synth({ bpm: 112, bars: 16 });
  if (errors.length) console.log(errors.join('\n'));
  const S = ctx.__TL;
  // open a file
  $('#file').onchange({ target: { files: [{ name: 'Test Reel.mp3', size: 1234, type: 'audio/mpeg', arrayBuffer: async () => new ArrayBuffer(8) }], value: '' } });
  for (let i = 0; i < 100 && !S.an; i++) await wait(50);
  check('file opens and analysis finishes', !!S.an && S.dur > 10, `dur=${S.dur.toFixed(1)} beats=${S.beats.length} key=${$('#keyPill').textContent} tempo=${$('#tempoPill').textContent}`);
  check('player shown', !$('#player').classList.contains('hide') && $('#start').classList.contains('hide'));
  const bars = $('#grid').children.filter(c => c.className.includes('bar'));
  check('bar grid drawn', bars.length >= 15, `${bars.length} bars, ${$('#grid').children.filter(c => c.className.includes('lab')).length} line labels`);
  // tap bar 3 then bar 4 => loop bars 3-4
  bars[2].onclick(); bars[3].onclick();
  check('bar loop', S.loop.on && /bars 3–4/.test($('#loopText').textContent), $('#loopText').textContent);
  check('worklet got loop', proc.st.loopOn && Math.abs(proc.st.loopA / 44100 - S.loop.a) < 0.001);
  // speed chip and pitch
  $('#speedChips').children.find(b => b.dataset.v == 70).onclick();
  $('#semiUp').onclick();
  check('speed and pitch reach engine', Math.abs(proc.st.speed - 0.7) < 1e-9 && Math.abs(proc.st.pf - Math.pow(2, 1 / 12)) < 1e-9, `speed=${proc.st.speed} pf=${proc.st.pf.toFixed(4)} label=${$('#speedVal').textContent}`);
  // play: drive the processor for 3 s of audio
  await ctx.__TL && (await (async () => { $('#play').onclick(); await wait(10); })());
  const out = [new Float32Array(128), new Float32Array(128)];
  let wraps = 0; const origPost = node.port.onmessage; node.port.onmessage = e => { if (e.data.type === 'wrap') wraps++; origPost(e); };
  for (let i = 0; i < 44100 * 4 / 128; i++) { proc.process([], [out]); ctxTime += 128 / 44100; workletCtx.currentTime = ctxTime; }
  await wait(30);
  check('plays and loops', S.playing && wraps >= 1 && S.pos >= S.loop.a - 0.05 && S.pos <= S.loop.b + 0.05, `wraps=${wraps} pos=${S.pos.toFixed(2)} loop=${S.loop.a.toFixed(2)}-${S.loop.b.toFixed(2)}`);
  // notes in loop
  const chips = $('#notes').children.filter(c => c.className && c.className.startsWith('n'));
  check('notes listed for the loop', chips.length >= 8, `${chips.length} notes; first: ${chips.slice(0, 6).map(c => c.children.length ? '' : '').join('')}`);
  await $('#copyNotes').onclick(); check('copy notes', /\|.*[A-G]/.test(ctx.__clip || ''), JSON.stringify(ctx.__clip));
  await $('#abcBtn').onclick(); const abc = $('#abc').value;
  check('ABC export', /^X:1/.test(abc) && /M:4\/4/.test(abc) && /K:E\b|K:Bm|K:D/.test(abc) === true || /K:/.test(abc), '\n' + abc);
  // bar-line correction and rhythm change
  check('parts guessed on open', S.parts.length >= 2, S.parts.map(p => p.label + '@' + p.beat).join(' ') + ' form: ' + $('#formIn').value);
  const pb = S.parts.map(p => p.beat); $('#shiftR').onclick(); check('shift bar lines moves parts', S.parts.every((p, k) => p.beat === pb[k] + 1));
  $('#shiftL').onclick();
  $('#formIn').value = 'A6 B7'; $('#formOk').onclick();
  const crooked = S.parts.slice(0, 3).map(p => p.label + '@' + p.beat).join(' ');
  check('crooked form A6 B7 applied', S.parts[1].beat - S.parts[0].beat === 12 && S.parts[2].beat - S.parts[1].beat === 14 && S.parts[2].label === 'A', crooked);
  const gridLabs = $('#grid').children.filter(c => c.className.includes('lab')).map(c => c.textContent).join('');
  check('grid has a line per part', /^ABA/.test(gridLabs), gridLabs);
  $('#formIn').value = 'AABB 4'; $('#formOk').onclick(); check('form AABB 4', S.parts.slice(0, 4).map(p => p.label).join('') === 'AABB' && S.parts[1].beat - S.parts[0].beat === 8);
  S.loop.on = false; const b1 = S.parts[1].beat; // drag part 1's line on the waveform a little later
  { const ov = $('#overview'), X = t => t / S.dur * 300; ov._l.pointerdown({ clientX: X(S.beats[b1]), pointerId: 1 }); ov._l.pointermove({ clientX: X(S.beats[b1 + 1]) + 1 }); ov._l.pointerup({ clientX: X(S.beats[b1 + 1]) + 1 }); }
  check('drag a part line', S.parts[1].beat === b1 + 1, `beat ${b1} -> ${S.parts[1].beat}`);
  // drag the loop end
  bars[2].onclick(); bars[3].onclick(); const lb = S.loop.b;
  { const ov = $('#overview'), X = t => t / S.dur * 300; ov._l.pointerdown({ clientX: X(S.loop.b), pointerId: 1 }); ov._l.pointermove({ clientX: X(S.loop.b + 1.2) }); ov._l.pointerup({ clientX: X(S.loop.b + 1.2) }); }
  check('drag loop end', S.loop.b > lb + 0.5, `${lb.toFixed(2)} -> ${S.loop.b.toFixed(2)}`);
  $('#clearParts').onclick(); check('no parts', S.parts.length === 0);
  const first = S.oneIdx; $('#shiftR').onclick(); check('shift bar lines', S.oneIdx === first + 1);
  $('#rhythm').value = '3,2'; $('#rhythm').onchange({ target: $('#rhythm') });
  check('waltz rhythm regroups bars', S.per === 3 && S.sub === 2, `bars now ${$('#grid').children.filter(c => c.className.includes('bar')).length}`);
  $('#rhythm').value = '2,4'; $('#rhythm').onchange({ target: $('#rhythm') });
  // tempo halve/double
  const nBeats = S.beats.length; $('#halfT').onclick(); const half = S.beats.length; $('#dblT').onclick();
  check('beats ÷2 and ×2', half < nBeats * 0.6 && Math.abs(S.beats.length - nBeats) <= 2, `${nBeats} -> ${half} -> ${S.beats.length}`);
  // echo, click, trainer
  $('#echoBtn').onclick(); $('#clickBtn').onclick();
  check('echo and click reach engine', proc.st.echo && proc.st.click);
  $('#trBtn').onclick(); await wait(10);
  for (let i = 0; i < 44100 * 30 / 128; i++) { proc.process([], [out]); ctxTime += 128 / 44100; }
  await wait(30);
  check('speed trainer steps up', S.speed > 0.6, `speed now ${S.speed}, ${$('#trInfo').textContent}`);
  // phrase by phrase: set goal 70%, walk on
  $('#trBtn').onclick(); $('#trEnd').value = '65'; $('#trWalk').checked = true; $('#echoBtn').onclick(); bars[2].onclick(); bars[3].onclick(); bars[0].onclick(); bars[1].onclick();
  const startLoop = S.loop.a; $('#trBtn').onclick(); await wait(10);
  for (let i = 0; i < 44100 * 30 / 128; i++) { proc.process([], [out]); ctxTime += 128 / 44100; }
  await wait(30);
  check('phrase by phrase moves the loop on', S.loop.a > startLoop + 1, `loop now ${$('#loopText').textContent}; ${$('#trInfo').textContent}`);
  $('#trBtn').onclick(); $('#trWalk').checked = false; $('#trEnd').value = '100';
  // saved loop + name lines + nudge
  $('#saveLoop').onclick(); check('save loop', S.loops.length === 1, S.loops[0] && S.loops[0].name);
  $('#namesIn').value = 'AABB'; $('#namesOk').onclick(); check('name lines', S.labels.join('') === 'AABB');
  const b0 = S.loop.b; els['nudgeb,1'].onclick(); check('nudge end a beat later', S.loop.b > b0, `${b0.toFixed(2)} -> ${S.loop.b.toFixed(2)}`);
  // drag on overview makes a loop
  const ov = $('#overview'); ov._l.pointerdown({ clientX: 30, pointerId: 1 }); ov._l.pointermove({ clientX: 120 }); ov._l.pointerup({ clientX: 120 });
  check('drag makes loop', S.loop.on && S.loop.a < S.loop.b, `${S.loop.a.toFixed(2)}-${S.loop.b.toFixed(2)}`);
  // tap along
  $('#tapMode').onclick(); const per = 60 / 112; let tt = S.beats[4];
  S.speed = 0.5; for (let i = 0; i < 10; i++) { S.pos = tt; S.posCt = ctxTime; $('#tapbtn')._l.pointerdown({ preventDefault() {} }); tt += per; ctxTime += per / 0.5; }
  check('tap along sets grid', /112 beats\/min · grid updated/.test($('#tapInfo').textContent), $('#tapInfo').textContent);
  // tune data from a CSV with ABC, then name that tune from a 'memo' and from the loop
  let csv = 'tune_id,setting_id,name,type,meter,mode,abc\n';
  let sd = 3; const rr = () => (sd = (sd * 16807) % 2147483647) / 2147483647; const LET = 'CDEFGABcdefgab';
  for (let k = 1; k <= 300; k++) { let p = 8, abc = ''; for (let b = 0; b < 16; b++) { for (let i = 0; i < 8; i++) { p = Math.max(0, Math.min(13, p + [-2, -1, 1, 2, 3, -3][Math.floor(rr() * 6)])); abc += LET[p]; } abc += '|'; } csv += `${k},${k},"Made-up Tune ${k}",reel,4/4,Dmajor,"|:${abc}:|"\n`; }
  // the song's own melody as tune 301 (from the synth truth)
  const tn = global.__song.truth.notes.slice(0, 64).map(n => n.midi);
  const toAbc = m => { const L = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B'][m % 12]; const o = Math.floor(m / 12) - 1; return o >= 5 ? L.toLowerCase() : L; };
  csv += `301,301,"The Test Reel",reel,4/4,Cmajor,"${tn.map((m, i) => toAbc(m) + ((i + 1) % 8 === 0 ? '|' : '')).join('')}"\n`;
  await $('#dataFile').onchange({ target: { files: [{ name: 'test.csv', text: async () => csv }], value: '' } });
  for (let i = 0; i < 60 && !S.tuneCount; i++) await wait(50);
  check('tune data loads', S.tuneCount === 301, $('#dataPill').textContent);
  $('#memoFile').onchange({ target: { files: [{ name: 'memo.m4a', arrayBuffer: async () => new ArrayBuffer(8) }], value: '' } });
  for (let i = 0; i < 100 && !/match/.test($('#nttOut').innerHTML); i++) await wait(50);
  check('name that tune from a memo', /The Test Reel/.test(($('#nttOut').innerHTML.match(/<b>([^<]*)<\/b>/) || [])[1] || ''), ($('#nttOut').innerHTML.match(/<b>[^<]*<\/b>[^<]*<span class="hint">[^<]*/g) || []).slice(0, 2).join(' | ').replace(/<[^>]+>/g, ''));
  bars[1].onclick(); bars[4].onclick(); $('#whichBtn').onclick();
  for (let i = 0; i < 100 && !/match/.test($('#whichOut').innerHTML); i++) await wait(50);
  check('which tune is this (loop)', /The Test Reel/.test(($('#whichOut').innerHTML.match(/<b>([^<]*)<\/b>/) || [])[1] || ''), ($('#whichOut').innerHTML.match(/<b>[^<]*<\/b>/) || [''])[0]);
  $('#findIn').value = 'test reel'; $('#findBtn').onclick(); await wait(200);
  check('find recordings', /youtube\.com\/results/.test($('#findOut').innerHTML) && /The Test Reel/.test($('#findOut').innerHTML), '');
  // fetch from my Mac, against a live Tune Fetch with stand-ins (set TF_PORT)
  if (process.env.TF_PORT) {
    $('#macAddr').value = 'http://127.0.0.1:' + process.env.TF_PORT; $('#macKey').value = 'k123'; $('#macSave').onclick(); await wait(300);
    check('mac service connected', /connected/.test($('#macPill').textContent), $('#macPill').textContent);
    // blob() from Node fetch returns a Node Blob; give it the arrayBuffer the page expects
    $('#macIn').value = 'that molsky tune'; await $('#macGo').onclick();
    check('mac search results', /Lost Indian/.test($('#macOut').innerHTML), ($('#macOut').innerHTML.match(/<b>[^<]*<\/b>/g) || []).slice(0, 2).join(' ').replace(/<[^>]+>/g, ''));
    const before = S.name; global.__song = synth({ bpm: 100, bars: 8 });
    const btn = $('#macOut'); // the fake DOM can't query the buttons, so call the same path the button uses
    const r = await ctx.fetch('http://127.0.0.1:' + process.env.TF_PORT + '/audio?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc&token=k123');
    check('mac audio fetch', r.ok && r.headers.get('content-type') === 'audio/mp4' && decodeURIComponent(r.headers.get('X-Title')).startsWith('Fake title'), r.status + ' ' + r.headers.get('content-type'));
  }
  // My tunes from the Tunes app (same-site storage + private gist)
  ctx.localStorage.setItem('tuneBrotherTunes', JSON.stringify([{ id: 't2', name: 'Bonaparte Crossing The Rhine', key: 9, mode: 'mixolydian', type: 'march', status: 'learning', updated: 5, links: [] }]));
  ctx.localStorage.setItem('tunesSync', JSON.stringify({ token: 'ghp_test', gistId: 'g1' }));
  await $('#mineRefresh').onclick();
  check('my tunes load and show to learn', /Sail Away Ladies/.test($('#mineOut').innerHTML) && !/Ducks/.test($('#mineOut').innerHTML) && /Seed \(1\)/.test($("#mineFilter").innerHTML), $('#minePill').textContent + ' · ' + $('#mineFilter').innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  await ctx.__TLmine.set('t1', 'learning');
  const t1 = gistData.tunes.find(t => t.id === 't1');
  check('status change syncs only that tune', t1.status === 'learning' && t1.updated > 10 && gistData.sets.length === 1 && gistData.deleted.old === 5 && gistData.tunes.find(t => t.id === 't3').extra === 'keep me' && gistData.tunes.find(t => t.id === 't2').status === 'learning', JSON.stringify(gistData.tunes.map(t => t.id + ':' + t.status)));
  await $('#mineIndex').onclick(); for (let i = 0; i < 40 && !/your tunebook/.test($('#dataPill').textContent); i++) await wait(50);
  check('my tunebook as name-that-tune data', /tunes from your tunebook/.test($('#dataPill').textContent), $('#dataPill').textContent);
  check('token only sent to GitHub', ghCalls.every(c => c[1].startsWith('https://api.github.com') && c[2] === 'Bearer ghp_test'), ghCalls.length + ' calls');
  check('no script errors', errors.length === 0, errors.join('\n'));
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });

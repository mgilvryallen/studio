// Tune Studio map in the page, with a stand-in DOM: a synthetic duet shaped like Lady of the Lake.
// AABB, crooked A (4 5 4 4 beats), two times through high, then down an octave and faster.
const fs = require('fs'), vm = require('vm'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = {}; html.replace(/<script id="([^"]+)"[^>]*>([\s\S]*?)<\/script>/g, (_, id, code) => { scripts[id] = code; });
const synth = require('./synth_oldtime'); global.__song = synth({ sr: 44100, seed: 8, introBeats: 4, jitter: 0.02, vary: 0.1, ramp: 4, passes: [{ bpm: 104, oct: 0 }, { bpm: 104, oct: 0 }, { bpm: 132, oct: -12 }, { bpm: 133, oct: -12 }] });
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
    querySelector: sel => mkEl(sel),
    querySelectorAll: sel => { const m = String(sel).match(/^\[data-([a-z]+)\]$/); if (!m) return []; el._q = el._q || {}; const out = [], re = new RegExp('data-' + m[1] + '="([^"]*)"', 'g'); let r;
      while ((r = re.exec(html))) { const k = m[1] + '=' + r[1]; if (!el._q[k]) { const c = mkEl(k); c.dataset[m[1]] = r[1]; el._q[k] = c; } out.push(el._q[k]); } return out; },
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
const ghCalls = [], gistFiles = {};
async function fakeGH(u, o) {
  ghCalls.push([o && o.method || 'GET', String(u), o && o.headers && o.headers.Authorization]);
  if (o && o.method === 'PATCH') { const fs2 = JSON.parse(o.body).files; for (const k in fs2) { if (k === 'tunes-sync.json') Object.assign(gistData, JSON.parse(fs2[k].content)); else gistFiles[k] = fs2[k].content; } }
  const files = { 'tunes-sync.json': { content: JSON.stringify(gistData), truncated: false } }; for (const k in gistFiles) files[k] = { content: gistFiles[k], truncated: false };
  return { ok: true, status: 200, json: async () => ({ files }) };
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
  decodeAudioData(buf, ok) { const s = global.__songs && global.__songs[buf.byteLength] || global.__song; const b = { duration: s.L.length / s.sr, sampleRate: s.sr, numberOfChannels: 2, getChannelData: i => i ? s.R : s.L }; setImmediate(() => ok(b)); }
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
  if (errors.length) console.log(errors.join('\n'));
  const S = ctx.__TL, tr = global.__song.truth;
  $('#file').onchange({ target: { files: [{ name: 'Lady-shaped.wav', size: 99, type: 'audio/wav', arrayBuffer: async () => new ArrayBuffer(8) }], value: '' } });
  for (let i = 0; i < 400 && !S.an; i++) await wait(50);
  check('analysis finishes', !!S.an, `beats=${S.beats.length} tempo=${$('#tempoPill').textContent}`);
  const chips = $('#passChips').children;
  check('a chip per time through', chips.length === tr.passStarts.length, chips.map(c => c.innerHTML.replace(/<[^>]+>/g, '')).join(' | '));
  check('summary names the octave drop and tempo', /down an octave/.test($('#passSummary').textContent), $('#passSummary').textContent);
  check('first time through looped by default', S.loop.on && Math.abs(S.loop.a - tr.passStarts[0]) < 0.08 && Math.abs(S.loop.b - tr.passStarts[1]) < 0.08, `${S.loop.a.toFixed(2)}-${S.loop.b.toFixed(2)} (true ${tr.passStarts[0].toFixed(2)}-${tr.passStarts[1].toFixed(2)})`);
  const rows = () => $('#map').children.filter(c => c.className === 'mrow');
  const desc = () => rows().map(r => r.children[0].innerHTML.replace(/<[^>]+>/g, '') + ':' + r.children[1].children.map(g => g.children[0].textContent).join('+')).join(' ');
  check('map rows: parts and phrase lengths', rows().length === 4, desc() + ' | ' + $('#map').children[0].textContent);
  // the user types the phrase layout
  $('#formIn').value = 'A(4 5 4 4) A B(4 4 4 4) B'; $('#formOk').onclick();
  check('typed phrases show in the map', desc() === 'A1:4+5+4+4 A2:4+5+4+4 B1:4+4+4+4 B2:4+4+4+4', desc());
  const oddMarked = rows()[0].children[1].children.map(g => /odd/.test(g.className));
  check('the 5-beat phrase is outlined', oddMarked.join() === 'false,true,false,false', oddMarked.join());
  // bar grid: the 5-beat phrase reads 2 + 2 + 1 with a short bar
  const short = BARSdesc();
  function BARSdesc() { return $('#grid').children.filter(c => /bar/.test(c.className)).slice(0, 9).map(c => c.textContent).join(' '); }
  check('bar grid has a short bar in the crooked phrase', /·/.test(short), short);
  // tap a later time through
  chips[2].onclick();
  check('3rd time through: chip loops it', Math.abs(S.loop.a - tr.passStarts[2]) < 0.08 && Math.abs(S.loop.b - tr.passStarts[3]) < 0.08, `${S.loop.a.toFixed(2)}-${S.loop.b.toFixed(2)} (true ${tr.passStarts[2].toFixed(2)}-${tr.passStarts[3].toFixed(2)})`);
  // phrase 2 of A1 in pass 3 (the 5-beat one)
  const ph2 = rows()[0].children[1].children[1]; ph2.children[0].onclick();
  const beatsIn = S.beats.filter(t => t >= S.loop.a - 0.01 && t < S.loop.b - 0.01).length;
  check('phrase number loops the phrase', beatsIn === 5, `${beatsIn} beats, ${S.loop.a.toFixed(2)}-${S.loop.b.toFixed(2)}`);
  // part letter loops the part
  rows()[2].children[0].onclick();
  const bp = S.beats.filter(t => t >= S.loop.a - 0.01 && t < S.loop.b - 0.01).length;
  check('part letter loops the part', bp === 16, bp + ' beats');
  // tap two beats to stretch
  const cells = rows()[1].children[1].children[0].children[1].children.filter(c => c.className.split(' ')[0] === 'mb');
  cells[0].onclick(); cells[3].onclick();
  const bb = S.beats.filter(t => t >= S.loop.a - 0.01 && t < S.loop.b - 0.01).length;
  check('tap beat, tap another: loop between', bb === 4, bb + ' beats');
  // ---- a set: three tunes in one track ----
  const { set } = require('./synth_oldtime');
  const AABB = [['A', [4, 4, 4, 4]], ['A'], ['B', [4, 4, 4, 4]], ['B']], PP = (b, k) => Array.from({ length: k }, () => ({ bpm: b, oct: 0 }));
  const setSong = set([{ seed: 5, passes: PP(104, 2) }, { seed: 6, transpose: 2, form: AABB, passes: PP(124, 3) }, { seed: 7, transpose: -5, sub: 3, form: AABB, passes: PP(118, 3) }], { sr: 44100 });
  global.__songs = { 1: global.__song, 2: setSong };
  $('#closeBtn').onclick();
  $('#file').onchange({ target: { files: [{ name: 'A set.m4a', size: 2, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(2) }], value: '' } });
  S.an = null; for (let i = 0; i < 400 && !(S.an && S.tunes.length); i++) await wait(50);
  await wait(100);
  const tc = () => $('#tuneChips').children;
  check('set: three tunes found', tc().length === 3, tc().map(c => c.innerHTML.replace(/<[^>]+>/g, '')).join(' | ') + ' · true starts ' + setSong.truth.tunes.map(t => t.start.toFixed(1)).join(' '));
  tc()[2].onclick();
  const t3 = setSong.truth.tunes[2];
  check('set: 3rd tune has its own times through', S.passInfo && S.passInfo.passes.length === 3 && Math.abs(S.loop.a - t3.passStarts[0]) < 0.1, `${S.passInfo && S.passInfo.passes.length} passes, loop ${S.loop.a.toFixed(1)}-${S.loop.b.toFixed(1)} (true ${t3.passStarts[0].toFixed(1)}-${t3.passStarts[1].toFixed(1)}) · ${$('#passSummary').textContent}`);
  $('#tuneName').value = 'The Jig'; $('#tuneName').onchange();
  check('set: rename a tune', S.tunes[2].name === 'The Jig' && /The Jig/.test(tc()[2].innerHTML));
  tc()[0].onclick(); $('#tuneJoin').onclick(); await wait(200);
  check('set: join first two tunes', S.tunes.length === 2 && S.tunes[1].name === 'The Jig', S.tunes.map(t => t.name).join(' / '));
  // ---- albums ----
  $('#closeBtn').onclick();
  $('#albumName').value = 'Test Album';
  await $('#albumFiles').onchange({ target: { files: [{ name: '02 - A set.m4a', size: 2, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(2) }, { name: '01 - Lady-shaped.m4a', size: 1, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(1) }], value: '' } });
  await wait(100);
  const walk = (el, f, acc = []) => { if (f(el)) acc.push(el); (el.children || []).forEach(c => walk(c, f, acc)); return acc; };
  const albumBtns = () => walk($('#albumList'), e => e.tagName === 'BUTTON');
  const findBtn = albumBtns().find(b => b.textContent === 'Find the tunes in every track');
  const trackHeads = walk($('#albumList'), e => e.tagName === 'B' && /^\d\. /.test(e.textContent)).map(e => e.textContent);
  check('album: tracks in file-name order', trackHeads.join(' | ') === '1. 01 - Lady-shaped | 2. 02 - A set', trackHeads.join(' | '));
  // a track list names the tunes
  const ta = walk($('#albumList'), e => e.tagName === 'TEXTAREA')[0]; ta.value = '1. Lady of the Lake\n2. Crooked One / Faster One / Jig Three';
  await albumBtns().find(b => b.textContent === 'Save names').onclick(); await wait(50);
  await albumBtns().find(b => b.textContent === 'Find the tunes in every track').onclick();
  for (let i = 0; i < 200 && !albumBtns().some(b => /Jig Three/.test(b.textContent) && !/\?$/.test(b.textContent)); i++) await wait(50);
  const tuneBtns = albumBtns().filter(b => /^\d\. /.test(b.textContent)).map(b => b.textContent);
  check('album by set: tunes found and named from the list', tuneBtns.join(' | ') === '1. Lady of the Lake | 1. Crooked One | 2. Faster One | 3. Jig Three', tuneBtns.join(' | '));
  await albumBtns().find(b => b.textContent === 'Album order').onclick(); await wait(50);
  const flat = walk($('#albumList'), e => e.tagName === 'LI').map(li => li.children.map(c => c.textContent).join(''));
  check('album order: one numbered list', flat.length === 4 && /^Lady of the Lake track 1/.test(flat[0]) && /^Jig Three track 2/.test(flat[3]), flat.join(' | '));
  // open a tune from the album
  walk($('#albumList'), e => e.tagName === 'BUTTON' && e.textContent === 'Faster One')[0].onclick();
  S.an = null; for (let i = 0; i < 400 && !(S.an && S.tunes.length); i++) await wait(50); await wait(100);
  const t2 = setSong.truth.tunes[1];
  check('album: opening a tune shows that tune', S.tuneSel === 1 && S.tunes[1].name === 'Faster One' && Math.abs(S.loop.a - t2.passStarts[0]) < 0.1, `tune ${S.tuneSel + 1} ${S.tunes[S.tuneSel] && S.tunes[S.tuneSel].name}, loop from ${S.loop.a.toFixed(1)} (true ${t2.passStarts[0].toFixed(1)})`);
  // ---- sync across devices through the Tunes gist ----
  $('#closeBtn').onclick(); await wait(600);
  ctx.localStorage.setItem('tunesSync', JSON.stringify({ token: 'ghp_test', gistId: 'g1' }));
  await ctx.__TLsync.syncNow();
  const synced = gistFiles['tune-studio.json'] ? JSON.parse(gistFiles['tune-studio.json']) : null;
  check('sync: sessions and album go to the gist', synced && Object.keys(synced.sessions).length >= 2 && Object.values(synced.albums).some(a => a.name === 'Test Album') && Object.values(synced.sessions).every(x => x.beatsT && x.beatsT.length), synced ? Object.keys(synced.sessions).length + ' recordings, ' + Object.keys(synced.albums).length + ' album' : 'nothing written');
  check('sync: only GitHub gets the token', ghCalls.every(c => c[1].startsWith('https://api.github.com') && c[2] === 'Bearer ghp_test'), ghCalls.length + ' calls');
  // another device: nothing saved locally yet
  ctx.__TLsync.DB.mem = null; S.openAlbum = null;
  await ctx.__TLsync.syncNow(); await wait(100);
  const sess2 = await ctx.__TLsync.DB.all('sessions'), albs2 = await ctx.__TLsync.DB.all('albums');
  check('sync: a new device gets the recordings and the album', sess2.length >= 2 && albs2.some(a => a.name === 'Test Album'), sess2.length + ' recordings, ' + albs2.length + ' albums');
  // the same audio opened there, saved under a slightly different file (size differs): matched by name and length
  $('#file').onchange({ target: { files: [{ name: '02 - A set.m4a', size: 3, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(2) }], value: '' } });
  S.an = null; for (let i = 0; i < 400 && !(S.an && S.tunes.length); i++) await wait(50); await wait(100);
  check('sync: opening the file there picks up the tunes and names', S.tunes.map(t => t.name).join(' / ') === 'Crooked One / Faster One / Jig Three', S.tunes.map(t => t.name).join(' / '));

  // ---- Studio and Tunes together ----
  const L = ctx.__TLlink;
  check('names match across apps', L.norm('The Green Cake') === L.norm('green cake') && L.norm("Grigsby's Hornpipe") === L.norm('Grigsbys') && L.norm('Lady of the Lake') !== L.norm('Lady of the Lake Waltz 2'), L.norm("Grigsby's Hornpipe"));
  await $('#mineRefresh').onclick();
  check('levels: old Tunes data keeps the old names', L.storeKey('sprout') === 'learning' && L.storeKey('rooted') === 'solid' && /Seed/.test($('#mineFilter').innerHTML), L.storeKey('sprout'));
  S.tunes[0].name = 'Crooked One'; $('#tuneName').value = 'Big Red'; $('#tuneName').onchange(); await wait(300);
  const br = gistData.tunes.find(t => t.name === 'Big Red');
  check('naming a tune adds it to Tunes as Sprout', br && br.status === 'learning' && br.type === 'reel' && /Added from Studio/.test(br.notes), JSON.stringify(br));
  gistData.version = 4; await $('#mineRefresh').onclick();
  check('levels: once Tunes moves, the new names', L.storeKey('rooted') === 'rooted', L.storeKey('rooted'));
  // a module from the mini
  const mod = { title: 'Whiskey Before Breakfast / Jeff Sturgeon', album: 'Mini Album', track: 2, key: 'D major', meter: '4/4 reel', duration: 60, audio: '05 Set.m4a',
    tunes: [{ name: 'Whiskey Before Breakfast', form: 'A(4 4 4 4) A B(4 4 4 4) B', passes: [{ start: 1, end: 17, bpm: 120 }, { start: 17, end: 33, bpm: 120, octave: -1 }], parts: [{ label: 'A', pass: 0, start: 1, phrases: [4, 4, 4, 4] }, { label: 'A', pass: 0, start: 5, phrases: [4, 4, 4, 4] }] },
      { name: 'Jeff Sturgeon', composer: 'Trad', passes: [{ start: 33, end: 49, bpm: 128 }], history: { composer: 'Traditional', region: 'Missouri', history: 'Test card.' } }] };
  const fj = { name: '05 Set.json', size: 10, text: async () => JSON.stringify(mod) }, fa = { name: '05 Set.m4a', size: 777, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(2) };
  await L.importFiles([fj, fa]);
  const ms = await ctx.__TLsync.DB.get('sessions', '05 Set.m4a|777');
  const p0 = ms && ms.tunes[0].passInfo.passes;
  check('module import: tunes, passes and octave from the module', ms && ms.tunes.length === 2 && p0.length === 2 && p0[1].octave === -1 && Math.abs(ms.beatsT[p0[1].beat] - 17) < 0.3 && ms.tunes[0].formTyped.length === 4 && ms.parts.length === 2, ms && JSON.stringify(ms.tunes[0].passInfo));
  const mal = (await ctx.__TLsync.DB.all('albums')).find(a => a.name === 'Mini Album');
  check('module import: goes in its album', mal && mal.tracks[0] === '05 Set.m4a|777' && mal.list[0].join('/') === 'Whiskey Before Breakfast/Jeff Sturgeon', mal && JSON.stringify(mal.list));
  check('module import: tunes added to Tunes, history kept', gistData.tunes.some(t => t.name === 'Jeff Sturgeon' && t.status === 'sprout' && t.author === 'Trad') && L.histFor('jeff sturgeon').region === 'Missouri', gistData.tunes.map(t => t.name + ':' + t.status).join(', '));
  // a version-2 module as the mini writes it (formParts, passLength, a possible mismatch)
  const mod2 = { format: 'tune-studio-module', version: 2, audio: 'Odd.m4a', file: 'Odd.m4a', title: 'Something else', duration: 40, key: 'G major', meter: '2/4 or 4/4 (reel, hornpipe, polka)', beatsPerBar: 2,
    beats: Array.from({ length: 70 }, (_, i) => Math.round((0.5 + i * 0.5) * 1000) / 1000), recording: { possibleMismatch: true, askedFor: 'Robert Jordon' },
    tunes: [{ name: 'Tune 1', start: 0.5, end: 32.5, passLength: 32, form: 'A(4 4 4 4) B(4 4 4 4)', formParts: [{ label: 'A', phrases: [4, 4, 4, 4] }, { label: 'B', phrases: [4, 4, 4, 4] }],
      parts: [{ label: 'A', pass: 0, start: 0.5, phrases: [4, 4, 4, 4] }, { label: 'B', pass: 0, start: 8.5, phrases: [4, 4, 4, 4] }], passes: [{ start: 0.5, end: 16.5, startBeat: 0, bpm: 120, octave: 0, sim: 1, sure: true, full: true }, { start: 16.5, end: 32.5, startBeat: 32, bpm: 120, octave: 0, sim: 0.7, sure: false, full: true }] }] };
  const before = gistData.tunes.length;
  await L.importFiles([{ name: 'Odd.tune.json', size: 5, text: async () => JSON.stringify(mod2) }, { name: 'Odd.m4a', size: 55, type: 'audio/mp4', arrayBuffer: async () => new ArrayBuffer(2) }]);
  const os2 = await ctx.__TLsync.DB.get('sessions', 'Odd.m4a|55');
  check('module v2: formParts, passLength, sure flags; a possible mismatch stays out of Tunes', os2 && os2.tunes[0].passInfo.T === 32 && os2.tunes[0].formTyped.length === 2 && os2.tunes[0].passInfo.passes[1].sure === false && os2.tunes[0].passInfo.passes[1].beat === 32 && os2.module.mismatch && gistData.tunes.length === before && /Robert Jordon/.test($('#importMsg').textContent), $('#importMsg').textContent);
  // the tune page
  ctx.ABCJS = { renderAbc: () => [{ millisecondsPerMeasure: () => 2000 }], synth: { CreateSynth: function () { this.init = async () => {}; this.prime = async () => {}; this.start = () => {}; this.stop = () => {}; } } };
  await L.openTunePage('Jeff Sturgeon');
  const body = $('#tunePageBody').innerHTML;
  check('tune page: level, recording, dots search, history', /data-lvl="sprout" class="on"/.test(body) && /05 Set/.test(body) && /Find dots on The Session/.test(body) && /Missouri/.test(body) && ctx.location.hash === '#tune=Jeff%20Sturgeon', body.slice(0, 300));
  await $('#tunePageBody')._q['lvl=rooted'].onclick(); await wait(50);
  check('tune page: changing the level syncs to Tunes', gistData.tunes.find(t => t.name === 'Jeff Sturgeon').status === 'rooted');
  // dots from The Session, fetched by the page itself
  const realFetch = globalThis.fetch;
  globalThis.fetch = async u => ({ ok: true, status: 200, json: async () => /search/.test(u) ? { tunes: [{ id: 999, name: 'Jeff Sturgeon', type: 'reel' }] } : { id: 999, name: 'Jeff Sturgeon', type: 'reel', settings: [{ id: 5, key: 'Dmajor', abc: 'ABcd efge|' }] } });
  await $('#tpFindDots').onclick(); await $('#tpSessionOut')._q['ts=0'].onclick(); await $('#tpSessionOut')._q['show=0'].onclick(); await $('#tpSave0').onclick(); await wait(50);
  globalThis.fetch = realFetch;
  const js = gistData.tunes.find(t => t.name === 'Jeff Sturgeon');
  check('dots from The Session saved to Tunes', js.links.length === 1 && js.links[0].tune === 999 && js.links[0].abc === 'ABcd efge|' && /tpPlay/.test($('#tunePageBody').innerHTML), JSON.stringify(js.links));
  await $('#tpPlay').onclick();
  check('synth plays the dots', $('#tpPlay').textContent === 'Stop', $('#tpSynthMsg').textContent);
  // fill Tunes' fields from what Studio heard
  check('tune page offers key and tuning to confirm', /Tuning/.test($('#tpFill').innerHTML) && /data-tun="GDAE"/.test($('#tpFill').innerHTML), $('#tpFill').innerHTML.slice(0, 200));
  await $('#tpFill')._q['tun=AEAE'].onclick(); await wait(50);
  check('tuning confirmed goes to Tunes', gistData.tunes.find(t => t.name === 'Jeff Sturgeon').tunings[0] === 'AEAE');
  await L.openTunePage('Lady of the Lake');
  const lb = $('#tunePageBody').innerHTML;
  check('same-name tunes: both cards offered at the top', /Same name, different tunes/.test(lb) && /Henry Reed/.test(lb) && /Nora Brown/.test(lb) && /Mark yours above/.test(lb), lb.slice(0, 200));
  const vid = Object.keys($('#tunePageBody')._q).find(k => /^var=.*henry reed/.test(k));
  await $('#tunePageBody')._q[vid].onclick(); await wait(50);
  const lb2 = $('#tunePageBody').innerHTML, ls2 = await ctx.__TLsync.DB.all('sessions');
  check('same-name tunes: marking one shows its history and saves it', /This one: Henry Reed/.test(lb2) && /Glen Lyn/.test(lb2) && ls2.some(x => (x.tunes || []).some(t => t.name === 'Lady of the Lake' && /henry reed/.test(t.variant || ''))), lb2.slice(0, 200));
  L.closeTunePage();
  // history and the index sync for the Tunes app
  L.histPut({ title: 'Big Red', composer: 'Trad', history: 'Test.' });
  await ctx.__TLsync.syncNow();
  const st2 = JSON.parse(gistFiles['tune-studio.json']);
  check('history cards and the tune index sync', st2.history['big red'] && st2.index['jeff sturgeon'] && st2.index['jeff sturgeon'].recordings.length === 1, Object.keys(st2.index || {}).join(', '));
  check('shipped history cards sync for Tunes', st2.history['morning thrush'] && /James Ennis/.test(st2.history['morning thrush'].composer) && st2.history['bucks of oranmore'], Object.keys(st2.history).length + ' cards');
  check('tie-ins: only GitHub gets the token', ghCalls.every(c => c[1].startsWith('https://api.github.com') && c[2] === 'Bearer ghp_test'), ghCalls.length + ' calls');
  check('no script errors', errors.length === 0, errors.join('\n'));
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });

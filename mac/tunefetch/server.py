#!/usr/bin/env python3
"""Tune Fetch: a small service for the Mac mini that finds recordings and hands their audio to Tutor.

The phone page sends a request (a link, a tune / artist / album name, or something vague).
The local model (Ollama) turns vague requests into search queries, yt-dlp and the Internet Archive
find candidates, and on a pick the audio is downloaded, converted to m4a and streamed back.

Standard library only. Needs: yt-dlp and ffmpeg on PATH (Homebrew), optionally Ollama; Node for Tune Studio jobs.
Tune Studio: GET /studio?q=... (or POST JSON {q, title, artist, composer, tunes}) queues a job that searches, picks,
downloads, runs studio-cli.js and files <name>.m4a + <name>.tune.json in iCloud Drive/Tune Studio; GET /jobs or
jobs.json in that folder shows progress. Same key as the other routes.
Meant to sit behind `tailscale serve` so only your own devices can reach it.
For personal practice copies only; downloading from YouTube is against YouTube's terms.
"""
import hashlib, json, os, re, shutil, subprocess, sys, threading, time, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME = os.path.expanduser('~')
CONF_DIR = os.environ.get('TUNEFETCH_DIR', os.path.join(HOME, 'Library', 'Application Support', 'TuneFetch'))
CONF_PATH = os.path.join(CONF_DIR, 'config.json')
DEFAULTS = {
    'port': 8765, 'host': '127.0.0.1', 'token': '',
    'ollama': 'http://127.0.0.1:11434', 'model': 'qwen3:14b',
    'cache_dir': os.path.join(CONF_DIR, 'cache'), 'cache_max_mb': 3000,
    'save_dir': '',  # optional: also keep a copy here, e.g. iCloud Drive/Tutor
    'max_minutes': 30,
    # Tune Studio: each studio request ends here as <name>.m4a + <name>.tune.json, plus jobs.json and index.json
    'studio_dir': os.path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Tune Studio'),
    'studio_cli': os.path.join(CONF_DIR, 'studio-cli.js')
}

def load_conf():
    c = dict(DEFAULTS)
    try:
        with open(CONF_PATH) as f: c.update(json.load(f))
    except FileNotFoundError: pass
    for k in ('port', 'max_minutes', 'cache_max_mb'):
        c[k] = int(os.environ.get('TUNEFETCH_' + k.upper(), c[k]))
    for k in ('host', 'token', 'ollama', 'model', 'cache_dir', 'save_dir', 'studio_dir', 'studio_cli'):
        c[k] = os.environ.get('TUNEFETCH_' + k.upper(), c[k])
    return c

C = load_conf()
os.makedirs(C['cache_dir'], exist_ok=True)

def tool(name):
    p = shutil.which(name)
    if p: return p
    for d in ('/opt/homebrew/bin', '/usr/local/bin'):
        q = os.path.join(d, name)
        if os.path.exists(q): return q
    return None

def run(cmd, timeout):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout, r.stderr

def log(*a):
    print(time.strftime('%H:%M:%S'), *a, file=sys.stderr, flush=True)

# ---------- local model ----------
def ollama_json(prompt, timeout=60):
    body = json.dumps({'model': C['model'], 'prompt': prompt, 'stream': False, 'format': 'json', 'think': False,
                       'options': {'temperature': 0.2}}).encode()
    req = urllib.request.Request(C['ollama'].rstrip('/') + '/api/generate', data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        out = json.loads(r.read().decode())
    txt = out.get('response', '')
    txt = re.sub(r'<think>.*?</think>', '', txt, flags=re.S).strip()
    return json.loads(txt)

def ollama_up():
    try:
        with urllib.request.urlopen(C['ollama'].rstrip('/') + '/api/tags', timeout=3) as r:
            tags = json.loads(r.read().decode())
        return any(m.get('name', '').startswith(C['model'].split(':')[0]) for m in tags.get('models', [])), [m.get('name') for m in tags.get('models', [])]
    except Exception:
        return False, []

PLAN_PROMPT = """You help a fiddle player find recordings of traditional and folk tunes to learn by ear.
Turn the request into 1 to 4 short web search queries for YouTube and the Internet Archive.
Use what the request gives: tune names, players, bands, albums, regions, styles (old-time, bluegrass, Irish, Scottish, Cape Breton, Scandinavian, contra).
If the request is vague, make your best guesses at specific tune names or players and say so in "note".
Answer with JSON only: {{"queries": ["..."], "note": "one short sentence"}}
Request: {q}"""

RANK_PROMPT = """A fiddle player asked for: {q}
Here are search results as "id: title (uploader, minutes)". Pick the ones most likely to be a good recording of what they asked for,
best first, at most 8. Skip tutorials, reaction videos and unrelated music unless they asked for those.
Answer with JSON only: {{"ids": ["..."]}}
{items}"""

# ---------- searching ----------
URL_RE = re.compile(r'https?://\S+')

def yt_search(query, n=6):
    exe = tool('yt-dlp')
    if not exe: raise RuntimeError('yt-dlp is not installed (brew install yt-dlp)')
    code, out, err = run([exe, '--dump-json', '--flat-playlist', '--no-warnings', f'ytsearch{n}:{query}'], 60)
    res = []
    for line in out.splitlines():
        try: d = json.loads(line)
        except ValueError: continue
        vid = d.get('id'); url = d.get('url') or d.get('webpage_url') or (f'https://www.youtube.com/watch?v={vid}' if vid else None)
        if not url: continue
        if not url.startswith('http'): url = f'https://www.youtube.com/watch?v={url}'
        res.append({'id': 'yt:' + (vid or url), 'source': 'YouTube', 'title': d.get('title') or '', 'by': d.get('channel') or d.get('uploader') or '',
                    'minutes': round((d.get('duration') or 0) / 60, 1), 'url': url})
    return res

def ia_search(query, n=6):
    q = f'({query}) AND mediatype:(audio)'
    u = 'https://archive.org/advancedsearch.php?' + urllib.parse.urlencode({'q': q, 'fl[]': ['identifier', 'title', 'creator'], 'rows': n, 'output': 'json'}, doseq=True)
    with urllib.request.urlopen(u, timeout=20) as r:
        docs = json.loads(r.read().decode()).get('response', {}).get('docs', [])
    out = []
    for d in docs:
        cr = d.get('creator'); cr = ', '.join(cr) if isinstance(cr, list) else (cr or '')
        out.append({'id': 'ia:' + d['identifier'], 'source': 'Internet Archive', 'title': d.get('title') or d['identifier'], 'by': cr, 'minutes': 0,
                    'url': 'https://archive.org/details/' + d['identifier']})
    return out

def url_info(url):
    exe = tool('yt-dlp')
    if not exe: raise RuntimeError('yt-dlp is not installed (brew install yt-dlp)')
    code, out, err = run([exe, '--dump-json', '--no-warnings', '--flat-playlist', url], 60)
    res = []
    for line in out.splitlines():
        try: d = json.loads(line)
        except ValueError: continue
        u = d.get('webpage_url') or d.get('url') or url
        res.append({'id': 'url:' + hashlib.sha1(u.encode()).hexdigest()[:12], 'source': d.get('extractor_key') or 'Link', 'title': d.get('title') or u,
                    'by': d.get('channel') or d.get('uploader') or '', 'minutes': round((d.get('duration') or 0) / 60, 1), 'url': u})
    if not res:
        raise RuntimeError('Could not read that link: ' + (err.strip().splitlines() or ['no details'])[-1][:200])
    return res[:20]

def search(q, n=6):
    q = q.strip()
    notes, queries = [], []
    m = URL_RE.search(q)
    if m:
        return {'queries': [], 'note': 'Read the link directly.', 'results': url_info(m.group(0))}
    up, _ = ollama_up()
    if up:
        try:
            plan = ollama_json(PLAN_PROMPT.format(q=q))
            queries = [s for s in plan.get('queries', []) if isinstance(s, str) and s.strip()][:4]
            if plan.get('note'): notes.append(str(plan['note'])[:200])
        except Exception as e:
            log('model plan failed:', e)
    # always search the request as typed too: the model sometimes drops the one word that matters
    if queries and q.lower() not in [x.lower() for x in queries]: queries = [q] + queries[:3]
    if not queries:
        queries = [q if re.search(r'fiddle|tune|reel|jig|waltz|breakdown|hornpipe', q, re.I) else q + ' fiddle']
        if not up: notes.append('Local model not reachable: searched your words as typed.')
    results, seen, errors = [], set(), []
    lock = threading.Lock()
    def worker(fn, qq):
        try:
            r = fn(qq, n)
        except Exception as e:
            with lock: errors.append(f'{fn.__name__}: {e}')
            return
        with lock:
            for x in r:
                if x['id'] not in seen: seen.add(x['id']); results.append(x)
    ths = []
    for qq in queries:
        for fn in (yt_search, ia_search):
            t = threading.Thread(target=worker, args=(fn, qq)); t.start(); ths.append(t)
    for t in ths: t.join(90)
    if up and len(results) > 3:
        try:
            items = '\n'.join(f"{i}: {r['title']} ({r['by']}, {r['minutes']})" for i, r in enumerate(results[:40]))
            ids = ollama_json(RANK_PROMPT.format(q=q, items=items)).get('ids', [])
            order = [int(i) for i in ids if str(i).isdigit() and int(i) < len(results)]
            picked = [results[i] for i in dict.fromkeys(order)]
            results = picked + [r for r in results if r not in picked]
        except Exception as e:
            log('model rank failed:', e)
    if errors and not results:
        raise RuntimeError('; '.join(errors)[:400])
    return {'queries': queries, 'note': ' '.join(notes), 'results': results[:24], 'problems': errors[:4]}

# ---------- fetching audio ----------
def prune_cache():
    files = [(os.path.getmtime(p), os.path.getsize(p), p) for p in (os.path.join(C['cache_dir'], f) for f in os.listdir(C['cache_dir'])) if os.path.isfile(p)]
    total = sum(s for _, s, _ in files); limit = C['cache_max_mb'] * 1024 * 1024
    for _, s, p in sorted(files):
        if total <= limit: break
        os.remove(p); total -= s

def ia_audio_url(identifier):
    with urllib.request.urlopen('https://archive.org/metadata/' + urllib.parse.quote(identifier), timeout=20) as r:
        meta = json.loads(r.read().decode())
    files = meta.get('files', [])
    pref = ['VBR MP3', 'MP3', '128Kbps MP3', '64Kbps MP3', 'Ogg Vorbis', 'Flac', 'WAVE']
    for fmt in pref:
        for f in files:
            if f.get('format') == fmt:
                return 'https://archive.org/download/' + urllib.parse.quote(identifier) + '/' + urllib.parse.quote(f['name'])
    raise RuntimeError('No audio file in that Internet Archive item')

def fetch(url, fmt='m4a'):
    key = hashlib.sha1((url + '|' + fmt).encode()).hexdigest()[:16]
    final = os.path.join(C['cache_dir'], key + '.' + fmt)
    meta_path = final + '.json'
    if os.path.exists(final):
        os.utime(final, None)
        try: title = json.load(open(meta_path)).get('title', key)
        except Exception: title = key
        return final, title
    ytdlp, ffmpeg = tool('yt-dlp'), tool('ffmpeg')
    if not ffmpeg: raise RuntimeError('ffmpeg is not installed (brew install ffmpeg)')
    tmp = os.path.join(C['cache_dir'], key + '.part')
    os.makedirs(tmp, exist_ok=True)
    title = url
    try:
        src = url
        if url.startswith('https://archive.org/details/'):
            src = ia_audio_url(url.rsplit('/', 1)[-1])
        if not ytdlp: raise RuntimeError('yt-dlp is not installed (brew install yt-dlp)')
        code, out, err = run([ytdlp, '--no-playlist', '--no-warnings', '-f', 'bestaudio/best', '--match-filter', f"duration <? {C['max_minutes'] * 60}",
                              '--print', 'after_move:%(title)s', '-o', os.path.join(tmp, 'src.%(ext)s'), src], 900)
        lines = [l for l in out.splitlines() if l.strip()]
        if lines: title = lines[-1].strip()
        got = [f for f in os.listdir(tmp) if f.startswith('src.')]
        if code != 0 or not got:
            raise RuntimeError('Download failed: ' + (err.strip().splitlines() or ['no details'])[-1][:200])
        codec = ['-c:a', 'aac', '-b:a', '192k'] if fmt == 'm4a' else ['-c:a', 'libmp3lame', '-q:a', '2']
        code, out, err = run([ffmpeg, '-y', '-loglevel', 'error', '-i', os.path.join(tmp, got[0]), '-vn', *codec, final + '.tmp.' + fmt], 900)
        if code != 0: raise RuntimeError('Conversion failed: ' + err.strip()[-200:])
        os.replace(final + '.tmp.' + fmt, final)
        json.dump({'title': title, 'url': url, 'date': time.time()}, open(meta_path, 'w'))
        if C['save_dir']:
            # copied into save_dir (iCloud Drive/Tutor) by the iCloud copier, so a held permission can't stall a download
            safe = re.sub(r'[\\/:*?"<>|]+', ' ', title)[:80].strip() or key
            os.makedirs(TUTOR_OUT, exist_ok=True); shutil.copy2(final, os.path.join(TUTOR_OUT, safe + '.' + fmt))
            SYNC_EVENT.set()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    prune_cache()
    return final, title

# ---------- Tune Studio jobs: search, pick, download, analyse, file into iCloud ----------
JOBS, JOBS_LOCK, JOB_Q = [], threading.Lock(), []
JOB_EVENT = threading.Event()

def safe_name(s):
    return re.sub(r'\s+', ' ', re.sub(r'[\\/:*?"<>|]+', ' ', s or '')).strip()[:90] or 'tune'

# Jobs work in a local outbox (OUT); a separate thread copies finished files, jobs.json and index.json into
# iCloud Drive. macOS may hold a background agent's iCloud file access until someone allows it on the Mac
# (System Settings > Privacy & Security); if so, only that copier waits and jobs still finish here.
OUT = os.path.join(CONF_DIR, 'studio-out')
TUTOR_OUT = os.path.join(CONF_DIR, 'tutor-out')
DONE = os.path.join(CONF_DIR, 'studio-done')  # local copies of what reached iCloud, served by /studio/file
INDEX_PATH = os.path.join(CONF_DIR, 'studio-index.json')
SYNC_EVENT = threading.Event()
SYNC_STATE = {'last_ok': None, 'waiting_since': None, 'pending': 0}

WRITE_LOCK = threading.Lock()
def write_json(path, obj):
    with WRITE_LOCK:
        tmp = f'{path}.{threading.get_ident()}.tmp'
        with open(tmp, 'w') as f: json.dump(obj, f, indent=1)
        os.replace(tmp, path)

def save_jobs():
    with JOBS_LOCK: data = {'updated': time.time(), 'jobs': JOBS[-50:]}
    write_json(os.path.join(CONF_DIR, 'studio-jobs.json'), data)
    SYNC_EVENT.set()

def index_item(fname, m):
    r = m.get('recording') or {}; a = m.get('analysis') or {}
    return {'module': fname, 'audio': m.get('file'), 'title': r.get('title'), 'artist': r.get('artist'), 'composer': r.get('composer'),
            'key': a.get('key'), 'meter': (a.get('meter') or {}).get('label'), 'tunes': [t.get('name') for t in m.get('tunes', [])]}

def save_index(fname, m):
    try: idx = json.load(open(INDEX_PATH))
    except Exception: idx = {'format': 'tune-studio-index', 'version': 1, 'items': []}
    idx['items'] = [x for x in idx.get('items', []) if x.get('module') != fname] + [index_item(fname, m)]
    idx['updated'] = time.time()
    write_json(INDEX_PATH, idx)

def icloud_sync():
    while True:
        SYNC_EVENT.wait(60); SYNC_EVENT.clear()
        try:
            files = sorted(f for f in os.listdir(OUT) if not f.endswith('.tmp')) if os.path.isdir(OUT) else []
            SYNC_STATE['pending'] = len(files)
            if not SYNC_STATE['waiting_since']: SYNC_STATE['waiting_since'] = time.time()
            os.makedirs(C['studio_dir'], exist_ok=True)
            # audio before its module, so the app never sees a module whose audio is missing
            for f in sorted(files, key=lambda f: f.endswith('.tune.json')):
                shutil.copyfile(os.path.join(OUT, f), os.path.join(C['studio_dir'], f + '.tmp'))
                os.replace(os.path.join(C['studio_dir'], f + '.tmp'), os.path.join(C['studio_dir'], f))
                os.makedirs(DONE, exist_ok=True); os.replace(os.path.join(OUT, f), os.path.join(DONE, f))
            for local, name in ((INDEX_PATH, 'index.json'), (os.path.join(CONF_DIR, 'studio-jobs.json'), 'jobs.json')):
                if os.path.exists(local):
                    shutil.copyfile(local, os.path.join(C['studio_dir'], name + '.tmp'))
                    os.replace(os.path.join(C['studio_dir'], name + '.tmp'), os.path.join(C['studio_dir'], name))
            tf = sorted(f for f in os.listdir(TUTOR_OUT) if not f.endswith('.tmp')) if C['save_dir'] and os.path.isdir(TUTOR_OUT) else []
            if tf: os.makedirs(C['save_dir'], exist_ok=True)
            for f in tf:
                shutil.copyfile(os.path.join(TUTOR_OUT, f), os.path.join(C['save_dir'], f + '.tmp'))
                os.replace(os.path.join(C['save_dir'], f + '.tmp'), os.path.join(C['save_dir'], f)); os.remove(os.path.join(TUTOR_OUT, f))
            SYNC_STATE.update(last_ok=time.time(), waiting_since=None, pending=0)
        except Exception as e:
            log('iCloud copy failed:', e)

def job_update(job, **kw):
    with JOBS_LOCK: job.update(kw); job['updated'] = time.time()
    save_jobs()

def media_meta(url):
    exe = tool('yt-dlp')
    if not exe or url.startswith('https://archive.org/'): return {}
    code, out, err = run([exe, '-J', '--no-warnings', '--no-playlist', '--skip-download', url], 90)
    try: d = json.loads(out)
    except ValueError: return {}
    return {k: d.get(k) for k in ('title', 'artist', 'album', 'track', 'channel', 'duration', 'release_year')}

def run_job(job):
    req = job['request']
    job_update(job, status='searching')
    res = search(req['q'], 8)
    cands = [r for r in res['results'] if r['source'] != 'YouTube' or 0.8 <= (r.get('minutes') or 0) <= 15] or res['results']
    if not cands: raise RuntimeError('Nothing found for that request')
    # prefer results whose title or uploader carry the request's own words, the tune's name counting double
    # (the model's ranking alone picked other tunes by the same player); the model's order breaks ties
    STOP = ('the', 'and', 'fiddle', 'reel', 'reels', 'tune', 'tunes', 'jig', 'jigs', 'waltz', 'hornpipe', 'from', 'with', 'set')
    wordsof = lambda t: {w for w in re.findall(r"[a-z0-9']+", (t or '').lower()) if (len(w) > 2 or w.isdigit()) and w not in STOP}
    named = wordsof(req.get('tunes', '') + ' ' + req.get('title', ''))
    words = wordsof(req['q']) | named
    text = lambda r: (r.get('title', '') + ' ' + r.get('by', '')).lower()
    hits = lambda r: sum(w in text(r) for w in words) + sum(w in text(r) for w in named)
    pick = max(cands, key=lambda r: (hits(r), -cands.index(r)))
    sure = all(w in (pick.get('title') or '').lower() for w in named) if named else (not words or sum(w in text(pick) for w in words) >= len(words) / 2)
    job_update(job, status='downloading', pick={k: pick.get(k) for k in ('title', 'by', 'url', 'source', 'minutes')},
               alternatives=[{k: r.get(k) for k in ('title', 'by', 'url')} for r in cands if r is not pick][:4], note=res.get('note') or '')
    mm = media_meta(pick['url'])
    path, title = fetch(pick['url'], 'm4a')
    artist = req.get('artist') or mm.get('artist') or re.sub(r'\s*-\s*Topic$', '', pick.get('by') or '') or None
    ttl = req.get('title') or mm.get('track') or title
    album = req.get('album') or mm.get('album')
    trk = f"{int(req['track']):02d} " if str(req.get('track') or '').isdigit() else ''
    base = safe_name((artist + ' - ' if artist else '') + (album + ' ' + trk if trk and album else '') + ttl)
    work = os.path.join(CONF_DIR, 'studio-work'); os.makedirs(work, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    audio = os.path.join(work, base + '.m4a'); shutil.copy2(path, audio)
    job_update(job, status='analysing', audio=os.path.basename(audio))
    meta = {'title': ttl, 'artist': artist, 'composer': req.get('composer') or None, 'album': album, 'track': int(req['track']) if trk else None, 'source': pick['url'],
            'tunes': ([t.strip() for t in (req.get('tunes') or '').split('/') if t.strip()] or None) if sure else None,
            # Gordon's rule: a different tune than asked is kept, marked, and brought to him to decide
            'askedFor': req.get('tunes') or req.get('title') or req['q'], 'possibleMismatch': not sure}
    mpath = os.path.join(C['cache_dir'], 'meta-' + job['id'] + '.json'); json.dump(meta, open(mpath, 'w'))
    node = tool('node')
    if not node: raise RuntimeError('Node is not installed')
    module = os.path.join(work, base + '.tune.json')
    code, out, err = run([node, C['studio_cli'], audio, '--meta', mpath, '--out', module], 900)
    try: os.remove(mpath)
    except OSError: pass
    if code != 0 or not os.path.exists(module): raise RuntimeError('Analysis failed: ' + (err.strip()[-300:] or 'no details'))
    m = json.load(open(module))
    save_index(os.path.basename(module), m)
    os.replace(audio, os.path.join(OUT, os.path.basename(audio))); os.replace(module, os.path.join(OUT, os.path.basename(module)))
    job_update(job, status='done', module=os.path.basename(module), sure=sure,
               warning=None if sure else 'Possible mismatch: the recording picked may be a different tune from the one asked for. Kept for you to decide.',
               summary={'key': m['analysis'].get('key'), 'meter': m['analysis']['meter'].get('label'),
                        'tunes': [{'name': t['name'], 'times': len(t['passes']), 'beats': t['passLength'], 'bpm': t['passes'][0]['bpm'] if t['passes'] else None} for t in m['tunes']]})

def job_worker():
    while True:
        JOB_EVENT.wait()
        while True:
            with JOBS_LOCK:
                job = JOB_Q.pop(0) if JOB_Q else None
                if not job: JOB_EVENT.clear(); break
            try: run_job(job)
            except Exception as e:
                log('studio job failed:', e); job_update(job, status='failed', error=str(e)[:400])

def add_job(req):
    job = {'id': hashlib.sha1((req['q'] + str(time.time())).encode()).hexdigest()[:10], 'request': req, 'status': 'queued', 'created': time.time(), 'updated': time.time()}
    with JOBS_LOCK: JOBS.append(job); JOB_Q.append(job)
    save_jobs(); JOB_EVENT.set()
    return job

def load_jobs():
    try:
        old = json.load(open(os.path.join(CONF_DIR, 'studio-jobs.json'))).get('jobs', [])
        for j in old:
            if j.get('status') not in ('done', 'failed'): j.update(status='failed', error='The service restarted before this finished; ask again.')
        JOBS.extend(old)
    except Exception: pass

# ---------- HTTP ----------
class H(BaseHTTPRequestHandler):
    server_version = 'TuneFetch/1'
    def log_message(self, fmt, *a): log(self.address_string(), fmt % a)
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin') or '*')
        self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Token')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Expose-Headers', 'X-Title')
    def send_json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.cors()
        self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers()
        self.wfile.write(b)
    def authed(self, qs):
        if not C['token']: return True
        tok = self.headers.get('X-Token') or (qs.get('token') or [''])[0]
        return tok == C['token']
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); qs = urllib.parse.parse_qs(u.query)
        if u.path == '/health':
            up, models = ollama_up()
            return self.send_json(200, {'ok': True, 'ytdlp': bool(tool('yt-dlp')), 'ffmpeg': bool(tool('ffmpeg')), 'model': C['model'], 'model_ready': up, 'models': models, 'auth': bool(C['token'])})
        if not self.authed(qs): return self.send_json(401, {'error': 'Wrong or missing key. Check the key in Tutor settings.'})
        if u.path == '/search':
            try: return self.send_json(200, search((qs.get('q') or [''])[0], int((qs.get('n') or ['6'])[0])))
            except Exception as e: return self.send_json(500, {'error': str(e)})
        if u.path == '/audio':
            url = (qs.get('url') or [''])[0]; fmt = (qs.get('fmt') or ['m4a'])[0]
            if not url.startswith('http') or fmt not in ('m4a', 'mp3'): return self.send_json(400, {'error': 'bad request'})
            try: path, title = fetch(url, fmt)
            except Exception as e: return self.send_json(500, {'error': str(e)})
            size = os.path.getsize(path)
            self.send_response(200); self.cors()
            self.send_header('Content-Type', 'audio/mp4' if fmt == 'm4a' else 'audio/mpeg')
            self.send_header('Content-Length', str(size))
            self.send_header('X-Title', urllib.parse.quote(title))
            self.end_headers()
            with open(path, 'rb') as f: shutil.copyfileobj(f, self.wfile)
            return
        if u.path == '/studio':
            q = (qs.get('q') or [''])[0].strip()
            if not q: return self.send_json(400, {'error': 'Say which tune, player or link (q=...)'})
            req = {'q': q}
            for k in ('title', 'artist', 'composer', 'tunes', 'album', 'track'):
                v = (qs.get(k) or [''])[0].strip()
                if v: req[k] = v
            return self.send_json(202, {'job': add_job(req)})
        if u.path == '/studio/jobs':
            STATUS = {'searching': 'fetching', 'downloading': 'fetching', 'analysing': 'mapping'}
            with JOBS_LOCK: js = list(reversed(JOBS[-50:]))
            return self.send_json(200, {'jobs': [{'id': j['id'], 'q': j['request'].get('q'), 'name': j['request'].get('tunes') or j['request'].get('title'),
                'title': (j.get('pick') or {}).get('title'), 'status': STATUS.get(j['status'], j['status']), 'error': j.get('error'),
                'possibleMismatch': j.get('sure') is False, 'warning': j.get('warning'), 'updated': j['updated']} for j in js]})
        if u.path == '/studio/file':
            jid = (qs.get('id') or [''])[0]; kind = (qs.get('kind') or ['module'])[0]
            mname = os.path.basename((qs.get('module') or [''])[0])
            name = None
            if mname.endswith('.tune.json'):  # by module file name, for anything in the library (index.json)
                if kind == 'module': name = mname
                else:
                    try: idx = json.load(open(INDEX_PATH))
                    except Exception: idx = {}
                    it = next((x for x in idx.get('items', []) if x.get('module') == mname), None)
                    name = it and it.get('audio') and os.path.basename(it['audio'])
            else:
                with JOBS_LOCK: job = next((j for j in JOBS if j['id'] == jid), None)
                name = job and job.get('module' if kind == 'module' else 'audio')
            if not name or kind not in ('module', 'audio'): return self.send_json(404, {'error': 'no such job or file yet'})
            path = next((os.path.join(d, name) for d in (OUT, DONE, C['studio_dir']) if os.path.exists(os.path.join(d, name))), None)
            if not path: return self.send_json(404, {'error': 'file not found on the Mac or in iCloud Drive'})
            size = os.path.getsize(path)
            self.send_response(200); self.cors()
            self.send_header('Content-Type', 'application/json' if kind == 'module' else 'audio/mp4'); self.send_header('Content-Length', str(size)); self.end_headers()
            with open(path, 'rb') as f: shutil.copyfileobj(f, self.wfile)
            return
        if u.path == '/studio/library':  # every module the mini has made (index.json), for "Import everything"
            try: idx = json.load(open(INDEX_PATH))
            except Exception: idx = {'items': []}
            return self.send_json(200, {'items': idx.get('items', []), 'updated': idx.get('updated')})
        if u.path == '/jobs':
            with JOBS_LOCK: return self.send_json(200, {'jobs': JOBS[-50:], 'icloud': dict(SYNC_STATE)})
        self.send_json(404, {'error': 'not found'})
    def do_POST(self):
        u = urllib.parse.urlparse(self.path); qs = urllib.parse.parse_qs(u.query)
        if not self.authed(qs): return self.send_json(401, {'error': 'Wrong or missing key. Check the key in Tutor settings.'})
        if u.path == '/studio/request':
            q = (qs.get('q') or [''])[0].strip(); name = (qs.get('name') or [''])[0].strip()
            if not q: return self.send_json(400, {'error': 'Say which tune, player or link (q=...)'})
            key = (name or q).lower()
            with JOBS_LOCK: same = next((j for j in reversed(JOBS) if (j['request'].get('tunes') or j['request']['q']).lower() == key and j['status'] != 'failed'), None)
            job = same or add_job({'q': q, **({'tunes': name} if name else {})})
            STATUS = {'searching': 'fetching', 'downloading': 'fetching', 'analysing': 'mapping'}
            return self.send_json(200 if same else 202, {'id': job['id'], 'status': STATUS.get(job['status'], job['status'])})
        if u.path != '/studio': return self.send_json(404, {'error': 'not found'})
        try: body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0) or 0) or b'{}')
        except ValueError: return self.send_json(400, {'error': 'bad JSON'})
        req = {k: str(body[k]).strip() for k in ('q', 'title', 'artist', 'composer', 'tunes', 'album', 'track') if body.get(k)}
        if not req.get('q'): return self.send_json(400, {'error': 'Say which tune, player or link (q)'})
        return self.send_json(202, {'job': add_job(req)})

def main():
    load_jobs(); threading.Thread(target=job_worker, daemon=True).start(); threading.Thread(target=icloud_sync, daemon=True).start(); SYNC_EVENT.set()
    srv = ThreadingHTTPServer((C['host'], C['port']), H)
    log(f"Tune Fetch on http://{C['host']}:{C['port']}  model={C['model']}  yt-dlp={'yes' if tool('yt-dlp') else 'MISSING'}  ffmpeg={'yes' if tool('ffmpeg') else 'MISSING'}")
    srv.serve_forever()

if __name__ == '__main__':
    main()

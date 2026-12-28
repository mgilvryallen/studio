#!/usr/bin/env python3
"""Tune Fetch: a small service for the Mac mini that finds recordings and hands their audio to Tune Studio.

The phone page sends a request (a link, a tune / artist / album name, or something vague).
The local model (Ollama) turns vague requests into search queries, yt-dlp and the Internet Archive
find candidates, and on a pick the audio is downloaded, converted to m4a and streamed back.

Standard library only. Needs: yt-dlp and ffmpeg on PATH (Homebrew), optionally Ollama.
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
    'max_minutes': 30
}

def load_conf():
    c = dict(DEFAULTS)
    try:
        with open(CONF_PATH) as f: c.update(json.load(f))
    except FileNotFoundError: pass
    for k in ('port', 'max_minutes', 'cache_max_mb'):
        c[k] = int(os.environ.get('TUNEFETCH_' + k.upper(), c[k]))
    for k in ('host', 'token', 'ollama', 'model', 'cache_dir', 'save_dir'):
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
        code, out, err = run([ytdlp, '--no-playlist', '--no-warnings', '-f', 'bestaudio/best', '--match-filter', f"!duration | duration < {C['max_minutes'] * 60}",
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
            os.makedirs(C['save_dir'], exist_ok=True)
            safe = re.sub(r'[\\/:*?"<>|]+', ' ', title)[:80].strip() or key
            shutil.copy2(final, os.path.join(C['save_dir'], safe + '.' + fmt))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    prune_cache()
    return final, title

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
        if not self.authed(qs): return self.send_json(401, {'error': 'Wrong or missing key. Check the key in Tune Studio settings.'})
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
        self.send_json(404, {'error': 'not found'})

def main():
    srv = ThreadingHTTPServer((C['host'], C['port']), H)
    log(f"Tune Fetch on http://{C['host']}:{C['port']}  model={C['model']}  yt-dlp={'yes' if tool('yt-dlp') else 'MISSING'}  ffmpeg={'yes' if tool('ffmpeg') else 'MISSING'}")
    srv.serve_forever()

if __name__ == '__main__':
    main()

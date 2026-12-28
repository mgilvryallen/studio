#!/usr/bin/env python3
"""Inline src/ into one self-contained index.html (works from GitHub Pages or opened as a file)."""
import pathlib, datetime, sys
root = pathlib.Path(__file__).resolve().parent
src = root / 'src'
page = (src / 'page.html').read_text()
parts = {'/*FFT*/': 'fft.js', '/*PV*/': 'pv.js', '/*ANALYSIS*/': 'analysis.js', '/*WORKLET*/': 'worklet-proc.js', '/*WORKER*/': 'worker.js', '/*TUNES*/': 'tunes.js', '/*TUNEWORKER*/': 'tuneworker.js', '/*APP*/': 'app.js', '/*LINK*/': 'link.js', '/*HISTORY*/': 'history.js'}
for mark, name in parts.items():
    code = (src / name).read_text()
    if '</script' in code.lower():
        sys.exit(f'{name} contains a closing script tag')
    page = page.replace(mark, code, 1)
page = page.replace('/*VERSION*/', 'v' + datetime.date.today().strftime('%Y.%m.%d'))
(root / 'index.html').write_text(page)
print('wrote', root / 'index.html', len(page) // 1024, 'KB')

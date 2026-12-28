#!/usr/bin/env python3
"""Make mac/studio-cli.js: one Node file with the analysis inlined, for running Tune Studio's analysis on a Mac."""
import pathlib
root = pathlib.Path(__file__).resolve().parent.parent
head = "#!/usr/bin/env node\n// Tune Studio analysis from the command line. Needs Node and ffmpeg. Built by mac/build-cli.py from src/.\n'use strict';\n"
body = (root/'src/fft.js').read_text() + '\n' + (root/'src/analysis.js').read_text().replace("if (typeof module !== 'undefined') module.exports = { TLA };", '') + '\n' + (root/'mac/cli-main.js').read_text()
out = root/'mac/studio-cli.js'; out.write_text(head + body)
print('wrote', out, out.stat().st_size, 'bytes')

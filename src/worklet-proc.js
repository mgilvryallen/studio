// AudioWorklet wrapper around Stretcher. Loaded after fft.js and pv.js in one module.
class TuneLearnerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.st = new Stretcher(sampleRate);
    this.playing = false; this.n = 0;
    this.port.onmessage = e => this.onMsg(e.data);
  }
  onMsg(d) {
    const st = this.st;
    switch (d.type) {
      case 'load': st.setSource(d.L, d.R); this.playing = false; break;
      case 'play': this.playing = true; if (st.ended) st.seek(st.loopOn ? st.loopA / sampleRate : 0); break;
      case 'pause': this.playing = false; this.report(); break;
      case 'seek': st.seek(d.t); this.report(); break;
      case 'rate': st.setRate(d.speed, d.semis); break;
      case 'loop': st.setLoop(d.on, d.a, d.b, d.echo); break;
      case 'beats': st.beats = d.beats; st.beatOne = d.one; break;
      case 'click': st.click = !!d.on; break;
    }
  }
  report() { const t = this.st.now(); this.port.postMessage({ type: 'pos', t, ct: currentTime, playing: this.playing }); }
  process(inputs, outputs) {
    const out = outputs[0], a = out[0], b = out[1] || null;
    if (!this.playing || !this.st.L) { a.fill(0); if (b) b.fill(0); return true; }
    this.st.render(a, b, a.length);
    const ev = this.st.events;
    while (ev.length) { const e = ev.shift(); this.port.postMessage({ type: e }); if (e === 'ended') this.playing = false; }
    if ((++this.n & 7) === 0) this.report();
    return true;
  }
}
registerProcessor('tune-learner', TuneLearnerProcessor);

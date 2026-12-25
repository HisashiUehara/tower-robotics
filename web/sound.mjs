// 効果音の合成。towersim/game/sound.py の移植（音声ファイルは使わない）。
const RATE = 44100, TAU = 2 * Math.PI;
const wave = (sec, f) => Float32Array.from({length: Math.round(sec * RATE)}, (_, i) => f(i / RATE, i));
const noise = () => Math.random() * 2 - 1;
const lowpass = k => { let acc = 0; return x => acc += k * (x - acc); };
const env = (t, sec, attack, release) => Math.min(1, t / attack) * Math.min(1, Math.max(0, (sec - t) / release));

const SOUNDS = {
  clunk() { // 鋼材をつかむ
    const lp = lowpass(.3);
    return wave(.25, t => .7 * (Math.sin(TAU * 180 * t) * Math.exp(-t * 30) + .5 * Math.sin(TAU * 520 * t) * Math.exp(-t * 45)) + .25 * lp(noise()) * Math.exp(-t * 60));
  },
  clang() { // シノの打込み: 鋼の響き
    const partials = [[820, 1, 6], [1310, .6, 8], [2270, .4, 11], [3190, .25, 14]];
    return wave(.9, t => .45 * partials.reduce((y, [f, a, d]) => y + a * Math.sin(TAU * f * t) * Math.exp(-t * d), 0) + .4 * noise() * Math.exp(-t * 90));
  },
  wrench() { // インパクトレンチ
    const lp = lowpass(.25);
    return wave(.8, t => .6 * env(t, .8, .01, .1) * (lp(noise()) * (Math.sin(TAU * 28 * t) > .6) + .3 * Math.sin(TAU * 140 * t)));
  },
  chime: () => wave(1.2, t => [660, 880, 1320].reduce((y, f, i) => {
    const u = t - i * .12;
    return u < 0 ? y : y + .35 * Math.sin(TAU * f * u) * Math.exp(-u * 3.5);
  }, 0)),
  buzz: () => wave(.35, t => .35 * Math.sign(Math.sin(TAU * 110 * t)) * env(t, .35, .005, .05)),
  alarm() {
    let phase = 0;
    return wave(1.4, t => { phase += (700 + 250 * (Math.sin(TAU * 2.5 * t) > 0)) / RATE; return .4 * Math.sin(TAU * phase) * env(t, 1.4, .01, .2); });
  },
  coin: () => wave(.12, t => .3 * Math.sin(TAU * 1760 * t) * Math.exp(-t * 30))
};

export class Sfx {
  #ctx = null; #buffers = {}; #out = null;
  constructor(muted = false) { this.muted = muted; }

  /** ブラウザは操作があるまで音を出せないので、最初のキー・タップで呼ぶ。 */
  unlock() {
    if (this.#ctx) { if (this.#ctx.state === 'suspended') this.#ctx.resume().catch(() => {}); return; }
    try {
      this.#ctx = new AudioContext();
      this.#out = this.#ctx.createGain();
      this.#out.gain.value = .8;
      this.#out.connect(this.#ctx.destination);
      for (const [name, make] of Object.entries(SOUNDS)) {
        const x = make();
        this.#buffers[name] = this.#ctx.createBuffer(1, x.length, RATE);
        this.#buffers[name].copyToChannel(x.map(v => Math.max(-1, Math.min(1, v))), 0);
      }
    } catch { this.#buffers = {}; } // 音の出ない環境では無音で遊べる
  }
  play(name, volume = 1) {
    if (this.muted || !this.#buffers[name]) return;
    const source = this.#ctx.createBufferSource(), gain = this.#ctx.createGain();
    source.buffer = this.#buffers[name];
    gain.gain.value = volume;
    source.connect(gain).connect(this.#out);
    source.start();
  }
}

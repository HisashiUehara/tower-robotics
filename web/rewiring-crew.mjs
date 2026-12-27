// 張替の作業員の段取り（D-12、決定41・45）。5人の持ち場と、工程ごとに誰が何をするか。
// 見せる工程は仕事の列を渡して待つ（Enter で早送り）。操作の工程は、毎フレームの状態（rewiring-model.mjs）に合わせて動きを変える。
// 決まりを動きで見せる: 高い所で動く前には安全帯を掛け替える（crew-director.mjs が自動で入れる）、2L 側（-y）へは行かない、強風ではしゃがんで待つ。
import {Vector3 as V3} from 'three';
import {Crew} from './crew-director.mjs';
import {ENGINE, FLIP_BLOCKS} from './rewiring-view.mjs';

const SLEEVE_AT = 60, ROPE_AT = 45, LEVER = 'line:2.9:w'; // スリーブの所・振れ止めロープを取る所（No.1 から m）
const TALK_SEC = 2.2;
const UP = new V3(0, 0, 1), DETECTOR_LEN = 2.48; // 検電器の棒は +z 向き、先まで 2.48m // 無線を送ったあと、口元に無線機を当てている秒数

export class RewiringCrew {
  constructor(view, factory, detector, layer) {
    this.view = view;
    this.line = view.line;
    this.detector = detector;
    this.crew = new Crew(view.scene, factory, name => this.where(name), (x, y) => view.site.ground(x, y), layer);
    this.s = null; // 3D表示に渡す様子（電線の位置を解くのに使う）
    this.flags = {};
  }

  // ---------------------------------------------------------------- 場所
  /** 場所の名前 → {p, face, line}。tip0/tip1 = 腕金の先、root0 = 腕金の付け根、top0 = 腕金の下の塔体、foot0 = 塔の足元、line:60 = 電線の上（No.1 から 60m）。 */
  where(name) {
    const g = (x, y) => this.view.site.ground(x, y), ground = (x, y, face) => ({p: [x, y, g(x, y)], face});
    const tower = name.match(/^(tip|tipb|root|top|foot|footb)([01])$/);
    if (tower) {
      const k = Number(tower[2]), P = this.line.point(k, '1L', '上相'), tx = P[0], inward = k === 1 ? 1 : -1, armZ = P[2] + this.line.c.drop;
      return {
        tip: {p: [tx + .7 * inward, 5.3, armZ], face: [0, 1]},
        tipb: {p: [tx + .7 * inward, 4.2, armZ], face: [0, 1]},
        root: {p: [tx + .7 * inward, 1.8, armZ], face: [0, 1]},
        top: {p: [tx + 1.5 * inward, 1.5, armZ - 1.6], face: [-inward, -1]},
        foot: ground(tx + 4.8 * inward, 4.8, [-inward, -1]),
        footb: ground(tx + 4.8 * inward, 6.4, [-inward, -1])
      }[tower[1]];
    }
    if (name.startsWith('line:')) { // line:60 = 電線の上（No.1 から 60m）、line:2.9:w = 鉄塔の方（-x）を向く
      const [, x, w] = name.split(':'), at = Number(x), p = this.s ? this.view.targetAt(at, this.s) : this.line.point(0, '1L', '上相');
      return {p, face: w ? [-1, 0] : [1, 0], line: true};
    }
    const PLACES = {yardA: [-8, 11, [1, 0]], yardB: [-9, 13, [1, 0]], yardC: [-10, 9, [1, 0]], engine: [ENGINE[0] + 3.2, ENGINE[1] - 1.5, [0, -1]],
      rope: [ROPE_AT - 2, 24, [0, -1]], monitor: [150, 34, [0, -1]]};
    if (!PLACES[name]) throw new Error(`場所がない: ${name}`);
    const [x, y, face] = PLACES[name];
    return ground(x, y, face);
  }

  // ---------------------------------------------------------------- 工程の始まり
  /** 現場と工法を選ぶ間: 全員が地上で待機。隣塔の E は先に No.2 に昇っている。 */
  start(monitor) {
    const cr = this.crew;
    cr.clear();
    this.flags = {earth: false, k: 0, rope: null};
    cr.add('A', 'yardA'); cr.add('B', 'yardB'); cr.add('C', 'yardC'); cr.add('E', 'tip1');
    if (monitor) cr.add('D', 'monitor');
    for (const id of ['A', 'B', 'C']) cr.hold(id, 'idle', '待機');
    cr.hold('E', 'idle', 'No.2 で待機');
    if (monitor) cr.hold('D', 'idle', '監視');
    this.view.scene.remove(this.detector);
  }

  /** 見せる工程の段取り。終わるまでの仕事を渡す。 */
  show(step) {
    const cr = this.crew;
    if (step === 'safety') {
      cr.plan('A', [{move: 'walk', to: 'foot0', say: '鉄塔へ'}, {move: 'climb', to: 'top0', say: '昇る（早送り）'}, {move: 'climb', to: 'root0', say: '腕金へ'},
        {move: 'walk', to: 'tip0', say: '腕金の先へ'},
        {act: 'detect', sec: 3.2, say: '検電器を当てる', done: () => { this.flags.detected = true; }},
        {act: 'earth', sec: 3, say: '接地線を付ける', done: () => { this.flags.earth = true; }}]);
      cr.plan('B', [{act: 'idle', sec: 3, say: '待機'}, {move: 'walk', to: 'footb0', say: '鉄塔へ'}, {move: 'climb', to: 'top0', say: '昇る（早送り）'},
        {move: 'climb', to: 'root0', say: '腕金へ'}, {act: 'idle', sec: .5, say: '付け根で待機'}]);
      cr.plan('C', [{move: 'walk', to: 'engine', say: 'エンジンへ'}, {act: 'idle', sec: 1, say: 'エンジンの準備'}]);
      this.detectorOn = true;
    }
    if (step === 'rig') {
      cr.plan('B', [{move: 'walk', to: 'tipb0', say: '腕金の先へ'}, {move: 'ride', to: LEVER, say: '電線に乗り移る'},
        {act: 'work', sec: 4, say: 'レバーとワイヤを組む'}]);
      cr.hold('A', 'idle', '見守る');
      this.detectorOn = false;
    }
    if (step === 'deploy') {
      cr.plan('C', [{act: 'pull', sec: 7, say: '曳行ロープで吊金車を送る'}]);
      cr.hold('B', 'ride', '吊金車を見送る');
    }
  }

  /** 見せる工程の進み（0〜1）: 吊金車の展開は C の仕事の進み。 */
  progress(step) {
    if (step !== 'deploy') return this.crew.busy('A') || this.crew.busy('B') || this.crew.busy('C') ? .5 : 1;
    const m = this.crew.members.C, t = m?.task;
    return t && t.act === 'pull' && !t.hold ? Math.min(1, t.t / t.len) : this.crew.busy('C') ? 0 : 1;
  }

  /** 見せる工程が終わったか。 */
  get settled() { return !['A', 'B', 'C', 'D', 'E'].some(id => this.crew.busy(id)); }

  /** 早送り: 仕事が終わるまで時間を進める。 */
  skip(camera) { for (let i = 0; i < 900 && !this.settled; i++) this.crew.update(.1, camera); }

  /** 工程の最初に、作業員を持ち場へ（見学で途中の工程から始めたときも、この位置から）。 */
  enter(step, job) {
    const cr = this.crew;
    const at = {
      release: {A: 'tip0', B: LEVER, C: 'engine'}, sleeve: {A: 'tip0', B: LEVER, C: 'engine'},
      mount: {A: 'tip0', B: `line:${SLEEVE_AT}`, C: 'rope'}
    }[step];
    if (at) for (const [id, place] of Object.entries(at)) if (cr.members[id] && cr.members[id].place !== place && !cr.busy(id)) cr.put(id, place, cr.members[id] && place.startsWith('line') ? 'ride' : 'idle');
    this.flags.earth = true;
    this.flags.rope = null;
    if (step === 'release') { cr.hold('B', 'ride', '合図待ち'); cr.hold('A', 'idle', '合図'); cr.hold('C', 'idle', 'エンジン番'); }
    if (step === 'sleeve') { cr.plan('B', [{move: 'ride', to: `line:${SLEEVE_AT}`, say: 'スリーブの所へ'}]); cr.hold('A', 'idle', '見守る'); cr.hold('C', 'idle', 'エンジン番'); }
    if (step === 'mount') {
      cr.plan('B', [{move: 'ride', to: LEVER, say: 'レバーの所へ戻る'}]);
      cr.hold('A', 'idle', '金車を構える'); cr.hold('E', 'idle', '金車を構える'); cr.hold('C', 'idle', 'ロープの番');
    }
  }

  /** クランプの解体（見せる、決定45）。A がクランプを外す。done で知らせる。 */
  unclamp(done) {
    this.crew.plan('A', [{act: 'unclamp', sec: 3, say: 'クランプを外す', done}]);
    this.crew.hold('B', 'ride', '見守る');
  }

  /** 無線を送った（話す人 = A、返す人 = E）。 */
  talk(word) {
    this.talkA = TALK_SEC; this.sayA = `無線: 「${word}」`;
  }

  reply(text) { this.talkE = TALK_SEC; this.sayE = `無線: ${text}`; }

  /** 吊金車を戻した／戻せなかった（B が起こす）。 */
  fixed(ok) {
    if (ok) this.crew.plan('B', [{act: 'lift', sec: 2, say: '吊金車を起こす'}]);
    else this.crew.plan('B', [{act: 'lift', sec: 1.2, say: '風で押し返された'}]);
  }

  /** 強風で「続ける」を選んだ: 作業員は不安そうに首を振ってから戻る。 */
  uneasy() { for (const id of ['A', 'B', 'E']) this.crew.members[id]?.w.shakeHead(1.6); }

  // ---------------------------------------------------------------- 毎フレーム
  /** 操作の工程で、状態に合わせて動きを変える。 */
  react(step, job, hold, dt) {
    const cr = this.crew;
    this.talkA = Math.max(0, (this.talkA ?? 0) - dt); this.talkE = Math.max(0, (this.talkE ?? 0) - dt);
    const busy = id => cr.busy(id), mon = job.st.monitor;
    const idleOr = (id, act, say) => { if (!busy(id)) cr.hold(id, act, say); };
    if (!busy('A')) idleOr('A', this.talkA > 0 ? 'radio' : step === 'mount' && job.st.counter && !job.gust_name && !job.inserted ? 'earth' : 'idle',
      this.talkA > 0 ? this.sayA : step === 'mount' ? (job.inserted ? '金車に入った' : job.st.counter && !job.gust_name ? '金車に入れる' : '金車を構える') : '合図');
    idleOr('E', this.talkE > 0 ? 'radio' : step === 'mount' && job.st.counter && !job.gust_name && !job.inserted ? 'earth' : 'idle', this.talkE > 0 ? this.sayE : step === 'mount' ? '金車を構える' : 'No.2 で待機');
    if (step === 'release') idleOr('B', hold && job.neighbor === '巻け' && !job.pending.length ? 'ridelever' : 'ride', hold ? '3tレバーで巻き取り' : '合図待ち');
    if (step === 'sleeve') this.#sleeve(job);
    if (step === 'mount') this.#mount(job, mon);
  }

  #sleeve(job) {
    const cr = this.crew, windy = job.wind_stop || job.decision === 'wind';
    if (windy) {
      for (const id of ['A', 'E']) cr.hold(id, 'crouch', '強風 ── しゃがんで待つ');
      cr.hold('C', 'crouch', '強風 ── 待つ');
      if (!cr.busy('B')) cr.hold('B', 'ride', '電線をつかんで待つ');
      return;
    }
    if (job.flipped) {
      const x = this.view.blockPos(FLIP_BLOCKS[FLIP_BLOCKS.length - job.flipped], 0, 0)[0] - 1.2;
      const m = cr.members.B;
      if (!cr.busy('B') && m.place !== `line:${x}`) cr.plan('B', [{move: 'ride', to: `line:${x}`, say: '反転した吊金車へ'}]);
      else if (!cr.busy('B')) cr.hold('B', 'ride', '風の合間を待つ');
      for (const id of ['A', 'E', 'C']) if (cr.members[id]?.task?.act === 'crouch') cr.hold(id, 'idle', '見守る');
      return;
    }
    for (const id of ['A', 'E', 'C']) if (cr.members[id]?.task?.act === 'crouch') cr.hold(id, 'idle', '見守る');
    if (!cr.busy('B')) {
      const m = cr.members.B;
      if (m.place !== `line:${SLEEVE_AT}`) cr.plan('B', [{move: 'ride', to: `line:${SLEEVE_AT}`, say: 'スリーブの所へ戻る'}]);
      else cr.hold('B', 'work', 'スリーブを切ってクランプを付ける');
    }
  }

  #mount(job, mon) {
    const cr = this.crew, c = job.st.counter, gust = job.gust_name === 'swing' || job.decision === 'swing';
    if (mon && cr.members.D) cr.hold('D', gust ? 'flag' : 'idle', gust ? '突風が来る！' : '監視');
    if (c === 'rope') {
      if (!cr.busy('C')) cr.hold('C', 'pull', 'ロープで電線を引き止める');
      const p = this.where('rope').p, q = this.view.targetAt(ROPE_AT, this.s);
      this.flags.rope = [[p[0] + .4, p[1] - .3, p[2] + 1.1], q];
    }
    if (!cr.busy('B')) {
      if (c === 'wind_up' && job.tension < job.stage.countermeasures.wind_up.target) cr.hold('B', 'ridelever', '巻き取って張る');
      else if (c === 'stop') cr.hold('B', 'ride', '作業中止 ── 手を止める');
      else cr.hold('B', 'ride', job.inserted ? '入った' : '見守る');
    }
    if (c === 'stop' && gust) for (const id of ['A', 'E']) cr.hold(id, 'idle', '作業中止 ── 手を止める');
  }

  /** 完了: A と E が手で丸を作る。 */
  finish() { for (const id of ['A', 'E']) this.crew.plan(id, [{act: 'ok', sec: 2.4, say: 'よし！'}]); }

  /** 検電器（検電の間だけ）: A の右手から、電線の先（クランプの所）へ向けて差し出す。 */
  #detector() {
    const A = this.crew.members.A, d = this.detector, on = this.detectorOn && A?.task?.act === 'detect';
    if (!on) { if (d.parent) d.parent.remove(d); return; }
    if (!d.parent) this.view.scene.add(d);
    const hand = A.w.boneWorld('hand right', new V3()), tip = new V3(...this.line.point(0, '1L', '上相')).add(new V3(.5, 0, .05));
    const reach = Math.min(1, A.task.t / 1.4), dir = tip.clone().sub(hand), len = dir.length();
    dir.normalize();
    d.position.copy(hand);
    d.quaternion.setFromUnitVectors(UP, dir);
    d.scale.setScalar(Math.max(.3, len * (.55 + .45 * reach) / DETECTOR_LEN)); // 当たるまで伸ばして見せる
    d.userData.tip.material.emissive.setHex(reach >= 1 ? 0x18c040 : 0x0a2a10);
  }

  update(dt, camera, s) {
    this.s = s;
    this.crew.update(dt, camera);
    this.#detector();
  }

  /** カメラが追う人の位置。 */
  focusOf(id) { const p = this.crew.pos(id); return p ? [p.x, p.y, p.z + 1] : null; }
}


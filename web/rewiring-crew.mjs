// 張替の作業員の段取り（D-12、決定41・45）。5人の持ち場と、工程ごとに誰が何をするか。
// 見せる工程は仕事の列を渡して待つ（Enter で早送り）。操作の工程は、毎フレームの状態（rewiring-model.mjs）に合わせて動きを変える。
// 決まりを動きで見せる: 高い所で動く前には安全帯を掛け替える（crew-director.mjs が自動で入れる）、活線側（決定53: 遮断板の先）へは行かない、強風ではしゃがんで待つ。
// フルハーネスの二丁掛け（決定49）: ランヤード2本を線で描き、掛け替えの間も1本は掛けたまま。昇る間は移動用ロープと塔体に掛ける。
// 電線へは電線梯子で移る（決定48）。宙乗りは宙乗り機で（Q15）。
import {Vector3 as V3} from 'three';
import {Crew} from './crew-director.mjs';
import {legCorner} from './tower-design.mjs';
import {ENGINE, LEVER_AT} from './rewiring-view.mjs';

const SLEEVE_AT = 60, ROPE_AT = 45, LEVER = `line:${LEVER_AT + .6}:w`; // スリーブの所・振れ止めロープを取る所・レバーの所（No.1 から m）
const TALK_SEC = 2.2, PILOT_SEC = 7, HOOK_SEC = 1.6; // 無線の秒・自走機が隣の鉄塔に着くまでの秒・掛け替えの秒
const UP = new V3(0, 0, 1), DETECTOR_LEN = 2.48; // 検電器の棒は +z 向き、先まで 2.48m // 無線を送ったあと、口元に無線機を当てている秒数

export class RewiringCrew {
  constructor(view, factory, detector, layer) {
    this.view = view;
    this.line = view.line;
    this.detector = detector;
    this.crew = new Crew(view.scene, factory, name => this.where(name), (x, y) => view.site.ground(x, y), layer);
    this.s = null; // 3D表示に渡す様子（電線の位置を解くのに使う）
    this.flags = {};
    this.job = null; // ルール（昇塔防止装置の鍵）。画面が毎フレーム入れる
    // 昇塔防止装置（決定54）: 鍵が掛かっている間は、その高さより上へは昇れない（その下で止まって待つ）
    this.crew.gate = (m, a, b) => {
      if (!this.job || b[2] <= a[2]) return null;
      const k = this.#towerOf(a), g = this.view.site.ground(this.line.site.towers[k].x, this.line.site.towers[k].y), z = this.view.gear.device.z;
      if (b[2] - g <= z || a[2] - g > z + .5) return null;
      if (this.job.anti_climb[k] !== 'locked') return null;
      if (!m.blockedNoted) { m.blockedNoted = true; this.job.climb(k, b[2] - g, `作業員 ${m.id}`); }
      return g + z - .9;
    };
  }

  #towerOf(p) { const ts = this.line.site.towers; return Math.hypot(ts[1].x - p[0], ts[1].y - p[1]) < Math.hypot(ts[0].x - p[0], ts[0].y - p[1]) ? 1 : 0; }

  // ---------------------------------------------------------------- 場所
  /** 場所の名前 → {p, face, line}。tip0/tip1 = 腕金の先、root0 = 腕金の付け根、top0 = 腕金の下の塔体、foot0 = 塔の足元、line:60 = 電線の上（No.1 から 60m）。 */
  where(name) {
    const g = (x, y) => this.view.site.ground(x, y), ground = (x, y, face) => ({p: [x, y, g(x, y)], face});
    const tower = name.match(/^(tip|tipb|root|top|foot|footb)([01])$/);
    if (tower) {
      const k = Number(tower[2]), P = this.line.point(k, ...this.view.tgt), tx = P[0], inward = k === 1 ? 1 : -1, armZ = P[2] + this.line.c.drop, w = this.work;
      return {
        tip: {p: [tx + .7 * inward, 5.3 * w, armZ], face: [0, w]},
        tipb: {p: [tx + .7 * inward, 4.2 * w, armZ], face: [0, w]},
        root: {p: [tx + .7 * inward, 1.8 * w, armZ], face: [0, w]},
        top: {p: [tx + 1.5 * inward, 1.5 * w, armZ - 1.6], face: [-inward, -w]},
        foot: ground(tx + 4.8 * inward, 4.8 * w, [-inward, -w]),
        footb: ground(tx + 4.8 * inward, 6.4 * w, [-inward, -w])
      }[tower[1]];
    }
    const across = name.match(/^trespass([01]):([\d.]+)$/); // 見学の試し: 同じ面の、活線側の主柱材（遮断板の先）
    if (across) { const p = this.legPoint(Number(across[1]), Number(across[2]), .35), t = this.line.site.towers[Number(across[1])]; return {p: [p[0], 2 * t.y - p[1], p[2]], face: [0, -this.work]}; }
    const leg = name.match(/^leg([01]):([\d.]+)$/);
    if (leg) { const k = Number(leg[1]), p = this.legPoint(k, Number(leg[2]), .35), t = this.line.site.towers[k]; return {p, face: [t.x - p[0], t.y - p[1]]}; }
    if (name === 'ladder0') return {p: this.view.ladderEnds(this.s).base, face: [1, 0]};
    if (name === 'hook0') return {p: this.view.ladderEnds(this.s).hook, face: [1, 0], line: true};
    if (name === 'cart') { // 展開中の宙乗り機の所（電線梯子の先より手前には戻らない）
      const at = Math.max(this.view.ladderEnds(this.s).x, (this.s?.deployed ?? 0) * this.line.span);
      return {p: this.s ? this.view.targetAt(at, this.s) : this.line.point(0, ...this.view.tgt), face: [1, 0], line: true};
    }
    if (name.startsWith('line:')) { // line:60 = 電線の上（No.1 から 60m）、line:2.9:w = 鉄塔の方（-x）を向く
      const [, x, w] = name.split(':'), at = Number(x), p = this.s ? this.view.targetAt(at, this.s) : this.line.point(0, ...this.view.tgt);
      return {p, face: w ? [-1, 0] : [1, 0], line: true};
    }
    const PLACES = {yardA: [-8, 11, [1, 0]], yardB: [-9, 13, [1, 0]], yardC: [-10, 9, [1, 0]], engine: [ENGINE[0] + 3.2, ENGINE[1] - 1.5, [0, -1]],
      rope: [ROPE_AT - 2, 24, [0, -1]], monitor: [150, 34, [0, -1]]};
    if (!PLACES[name]) throw new Error(`場所がない: ${name}`);
    const [x, y, face] = PLACES[name];
    return ground(x, y, face);
  }

  /** 作業側の回線の向き（世界の y の符号。1L なら +1）。 */
  get work() { return this.line.circuit(this.line.stage.target.circuit).side; }

  /** 昇る主柱材（決定54: 作業側の回線の側にある、ステップボルトの付いた脚）の、地面から z m の所。off = 外へ離す m（足を掛ける所）。 */
  legPoint(k, z, off = 0) {
    const t = this.line.site.towers[k], d = this.line.site.design, [x, y] = legCorner(d, this.line.climbLeg(), z), f = (Math.hypot(x, y) + off * Math.SQRT2) / Math.hypot(x, y);
    return [t.x - y * f, t.y + x * f, this.view.site.ground(t.x, t.y) + z];
  }

  /** 主柱材のステップボルトを昇る仕事（脚の折れ目で一度区切る。昇りながら早送り）。opener は、昇る前に昇塔防止装置の鍵を開ける人。 */
  #climb(k, say, opener) {
    const d = this.line.site.design, top = this.#armRel(k) - 1.6, ac = this.view.gear.device;
    const open = opener ? [{act: 'work', sec: 3, say: '昇塔防止装置の鍵を開け、扉を開く', done: () => this.job?.unlock(k, `作業員 ${opener}`)}] : [];
    return [{move: 'walk', to: `leg${k}:0`, say: '鉄塔へ'}, ...open, {move: 'climb', to: `leg${k}:${ac.z - .9}`, say: 'ステップボルトを昇る', noHook: true},
      {move: 'climb', to: `leg${k}:${d.top_leg_height}`, say}, {move: 'climb', to: `leg${k}:${top}`, say}, {move: 'climb', to: `top${k}`, say: '塔体の中へ'}];
  }

  #armRel(k) { const P = this.line.point(k, ...this.view.tgt); return P[2] + this.line.c.drop - this.view.site.ground(this.line.site.towers[k].x, this.line.site.towers[k].y); }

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
      cr.plan('A', [...this.#climb(0, 'ステップボルトを昇る（早送り）', 'A'), {move: 'climb', to: 'root0', say: '腕金へ'},
        {move: 'walk', to: 'tip0', say: '腕金の先へ'},
        {act: 'detect', sec: 3.2, say: '検電器を当てる', done: () => { this.flags.detected = true; }},
        {act: 'earth', sec: 3, say: '接地線を付ける', done: () => { this.flags.earth = true; }}]);
      cr.plan('B', [{act: 'idle', sec: 3, say: '待機'}, ...this.#climb(0, 'ステップボルトを昇る（早送り）'),
        {move: 'climb', to: 'root0', say: '腕金へ'}, {act: 'idle', sec: .5, say: '付け根で待機'}]);
      cr.plan('C', [{move: 'walk', to: 'engine', say: 'エンジンへ'}, {act: 'idle', sec: 1, say: 'エンジンの準備'}]);
      this.detectorOn = true;
    }
    if (step === 'pilot') {
      cr.plan('A', [{act: 'earth', sec: 2.5, say: '自走機を電線に載せて送り出す'}, {act: 'radio', sec: 6, say: '無線: 「自走機、出します」'}]);
      cr.plan('E', [{act: 'idle', sec: PILOT_SEC, say: '自走機を待つ'}, {act: 'earth', sec: 3, say: '曳行ロープとメッセンジャロープをつなぐ'}]);
      cr.hold('B', 'idle', '付け根で待機');
      this.detectorOn = false;
    }
    if (step === 'rig') {
      const onLine = this.#onLine('B');
      cr.plan('B', [...(onLine ? [] : this.#toLine()), {move: 'ride', to: LEVER, say: 'レバーの所へ'},
        {act: 'work', sec: 4, say: '宙乗りでレバーとワイヤを組む'}]);
      cr.hold('A', 'idle', '見守る');
      this.detectorOn = false;
    }
  }

  /** 腕金から電線梯子を伝って電線へ（決定48）。 */
  #toLine() {
    return [{move: 'walk', to: 'ladder0', say: '電線梯子の根元へ'}, {move: 'ladder', to: 'hook0', say: '電線梯子を伝って電線へ'},
      {act: 'work', sec: 1.5, say: '宙乗り機に乗る'}];
  }

  #onLine(id) { const m = this.crew.members[id]; return Boolean(m && (this.where(m.place).line)); }

  /** 見せる工程の進み（0〜1）: パイロットロープは E が待つ間の進み。 */
  progress(step) {
    if (step === 'pilot') {
      const t = this.crew.members.E?.task;
      return t && t.act === 'idle' && !t.hold ? Math.min(1, t.t / t.len) : this.crew.busy('E') && !t ? 0 : 1;
    }
    return this.crew.busy('A') || this.crew.busy('B') || this.crew.busy('C') ? .5 : 1;
  }

  /** 見せる工程が終わったか。 */
  get settled() { return !['A', 'B', 'C', 'D', 'E'].some(id => this.crew.busy(id)); }

  /** 早送り: 仕事が終わるまで時間を進める。 */
  skip(camera) { for (let i = 0; i < 900 && !this.settled; i++) this.crew.update(.1, camera); }

  /** 工程の最初に、作業員を持ち場へ（見学で途中の工程から始めたときも、この位置から）。 */
  enter(step, job) {
    const cr = this.crew;
    const at = {
      deploy: {A: 'tip0', C: 'engine'}, release: {A: 'tip0', B: LEVER, C: 'engine'}, sleeve: {A: 'tip0', B: LEVER, C: 'engine'},
      mount: {A: 'tip0', B: `line:${SLEEVE_AT}`, C: 'rope'}
    }[step];
    if (at) for (const [id, place] of Object.entries(at)) if (cr.members[id] && cr.members[id].place !== place && !cr.busy(id)) cr.put(id, place, cr.members[id] && place.startsWith('line') ? 'ride' : 'idle');
    this.flags.earth = true;
    this.flags.rope = null;
    if (step === 'deploy') {
      if (cr.members.B.place !== 'cart') cr.plan('B', [...(this.#onLine('B') ? [] : this.#toLine()), {move: 'ride', to: 'cart', say: '宙乗り機で曳行の先頭へ'}]);
      cr.hold('A', 'idle', '綱を送る用意'); cr.hold('C', 'idle', '綱を引く用意');
    }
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
    if (step === 'deploy') this.#deploy(job, hold);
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
    for (const id of ['A', 'E', 'C']) if (cr.members[id]?.task?.act === 'crouch') cr.hold(id, 'idle', '見守る');
    if (!cr.busy('B')) {
      const m = cr.members.B;
      if (m.place !== `line:${SLEEVE_AT}`) cr.plan('B', [{move: 'ride', to: `line:${SLEEVE_AT}`, say: 'スリーブの所へ戻る'}]);
      else cr.hold('B', 'work', 'スリーブを切ってクランプを付ける');
    }
  }

  /** 吊金車の展開（決定46）: B は宙乗り機で先頭を進み、A（塔上）と C（地上）が綱を送る。反転したら B が戻って起こす。 */
  #deploy(job, hold) {
    const cr = this.crew, m = cr.members.B, fb = this.flipBlock ?? -1;
    if (job.flipped && fb >= 0) {
      const to = `line:${this.view.blockAt(fb) + 1.2}`;
      if (!cr.busy('B') && m.place !== to) cr.plan('B', [{move: 'ride', to, say: '反転した吊金車へ戻る'}]);
      else if (!cr.busy('B')) cr.hold('B', 'ride', '風の合間を待つ');
      for (const id of ['A', 'C']) cr.hold(id, job.wind() > job.stage.gusts.deploy.fix_max_wind ? 'crouch' : 'idle', '曳行を止めて待つ');
      return;
    }
    if (!cr.busy('B') && m.place !== 'cart') cr.plan('B', [{move: 'ride', to: 'cart', say: '宙乗り機で先頭へ戻る'}]);
    else if (!cr.busy('B')) cr.hold('B', 'ride', hold ? '宙乗り機で進み、吊金車を並べる' : '合図待ち');
    if (!cr.busy('A')) cr.hold('A', hold ? 'pull' : 'idle', hold ? '宙乗り機の綱を送る' : '合図待ち');
    cr.hold('C', hold ? 'pull' : 'idle', hold ? '綱を引いて宙乗り機を進める' : '綱を持って待つ');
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
    const hand = A.w.boneWorld('hand right', new V3()), tip = new V3(...this.view.end(0, ...this.view.tgt)).add(new V3(.3, 0, .05));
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

  /** 展開: B が宙乗り機で先頭に着いたか。 */
  atCart() { const m = this.crew.members.B; return Boolean(m && m.place === 'cart' && !this.crew.busy('B')); }

  /** 宙乗り機の所（No.1 から m）: B が電線の上にいる間（梯子を伝っている間は出さない）。 */
  cartAt() {
    const m = this.crew.members.B;
    if (!m || !this.s || m.task?.move === 'ladder' || m.task?.move === 'walk') return null;
    const on = this.where(m.place).line || (m.task?.move === 'ride');
    if (!on) return null;
    const a = this.view.end(0, ...this.view.tgt), b = this.view.end(1, ...this.view.tgt);
    return Math.max(0, Math.min(this.line.span, (m.pos.x - a[0]) / (b[0] - a[0]) * this.line.span));
  }

  /** 移動用ロープ（仮決め: 腕金の付け根の上に固定し、昇る主柱材に沿って地上まで垂らす）。No.1 と No.2。 */
  moveRopes() {
    const out = [];
    for (const k of [0, 1]) {
      const zs = [this.#armRel(k) + .3, this.line.site.design.top_leg_height, .2], pts = zs.map(z => this.legPoint(k, z, .55));
      out.push([pts[0], pts[1]], [pts[1], pts[2]]);
    }
    return out;
  }

  /** フルハーネスのランヤード2本（決定49）: 高い所にいる人ごとに [腰, 掛けた所] を2本。掛け替え中は1本だけ外れて垂れる。 */
  lanyards() {
    const out = [];
    for (const id of ['A', 'B', 'E']) {
      const m = this.crew.members[id];
      if (!m || !m.w.root.visible) continue;
      const g = this.view.site.ground(m.pos.x, m.pos.y);
      if (m.pos.z - g < 2.5) continue;
      const waist = m.w.boneWorld('hips', new V3()), w = [waist.x, waist.y, waist.z];
      const [a1, a2] = this.#anchors(m, w, id === 'E' ? 1 : 0);
      out.push([w, a1]);
      const off = m.task?.act === 'hook' && (m.task.t % HOOK_SEC) < HOOK_SEC * .6; // 掛け替え中: 2本目を外して付け替える
      out.push([w, off ? [w[0] + .1, w[1], w[2] - .55] : a2]);
    }
    return out;
  }

  #anchors(m, w, k) {
    const line = this.where(m.place).line || m.task?.move === 'ride' || m.task?.move === 'ladder';
    if (line && this.s) { // 電線の上: 電線と、宙乗り機の枠
      const x = this.cartAt() ?? this.view.ladderEnds(this.s).x;
      return [this.view.targetAt(Math.min(this.line.span, x + .9), this.s), this.view.targetAt(Math.max(0, x - .5), this.s)];
    }
    if (m.task?.move === 'climb') { // 昇る間: 移動用ロープ（同じ高さの少し上）と、塔体のステップボルト
      const z = w[2] + 1 - this.view.site.ground(this.line.site.towers[k].x, this.line.site.towers[k].y);
      return [this.legPoint(k, Math.max(.2, z), .55), this.legPoint(k, Math.max(.2, z + .2), 0)];
    }
    // 腕金・塔体の上: 頭の上の部材（腕金吊材）に2本
    return [[w[0] + .4, w[1], w[2] + 1.5], [w[0] - .4, w[1] + .2, w[2] + 1.4]];
  }

  /** カメラが追う人の位置。 */
  focusOf(id) { const p = this.crew.pos(id); return p ? [p.x, p.y, p.z + 1] : null; }
}


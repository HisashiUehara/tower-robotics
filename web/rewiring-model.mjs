// 張替の縦切り版 ── 現場のルール。towersim/rewiring/model.py の移植（PC版が基準: 決定31）。
// 作り直し（決定34〜39）: 工法は吊金工法と生延線。見せる工程は失敗しない。失敗は判断と直接操作だけ。
// 吊金工法の手順（決定46〜、D-13）: 宙乗り機で吊金車を展開（押している間だけ進む）。展開の間はクランプを外さない。展開中の反転を戻さないと、曳行ロープが切れる・専用クランプが絡む。
// 数値はすべてステージ JSON にある。作業は「分」、出来事は「秒」。乱数は呼ぶ側が 0〜1 の値で渡す。
import {Site, pyRound} from './stringing-model.mjs';
import {antiClimb, legCorner} from './tower-design.mjs';

const {hypot, sin, atan2, abs, max, min, floor, PI} = Math;
export const byId = (list, id) => list.find(x => x.id === id);

/** live の回線を送電中、もう片方を停止（作業側）にしたステージ（どちらが活線かの設定）。作業の電線と風の向きも一緒に移す。 */
export function withLive(stage, live) {
  const ids = stage.circuits.map(c => c.id);
  if (!ids.includes(live)) throw new Error(`no circuit ${live} (have ${ids})`);
  const s = structuredClone(stage), was = s.circuits.find(c => c.live).id;
  for (const c of s.circuits) c.live = c.id === live;
  s.target.circuit = s.circuits.find(c => !c.live).id;
  if (was !== live) s.wind.toward = -s.wind.toward;
  return s;
}

export const AUTO_STEPS = ['safety', 'pilot', 'rig'];
export const STEP_NAME = {safety: '検電・接地', pilot: 'パイロットロープ', rig: '仕掛け準備', deploy: '吊金車の展開', release: '巻き取り・クランプ解体',
  sleeve: 'スリーブの処理', mount: '延線金車に入れる', done: '完了'};
export const REPLY = {'巻け': '巻きます', '止め': '止めます', '緩め': '緩めます', 'よし': 'よし'};
const AUTO_LOG = {safety: '1L上相を検電（電気なし）し、接地線を取り付けた',
  pilot: '自走機でパイロットロープを張り、曳行ロープとメッセンジャロープをつないだ',
  rig: '作業員が電線梯子で電線に移り、レバーとワイヤを組んだ'};
export const COUNTERS = ['rope', 'wind_up', 'stop', 'none'];
/** Python の f"{n:.{d}f}" と同じ書き方（ちょうど半分は偶数へ丸める）。 */
export const fx = (n, d) => (pyRound(n * 10 ** d) / 10 ** d).toFixed(d);

// ---------------------------------------------------------------- 幾何と風
export class Line {
  constructor(stage, towerSpec) {
    this.stage = stage;
    this.site = new Site(stage, towerSpec);
    this.c = stage.conductor;
    const [a, b] = stage.towers;
    this.span = hypot(b.x - a.x, b.y - a.y);
  }

  circuit(id) { return byId(this.stage.circuits, id); }

  // -- 活線側の区域と遮断板（決定53）。点は鉄塔の座標: x = 腕金の向き（circuits の side が正の側が +）、z = 地面からの高さ
  get liveCircuit() { return this.stage.circuits.find(c => c.live); }
  /** 点 [x, y, z] が鉄塔の中心の面を越えて活線側の半分（とその先の腕金・電線）にあるか。地面の近くは入れない。 */
  inLiveZone(p) {
    const b = this.stage.barrier;
    return p[2] > b.min_height && p[0] * this.liveCircuit.side > b.margin;
  }
  /** 遮断板を付ける所: 活線側の腕金の付け根ごとの遮断棒（危険旗）と、頂部の遮断棒。塔体の遮断ネットは外した（決定55）。 */
  barrierSpots() {
    const d = this.site.design, b = this.stage.barrier, s = this.liveCircuit.side, out = [];
    for (const z of d.arm_levels) out.push({kind: 'bar', where: `活線側の腕金の付け根（高さ ${z}m）`, x: s * (d.halfWidth(z) + b.bar_from_face), y: 0, z0: z, z1: z, width: 0});
    out.push({kind: 'bar', where: '頂部', x: s * b.peak_offset, y: 0, z0: d.top_leg_height, z1: d.peak_height, width: 0});
    return out;
  }
  /** 回線標識板（決定55）: 各腕金の下の塔体と、昇る脚の昇塔部。回線の色。停電作業中の回線の板にはタブレット。 */
  signs() {
    const d = this.site.design, g = this.stage.signs, target = this.stage.target.circuit, out = [];
    for (const c of this.stage.circuits) for (const z of d.arm_levels) {
      const zz = z - g.below_arm;
      out.push({kind: 'circuit_sign', circuit: c.id, color: g.colors[c.id], where: `${c.id} の腕金の下（高さ ${zz}m）`, x: c.side * d.halfWidth(zz), y: 0, z: zz, tablet: c.id === target});
    }
    for (const k of d.climbing.step_bolt_legs) {
      const [x, y, z] = legCorner(d, k, g.climb_z), c = this.stage.circuits.find(c => c.side * x > 0);
      out.push({kind: 'climb_sign', circuit: c.id, color: g.colors[c.id], where: `${c.id} 側の昇塔部（ステップボルトの脚、高さ ${z}m）`, x, y, z, leg: k, tablet: c.id === target});
    }
    return out;
  }
  /** 作業側の回線の側にある、ステップボルトの付いた脚。 */
  climbLeg() {
    const d = this.site.design, side = this.circuit(this.stage.target.circuit).side;
    return d.climbing.step_bolt_legs.find(k => legCorner(d, k, 1)[0] * side > 0);
  }
  phase(id) { return byId(this.stage.phases, id); }

  point(tower, cid, pid) {
    const d = this.site.design, t = this.stage.towers[tower];
    const reach = d.waist_width / 2 + d.arm_length - this.stage.mounts[0].inset;
    const z = this.site.ground(t.x, t.y) + d.arm_levels[this.phase(pid).arm_index] - this.c.drop;
    return [t.x, t.y + this.circuit(cid).side * reach, z];
  }

  sag(tension) { return this.c.w * this.span ** 2 / (8 * tension); }

  workSag(method, tension) {
    return method === 'hanging' ? this.sag(this.c.hold_tension) + this.stage.hanging.block_drop : this.sag(tension);
  }

  blocks() { return floor(this.span / this.stage.hanging.spacing) - 1; }

  windForce(v) { const w = this.stage.wind; return .5 * w.air * v * v * w.cd * this.c.diameter; }

  swing(sag, v) { return sag * sin(atan2(this.windForce(v), this.c.w)); }

  liveClearance(sag, v, factor = 1) {
    const {circuit: cid, phase: pid} = this.stage.target, live = this.stage.circuits.find(c => c.live).id, toward = this.stage.wind.toward;
    const y1 = (this.point(0, cid, pid)[1] + this.point(1, cid, pid)[1]) / 2 + toward * this.swing(sag, v) * factor;
    const y2 = (this.point(0, live, pid)[1] + this.point(1, live, pid)[1]) / 2 + toward * this.swing(this.sag(this.c.hold_tension), v);
    return abs(y1 - y2);
  }

  heightAt(at, sag) {
    const {circuit: cid, phase: pid} = this.stage.target, a = this.point(0, cid, pid), b = this.point(1, cid, pid), t = at / this.span;
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
    return a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t) - this.site.ground(x, y);
  }

  underMargins(place, sag) {
    return byId(this.stage.places, place).under.map(u => [u.name, this.heightAt(u.at, sag) - u.height - u.margin]);
  }
}

export function gust(g, base, s) {
  const r = g.rise_s, h = g.hold_s, f = g.fall_s;
  if (s < 0 || s >= r + h + f) return base;
  const k = s < r ? s / r : s < r + h ? 1 : 1 - (s - r - h) / f;
  return base + (g.peak - base) * k + g.wobble * k * sin(2 * PI * s / g.wobble_s);
}

export const gustLength = g => g.rise_s + g.hold_s + g.fall_s;

// ---------------------------------------------------------------- 工事
export const newStats = (place, method, protect, monitor) => ({place, method, protect, monitor, counter: '', minutes: 0,
  violations: [], reworks: [], accident: '', min_clearance: Infinity, min_under: Infinity, flips: 0, fix_fails: 0, rope_cuts: 0, left_flipped: 0, peak_meter: 0, done: false});

export class Job {
  constructor(line, {place = 'town', method = 'hanging', protect = false, monitor = false, draws = []} = {}) {
    this.line = line;
    this.stage = line.stage;
    this.st = newStats(place, method, protect, monitor);
    this.draws = [...draws];
    this.step = 'safety';
    this.log = [];
    this.neighbor = '止め';
    this.pending = [];
    this.tool = 0;
    this.speed = 0;
    this.tension = line.c.hold_tension;
    this.gust_name = '';
    this.gust_s = 0;
    this.progress = 0;
    this.decision = '';
    this.decide_left = 0;
    this.wind_stop = false;
    this.wind_decided = false;
    this.flipped = 0;
    this.flip_s = 0;
    this.deployed = 0; // 吊金車の展開の進み（0〜1）
    this.wrap_s = 0; // 反転したまま、風の中で曳行した秒数
    this.rope_s = -1;
    this.secured = false;
    this.inserted = false;
    this.ok_early = false;
    this.anti_climb = {0: 'locked', 1: 'open'}; // 昇塔防止装置（決定54）: No.2 は隣塔の班（E）が開けて先に昇っている
    this.st.minutes += this.method.setup_min;
    if (protect) this.st.minutes += this.stage.protection.minutes;
  }

  get method() { return byId(this.stage.methods, this.st.method); }
  note(kind, text) { this.log.push([pyRound(this.st.minutes * 1e6) / 1e6, kind, text]); }
  spend(key) { this.st.minutes += this.stage.minutes[key]; }
  violate(text) { this.st.violations.push(text); this.note('violation', `安全違反: ${text}`); }
  rework(text, key) { this.st.reworks.push(text); this.spend(key); this.note('rework', `手戻り: ${text}`); }
  crash(text) { this.st.accident = text; this.step = 'done'; this.note('accident', `事故: ${text}`); }
  /** 作業員が遮断板を越えて活線側に入った: 警報を出し、必ず事故にする。 */
  trespass(who) {
    if (this.over) return '';
    this.note('alarm', `警報: ${who} が活線側の区域に入った`);
    this.crash(`${who} が遮断板を越えて活線側に入った`);
    return 'accident';
  }
  get over() { return Boolean(this.st.accident) || this.st.done; }

  // 昇塔防止装置（決定54）: 鍵を開けないと昇れない。作業が終わったら元に戻す
  unlock(tower, who) {
    if (this.anti_climb[tower] !== 'locked') return;
    this.anti_climb[tower] = 'open';
    this.note('auto', `${who} が No.${tower + 1} の昇塔防止装置の鍵を開け、扉を開いた`);
  }
  /** who が tower のステップボルトを高さ z（地面から m）まで昇れるか。鍵の掛かった昇塔防止装置は越えられない。 */
  climb(tower, z, who) {
    if (z > antiClimb(this.line.site.design).z && this.anti_climb[tower] === 'locked') {
      this.note('blocked', `${who} は昇れない: No.${tower + 1} の昇塔防止装置に鍵が掛かっている`);
      return false;
    }
    return true;
  }
  relock(tower, who) {
    if (this.anti_climb[tower] !== 'open') return;
    this.anti_climb[tower] = 'locked';
    this.note('auto', `${who} が No.${tower + 1} の昇塔防止装置の扉を閉じ、鍵を掛けた`);
  }

  wind() {
    const base = this.stage.wind.base;
    return this.gust_name ? gust(this.stage.gusts[this.gust_name], base, this.gust_s) : base;
  }

  sag() { return this.line.workSag(this.st.method, this.tension); }

  ropeFactor() { const r = this.stage.countermeasures.rope; return this.rope_s >= r.rig_s ? r.factor : 1; }

  clearance() { return this.line.liveClearance(this.sag(), this.wind(), this.ropeFactor()); }

  meter() { return this.tool + this.stage.release.shock * this.speed; }

  get clampLoad() {
    const before = ['safety', 'pilot', 'deploy', 'rig', 'release'].includes(this.step);
    return before ? max(0, this.line.c.hold_tension - this.tool) : 0;
  }

  // 見せるだけの工程（失敗しない）
  auto() {
    const done = this.step;
    if (!AUTO_STEPS.includes(done)) throw new Error(done);
    if (done === 'safety') this.unlock(0, '作業員 A'); // 昇る前に、No.1 の昇塔防止装置の鍵を開ける（決定54）
    this.spend(done);
    this.note('auto', AUTO_LOG[done]);
    const order = this.st.method === 'hanging' ? ['safety', 'pilot', 'deploy', 'rig', 'release'] : ['safety', 'rig', 'release'];
    this.step = order[order.indexOf(done) + 1];
    if (this.step === 'deploy') { this.gust_name = 'deploy'; this.gust_s = -this.stage.gusts.deploy.start_s; }
    return done;
  }

  // ③ 吊金車の展開（直接操作: 押している間だけ曳行する。反転したら止めて、風の合間に戻す）
  placed() { const n = this.line.blocks(); return min(n, floor(this.deployed * (n + 1) + 1e-9)); }

  deployTick(dt, hold, out) {
    const g = this.stage.gusts.deploy, d = this.stage.deploy;
    if (!this.st.flips && this.placed() && this.wind() > g.flip_wind) {
      this.flipped = this.st.flips = g.flips;
      this.note('flip', `展開の途中、風で吊金車が${this.flipped}台反転した`);
      out.push(['flip', '風で吊金車が反転した！ 曳行を止めて、風の合間に戻す']);
    }
    if (!hold) return;
    if (this.flipped && this.wind() > g.fix_max_wind) { // 風に振られながら引くと、曳行ロープが電線に巻き付いていく
      this.wrap_s += dt;
      if (this.wrap_s >= d.wrap_s) {
        this.st.rope_cuts += 1;
        this.flipped = 0; this.wrap_s = 0;
        this.rework('反転した吊金車を戻さずに曳行を続け、曳行ロープが電線に巻き付いて切れた（張り直し）', 'rope_cut');
        out.push(['rework', '曳行ロープが電線に巻き付いて切れた！ 張り直し']);
      }
      return;
    }
    const before = this.placed();
    this.deployed = min(1, this.deployed + d.speed * dt / this.line.span);
    if (this.placed() > before) out.push(['placed', `吊金車 ${this.placed()}/${this.line.blocks()}台目`]);
    if (this.deployed >= 1) this.finishDeploy(out);
  }

  finishDeploy(out) {
    this.spend('deploy');
    this.st.left_flipped = this.flipped;
    this.note('auto', '吊金車を約30m間隔に展開し、曳行ロープを鉄塔に固定した');
    if (this.flipped) this.note('flip', `反転した吊金車を${this.flipped}台残したまま、展開を終えた`);
    this.flipped = 0; this.gust_name = '';
    this.step = 'rig';
    out.push(['deployed', '展開が終わった ── 曳行ロープを鉄塔に固定']);
  }

  // 無線
  radio(cmd) {
    this.spend('radio');
    const r = this.stage.radio, u = this.draws.length ? this.draws.shift() : 1;
    const heard = u < r.mishear_chance ? r.mishear[cmd] : cmd;
    this.pending.push([r.reply_s, cmd, heard]);
    this.note('radio', `こちら → ${this.stage.towers[1].id}: 「${cmd}」`);
  }

  replies(dt, out) {
    for (const p of this.pending) p[0] -= dt;
    while (this.pending.length && this.pending[0][0] <= 0) {
      const [, sent, heard] = this.pending.shift();
      this.neighbor = heard;
      out.push(['reply', `${this.stage.towers[1].id} → こちら: 「${REPLY[heard]}」`]);
      if (heard !== sent) out.push(['mishear', `「${sent}」が「${heard}」と伝わった ── 言い直す`]);
      if (heard === 'よし' && this.step === 'mount') this.finishMount();
    }
  }

  // ③ 巻き取り・クランプ解体
  releaseTick(dt, hold, out) {
    const r = this.stage.release;
    if (hold && this.neighbor === '巻け' && !this.pending.length) this.speed = min(r.speed_max, this.speed + r.accel * dt);
    else this.speed = max(0, this.speed - r.decay * dt);
    this.tool += this.speed * dt;
    this.st.peak_meter = max(this.st.peak_meter, this.meter());
    if (this.meter() > r.capacity) {
      this.crash(`巻きすぎて道具の能力（${fx(r.capacity / 1000, 1)}kN）を超え、ワイヤが切れた`);
      out.push(['accident', this.st.accident]);
    }
  }

  clampOff() {
    const hold = this.line.c.hold_tension, r = this.stage.release;
    this.spend('clamp_off');
    if (this.clampLoad > r.done_ratio * hold) {
      this.crash(`クランプを外したら電線が走った（力がまだクランプに ${fx(this.clampLoad / 1000, 1)}kN 残っていた）`);
      return 'accident';
    }
    if (this.neighbor !== '止め' || this.pending.length) this.violate('隣の鉄塔の「止め」を確かめずにクランプを外した');
    this.note('auto', 'クランプ装置を解体した');
    this.tool = 0; this.speed = 0;
    this.tension = this.line.c.work_tension;
    this.step = 'sleeve';
    this.gust_name = 'work'; this.gust_s = -this.stage.gusts.work.start_s;
    this.progress = 0;
    return this.checkUnder();
  }

  checkUnder() {
    const [name, low] = this.line.underMargins(this.st.place, this.sag()).reduce((a, b) => (b[1] < a[1] ? b : a));
    this.st.min_under = low;
    if (low < 0 && !this.st.protect) { this.crash(`電線が${name}に垂れ込んだ（防護なし）`); return 'accident'; }
    if (low < 0) this.note('protect', `垂れ込んだ電線を、${name}の上の防護（足場・ネット）が受けた`);
    return 'ok';
  }

  // ④ スリーブの処理
  decideWind(stop) {
    if (this.decision !== 'wind') return;
    this.decision = ''; this.wind_decided = true;
    if (stop) { this.wind_stop = true; this.note('stop', '強風のため作業を止めた'); }
    else this.violate(`風速 ${this.stage.wind.stop}m/s を超えても作業を続けた`);
  }

  fix() {
    if (!this.flipped || this.step !== 'deploy') return 'none';
    const g = this.stage.gusts.deploy;
    if (this.wind() > g.fix_max_wind) {
      this.spend('fix_fail');
      this.st.fix_fails += 1;
      this.note('fix', `風が ${g.fix_max_wind}m/s を超えていて、戻せなかった`);
      return 'windy';
    }
    this.flipped -= 1;
    this.wrap_s = 0;
    this.spend('fix');
    this.note('fix', `宙乗り機で近づき、反転した吊金車を戻した（残り ${this.flipped}台）`);
    return 'ok';
  }

  sleeveTick(dt, out) {
    const g = this.stage.gusts.work, stop = this.stage.wind.stop, v = this.wind();
    if (v > stop && !this.wind_decided && !this.decision) {
      this.decision = 'wind';
      out.push(['decide', `風速が ${stop}m/s を超えた ── 作業を止めるか、続けるか`]);
    }
    if (this.wind_stop && v <= stop && this.gust_s > g.rise_s + g.hold_s) {
      this.wind_stop = false;
      this.note('stop', '風が弱まったので作業を再開した');
      out.push(['resume', '風が弱まった ── 作業を再開']);
    }
    if (!(this.decision || this.wind_stop)) this.progress = min(1, this.progress + dt / this.stage.sleeve_s);
    if (this.progress >= 1 && this.gust_s >= gustLength(g)) {
      this.spend('sleeve');
      this.note('auto', 'スリーブを処理して、電線を一本ものにした');
      this.enterMount(out);
    }
  }

  enterMount(out) {
    this.step = 'mount';
    this.gust_name = ''; this.progress = 0;
    this.spend('mount');
    this.note('auto', 'アーム先に延線金車を設置した');
    out.push(['step', '延線金車を設置した']);
  }

  // ⑤ 延線金車に入れる
  counter(choice) {
    if (this.decision !== 'swing') return;
    this.decision = '';
    this.st.counter = choice;
    if (choice === 'rope') this.rope_s = 0;
    if (choice === 'stop') this.secured = true;
    this.note('counter', `2L への接近を防ぐ: ${this.stage.countermeasures[choice].name}`);
  }

  mountTick(dt, out) {
    const cm = this.stage.countermeasures, hold = this.line.c.hold_tension;
    if (this.neighbor === '緩め' && !this.pending.length && !this.gust_name && !this.st.counter && !this.decision) {
      const lead = this.st.monitor ? cm.monitor.lead_s : 0;
      this.gust_name = 'swing'; this.gust_s = -lead;
      this.decision = 'swing'; this.decide_left = cm.decide_s + lead;
      out.push(['gust', lead ? '監視員: 突風が来ます！ 2L 側へ振れます' : '突風！ 作業中の電線が 2L の側へ振れる']);
    }
    if (this.decision === 'swing') {
      this.decide_left -= dt;
      if (this.decide_left <= 0) { this.counter('none'); out.push(['late', '決められなかった（何もしない）']); }
    }
    if (this.st.counter === 'wind_up' && this.tension < cm.wind_up.target) this.tension = min(cm.wind_up.target, this.tension + cm.wind_up.rate * dt);
    if (this.secured) this.tension = min(hold, this.tension + (hold - this.line.c.work_tension) / cm.stop.secure_s * dt);
    if (this.rope_s >= 0) this.rope_s += dt;
    if (this.gust_name === 'swing') this.swingCheck(out);
    else if (this.st.counter && !this.inserted) {
      this.progress = min(1, this.progress + dt / this.stage.insert_s);
      if (this.progress >= 1) {
        this.inserted = true;
        this.spend('insert');
        this.note('auto', 'ワイヤ・レバーを入れ込み、延線金車に入れた');
        out.push(['inserted', '延線金車に入った ── 「よし」を送る']);
      }
    }
  }

  swingCheck(out) {
    const g = this.stage.gusts.swing, lim = this.stage.live, c = this.clearance();
    this.st.min_clearance = min(this.st.min_clearance, c);
    if (c < lim.clearance) {
      this.crash(`1L の電線が送電中の 2L に ${fx(c, 2)}m まで近づき、地絡（停電）`);
      out.push(['accident', this.st.accident]);
      return;
    }
    if (this.gust_s >= gustLength(g)) { this.gust_name = ''; out.push(['calm', '突風がおさまった ── 入れ込みを始める']); }
  }

  sendOk() { this.ok_early = !this.inserted; this.radio('よし'); }

  finishMount() {
    if (this.ok_early) {
      this.ok_early = false;
      this.rework('入り終わる前に「よし」を送り、隣の側で金車に入っていなかった', 'unseated');
      this.neighbor = '緩め';
      return;
    }
    if (this.st.left_flipped) {
      this.crash('反転したままの吊金車に、延線ワイヤをつなぐ専用クランプ（耐張クランプ＋連繋ワイヤ）が絡んだ');
      return;
    }
    this.note('auto', 'エンジン場とドラム場をワイヤで結んだ');
    this.st.done = true;
    this.step = 'done';
    this.note('done', '延線できる状態になった');
    for (const k of [0, 1]) this.relock(k, '最後に降りた人'); // 作業が終わって降りたら、昇塔防止装置を元に戻す
  }

  tick(dt, hold = false) {
    if (this.over || AUTO_STEPS.includes(this.step)) return [];
    const out = [];
    this.st.minutes += dt * this.stage.time_scale;
    if (this.gust_name) this.gust_s += dt;
    this.replies(dt, out);
    if (this.over) return out;
    if (this.step === 'deploy') this.deployTick(dt, hold, out);
    else if (this.step === 'release') this.releaseTick(dt, hold, out);
    else if (this.step === 'sleeve') this.sleeveTick(dt, out);
    else if (this.step === 'mount') this.mountTick(dt, out);
    return out;
  }

  // 精算
  settle() {
    const c = this.stage.contract, st = this.st, stg = this.stage, p = c.payout;
    if (st.accident) {
      const loss = -pyRound(p * c.accident_rate);
      return {outcome: '事故', lines: [[`事故: ${st.accident}`, 0], ['損害賠償（請負額の30%）', loss]], total: loss, rank: 'D', checks: this.checks()};
    }
    if (!st.done) return {outcome: '未完', lines: [['張替の準備が終わっていないため支払いなし', 0]], total: 0, rank: 'D', checks: this.checks()};
    const lines = [['請負額', p]], over = st.minutes - c.deadline_min;
    if (over > 0) lines.push([`工期超過 ${fx(over, 0)}分`, -pyRound(min(c.late_cap * p, c.late_yen_per_min * over))]);
    else lines.push([`早期完工 ${fx(-over, 0)}分`, pyRound(min(c.early_cap * p, c.early_yen_per_min * -over))]);
    lines.push([`人件費（班の拘束 ${fx(st.minutes, 0)}分）`, -pyRound(c.crew_yen_per_min * st.minutes)]);
    if (st.method === 'hanging') lines.push([`吊金車 ${this.line.blocks()}台`, -(this.method.yen + stg.hanging.block_yen * this.line.blocks())]);
    if (st.protect) lines.push([stg.protection.name, -stg.protection.yen]);
    if (st.monitor) lines.push([stg.countermeasures.monitor.name, -stg.countermeasures.monitor.yen]);
    if (st.counter === 'rope') lines.push([stg.countermeasures.rope.name, -stg.countermeasures.rope.yen]);
    if (st.violations.length) lines.push([`安全違反 ${st.violations.length}回`, -pyRound(p * c.violation_rate * st.violations.length)]);
    const total = lines.reduce((s, x) => s + x[1], 0);
    return {outcome: '完了', lines, total, rank: c.rank.find(([, lo]) => total / p >= lo)[0], checks: this.checks()};
  }

  checks() {
    const st = this.st, lim = this.stage.live.clearance, cap = this.stage.release.capacity, mc = st.min_clearance, mu = st.min_under;
    return [
      ['径間の下の物との離隔', mu === Infinity ? '—' : `余裕 ${fx(mu, 1)}m${st.protect ? '（防護あり）' : ''}`, mu >= 0 || st.protect],
      ['巻き取り（張力計の最大）', `${fx(st.peak_meter / 1000, 1)}kN（能力 ${fx(cap / 1000, 1)}kN）`, st.peak_meter <= cap],
      ['2L との離隔（いちばん近づいた所）', mc === Infinity ? '—' : `${fx(mc, 2)}m（安全 ${fx(lim, 1)}m）`, mc >= lim],
      ['吊金車の展開（反転を戻した）', st.method !== 'hanging' ? '—' : `反転 ${st.flips}台・曳行ロープの切断 ${st.rope_cuts}回`, !st.rope_cuts && !st.left_flipped],
      ['延線金車（隣の確認）', st.done ? '延線できる状態' : '未完了', st.done && !st.reworks.length],
      ['昇塔防止装置（作業後に元に戻した）', Object.values(this.anti_climb).every(v => v === 'locked') ? '両方とも鍵を掛けた' : '開いたまま',
        st.done && Object.values(this.anti_climb).every(v => v === 'locked')],
      ['安全違反', `${st.violations.length}回`, !st.violations.length],
      ['工期', `${fx(st.minutes, 0)}分（目標 ${this.stage.contract.deadline_min}分）`, st.minutes <= this.stage.contract.deadline_min],
    ];
  }
}

// ---------------------------------------------------------------- 決まった遊び方で最後まで（towersim/rewiring/drive.py の移植）
export const DT = .25;

function wait(job, until, limit = 120, hold = () => false, each = () => {}) {
  let t = 0;
  while (!job.over && !until(job) && t < limit) { each(job); job.tick(DT, hold(job)); t += DT; }
}

function say(job, word, tries = 6) {
  for (let i = 0; i < tries; i++) {
    if (job.over || job.neighbor === word) return;
    job.radio(word);
    wait(job, j => !j.pending.length);
  }
}

export function drive(line, plan, draws = []) {
  const job = new Job(line, {place: plan.place ?? 'town', method: plan.method ?? 'hanging', protect: plan.protect ?? false,
    monitor: plan.monitor ?? false, draws});
  while (AUTO_STEPS.includes(job.step)) { job.auto(); if (job.step === 'deploy') driveDeploy(job, plan); }
  if (job.over) return job;
  driveRelease(job, plan);
  if (job.over) return job;
  driveSleeve(job, plan);
  if (job.over) return job;
  driveMount(job, plan);
  return job;
}

function driveRelease(job, plan) {
  const r = job.stage.release, hold = job.line.c.hold_tension;
  say(job, '巻け');
  const target = plan.early_stop ? .4 * hold : r.done_ratio * hold * .5;
  const policy = plan.wind === 'hold' ? () => true : j => j.meter() < r.green * r.capacity && j.clampLoad > target;
  wait(job, j => j.clampLoad <= target && j.speed === 0, 120, policy,
    j => { if (j.neighbor !== '巻け' && !j.pending.length) say(j, '巻け'); });
  if (job.over) return;
  if (!plan.no_stop) say(job, '止め');
  job.clampOff();
}

function driveDeploy(job, plan) {
  const g = job.stage.gusts.deploy, fix = plan.fix ?? 'lull';
  const hold = j => !j.flipped || fix === 'never' || (fix === 'leave' && j.wind() <= g.fix_max_wind);
  wait(job, j => j.step !== 'deploy', 200, hold, j => {
    if (j.flipped && (fix === 'spam' || (fix === 'lull' && j.wind() <= g.fix_max_wind))) j.fix();
  });
}

function driveSleeve(job, plan) {
  wait(job, j => j.step !== 'sleeve', 200, () => false, j => {
    if (j.decision === 'wind' && plan.wind_call) j.decideWind(plan.wind_call === 'stop');
  });
}

function driveMount(job, plan) {
  const counter = plan.counter ?? 'rope';
  say(job, '緩め');
  const each = j => {
    if (j.decision === 'swing' && counter !== 'late') j.counter(counter);
    if (j.neighbor !== '緩め' && !j.pending.length && !j.inserted) say(j, '緩め');
  };
  wait(job, j => j.inserted || (plan.ok_early && j.st.counter && !j.gust_name), 120, () => false, each);
  if (job.over) return;
  for (let i = 0; i < 4; i++) {
    job.sendOk();
    wait(job, j => !j.pending.length);
    if (job.over) return;
    wait(job, j => j.inserted, 60, () => false, each);
  }
}

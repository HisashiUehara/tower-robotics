// 張替の縦切り版 ── 現場のルール。towersim/rewiring/model.py の移植（PC版が基準: 決定31）。
// 数値はすべてステージ JSON にある。作業は「分」、突風などの出来事は「秒」。乱数は呼ぶ側が 0〜1 の値で渡す。
// 未確認の用語・手順（docs/PLAN.md の D-10）は、推測した決まりを判定に入れない。
import {Site, pyRound} from './stringing-model.mjs';

const {hypot, sin, cos, atan2, abs, max, min} = Math;
const find = (list, id) => list.find(x => x.id === id);

export const STEPS = ['safety', 'rig', 'release', 'sleeve', 'mount', 'done'];
export const STEP_NAME = {safety: '安全の準備', rig: '仕掛け準備', release: '巻き取り・クランプ解体',
  sleeve: 'スリーブの処理', mount: '延線金車に入れる', done: '完了'};
export const REPLY = {'巻け': '巻きます', '止め': '止めます', '緩め': '緩めます', 'よし': 'よし'};
export const SLEEVE_ORDER = ['cut', 'clamp_a', 'wire_a', 'clamp_b', 'wire_b'];
export const SLEEVE_NAME = {cut: '電線を切る', clamp_a: 'こちら側にクランプを入れる', wire_a: 'こちら側のクランプにワイヤ線を足す',
  clamp_b: '反対側にクランプを入れる', wire_b: '反対側のクランプにワイヤ線を足す'};
const SLEEVE_MIN = {cut: 'cut', clamp_a: 'clamp', clamp_b: 'clamp', wire_a: 'wire', wire_b: 'wire'};
/** Python の f"{n:.{d}f}" と同じ書き方（ちょうど半分は偶数へ丸める）。 */
const fx = (n, d) => (pyRound(n * 10 ** d) / 10 ** d).toFixed(d);

// ---------------------------------------------------------------- 幾何と風
export class Line {
  constructor(stage, towerSpec) {
    this.stage = stage;
    this.site = new Site(stage, towerSpec);
    this.c = stage.conductor;
    const [a, b] = stage.towers;
    this.span = hypot(b.x - a.x, b.y - a.y);
  }

  circuit(id) { return find(this.stage.circuits, id); }
  phase(id) { return find(this.stage.phases, id); }
  mount(id) { return find(this.stage.mounts, id); }

  point(tower, cid, pid, mount = 'arm_tip') {
    const d = this.site.design, t = this.stage.towers[tower];
    const reach = d.waist_width / 2 + d.arm_length - this.mount(mount).inset;
    const z = this.site.ground(t.x, t.y) + d.arm_levels[this.phase(pid).arm_index] - this.c.drop;
    return [t.x, t.y + this.circuit(cid).side * reach, z];
  }

  sag(tension) { return this.c.w * this.span ** 2 / (8 * tension); }

  windForce(v) {
    const w = this.stage.wind;
    return .5 * w.air * v * v * w.cd * this.c.diameter;
  }

  blowout(tension, v) {
    const phi = atan2(this.windForce(v), this.c.w), s = this.sag(tension);
    return [s * sin(phi), s * cos(phi)];
  }

  midY(cid, pid, mount, tension, v, factor = 1) {
    const a = this.point(0, cid, pid, mount), b = this.point(1, cid, pid, mount);
    return (a[1] + b[1]) / 2 + this.stage.wind.toward * this.blowout(tension, v)[0] * factor;
  }

  /** 作業中の 1L上相と、送電中の 2L上相との、径間の中央での横の間隔（m）と、その相。 */
  liveClearance(tension, v, mount, rope) {
    const {circuit: cid, phase: pid} = this.stage.target;
    const live = this.stage.circuits.find(c => c.live).id;
    const f = rope ? this.stage.countermeasures.rope.factor : 1;
    const y1 = this.midY(cid, pid, mount, tension, v, f);
    const y2 = this.midY(live, pid, 'arm_tip', this.c.hold_tension, v);
    return [abs(y1 - y2), `${live}${pid}`];
  }
}

export function gust(g, base, s) {
  const r = g.rise_s, h = g.hold_s, f = g.fall_s;
  if (s < 0 || s >= r + h + f) return base;
  const k = s < r ? s / r : s < r + h ? 1 : 1 - (s - r - h) / f;
  return base + (g.peak - base) * k;
}

export const gustLength = g => g.rise_s + g.hold_s + g.fall_s;

// ---------------------------------------------------------------- 工事
export const newStats = (method, monitor) => ({method, tool: '', mount: '', monitor, rope: false, minutes: 0,
  violations: [], reworks: [], accident: '', min_clearance: Infinity, flips: 0, stops: 0, done: false});

export class Job {
  constructor(line, {method = 'hanging', monitor = false, draws = []} = {}) {
    this.line = line;
    this.stage = line.stage;
    this.st = newStats(method, monitor);
    this.draws = [...draws];
    this.step = 'safety';
    this.log = [];
    this.checked = new Set();
    this.grounded = new Set();
    this.neighbor = '止め';
    this.pending = [];
    const hold = line.c.hold_tension;
    this.clamp_load = hold;
    this.tool_load = 0;
    this.tension = hold;
    this.sleeve_done = [];
    this.gust_name = '';
    this.gust_s = 0;
    this.flipped = false;
    this.flip_s = 0;
    this.rope_s = -1;
    this.stopped = false;
    this.wind_warned = false;
    this.close_warned = false;
    this.swing_done = false;
    this.mount_id = '';
    this.inserted = false;
    this.st.minutes += find(this.stage.methods, method).extra_min;
  }

  get tgt() { return [this.stage.target.circuit, this.stage.target.phase]; }
  key(cid, pid) { return `${cid}|${pid}`; }
  note(kind, text) { this.log.push([pyRound(this.st.minutes * 1e6) / 1e6, kind, text]); }
  spend(key) { this.st.minutes += this.stage.minutes[key]; }
  violate(text) { this.st.violations.push(text); this.note('violation', `安全違反: ${text}`); }
  rework(text, key) { this.st.reworks.push(text); this.spend(key); this.note('rework', `手戻り: ${text}`); }
  crash(text) { this.st.accident = text; this.step = 'done'; this.note('accident', `事故: ${text}`); }
  get over() { return Boolean(this.st.accident) || this.st.done; }

  wind() {
    const base = this.stage.wind.base;
    return this.gust_name ? gust(this.stage.gusts[this.gust_name], base, this.gust_s) : base;
  }

  ropeReady() { return this.rope_s >= this.stage.countermeasures.rope.rig_s; }
  clearance() { return this.line.liveClearance(this.tension, this.wind(), this.mount_id || 'arm_tip', this.ropeReady()); }

  // ① 安全の準備
  check(cid, pid) {
    this.spend('check');
    if (this.line.circuit(cid).live) { this.crash(`送電中の${cid}${pid}に近づいた（地絡）`); return 'accident'; }
    this.checked.add(this.key(cid, pid));
    this.note('check', `${cid}${pid}を検電: 電気なし`);
    return 'ok';
  }

  ground(cid, pid) {
    this.spend('ground');
    if (this.line.circuit(cid).live) { this.crash(`送電中の${cid}${pid}に接地線を付けようとした（地絡）`); return 'accident'; }
    if (!this.checked.has(this.key(cid, pid))) this.violate(`検電の前に${cid}${pid}へ接地線を付けた`);
    this.grounded.add(this.key(cid, pid));
    this.note('ground', `${cid}${pid}に接地線を取り付け`);
    return 'ok';
  }

  leaveSafety() {
    const k = this.key(...this.tgt);
    if (!this.grounded.has(k)) { this.crash('接地線なしで電線に触れ、2L からの誘導の電気で感電'); return 'accident'; }
    if (!this.checked.has(k)) this.violate('検電をしないで作業に入った');
    this.step = 'rig';
    return 'ok';
  }

  // ② 仕掛け準備（使い分けの決まりは未確認: D-10 Q4。結果は変えない）
  rig(tool) {
    this.st.tool = tool;
    this.spend('rig');
    this.note('rig', `電線に乗り、${find(this.stage.tools, tool).name}をワイヤで組んだ`);
    this.step = 'release';
  }

  // 無線
  radio(cmd) {
    this.spend('radio');
    const r = this.stage.radio, u = this.draws.length ? this.draws.shift() : 1;
    const heard = u < r.mishear_chance ? r.mishear[cmd] : cmd;
    this.pending.push([r.reply_s, heard]);
    this.note('radio', `こちら → ${this.stage.towers[1].id}: 「${cmd}」`);
  }

  waitingReply() { return this.pending.length > 0; }

  // ③ 巻き取り・クランプ解体
  clampOff() {
    const hold = this.line.c.hold_tension, r = this.stage.release;
    this.spend('clamp_off');
    if (this.clamp_load > r.done_ratio * hold) {
      this.crash(`クランプを外したら電線が走った（力がまだクランプに ${fx(this.clamp_load / 1000, 1)}kN 残っていた）`);
      return 'accident';
    }
    if (this.neighbor !== '止め' || this.pending.length) this.violate('隣の鉄塔の「止め」を確かめずにクランプを外した');
    this.clamp_load = 0;
    this.tension = this.line.c.work_tension;
    this.note('clamp', 'クランプ装置を解体した');
    this.step = 'sleeve';
    if (find(this.stage.methods, this.st.method).flips) { this.gust_name = 'flip'; this.gust_s = 0; }
    return 'ok';
  }

  // ④ スリーブの処理（順番だけを判定する。切る場所・クランプの種類は D-10 Q1・Q2 で未確認）
  sleeve(action) {
    if (this.flipped) return 'flipped';
    const want = this.sleeve_done.length < SLEEVE_ORDER.length ? SLEEVE_ORDER[this.sleeve_done.length] : null;
    if (action !== want) return 'order';
    this.windyWork();
    this.spend(SLEEVE_MIN[action]);
    this.sleeve_done.push(action);
    this.note('sleeve', SLEEVE_NAME[action]);
    return 'ok';
  }

  windyWork() {
    const stop = this.stage.wind.stop;
    if (this.wind() > stop && !this.wind_warned) {
      this.wind_warned = true;
      this.violate(`風速 ${stop}m/s を超えても作業を続けた`);
    }
  }

  get onePiece() { return this.sleeve_done.length === SLEEVE_ORDER.length; }

  leaveSleeve() {
    if (this.flipped || this.gust_name === 'flip') return 'wind';
    this.step = 'mount';
    return 'ok';
  }

  fixFlip() {
    const g = this.stage.gusts.flip;
    if (!this.flipped) return 'none';
    if (this.wind() > g.fix_max_wind) {
      this.spend('fix_fail');
      this.note('fix', `風が強くて（${fx(this.wind(), 1)}m/s）吊金車を戻せない`);
      return 'windy';
    }
    this.flipped = false;
    this.note('fix', '反転した吊金車を戻した');
    return 'ok';
  }

  // ⑤ 延線金車に入れる
  chooseMount(mount) {
    this.mount_id = mount;
    this.st.mount = mount;
    this.spend('mount');
    this.note('mount', `延線金車を${this.line.mount(mount).name}に設置`);
  }

  startRope() {
    if (this.rope_s >= 0) return 'already';
    this.rope_s = 0;
    this.st.rope = true;
    this.note('rope', '振れ止めロープを取り始めた');
    return 'ok';
  }

  toggleStop() {
    if (!this.stopped) {
      this.stopped = true;
      this.st.stops += 1;
      this.note('stop', '作業中止。電線を保持の張力に戻す');
      return 'stopped';
    }
    if (this.wind() > this.stage.wind.stop) return 'windy';
    this.stopped = false;
    this.note('stop', '作業再開');
    return 'resumed';
  }

  insert() {
    if (this.gust_name === 'swing') return 'wind';
    if (this.neighbor !== '緩め' || this.pending.length) return 'neighbor';
    if (!this.onePiece) {
      this.rework('電線が一本ものになっておらず、延線金車を通らない（スリーブの処理をやり直し）', 'not_one_piece');
      this.sleeve_done = [...SLEEVE_ORDER];
    }
    this.spend('insert');
    this.inserted = true;
    this.note('insert', `ワイヤ・レバーを入れ込み、${this.line.mount(this.mount_id).name}の延線金車に入れた`);
    return 'ok';
  }

  finish() {
    if (!this.inserted) return 'not_inserted';
    if (this.neighbor !== 'よし' || this.pending.length) this.rework('隣の「よし」を待たずに進め、隣の側で金車に入っていなかった', 'unseated');
    this.st.done = true;
    this.step = 'done';
    this.note('done', '延線できる状態になった');
    return 'ok';
  }

  // 時間（出来事の間）。dt 秒。windUp は ↑（レバーで巻く）を押しているか
  tick(dt, windUp = false) {
    if (this.over) return [];
    const out = [], stg = this.stage, cm = stg.countermeasures;
    this.st.minutes += dt * stg.time_scale;
    for (const p of this.pending) p[0] -= dt;
    while (this.pending.length && this.pending[0][0] <= 0) {
      const heard = this.pending.shift()[1];
      this.neighbor = heard;
      out.push(['reply', `${stg.towers[1].id} → こちら: 「${REPLY[heard]}」`]);
    }
    const hold = this.line.c.hold_tension;
    if (this.step === 'release' && windUp && this.neighbor === '巻け') {
      this.tool_load += stg.release.wind_up_rate * dt;
      this.clamp_load = max(0, hold - this.tool_load);
    }
    if (this.step === 'mount') this.mountTick(dt, windUp, out);
    const load = max(this.tool_load, this.step === 'mount' ? this.tension : 0);
    if (load > stg.wind_capacity) {
      this.crash(`巻きすぎて道具の能力（${fx(stg.wind_capacity / 1000, 1)}kN）を超え、ワイヤが切れた`);
      return [...out, ['accident', this.st.accident]];
    }
    if (this.gust_name && this.gustTick(dt, out)) return out;
    if (this.rope_s >= 0) this.rope_s += dt;
    return out;
  }

  mountTick(dt, windUp, out) {
    const stg = this.stage, cm = stg.countermeasures, hold = this.line.c.hold_tension;
    if (windUp && !this.stopped) this.tension += cm.wind_up_rate * dt;
    if (this.stopped) this.tension = min(hold, this.tension + (hold - stg.conductor.work_tension) / cm.secure_s * dt);
    if (this.neighbor === '緩め' && !this.pending.length && !this.swing_done && !this.gust_name) {
      const lead = this.st.monitor ? cm.monitor.lead_s : 0;
      this.gust_name = 'swing';
      this.gust_s = -lead;
      out.push(['gust', lead ? '監視員: 突風が来ます！ 2L 側へ振れます' : '突風！ 作業中の電線が 2L の側へ振れる']);
    }
  }

  /** 突風を進める。事故で終わったら true。 */
  gustTick(dt, out) {
    const stg = this.stage, g = stg.gusts[this.gust_name];
    this.gust_s += dt;
    const v = this.wind();
    if (this.gust_name === 'flip') {
      if (!this.flipped && v > g.flip_wind && !this.st.flips) {
        this.flipped = true;
        this.flip_s = 0;
        this.st.flips += 1;
        this.note('flip', '風で吊金車が反転した');
        out.push(['flip', '風で吊金車が反転した！ 風の合間に戻す']);
      }
      if (this.flipped) {
        this.flip_s += dt;
        if (this.flip_s > g.fix_limit_s) {
          this.crash('反転した吊金車を戻さず、電線が外れて落ちた（落線）');
          out.push(['accident', this.st.accident]);
          return true;
        }
      }
    }
    if (this.gust_name === 'swing') {
      const [c, near] = this.clearance();
      this.st.min_clearance = min(this.st.min_clearance, c);
      if (c < stg.live.warn && !this.close_warned) {
        this.close_warned = true;
        out.push(['close', `${near}まで ${fx(c, 1)}m！`]);
      }
      if (c < stg.live.clearance) {
        this.crash(`1L の電線が送電中の${near}に ${fx(c, 1)}m まで近づき、地絡（停電）`);
        out.push(['accident', this.st.accident]);
        return true;
      }
    }
    if (this.gust_s >= gustLength(g) && !this.flipped) {
      if (this.gust_name === 'swing') {
        this.swing_done = true;
        out.push(['calm', '突風がおさまった']);
      }
      this.gust_name = '';
    }
    return false;
  }

  // 精算
  settle() {
    const c = this.stage.contract, st = this.st, cm = this.stage.countermeasures, p = c.payout;
    if (st.accident) {
      const loss = -pyRound(p * c.accident_rate);
      return {outcome: '事故', lines: [[`事故: ${st.accident}`, 0], ['損害賠償（請負額の30%）', loss]], total: loss, rank: 'D', checks: this.checks()};
    }
    if (!st.done) return {outcome: '未完', lines: [['張替の準備が終わっていないため支払いなし', 0]], total: 0, rank: 'D', checks: this.checks()};
    const lines = [['請負額', p]], over = st.minutes - c.deadline_min;
    if (over > 0) lines.push([`工期超過 ${fx(over, 0)}分`, -pyRound(min(c.late_cap * p, c.late_yen_per_min * over))]);
    else lines.push([`早期完工 ${fx(-over, 0)}分`, pyRound(min(c.early_cap * p, c.early_yen_per_min * -over))]);
    lines.push([`人件費（班の拘束 ${fx(st.minutes, 0)}分）`, -pyRound(c.crew_yen_per_min * st.minutes)]);
    if (st.monitor) lines.push([cm.monitor.name, -cm.monitor.yen]);
    if (st.rope) lines.push([cm.rope.name, -cm.rope.yen]);
    if (st.violations.length) lines.push([`安全違反 ${st.violations.length}回`, -pyRound(p * c.violation_rate * st.violations.length)]);
    const total = lines.reduce((s, x) => s + x[1], 0);
    const rank = c.rank.find(([, lo]) => total / p >= lo)[0];
    return {outcome: '完了', lines, total, rank, checks: this.checks()};
  }

  checks() {
    const st = this.st, lim = this.stage.live.clearance, k = this.key(...this.tgt), mc = st.min_clearance;
    const ok = (b, y, n) => (b ? y : n);
    return [
      ['検電・接地（1L上相）', `検電${ok(this.checked.has(k), '○', '×')} 接地${ok(this.grounded.has(k), '○', '×')}`,
        this.checked.has(k) && this.grounded.has(k)],
      ['電線が一本もの', this.onePiece ? 'なった' : 'なっていない', this.onePiece],
      ['延線金車（隣の確認）', st.done ? '延線できる状態' : '未完了', st.done && !st.reworks.length],
      ['2L との離隔（いちばん近づいた所）', mc === Infinity ? '—' : `${fx(mc, 1)}m（安全 ${fx(lim, 1)}m）`, mc >= lim],
      ['安全違反', `${st.violations.length}回`, !st.violations.length],
      ['工期', `${fx(st.minutes, 0)}分（目標 ${this.stage.contract.deadline_min}分）`, st.minutes <= this.stage.contract.deadline_min],
    ];
  }
}

// ---------------------------------------------------------------- 決まった手順で最後まで（towersim/rewiring/drive.py の移植）
export const DT = .25;

function wait(job, until, limit = 120, windUp = () => false) {
  let t = 0;
  while (!job.over && !until(job) && t < limit) { job.tick(DT, windUp(job)); t += DT; }
}

export function drive(line, plan, draws = []) {
  const job = new Job(line, {method: plan.method ?? 'hanging', monitor: plan.monitor ?? false, draws});
  const [cid, pid] = job.tgt;
  if (plan.wrong_circuit) { job.check('2L', pid); return job; }
  if (!plan.skip_check) job.check(cid, pid);
  if (!plan.skip_ground) job.ground(cid, pid);
  if (job.leaveSafety() !== 'ok') return job;
  job.rig(plan.tool ?? 'lever');
  if (!plan.unwind) {
    job.radio('巻け');
    wait(job, j => !j.waitingReply());
    wait(job, j => j.clamp_load <= 0 || j.neighbor !== '巻け', 120, j => j.neighbor === '巻け');
  }
  if (!plan.skip_neighbor) { job.radio('止め'); wait(job, j => !j.waitingReply()); }
  if (job.clampOff() !== 'ok') return job;
  for (const a of plan.sleeve_order ?? SLEEVE_ORDER) {
    wait(job, j => !j.flipped);
    if (job.flipped) break;
    job.sleeve(a);
    wait(job, j => j.flipped || !j.gust_name, DT * 8);
    while (job.flipped && !job.over) {
      wait(job, j => j.wind() <= j.stage.gusts.flip.fix_max_wind);
      job.fixFlip();
    }
  }
  wait(job, j => j.leaveSleeve() === 'ok' || j.step === 'mount');
  if (job.over) return job;
  driveMount(job, plan);
  return job;
}

function driveMount(job, plan) {
  job.chooseMount(plan.mount ?? 'arm_tip');
  const counter = plan.counter ?? 'rope';
  if (counter === 'rope') { job.startRope(); wait(job, j => j.ropeReady()); }
  job.radio('緩め');
  wait(job, j => !j.waitingReply());
  if (counter === 'stop') { wait(job, j => j.gust_name === 'swing' && j.gust_s > 0); job.toggleStop(); }
  const target = plan.wind_up_to ?? 9500;
  wait(job, j => j.swing_done, 60, j => counter === 'wind_up' && j.tension < target);
  if (job.over) return;
  if (job.stopped) job.toggleStop();
  if (job.neighbor !== '緩め') { job.radio('緩め'); wait(job, j => !j.waitingReply()); }
  job.insert();
  if (!plan.skip_last_ok) { job.radio('よし'); wait(job, j => !j.waitingReply()); }
  job.finish();
}

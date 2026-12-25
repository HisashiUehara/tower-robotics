// 現場のロジック。towersim/site/model.py の移植で、描画やDOMには触れない。
// 定数・計算式・文言はPC版と同じ。native-parity.json との突き合わせを model.test.mjs で行う。
import {parts as design} from './design.mjs';

export const BASE = 8, DIAG = BASE * Math.SQRT2;
export const KIND_NAME = ['主柱', '水平材', '筋交い'];
export const BUNDLE_NAME = ['主柱材', '水平材', '筋交い材'];
export const BUNDLES = [0, 1, 2];
export const LEG = 0, HORIZONTAL = 1, BRACE = 2;
export const FOOT_TOL_MM = 5, FOOT_GOOD_MM = 2, TILT_TOL_MM = 3, FIT_MM = 4, SETTLE_MM = .5;
export const STOP_WIND = 10, GRACE_S = 3, DEFLECT_LIMIT_MM = 5, TORQUE_BAND = .12;
export const PAYOUT = 1_800_000, DEADLINE_S = 420;

export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
export const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const sum = a => a.reduce((x, y) => x + y, 0);

const lengthOf = p => Math.hypot(...p.a.map((v, i) => v - p.b[i]));
export const corner = k => [[4, 4], [-4, 4], [-4, -4], [4, -4]][k];
export const newParts = () => design.map(p => ({...p, name: `${KIND_NAME[p.kind]} ${p.id}`, length: lengthOf(p), installed: false, wrong: false}));

/** ロボットが取り違える相手: 筋交いは勝手違い、水平材は隣の面の部材。 */
export function mirrorId(id) {
  if (id[0] === 'D') return id.slice(0, -1) + (id.endsWith('a') ? 'b' : 'a');
  if (id[0] === 'H') return `H${Number(id[1]) % 4 + 1}`;
  return id;
}

// ---------------------------------------------------------------- 基礎
/** 根開き4辺・対角2本の設計値からのずれ(mm)と、脚の平均ずれ。errs は脚ごとの [x, y] mm。 */
export function foundationReport(errs) {
  const p = errs.map(([x, y], k) => [corner(k)[0] + x / 1000, corner(k)[1] + y / 1000]);
  const between = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1]);
  const sides = [0, 1, 2, 3].map(k => (between(k, (k + 1) % 4) - BASE) * 1000);
  const diags = [0, 1].map(k => (between(k, k + 2) - DIAG) * 1000);
  const all = [...sides, ...diags];
  return {
    sides, diags,
    worst: Math.max(...all.map(Math.abs)),
    outside: all.filter(v => Math.abs(v) > FOOT_TOL_MM).length,
    tilt: Math.hypot(...[0, 1].map(i => sum(errs.map(e => e[i])) / 4))
  };
}

// ---------------------------------------------------------------- 自動運転の資材運搬
const LOAD_XY = [-15, 9];
const ROUTE = [[-15, 9], [-9.5, 9], [-4, 9], [-1, 8.2], [1.5, 8]];
const ROUTE_S = [0];
for (let i = 1; i < ROUTE.length; i++) ROUTE_S.push(ROUTE_S[i - 1] + Math.hypot(ROUTE[i][0] - ROUTE[i - 1][0], ROUTE[i][1] - ROUTE[i - 1][1]));
const ROUTE_LEN = ROUTE_S.at(-1);
const NARROW = [4.5, 10.2], SPEED = 2.2, GAP = 7, LOAD_S = 3, UNLOAD_S = 3;
export const inNarrow = s => s >= NARROW[0] && s <= NARROW[1];
export const headingOut = v => ['loading', 'out', 'unloading'].includes(v.state);
export const VEHICLE_STATE = {idle: '待機', loading: '積込み', out: '運搬中', unloading: '荷下ろし', back: '帰り'};

function routePoint(s) {
  s = clamp(s, 0, ROUTE_LEN);
  const i = clamp(ROUTE_S.findIndex(d => d >= s) - 1, 0, ROUTE.length - 2);
  const a = ROUTE[i], b = ROUTE[i + 1], t = (s - ROUTE_S[i]) / (ROUTE_S[i + 1] - ROUTE_S[i]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Math.atan2(b[1] - a[1], b[0] - a[0])];
}

export class Logistics {
  constructor(order) {
    this.queue = [...order];
    this.vehicles = [0, -GAP].map((s, i) => ({name: `AGV-${i + 1}`, s, state: 'idle', load: null, timer: 0, waiting: ''}));
    this.arrived = new Map(); // 部材の種類 → 荷揃えが終わった時刻
    this.bayBusy = false;
    this.time = 0;
  }
  ready(kind) { return this.arrived.has(kind); }
  get done() { return this.arrived.size === BUNDLES.length; }

  #blocked(v, ds) {
    for (const o of this.vehicles) {
      if (o === v) continue;
      const ahead = (o.s - v.s) * Math.sign(ds);
      if (headingOut(o) === headingOut(v) && o.state !== 'idle' && ahead > 0 && ahead < GAP) return '車間距離を確保';
      const entering = !inNarrow(v.s) && inNarrow(v.s + ds);
      if (entering && inNarrow(o.s) && headingOut(o) !== headingOut(v) && ['out', 'back'].includes(o.state)) return '一車線: すれ違い待ち';
    }
    return '';
  }
  #bayTaken(v) { return this.vehicles.some(o => o !== v && o.s <= 1 && ['idle', 'loading'].includes(o.state)); }

  step(dt) {
    this.time += dt;
    const msgs = [];
    for (const v of this.vehicles) {
      v.waiting = '';
      if (v.state === 'idle') {
        if (v.s < 0) {
          if (!this.bayBusy && !this.vehicles.some(o => o.state === 'loading')) v.s = Math.min(0, v.s + SPEED * dt);
          else v.waiting = '積込み待ち';
          continue;
        }
        if (this.queue.length && !this.bayBusy) {
          Object.assign(v, {load: this.queue.shift(), state: 'loading', timer: LOAD_S});
          this.bayBusy = true;
          msgs.push(`${v.name}: ${BUNDLE_NAME[v.load]}を積込み`);
        }
      } else if (v.state === 'loading') {
        v.timer -= dt;
        if (v.timer <= 0) { v.state = 'out'; this.bayBusy = false; }
      } else if (v.state === 'unloading') {
        v.timer -= dt;
        if (v.timer <= 0) {
          this.arrived.set(v.load, this.time);
          msgs.push(`${BUNDLE_NAME[v.load]}が到着・荷揃え完了`);
          Object.assign(v, {load: null, state: 'back'});
        }
      } else {
        const ds = (v.state === 'out' ? SPEED : -SPEED) * dt;
        v.waiting = this.#blocked(v, ds);
        if (v.waiting) continue;
        if (v.state === 'back' && v.s + ds < GAP && this.#bayTaken(v)) {
          v.waiting = this.queue.length ? '積込み場所の空き待ち' : '待機';
          continue;
        }
        v.s = clamp(v.s + ds, 0, ROUTE_LEN);
        if (v.state === 'out' && v.s >= ROUTE_LEN) Object.assign(v, {state: 'unloading', timer: UNLOAD_S});
        else if (v.state === 'back' && v.s <= 0) v.state = 'idle';
      }
    }
    return msgs;
  }

  /** 現場座標の [x, y, 向き]。一車線の橋の外では、行きと帰りで車線を分ける。 */
  pose(v) {
    if (v.s < 0) return [LOAD_XY[0], LOAD_XY[1] - 3.5 * (-v.s / GAP), 0];
    const [x, y, yaw] = routePoint(v.s);
    const lane = inNarrow(v.s) ? 0 : headingOut(v) ? -1.3 : 1.3;
    return [x - Math.sin(yaw) * lane, y + Math.cos(yaw) * lane, yaw];
  }
}

// ---------------------------------------------------------------- 風
export function gustExtra({t0, ramp = 6, hold = 14}, t) {
  const u = t - t0;
  if (u < 0 || u > 2 * ramp + hold) return 0;
  return smooth(u < ramp ? u / ramp : u < ramp + hold ? 1 : 1 - (u - ramp - hold) / ramp);
}

export class Wind {
  constructor(rand, mean = 4) {
    this.mean = mean;
    this.ph = [0, 1, 2].map(() => rand() * 2 * Math.PI);
    this.gusts = [];
  }
  base(t) {
    const p = this.ph;
    return this.mean + .9 * Math.sin(.21 * t + p[0]) + .5 * Math.sin(.67 * t + p[1]) + .25 * Math.sin(1.9 * t + p[2]);
  }
  speed(t) {
    let v = this.base(t);
    for (const g of this.gusts) v = Math.max(v, v + gustExtra(g, t) * (g.peak - this.mean));
    return Math.max(0, v);
  }
}

// ---------------------------------------------------------------- 骨組の簡単な剛性計算
const E_STEEL = 205e9, BRACE_AREA = .75e-3, LEG_I = 1.5e-6, GUY_K = .8e6, CD = 2;

export function faceDeflection(parts, guyed, k, wind) {
  const n = (k + 1) % 4;
  const mine = parts.filter(p => p.installed && (p.kind === LEG ? p.face === k || p.face === n : p.face === k));
  const legs = mine.filter(p => p.kind === LEG);
  if (!legs.length) return 0;
  const h = legs[0].b[2] - legs[0].a[2];
  let stiff = sum(legs.map(p => 3 * E_STEEL * LEG_I / h ** 3 + (guyed.has(p.face) ? GUY_K : 0)));
  if (legs.length === 2) for (const p of mine) {
    if (p.kind !== BRACE) continue;
    const cos2 = (Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) / p.length) ** 2;
    stiff += E_STEEL * BRACE_AREA / p.length * cos2;
  }
  const q = .5 * 1.225 * wind ** 2;
  return sum(mine.map(p => q * CD * p.width * p.length * (p.kind === LEG ? .5 : 1))) / stiff * 1000;
}
/** [最大変位 mm, その面] */
export function maxDeflection(parts, guyed, wind) {
  const vals = [0, 1, 2, 3].map(k => faceDeflection(parts, guyed, k, wind));
  const d = Math.max(...vals);
  return [d, vals.indexOf(d)];
}

// ---------------------------------------------------------------- ボルト
export function boltGroups(parts) {
  return parts.flatMap(p => p.kind === LEG
    ? [{id: `${p.id} 継手`, part: p.id, face: p.face, end: 0, bolts: 2, state: 'none', byPlayer: true}]
    : [0, 1].map(end => ({id: `${p.id}-${(p.kind === BRACE ? '下上' : '左右')[end]}`, part: p.id, face: p.face, end, bolts: 1, state: 'none', byPlayer: false})));
}
export const marked = g => g.state === 'tight';

// ---------------------------------------------------------------- 現場の状態
export const newStats = () => ({elapsed: 0, waitMaterial: 0, stop: 0, reworkHoles: 0, swingHits: 0, wrongInstalled: 0, wrongCaught: 0,
  falseRejects: 0, boltsReplaced: 0, unmarkedLeft: 0, marksFixed: 0, windViolations: 0, deformed: 0, foundationOut: 0, tilt: 0, finalDeflection: 0});

export class Site {
  constructor(rand = Math.random) {
    this.rand = rand;
    const uniform = this.uniform = (a, b) => a + (b - a) * rand();
    const sign = () => rand() < .5 ? -1 : 1;
    // 許容内かどうかが操作で決まるよう、最初のずれは必ず許容外(7〜16mm)
    this.footings = [0, 1, 2, 3].map(k => ({k, err: [uniform(7, 16) * sign(), uniform(7, 16) * sign()], locked: false}));
    this.parts = newParts();
    this.bolts = boltGroups(this.parts);
    this.wind = new Wind(rand);
    this.logistics = null;
    this.stats = newStats();
    this.guyed = new Set();
    Object.assign(this, {time: 0, stopped: false, working: false, exposure: 0, spellCounted: false, spellDeformed: false});
    this.wrongPlan = this.#pick(this.parts.filter(p => p.kind !== LEG).map(p => p.id), .35);
    this.skipPlan = this.#pick(this.bolts.filter(b => !b.byPlayer).map(b => b.id), .3);
  }
  /** 必ず1つ、確率 second で2つ選ぶ。 */
  #pick(ids, second) {
    const i = Math.floor(this.rand() * ids.length), j = (i + 1 + Math.floor(this.rand() * (ids.length - 1))) % ids.length;
    return new Set(this.rand() < second ? [ids[i], ids[j]] : [ids[i]]);
  }
  normal(sd) { return sd * Math.sqrt(-2 * Math.log(1 - this.rand())) * Math.cos(2 * Math.PI * this.rand()); }

  part(id) { return this.parts.find(p => p.id === id); }
  groupsOf(id) { return this.bolts.filter(b => b.part === id); }
  get errs() { return this.footings.map(f => f.err); }
  get windSpeed() { return this.wind.speed(this.time); }
  misfit(p) { return p.kind === LEG ? 0 : Math.abs(foundationReport(this.errs).sides[p.face]); }

  scheduleGusts(t0) {
    const first = t0 + this.uniform(28, 55);
    this.wind.gusts.push({t0: first, peak: this.uniform(12, 14)});
    if (this.rand() < .6) this.wind.gusts.push({t0: first + this.uniform(45, 80), peak: this.uniform(7.5, 9), ramp: 5, hold: 8});
  }

  /** 現場の時計を進める。'!' で始まる文は警告。 */
  advance(dt) {
    this.time += dt;
    const msgs = this.logistics ? this.logistics.step(dt) : [];
    const v = this.windSpeed;
    if (this.stopped) this.stats.stop += dt;
    if (v < STOP_WIND) {
      Object.assign(this, {exposure: 0, spellCounted: false, spellDeformed: false});
      return msgs;
    }
    if (!this.working || this.stopped) return msgs;
    this.exposure += dt;
    if (this.exposure > GRACE_S && !this.spellCounted) {
      this.spellCounted = true;
      this.stats.windViolations++;
      msgs.push('!風速10m/s以上で作業を続けています（安全違反）');
    }
    if (this.exposure > GRACE_S && !this.spellDeformed) {
      const [d] = maxDeflection(this.parts, this.guyed, v);
      if (d > DEFLECT_LIMIT_MM) {
        this.spellDeformed = true;
        this.stats.deformed++;
        msgs.push(`!主柱が風で${d.toFixed(0)}mm揺れた（仮控えなし・是正が必要）`);
      }
    }
    return msgs;
  }
  stopWork() {
    this.stopped = true;
    const fresh = this.parts.filter(p => p.kind === LEG && p.installed && !this.guyed.has(p.face));
    for (const p of fresh) this.guyed.add(p.face);
    return fresh.length ? `作業中止。仮控えを${fresh.length}本張りました` : '作業中止。クレーンは待機';
  }
  resumeWork() { this.stopped = false; return '作業再開'; }

  /** 完了検査の6項目 [項目, 値, 合否]。精算に使う数字も stats に書き込む。 */
  inspect() {
    const rep = foundationReport(this.errs), st = this.stats;
    st.foundationOut = rep.outside;
    st.tilt = rep.tilt;
    st.wrongInstalled = this.parts.filter(p => p.wrong).length;
    st.unmarkedLeft = this.bolts.filter(b => !marked(b)).length;
    [st.finalDeflection] = maxDeflection(this.parts, this.guyed, 15);
    return [
      ['基礎: 根開き・対角', `最大誤差 ${rep.worst.toFixed(1)}mm（許容±${FOOT_TOL_MM}mm）`, !rep.outside],
      ['建て入れ（1段目頂部）', `${rep.tilt.toFixed(1)}mm（許容${TILT_TOL_MM}mm）`, rep.tilt <= TILT_TOL_MM],
      ['部材の照合', `取付間違い ${st.wrongInstalled}本`, !st.wrongInstalled],
      ['締付け・合いマーク', `マークなし ${st.unmarkedLeft}箇所 / ${this.bolts.length}`, !st.unmarkedLeft],
      ['骨組の剛性（風速15m/s）', `変位 ${st.finalDeflection.toFixed(2)}mm（許容${DEFLECT_LIMIT_MM}mm）`, st.finalDeflection <= DEFLECT_LIMIT_MM],
      ['安全（風速10m/sで作業中止）', `違反 ${st.windViolations}回`, !st.windViolations]
    ];
  }
}

export function settle(st) {
  const p = PAYOUT, over = st.elapsed - DEADLINE_S, lines = [['請負額', p]];
  lines.push(over > 0
    ? [`工期超過 ${over.toFixed(0)}秒`, -Math.round(p * Math.min(.5, .004 * over))]
    : [`早期完工 ${(-over).toFixed(0)}秒`, Math.round(p * Math.min(.15, .0015 * -over))]);
  for (const [n, label, rate] of [
    [st.foundationOut, '基礎の是正（根開き・対角の許容差外）{}箇所', .05],
    [Number(st.tilt > TILT_TOL_MM), '建て入れ不良の是正', .08],
    [st.wrongInstalled, '取付間違いの取替え {}本', .06],
    [st.unmarkedLeft, '締め忘れ（合いマークなし）の是正 {}箇所', .05],
    [st.boltsReplaced, '手戻り: 過締めボルト交換 {}本', .01],
    [st.reworkHoles, '手戻り: 孔合わせのやり直し {}回', .01],
    [st.swingHits, '吊り荷が接触 {}回（点検・補修）', .04],
    [st.deformed, '主柱の変形（仮控えなし）の是正 {}回', .08],
    [st.windViolations, '安全違反: 強風時に作業中止せず {}回', .15]
  ]) if (n) lines.push([label.replace('{}', n), -Math.round(p * rate * n)]);
  const total = sum(lines.map(l => l[1]));
  const rank = [['S', 1.1], ['A', .95], ['B', .8], ['C', .5], ['D', -Infinity]].find(([, min]) => total / p >= min)[0];
  return {lines, total, rank};
}

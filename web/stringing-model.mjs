// 延線の縦切り版 ── 現場のルール。towersim/stringing/model.py の移植（PC版が基準: 決定17）。
// 数値はすべてステージ JSON にある。時間は実際の作業時間（分）。乱数は呼ぶ側が 0〜1 の値で渡す。
import {towerDesign} from './tower-design.mjs';

const {hypot, sqrt, exp, max, min, ceil, acos, PI} = Math;
const sum = a => a.reduce((x, y) => x + y, 0);
const clamp = (n, lo, hi) => max(lo, min(hi, n));
export const deg = r => r * 180 / PI;
const rad = d => d * PI / 180;

/** Python の round()（偶数への丸め）。金額をPC版とそろえるため。 */
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d > .5) return f + 1;
  if (d < .5) return f;
  return f % 2 === 0 ? f : f + 1;
}

// ---------------------------------------------------------------- 幾何
export function pointInPoly([x, y], poly) {
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    if ((y1 > y) !== (y2 > y) && x < x1 + (y - y1) * (x2 - x1) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

export function distToSegment(p, [ax, ay], b) {
  const dx = b[0] - ax, dy = b[1] - ay, n = dx * dx + dy * dy;
  const t = n === 0 ? 0 : clamp(((p[0] - ax) * dx + (p[1] - ay) * dy) / n, 0, 1);
  return hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
}

export function distToPolyline(p, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) best = min(best, distToSegment(p, pts[i], pts[i + 1]));
  return best;
}

function segmentsCross(a, b, c, d) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

export function polylineCrossings(path, line) {
  let n = 0;
  for (let i = 0; i < path.length - 1; i++)
    for (let j = 0; j < line.length - 1; j++) n += segmentsCross(path[i], path[i + 1], line[j], line[j + 1]);
  return n;
}

const norm3 = v => sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
export function angleDeg(u, v) {
  const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (norm3(u) * norm3(v));
  return deg(acos(clamp(c, -1, 1)));
}

// ---------------------------------------------------------------- 現場
export class Site {
  constructor(stage, towerSpec) {
    this.stage = stage;
    this.design = towerDesign(towerSpec);
    this.towers = stage.towers;
    this.features = stage.features;
    this.lines = Object.fromEntries(stage.lines.map(l => [l.id, l]));
  }

  ground(x, y) {
    return sum(this.stage.ground.hills.map(h => h.h * exp(-((x - h.x) ** 2 + (y - h.y) ** 2) / h.r ** 2)));
  }

  slope(x, y) {
    const e = 1, gx = (this.ground(x + e, y) - this.ground(x - e, y)) / (2 * e);
    return hypot(gx, (this.ground(x, y + e) - this.ground(x, y - e)) / (2 * e));
  }

  ofType(kind) { return this.features.filter(f => f.type === kind); }

  sheave(i) {
    const sh = this.stage.sheave, d = this.design, t = this.towers[i];
    const reach = d.waist_width / 2 + d.arm_length - sh.tip_inset;
    return [t.x, t.y + sh.side * reach, this.ground(t.x, t.y) + d.arm_levels[sh.arm_index] - sh.drop];
  }

  site(id) {
    for (const end of ['west', 'east']) for (const c of this.stage.sites[end]) if (c.id === id) return {...c, end};
    throw new Error(id);
  }

  sitePoint(id) { const c = this.site(id); return [c.x, c.y, this.ground(c.x, c.y) + 1.5]; }

  spanObstacle(x, y) {
    const cl = this.stage.clearance, g = this.ground(x, y);
    let best = [g + cl.ground, '地面'];
    for (const f of this.features) {
      let cand;
      if (f.type === 'forest' && pointInPoly([x, y], f.points)) cand = [g + f.height + cl.forest, f.name];
      else if ((f.type === 'road' || f.type === 'river') && distToPolyline([x, y], f.points) <= f.width / 2) cand = [g + cl[f.type], f.name];
      else continue;
      if (cand[0] > best[0]) best = cand;
    }
    return best;
  }
}

// ---------------------------------------------------------------- 呼び線: 人力の道
export function walkEval(site, span, waypoints) {
  const r = site.stage.rope, a = site.towers[span], b = site.towers[span + 1];
  const path = [[a.x, a.y], ...waypoints.map(w => [w[0], w[1]]), [b.x, b.y]];
  const rivers = site.ofType('river'), crossings = rivers.flatMap(f => f.crossings ?? []);
  const blocked = [...site.ofType('field'), ...site.ofType('cliff')], forests = site.ofType('forest');
  let length = 0, forestM = 0, minutes = 0, maxDev = 0;
  const used = new Set();
  for (let i = 0; i < path.length - 1; i++) {
    const p = path[i], q = path[i + 1], seg = hypot(q[0] - p[0], q[1] - p[1]);
    const n = max(1, ceil(seg / r.sample_m)), step = seg / n;
    for (let k = 0; k < n; k++) {
      const t = (k + .5) / n, pt = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      for (const f of blocked) if (pointInPoly(pt, f.points)) return {valid: false, reason: `${f.name}は通れません`, at: pt};
      for (const f of rivers) {
        if (distToPolyline(pt, f.points) > f.width / 2) continue;
        const near = crossings.filter(c => hypot(pt[0] - c.x, pt[1] - c.y) <= r.crossing_reach);
        if (!near.length) return {valid: false, reason: `${f.name}は橋か浅瀬でしか渡れません`, at: pt};
        used.add(near[0].name);
      }
      const sl = site.slope(...pt);
      if (sl > r.max_slope) return {valid: false, reason: '斜面が急すぎて歩けません', at: pt};
      let speed = r.walk_speed / (1 + r.slope_factor * sl);
      if (forests.some(f => pointInPoly(pt, f.points))) { speed *= r.forest_factor; forestM += step; }
      minutes += step / speed;
      maxDev = max(maxDev, distToSegment(pt, [a.x, a.y], [b.x, b.y]));
    }
    length += seg;
  }
  minutes += sum(crossings.filter(c => used.has(c.name)).map(c => c.extra_min));
  const roadCrossings = sum(site.ofType('road').map(f => polylineCrossings(path, f.points)));
  const risk = r.risk_base + forestM * r.risk_per_forest_m + max(0, maxDev - r.risk_dev_free_m) * r.risk_per_dev_m;
  return {valid: true, length, minutes, forest_m: forestM, max_dev: maxDev, road_crossings: roadCrossings,
    risk: min(risk, r.risk_max), crossings_used: [...used].sort()};
}

export function windAt(stage, t) {
  const pts = stage.wind;
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [t0, v0] = pts[i], [t1, v1] = pts[i + 1];
    if (t <= t1) return v0 + (v1 - v0) * (t - t0) / (t1 - t0);
  }
  return pts.at(-1)[1];
}

export function droneWait(stage, t) {
  let w = 0;
  while (windAt(stage, t + w) > stage.rope.drone_wind_limit) w += 1;
  return w;
}

// ---------------------------------------------------------------- エンジン場・ドラム場
export function endTower(site, end) {
  const n = site.towers.length;
  return end === 'west' ? [0, 1] : [n - 1, n - 2];
}

export function siteEval(site, id, role) {
  const rules = site.stage.site_rules, c = site.site(id), p = [c.x, c.y];
  const road = min(...site.ofType('road').map(f => distToPolyline(p, f.points) - f.width / 2));
  const truck = road <= rules.truck_reach_m, slope = site.slope(...p);
  const setup = rules.setup_min + rules.setup_min_per_slope * slope + (truck ? 0 : rules.offroad_setup_min);
  const haul = rules.haul_yen + rules.haul_yen_per_m * max(0, road) + (truck ? 0 : rules.offroad_yen);
  const [i, j] = endTower(site, c.end), sh = site.sheave(i), nb = site.sheave(j), sp = site.sitePoint(id);
  const outgoing = sub(sp, sh), deflection = angleDeg(sub(sh, nb), outgoing), allowed = truck || role !== 'drum';
  return {id, name: c.name, end: c.end, role, truck, road_m: max(0, road), slope, setup_min: setup, haul_yen: pyRound(haul),
    land_yen: c.land_yen, deflection, guy: deflection > rules.deflection_limit_deg, lead_m: norm3(outgoing), allowed,
    reason: allowed ? '' : 'トラックが入れないので、ドラム場にできません'};
}

export function roadUnderLine(site) {
  const line = site.towers.map(t => [t.x, t.y]);
  return site.ofType('road').filter(f => polylineCrossings(line, f.points)).map(f => f.name);
}

export function makeRoute(site, drumId, engineId) {
  const drum = site.site(drumId), engine = site.site(engineId);
  if (drum.end === engine.end) throw new Error('エンジン場とドラム場は反対側の端に置く');
  const order = site.towers.map((_, i) => i);
  if (drum.end === 'east') order.reverse();
  const points = [site.sitePoint(drumId), ...order.map(i => site.sheave(i)), site.sitePoint(engineId)];
  const s = [0];
  for (let k = 1; k < points.length; k++) s.push(s.at(-1) + norm3(sub(points[k], points[k - 1])));
  const deflections = [];
  for (let k = 1; k < points.length - 1; k++) deflections.push(angleDeg(sub(points[k], points[k - 1]), sub(points[k + 1], points[k])));
  return {points, s, towers: order, deflections, length: s.at(-1)};
}

export function routeFactor(site, route) {
  const p = site.stage.pull;
  return route.deflections.reduce((f, d) => f * (1 + p.sheave_mu + p.deflection_mu * rad(d) ** 2), 1);
}

export const engineTension = (site, route, lineId, v) =>
  site.lines[lineId].back_tension * routeFactor(site, route) + site.stage.pull.drag * v;

export function backTension(site, lineId, v) {
  const p = site.stage.pull;
  return site.lines[lineId].back_tension * max(p.lag_floor, 1 - p.lag * v);
}

/** 径間の線の高さ（ルートの k 番目の径間を t∈[0,1] で）。描画でも使う。 */
export function spanHeight(route, k, w, tension, t) {
  const a = route.points[k + 1], b = route.points[k + 2], span = hypot(b[0] - a[0], b[1] - a[1]);
  const sag = w * span * span / (8 * tension);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t)];
}

export function spanClearance(site, route, k, w, tension, samples = 24) {
  let worst = [Infinity, ''];
  for (let i = 1; i < samples; i++) {
    const [x, y, z] = spanHeight(route, k, w, tension, i / samples), [need, name] = site.spanObstacle(x, y);
    if (z - need < worst[0]) worst = [z - need, name];
  }
  return worst;
}

// ---------------------------------------------------------------- 延線（1回の引き）
export class Pull {
  constructor(site, route, light, heavy) {
    Object.assign(this, {site, route, light, heavy, s: 0, t: 0, hold: 0, passed: [], touched: new Set(), events: [], tension: 0, margins: []});
  }

  get done() { return this.s >= this.route.length; }

  spanWeight(k) {
    const lo = this.route.s[k + 1], hi = this.route.s[k + 2], f = clamp((this.s - lo) / (hi - lo), 0, 1);
    const wl = this.site.lines[this.light].w, wh = this.site.lines[this.heavy].w;
    return wl + (wh - wl) * f;
  }

  towerId(k) { return this.site.towers[this.route.towers[k]].id; }

  step(v, dt) {
    const p = this.site.stage.pull, fresh = [];
    this.t += dt;
    if (this.hold > 0) { this.hold = max(0, this.hold - dt); this.tension = 0; return fresh; }
    v = max(0, min(p.speed_max, v));
    this.tension = engineTension(this.site, this.route, this.heavy, v);
    if (v > 0 && this.tension > p.capacity) {
      this.hold = p.overload_min;
      fresh.push([this.t, 'overload', `張力超過（${(this.tension / 1000).toFixed(1)}kN）で延線機が停止`]);
    } else {
      let s1 = this.s + v * dt;
      for (let k = 1; k < this.route.points.length - 1; k++) {
        const sk = this.route.s[k];
        if (this.passed.includes(k) || !(this.s < sk + p.snag_window && s1 >= sk - p.snag_window)) continue;
        if (v > p.snag_speed) {
          s1 = min(s1, sk - p.snag_window);
          this.hold = p.snag_min;
          fresh.push([this.t, 'snag', `接続部が${this.towerId(k - 1)}の金車に引っかかった`]);
          break;
        }
        if (s1 >= sk + p.snag_window) {
          this.passed.push(k);
          fresh.push([this.t, 'pass', `接続部が${this.towerId(k - 1)}の金車を通過`]);
        }
      }
      this.s = min(s1, this.route.length);
    }
    const tb = backTension(this.site, this.heavy, v);
    this.margins = [];
    for (let k = 0; k < this.route.towers.length - 1; k++) {
      const [margin, name] = spanClearance(this.site, this.route, k, this.spanWeight(k), tb);
      this.margins.push([margin, name]);
      if (margin < 0 && !this.touched.has(k)) {
        this.touched.add(k);
        const kind = this.heavy === 'conductor' && this.spanWeight(k) > this.site.lines[this.light].w ? 'damage' : 'contact';
        if (kind === 'contact') this.hold = max(this.hold, p.contact_min);
        const what = kind === 'damage' ? this.site.lines[this.heavy].name : '線';
        fresh.push([this.t, kind, `${this.towerId(k)}〜${this.towerId(k + 1)}で${what}が${name}に接触`]);
      }
    }
    this.events.push(...fresh);
    return fresh;
  }
}

// ---------------------------------------------------------------- 精算
export const newStats = () => ({method: '', elapsed: 0, drone: false, watch: 0, unwatched: 0, tangles: 0, drone_misses: 0,
  wind_wait: 0, land_yen: 0, haul_yen: 0, guys: 0, protected: false, unprotected_passes: 0, snags: 0, overloads: 0,
  contacts: 0, damages: 0, completed: false});

export function settle(stage, st) {
  const c = stage.contract, r = stage.rope, sr = stage.site_rules, p = c.payout, over = st.elapsed - c.deadline_min;
  let lines = [['請負額', p]];
  lines.push(over > 0
    ? [`工期超過 ${pyRound(over)}分`, -pyRound(min(c.late_cap * p, c.late_yen_per_min * over))]
    : [`早期完工 ${pyRound(-over)}分`, pyRound(min(c.early_cap * p, c.early_yen_per_min * -over))]);
  const costs = [
    [st.drone, 'ドローン（機材・オペレーター）', r.drone_yen],
    [true, `人件費（班の拘束 ${pyRound(st.elapsed)}分）`, pyRound(c.crew_yen_per_min * st.elapsed)],
    [st.watch, `見張り（道路横断 ${st.watch}回）`, r.watch_yen * st.watch],
    [true, '土地の借用（エンジン場・ドラム場）', st.land_yen],
    [true, '延線機・ドラムの運搬', st.haul_yen],
    [st.protected, '防護設備（道路の上）', c.protect_yen],
    [st.guys, `仮支線（端の鉄塔 ${st.guys}基）`, sr.guy_yen * st.guys],
    [st.damages, `線の補修（傷 ${st.damages}箇所）`, stage.pull.repair_yen * st.damages]
  ];
  for (const [on, label, yen] of costs) if (on && yen) lines.push([label, -Math.trunc(yen)]);
  const violations = st.unwatched + st.unprotected_passes;
  if (violations) lines.push([`安全違反 ${violations}回`, -pyRound(p * c.violation_rate * violations)]);
  if (!st.completed) lines = [['延線未完了のため支払いなし', 0]];
  const total = Math.trunc(sum(lines.map(x => x[1])));
  const rank = st.completed ? c.rank.find(([, lo]) => total / p >= lo)[0] : 'D';
  const checks = [
    ['新線が全区間に張られた', st.completed ? '完了' : '未完了', st.completed],
    ['新線の傷', `${st.damages}箇所`, st.damages === 0],
    ['端の鉄塔の振り角', `仮支線 ${st.guys}基`, true],
    ['安全（見張り・防護）', `違反 ${violations}回`, violations === 0],
    ['工期', `${pyRound(st.elapsed)}分（目標 ${c.deadline_min}分）`, st.elapsed <= c.deadline_min]
  ];
  return {lines, total, rank, checks};
}

// ---------------------------------------------------------------- 工事の進行
export const PASSES = [['rope6', 'wire10'], ['wire10', 'conductor']];
const round6 = x => Math.round(x * 1e6) / 1e6;

export class Job {
  constructor(site) {
    Object.assign(this, {site, stage: site.stage, stats: newStats(), log: [], route: null, sites: {}, pulls: []});
  }

  note(kind, text) { this.log.push([round6(this.stats.elapsed), kind, text]); }
  spanName(i) { return `${this.site.towers[i].id}〜${this.site.towers[i + 1].id}`; }

  ropeByDrone(draws) {
    const r = this.stage.rope, st = this.stats, out = [];
    st.method = 'drone'; st.drone = true;
    for (let i = 0; i < this.site.towers.length - 1; i++) {
      const wait = droneWait(this.stage, st.elapsed);
      if (wait) {
        this.note('wind', `風速 ${windAt(this.stage, st.elapsed).toFixed(1)}m/s。ドローンは風がおさまるまで待機（${wait.toFixed(0)}分）`);
        st.wind_wait += wait; st.elapsed += wait;
      }
      const start = st.elapsed;
      st.elapsed += r.drone_span_min;
      const miss = draws[i] < r.drone_miss_chance;
      if (miss) {
        st.drone_misses += 1; st.elapsed += r.drone_miss_min;
        this.note('miss', `${this.spanName(i)}: ロープが腕金からずれて落ち、塔の上で拾い直し`);
      }
      out.push({span: i, wait, start, end: st.elapsed, miss});
    }
    return out;
  }

  ropeByWalk(paths, watch, draws) {
    const r = this.stage.rope, st = this.stats, out = [];
    const evals = paths.map((p, i) => walkEval(this.site, i, p)), bad = evals.find(e => !e.valid);
    if (bad) throw new Error(bad.reason);
    st.method = 'walk';
    evals.forEach((e, i) => {
      const start = st.elapsed;
      st.elapsed += e.minutes;
      if (e.road_crossings) {
        if (watch[i]) st.watch += e.road_crossings;
        else { st.unwatched += e.road_crossings; this.note('violation', `${this.spanName(i)}: 見張りなしで道路を横断（安全違反）`); }
      }
      const tangle = draws[i] < e.risk;
      if (tangle) {
        st.tangles += 1; st.elapsed += r.tangle_min;
        this.note('tangle', `${this.spanName(i)}: ロープが木に絡み、ほどきに戻った`);
      }
      out.push({span: i, start, end: st.elapsed, tangle, minutes: e.minutes});
    });
    return out;
  }

  thread() {
    const r = this.stage.rope, st = this.stats, n = this.site.towers.length;
    return this.site.towers.map((_, i) => {
      const start = st.elapsed;
      st.elapsed += i === 0 || i === n - 1 ? r.thread_end_min : r.thread_mid_min;
      return {tower: i, start, end: st.elapsed};
    });
  }

  setSites(drumId, engineId, protect) {
    const st = this.stats, rules = this.stage.site_rules;
    const drum = siteEval(this.site, drumId, 'drum'), engine = siteEval(this.site, engineId, 'engine');
    if (!drum.allowed) throw new Error(drum.reason);
    this.route = makeRoute(this.site, drumId, engineId);
    this.sites = {drum, engine};
    st.land_yen = drum.land_yen + engine.land_yen;
    st.haul_yen = drum.haul_yen + engine.haul_yen;
    st.guys = Number(drum.guy) + Number(engine.guy);
    st.protected = Boolean(protect);
    const start = st.elapsed;
    st.elapsed += drum.setup_min + engine.setup_min + rules.guy_min * st.guys;
    if (st.guys) this.note('guy', `端の鉄塔で線が大きく曲がるので、仮支線を${st.guys}基に張った`);
    return {start, end: st.elapsed, drum, engine};
  }

  startPull() {
    const [light, heavy] = PASSES[this.pulls.length], pull = new Pull(this.site, this.route, light, heavy);
    this.pulls.push(pull);
    return pull;
  }

  finishPull(pull) {
    const st = this.stats;
    for (const [t, kind, text] of pull.events) this.log.push([round6(st.elapsed + t), kind, text]);
    st.elapsed += pull.t;
    const count = kind => pull.events.filter(e => e[1] === kind).length;
    st.snags += count('snag'); st.overloads += count('overload'); st.contacts += count('contact'); st.damages += count('damage');
    if (roadUnderLine(this.site).length && !st.protected) {
      st.unprotected_passes += 1;
      this.note('violation', `防護なしで道路の上に${this.site.lines[pull.heavy].name}を通した（安全違反）`);
    }
  }

  finish() {
    this.stats.completed = this.pulls.length === PASSES.length && this.pulls.every(p => p.done);
    return settle(this.stage, this.stats);
  }
}

/** 自動で引き切る（テストと比較用）。careful なら金車の手前で減速する。 */
export function drive(pull, dt = .25, cruise = 30, careful = true) {
  const p = pull.site.stage.pull;
  while (!pull.done && pull.t < 600) {
    let near = false;
    for (let k = 1; k < pull.route.points.length - 1; k++) {
      const d = pull.route.s[k] - pull.s;
      if (!pull.passed.includes(k) && -2 * p.snag_window - 10 < d && d < 15) near = true;
    }
    pull.step(careful && near ? p.snag_speed - 5 : cruise, dt);
  }
}

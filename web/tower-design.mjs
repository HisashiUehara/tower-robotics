// 鉄塔の部材を、ステージの塔の JSON（assets/stages/towers/*.json）から作る。
// towersim/scene/tower.py の build_design を移植したもの（stringing-model.test.mjs が PC版と突き合わせる）。

export function towerDesign(spec, overrides = {}) {
  const d = {...spec.dimensions, ...overrides, radius: {...spec.member_radius}, climbing: {...(spec.climbing ?? {})}};
  d.halfWidth = z => halfWidth(d, z);
  d.members = [];
  for (let i = 0; i < d.panels; i++) d.members.push(...bodyPanel(d, i));
  d.members.push(...topSection(d));
  return d;
}

function halfWidth(d, z) {
  if (z <= d.body_height) {
    const t = Math.max(z / d.body_height, 0);
    return .5 * (d.base_width + (d.waist_width - d.base_width) * t);
  }
  const hw = d.waist_width / 2;
  if (z <= d.top_leg_height) return hw * (1 + (d.top_width_ratio - 1) * (z - d.body_height) / (d.top_leg_height - d.body_height));
  // 地線支持部（頂部）: 主柱材はさらに上へ伸び、peak_height で peak_top_width まで細くなる
  const h0 = hw * d.top_width_ratio, t = Math.min((z - d.top_leg_height) / (d.peak_height - d.top_leg_height), 1);
  return h0 + (d.peak_top_width / 2 - h0) * t;
}

const corners = (h, z) => [[h, h, z], [-h, h, z], [-h, -h, z], [h, -h, z]];
const member = (p1, p2, radius, kind, level) => ({p1, p2, radius, kind, level});

// 塔体の1段: 主柱材4本、上の水平材4本、各面の X の斜材、中マス材（仮決め K1: 上の水平材4本の中点を結ぶ菱形。見た目だけ）
function panel(d, z0, z1, legRadius, level) {
  const r = d.radius, lo = corners(d.halfWidth(z0), z0), hi = corners(d.halfWidth(z1), z1), out = [];
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    out.push(member(lo[k], hi[k], legRadius, 'leg', level), member(hi[k], hi[n], r.horizontal, 'horizontal', level),
      member(lo[k], hi[n], r.brace, 'brace', level), member(lo[n], hi[k], r.brace, 'brace', level));
  }
  const mids = hi.map((p, k) => p.map((v, i) => (v + hi[(k + 1) % 4][i]) / 2));
  for (let k = 0; k < 4; k++) out.push(member(mids[k], mids[(k + 1) % 4], r.midpanel, 'midpanel', level));
  return out;
}

function bodyPanel(d, i) {
  return panel(d, d.body_height * i / d.panels, d.body_height * (i + 1) / d.panels, d.radius.leg, i);
}

function arm(d, z, sx, level) {
  const h = d.halfWidth(z), hPost = d.halfWidth(z + d.arm_post_height);
  const tip = [sx * (d.waist_width / 2 + d.arm_length), 0, z], postTop = [sx * hPost, 0, z + d.arm_post_height];
  const chord = d.radius.arm_chord, web = d.radius.arm_web;
  return [member([sx * h, h, z], tip, chord, 'arm', level), member([sx * h, -h, z], tip, chord, 'arm', level),
    member([sx * h, 0, z], postTop, web, 'arm', level), member(postTop, tip, web, 'arm', level),
    ...armLattice(d, h, tip, postTop, level)];
}

// 腕金の組み: 格点ごとに吊り材から両方の主材への縦材と、主材の間の水平材。
// 格間ごとに吊り材から先の格点への斜材（両側）と、下の面の斜材。格点は主材を等分する。
function armLattice(d, h, tip, postTop, level) {
  const n = d.arm_panels, r = d.radius.arm_web, sx = tip[0] > 0 ? 1 : -1, z = tip[2], L = Math.abs(tip[0]);
  const chord = (i, side) => { const t = i / n; return [sx * (h + (L - h) * t), side * h * (1 - t), z]; };
  const hanger = i => {
    if (i === 0) return postTop;
    const x = Math.abs(chord(i, 1)[0]), s = (x - Math.abs(postTop[0])) / (L - Math.abs(postTop[0]));
    return [sx * x, 0, postTop[2] + (z - postTop[2]) * s];
  };
  const out = [];
  for (let i = 1; i < n; i++) out.push(...[1, -1].map(sd => member(hanger(i), chord(i, sd), r, 'arm_web', level)), member(chord(i, 1), chord(i, -1), r, 'arm_web', level));
  for (let i = 0; i < n - 1; i++) out.push(...[1, -1].map(sd => member(hanger(i), chord(i + 1, sd), r, 'arm_web', level)), member(chord(i, 1), chord(i + 1, -1), r, 'arm_web', level));
  return out;
}

function topSection(d) {
  const level = d.panels;
  const zs = [d.body_height, ...d.top_panel_heights], out = [];
  for (let i = 0; i + 1 < zs.length; i++) out.push(...panel(d, zs[i], zs[i + 1], d.radius.top_leg, level));
  for (const z of d.arm_levels) for (const sx of [1, -1]) out.push(...arm(d, z, sx, level));
  const ps = [d.top_leg_height, ...d.peak_panel_heights];
  for (let i = 0; i + 1 < ps.length; i++) out.push(...panel(d, ps[i], ps[i + 1], d.radius.peak, level).map(m => m.kind === 'leg' ? {...m, kind: 'peak'} : m));
  for (const sx of [1, -1]) out.push(...gwArm(d, sx, level));
  return out;
}

// 地線腕金（仮決め K29）: 頂部のその面の角2つから地線の点へ出る平らなトラス。主材2本、格点ごとの水平材、格間ごとの斜材
function gwArm(d, sx, level) {
  const z = d.peak_height, h = d.halfWidth(z), n = d.gw_arm_panels, r = d.radius.gw_arm, tip = [sx * (h + d.gw_arm_length), 0, z];
  const chord = (i, side) => { const t = i / n; return [sx * (h + d.gw_arm_length * t), side * h * (1 - t), z]; };
  const out = [1, -1].map(side => member(chord(0, side), tip, r, 'gw_arm', level));
  for (let i = 1; i < n; i++) out.push(member(chord(i, 1), chord(i, -1), r, 'gw_arm', level));
  for (let i = 0; i < n - 1; i++) out.push(member(chord(i, i % 2 ? -1 : 1), chord(i + 1, i % 2 ? 1 : -1), r, 'gw_arm', level));
  return out;
}

// ---------------------------------------------------------------- 昇降設備（決定54。towersim/scene/tower.py と同じ）
export const CORNER_SIGNS = [[1, 1], [-1, 1], [-1, -1], [1, -1]]; // 角 k。面 k は角 k と k+1 の間

export function legCorner(d, k, z) { const [sx, sy] = CORNER_SIGNS[k], h = d.halfWidth(z); return [sx * h, sy * h, z]; }

/** ステップボルト: 昇る主柱材ごとに、from から頂部の少し下まで pitch m ごと。2枚のつばに交互（縦2列の千鳥）。つばから塔の外へまっすぐ出る。 */
export function stepBolts(d) {
  const c = d.climbing, out = [], n = Math.floor((d.peak_height - c.top_gap - c.from) / c.pitch + 1e-9) + 1;
  for (const k of c.step_bolt_legs) {
    const [sx, sy] = CORNER_SIGNS[k];
    for (let i = 0; i < n; i++) {
      const z = Math.round((c.from + i * c.pitch) * 1e6) / 1e6, h = d.halfWidth(z), inset = c.flange_inset, L = c.bolt_length;
      out.push(i % 2 === 0
        ? {leg: k, z, flange: 'x', p1: [sx * h, sy * (h - inset), z], p2: [sx * (h + L), sy * (h - inset), z]}
        : {leg: k, z, flange: 'y', p1: [sx * (h - inset), sy * h, z], p2: [sx * (h - inset), sy * (h + L), z]});
    }
  }
  return out;
}

/** 昇塔防止装置（JP2539514Y2 にならう）: 高さ z で4本の脚を囲う金網のひさし。外ほど高い。昇る脚の両側の面の、脚に近い gate_width だけが開閉する扉（南京錠）。 */
export function antiClimb(d) {
  const a = d.climbing.anti_climb, z = a.z, h = d.halfWidth(z);
  const gates = d.climbing.step_bolt_legs.flatMap(k => [k, (k + 3) % 4].map(face => ({leg: k, face})));
  return {z, top: z + a.rise, inner: [0, 1, 2, 3].map(k => legCorner(d, k, z)),
    outer: CORNER_SIGNS.map(([sx, sy]) => [sx * (h + a.reach), sy * (h + a.reach), z + a.rise]), gates, gate_width: a.gate_width, lock: a.lock};
}

// 鉄塔の部材を、ステージの塔の JSON（assets/stages/towers/*.json）から作る。
// towersim/scene/tower.py の build_design を移植したもの（stringing-model.test.mjs が PC版と突き合わせる）。

export function towerDesign(spec, overrides = {}) {
  const d = {...spec.dimensions, ...overrides, radius: {...spec.member_radius}};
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
  const hw = d.waist_width / 2, t = Math.min((z - d.body_height) / (d.top_leg_height - d.body_height), 1);
  return hw * (1 + (d.top_width_ratio - 1) * t);
}

const corners = (h, z) => [[h, h, z], [-h, h, z], [-h, -h, z], [h, -h, z]];
const member = (p1, p2, radius, kind, level) => ({p1, p2, radius, kind, level});

function bodyPanel(d, i) {
  const z0 = d.body_height * i / d.panels, z1 = d.body_height * (i + 1) / d.panels, r = d.radius;
  const lo = corners(d.halfWidth(z0), z0), hi = corners(d.halfWidth(z1), z1), out = [];
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    out.push(member(lo[k], hi[k], r.leg, 'leg', i), member(hi[k], hi[n], r.horizontal, 'horizontal', i),
      member(lo[k], hi[n], r.brace, 'brace', i), member(lo[n], hi[k], r.brace, 'brace', i));
  }
  return out;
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
  const level = d.panels, top = corners(d.halfWidth(d.top_leg_height), d.top_leg_height);
  const body = corners(d.halfWidth(d.body_height), d.body_height);
  const out = body.map((b, k) => member(b, top[k], d.radius.top_leg, 'leg', level));
  for (const z of d.arm_levels) for (const sx of [1, -1]) out.push(...arm(d, z, sx, level));
  for (const t of top) out.push(member(t, [0, 0, d.peak_height], d.radius.peak, 'peak', level));
  return out;
}

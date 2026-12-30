// 鉄塔の塔体の部材を、形だけから数える（設計データの種類名は見ない）。
// 画面に出ている部品（3D の部材の両端）でも、設計の部材でも同じように数えられる。
// 入力: segs = [[a, b], …]（塔の座標: z が上、塔の中心軸が x = y = 0、脚の根元が z = 0）。
// 出力: 段ごと・面ごとの 主柱材・水平材・斜材・中マス材 の数。
// 面の番号: 0 = +y の面、1 = −x の面、2 = −y の面、3 = +x の面（角 k と k+1 の間の面が面 k）。

export const FACE_NAMES = ['+y', '−x', '−y', '+x'];
const CORNER_SIGNS = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
const round = v => Math.round(v * 100) / 100;

/** segs を数えた表。tol は点が線や面に乗っているとみなす距離（m）。 */
export function auditTower(segs, tol = .05) {
  const legs = segs.filter(s => isLeg(s, tol));
  const bands = [...new Map(legs.map(([a, b]) => {
    const lo = round(Math.min(a[2], b[2])), hi = round(Math.max(a[2], b[2]));
    return [`${lo}/${hi}`, [lo, hi]];
  })).values()].sort((p, q) => p[0] - q[0]);
  const half = halfWidth(legs);
  const rows = bands.flatMap(([lo, hi], i) => FACE_NAMES.map((face, f) => ({band: i + 1, lo, hi, face, f, legs: 0, horizontals: 0, braces: 0, midpanels: 0})));
  const row = (band, f) => rows[band * 4 + f];
  const bandOfTop = z => bands.findIndex(([, hi]) => Math.abs(hi - z) < tol);
  const bandOfSpan = (z0, z1) => bands.findIndex(([lo, hi]) => Math.abs(lo - z0) < tol && Math.abs(hi - z1) < tol);
  const other = {arm: 0, peak: 0, unknown: 0};
  for (const s of segs) {
    const kind = classify(s, half, tol);
    const [a, b] = s, z0 = Math.min(a[2], b[2]), z1 = Math.max(a[2], b[2]);
    if (kind.type === 'leg') {
      const band = bandOfSpan(z0, z1), k = corner(a);
      for (const f of [k, (k + 3) % 4]) row(band, f).legs++;
    } else if (kind.type === 'horizontal' || kind.type === 'brace') {
      // 斜材は中点の高さの段（1段目の斜材は脚の根元の金物から始まるので、主柱材より低い所から出る）
      const band = kind.type === 'horizontal' ? bandOfTop(z1) : bands.findIndex(([lo, hi]) => (z0 + z1) / 2 > lo && (z0 + z1) / 2 < hi && Math.abs(hi - z1) < tol);
      if (band < 0) other.unknown++;
      else row(band, kind.face)[kind.type === 'horizontal' ? 'horizontals' : 'braces']++;
    } else if (kind.type === 'halfbrace') {
      const band = bands.findIndex(([lo, hi]) => z0 > lo - tol && z1 < hi + tol);
      if (band < 0) other.unknown++;
      else row(band, kind.face).braces++;
    } else if (kind.type === 'midpanel') {
      const band = bandOfTop(z1);
      if (band < 0) other.unknown++;
      else for (const f of kind.faces) row(band, f).midpanels++;
    } else other[kind.type]++;
  }
  return {bands, rows, other};
}

/**
 * 腕金（電線の腕金と、頂部の地線腕金）ごとの部材の数。塔体の外へ出る部材を、腕の高さ（いちばん低い端）と向き（±x）でまとめる。
 * 主材 = 腕の先（いちばん遠い点）に届く部材。水平材 = x に沿わない横の部材（y の向き）。斜材 = それ以外で、x にも y か z にも傾く部材。
 */
export function auditArms(segs, tol = .05) {
  const legs = segs.filter(s => isLeg(s, tol)), half = halfWidth(legs), groups = new Map();
  for (const s of segs) {
    if (isLeg(s, tol) || classify(s, half, tol).type !== 'arm') continue;
    const [a, b] = s, side = Math.sign(a[0] + b[0]), z = round(Math.min(a[2], b[2]));
    if (!side) continue;
    const key = `${side}/${z}`;
    if (!groups.has(key)) groups.set(key, {side: side > 0 ? '+x' : '−x', z, segs: []});
    groups.get(key).segs.push(s);
  }
  return [...groups.values()].sort((p, q) => p.z - q.z || p.side.localeCompare(q.side)).map(g => {
    const far = Math.max(...g.segs.flat().map(p => Math.abs(p[0])));
    const out = {side: g.side, z: g.z, length: round(far), chords: 0, struts: 0, diagonals: 0, other: 0};
    for (const [a, b] of g.segs) {
      const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]), dz = Math.abs(a[2] - b[2]);
      if (Math.abs(Math.abs(a[0]) - far) < tol || Math.abs(Math.abs(b[0]) - far) < tol) out.chords++;
      else if (dx < tol && dz < tol) out.struts++;
      else if (dx >= tol && (dy >= tol || dz >= tol)) out.diagonals++;
      else out.other++;
    }
    out.name = g.z >= Math.max(...legs.flat().map(p => p[2])) - tol ? '地線腕金' : '腕金';
    return out;
  });
}

/** 腕金ごとに、水平材・斜材が1本以上あるか。 */
export function missingArmMembers(arms) {
  return arms.flatMap(a => [['struts', '水平材'], ['diagonals', '斜材']].filter(([k]) => a[k] < 1).map(([, n]) => `${a.name}（${a.z}m・${a.side}）に${n}がない`));
}

/** 段ごと・面ごとに、水平材・斜材・中マス材が1本以上あるか。欠けている所の一覧（空なら全部ある）。 */
export function missingMembers(audit) {
  const out = [];
  for (const r of audit.rows) for (const key of ['legs', 'horizontals', 'braces', 'midpanels'])
    if (r[key] < 1) out.push(`${r.band}段目（${r.lo}〜${r.hi}m）の ${r.face} の面に ${({legs: '主柱材', horizontals: '水平材', braces: '斜材', midpanels: '中マス材'})[key]}がない`);
  return out;
}

// 主柱材: 両端が同じ角の対角線（|x| = |y|）の上にあり、高さが違う
function isLeg([a, b], tol) {
  const onDiag = p => Math.abs(Math.abs(p[0]) - Math.abs(p[1])) < tol && Math.abs(p[0]) > .3;
  return onDiag(a) && onDiag(b) && corner(a) === corner(b) && Math.abs(a[2] - b[2]) > tol;
}

function corner(p) { return CORNER_SIGNS.findIndex(([sx, sy]) => Math.sign(p[0]) === sx && Math.sign(p[1]) === sy); }

/** 主柱材から、高さ z での塔の半幅。 */
function halfWidth(legs) {
  const pos = legs.filter(([a]) => corner(a) === 0).map(([a, b]) => a[2] < b[2] ? [a, b] : [b, a]);
  return z => {
    const s = pos.find(([a, b]) => z >= a[2] - 1e-6 && z <= b[2] + 1e-6) ?? (z < Math.min(...pos.map(([a]) => a[2])) ? pos[0] : pos.at(-1));
    if (!s) return 0;
    const [a, b] = s, t = (z - a[2]) / ((b[2] - a[2]) || 1);
    return a[0] + (b[0] - a[0]) * t;
  };
}

/** 点が乗っている面（いくつでも）。角は2つの面に乗る。 */
function facesOf(p, half, tol) {
  const h = half(p[2]), out = [];
  if (Math.abs(p[0]) > h + tol || Math.abs(p[1]) > h + tol) return out;
  if (Math.abs(p[1] - h) < tol) out.push(0);
  if (Math.abs(p[0] + h) < tol) out.push(1);
  if (Math.abs(p[1] + h) < tol) out.push(2);
  if (Math.abs(p[0] - h) < tol) out.push(3);
  return out;
}

const isCorner = (p, half, tol) => facesOf(p, half, tol).length === 2;
// 面の中央（その面の水平材の中点）
const isFaceMid = (p, half, tol) => { const f = facesOf(p, half, tol); return f.length === 1 && Math.abs(f[0] % 2 === 0 ? p[0] : p[1]) < tol; };

function classify(s, half, tol) {
  const [a, b] = s;
  if (isLeg(s, tol)) return {type: 'leg'};
  const onAxis = p => Math.hypot(p[0], p[1]) < tol;
  if (onAxis(a) && onAxis(b)) return {type: 'peak'}; // 中心の軸の上だけにある部材（今の設計にはない）
  const fa = facesOf(a, half, tol), fb = facesOf(b, half, tol);
  if (!fa.length || !fb.length) return {type: 'arm'}; // 塔体の外へ出る部材（腕金）
  const level = Math.abs(a[2] - b[2]) < tol;
  if (isCorner(a, half, tol) && isCorner(b, half, tol)) {
    const shared = fa.filter(f => fb.includes(f));
    if (shared.length !== 1) return {type: 'unknown'};
    return {type: level ? 'horizontal' : 'brace', face: shared[0]};
  }
  if (level && isFaceMid(a, half, tol) && isFaceMid(b, half, tol) && fa[0] !== fb[0]) return {type: 'midpanel', faces: [fa[0], fb[0]]};
  // X の斜材を交点で2本に分けたもの: 片方の端が角、もう片方が同じ面の中（面の中央の縦の線の上）
  const shared = fa.filter(f => fb.includes(f));
  const onCentre = p => { const f = facesOf(p, half, tol); return f.length === 1 && Math.abs(f[0] % 2 === 0 ? p[0] : p[1]) < tol; };
  if (!level && shared.length === 1 && (isCorner(a, half, tol) && onCentre(b) || isCorner(b, half, tol) && onCentre(a))) return {type: 'halfbrace', face: shared[0]};
  return {type: 'arm'}; // 腕金の束材など、面の中にあって角から角へ渡らない部材
}

/** 表を文字にする（報告用）。 */
export function auditTable(audit) {
  const lines = ['| 段 | 高さ(m) | 面 | 主柱材 | 水平材 | 斜材 | 中マス材 |', '|---|---|---|---|---|---|---|'];
  for (const r of audit.rows) lines.push(`| ${r.band} | ${r.lo}〜${r.hi} | ${r.face} | ${r.legs} | ${r.horizontals} | ${r.braces} | ${r.midpanels} |`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- 画面の部品から
const midOf = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/**
 * 世界の座標の部材（何本の塔が混ざっていてもよい）を、塔ごとの座標に直す。
 * 塔の中心と向きは、いちばん低い4点（脚の根元）から決める。腕金が y に向いていたら 90° 回して x に向ける。
 */
export function towersFromWorld(segs, reach = 15) {
  let seeds = [];
  for (const s of segs) { const m = midOf(s); if (!seeds.some(c => Math.hypot(c[0] - m[0], c[1] - m[1]) < reach)) seeds.push(m); }
  for (let pass = 0; pass < 3; pass++) {
    const groups = seeds.map(() => []);
    for (const s of segs) { const m = midOf(s); groups[nearest(seeds, m)].push(s); }
    seeds = groups.filter(g => g.length).map(g => { const ms = g.map(midOf); return [0, 1, 2].map(i => ms.reduce((t, p) => t + p[i], 0) / ms.length); });
  }
  const groups = seeds.map(() => []);
  for (const s of segs) groups[nearest(seeds, midOf(s))].push(s);
  return groups.filter(g => g.length).map(g => toLocal(dedupe(g)));
}

/** 両端がどちらも tol 以内で同じ部材は1本にする（山形鋼のつば2枚・丸めの誤差）。 */
export function dedupe(segs, tol = .03) {
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;
  const out = [];
  for (const s of segs) if (!out.some(([a, b]) => (same(a, s[0]) && same(b, s[1])) || (same(a, s[1]) && same(b, s[0])))) out.push(s);
  return out;
}

const nearest = (seeds, m) => seeds.reduce((best, c, i) => Math.hypot(c[0] - m[0], c[1] - m[1]) < Math.hypot(seeds[best][0] - m[0], seeds[best][1] - m[1]) ? i : best, 0);

function toLocal(segs) {
  const pts = segs.flat(), z0 = Math.min(...pts.map(p => p[2]));
  const base = [];
  for (const p of pts) if (p[2] < z0 + .05 && !base.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < .05)) base.push(p);
  const c = [base.reduce((t, p) => t + p[0], 0) / base.length, base.reduce((t, p) => t + p[1], 0) / base.length];
  let yaw = Math.atan2(base[0][1] - c[1], base[0][0] - c[0]) - Math.PI / 4;
  const turn = (p, a) => { const dx = p[0] - c[0], dy = p[1] - c[1]; return [dx * Math.cos(-a) - dy * Math.sin(-a), dx * Math.sin(-a) + dy * Math.cos(-a), p[2] - z0]; };
  const far = pts.map(p => turn(p, yaw)).reduce((f, p) => Math.hypot(p[0], p[1]) > Math.hypot(f[0], f[1]) ? p : f);
  if (Math.abs(far[1]) > Math.abs(far[0]) + .5) yaw += Math.PI / 2;
  return {center: c, ground: z0, corners: base.length, segs: segs.map(([a, b]) => [turn(a, yaw), turn(b, yaw)])};
}

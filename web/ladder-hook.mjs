// 電線梯子の先のフック（決定56）。ハンガーのように電線の上から掛ける: 連結棒から上へ立ち上がり、曲がった所が電線の上に乗り、口は下を向く。
// 梯子の重さは電線に掛かる（JP2008182795A:「フックが電力線の周面を滑って下降」「荷重は鉛直下向き」）。形の寸法は仮決め K36。
// 座標は梯子の中（tools3d.mjs の ladder と同じ）: x = 梯子の向き、y = 横、z = 上。連結棒の中心が [x, 0, 0]。
import * as T from 'three';

export const HOOK = {x: 4.97, rise: .22, radius: .045, rod: .012, lip: .06, conductor: .016 * 1.4}; // conductor = 画面に描く電線の太さの半分（実物 28.5mm より少し太い）

/** フックの芯の線（点の並び）。連結棒 → 立ち上がり → 電線の上を回る半円 → 先の返し（下向き）。 */
export function hookPath(h = HOOK, n = 12) {
  const pts = [[h.x, -h.radius, 0], [h.x, -h.radius, h.rise]];
  for (let i = 1; i <= n; i++) { const a = Math.PI * (1 - i / n); pts.push([h.x, h.radius * Math.cos(a), h.rise + h.radius * Math.sin(a)]); }
  pts.push([h.x, h.radius, h.rise - h.lip]);
  return pts;
}

/** 電線の中心（梯子の中の座標）: フックの内側のいちばん上に、電線の上の面が乗る所。 */
export function wireCenter(h = HOOK) { return [h.x, 0, h.rise + h.radius - h.rod - h.conductor]; }

/** 電線の中心が、梯子の先（連結棒）から上へ何 m か（ladderEnds が使う）。 */
export const HOOK_RISE = wireCenter()[2];

/**
 * フックの形の判定（テスト用）。path = 芯の線、wire = 電線の中心、rod = 太さの半分。
 * innerTop = 内側のいちばん上の高さ、mouth = 口（開いている向き）の単位ベクトル [y, z]、holds = 電線が内側に収まるか。
 */
export function hookShape(path, wire, rod) {
  const top = path.reduce((a, p) => (p[2] > a[2] ? p : a));
  const free = path.at(-1), shank = path[0];
  // 口: 開いている端（返しの先）と、立ち上がりの同じ高さの点の間。その真ん中から外へ（電線から離れる向き）
  const gap = [(free[1] + shank[1]) / 2, free[2]], out = [gap[0] - wire[1], gap[1] - wire[2]], len = Math.hypot(...out);
  const inside = Math.min(...path.filter(p => p[2] >= wire[2]).map(p => Math.hypot(p[1] - wire[1], p[2] - wire[2]))) - rod;
  return {innerTop: top[2] - rod, mouth: [out[0] / len, out[1] / len], holds: inside >= HOOK.conductor - 1e-9, gapWidth: Math.abs(free[1] - shank[1]) - 2 * rod};
}

/** フックの3D（金属の丸棒を曲げたもの）。梯子の Group に足す。 */
export function hookMesh(h = HOOK) {
  const curve = new T.CatmullRomCurve3(hookPath(h).map(p => new T.Vector3(...p)), false, 'catmullrom', .1);
  const mesh = new T.Mesh(new T.TubeGeometry(curve, 48, h.rod, 8), new T.MeshStandardMaterial({color: 0x9ea4a9, metalness: .7, roughness: .35}));
  mesh.name = 'ladderHook';
  // 電線に当たる内側の軟らかい当て材（JP2008182795A: 当接する部分に軟質材料）
  const pad = new T.Mesh(new T.TorusGeometry(h.radius - h.rod, h.rod * .55, 6, 16, Math.PI), new T.MeshLambertMaterial({color: 0x2b2b2b}));
  pad.rotation.y = Math.PI / 2;
  pad.position.set(h.x, 0, h.rise);
  pad.name = 'hookPad';
  const g = new T.Group();
  g.add(mesh, pad);
  return g;
}

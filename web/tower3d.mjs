// 鉄塔の3D（決定51）。部材を山形鋼（L形）で描く: 主柱材（ポスト）・水平材・斜材・腕金・中マス材。延線・張替で共通に使う。
// 部材の一覧は設計（tower-design.mjs、PC版と同じ）のまま描く。中マス材も設計に入っている（仮決め K1）。
// 向き: 鉄塔の設計は x = 腕金の向き。ゲームの世界では at(p) で回して置く（呼ぶ側が渡す）。
import * as T from 'three';

export const GALVANIZED = 0xa7adb3; // 溶融亜鉛めっきの灰色

const v3 = (a) => new T.Vector3(...a);

/** 1本の部材を、L形の2枚の板（つば）の行列にする。heel = 角の線、e1/e2 = つばの向き。 */
function flangeMatrices(a, b, axis, kind, w, th, out) {
  const pa = v3(a), pb = v3(b), d = pb.clone().sub(pa), len = d.length();
  if (len < 1e-6) return;
  d.divideScalar(len);
  const mid = pa.clone().add(pb).multiplyScalar(.5);
  // 塔の中心軸へ向かう向き（部材に直角）
  const toAxis = new T.Vector3(axis[0] - mid.x, axis[1] - mid.y, 0);
  toAxis.sub(d.clone().multiplyScalar(toAxis.dot(d)));
  if (toAxis.lengthSq() < 1e-8) toAxis.set(0, 0, 1).sub(d.clone().multiplyScalar(d.z));
  if (toAxis.lengthSq() < 1e-8) toAxis.set(1, 0, 0);
  toAxis.normalize();
  const side = new T.Vector3().crossVectors(d, toAxis).normalize();
  // 主柱材は角に立つので、つばを塔の2つの面へ（±45°）。ほかの部材は面の中と内向き。
  const pairs = kind === 'leg' || kind === 'peak'
    ? [toAxis.clone().add(side).normalize(), toAxis.clone().sub(side).normalize()]
    : [toAxis.clone(), side.clone()];
  for (const e of pairs) {
    const n = new T.Vector3().crossVectors(e, d).normalize();
    const m = new T.Matrix4().makeBasis(e.clone().multiplyScalar(w), d.clone().multiplyScalar(len), n.multiplyScalar(th));
    m.setPosition(mid.clone().add(e.clone().multiplyScalar(w / 2)));
    out.push(m);
  }
}

/**
 * 鉄塔の部材を山形鋼で描いた InstancedMesh。
 * towers: [{at: 設計の点 → 世界の点, axis: [x, y]（塔の中心）}]、members: 設計の部材（中マス材は足して渡す）。
 * minWidth: 遠くからも見えるように、つばの幅の下限（m）。
 */
export function angleTowerMesh(towers, members, minWidth = .12) {
  const mats = [];
  for (const t of towers) for (const mm of members) {
    const w = Math.max(mm.radius * 2.2, minWidth), th = Math.max(w * .12, .02);
    flangeMatrices(t.at(mm.p1), t.at(mm.p2), t.axis, mm.kind, w, th, mats);
  }
  const mesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({color: GALVANIZED, metalness: .55, roughness: .55}), mats.length);
  mats.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

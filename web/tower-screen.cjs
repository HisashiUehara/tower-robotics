// ページ側の関数: 3D の画面に出ている鉄塔の部材を、両端の点の組 [[a, b], …]（世界の座標）にして返す。
// 設計のデータは見ない。数えるのは tower-audit.mjs（node 側）。

/** 延線・張替: 山形鋼の InstancedMesh。1本の部材はつば2枚なので、両端が同じものは1本にまとめる。 */
function lineViewSegments() {
  const v = (window.rewiring || window.stringing).view, m = v.towerMesh, out = new Map();
  m.updateMatrixWorld(true);
  const e = m.matrixWorld.elements, a = m.instanceMatrix.array;
  const world = p => [0, 1, 2].map(i => e[i] * p[0] + e[4 + i] * p[1] + e[8 + i] * p[2] + e[12 + i]);
  for (let i = 0; i < m.count; i++) {
    const o = i * 16, c0 = [a[o], a[o + 1], a[o + 2]], c1 = [a[o + 4], a[o + 5], a[o + 6]], p = [a[o + 12], a[o + 13], a[o + 14]];
    const heel = p.map((x, k) => x - c0[k] / 2); // つばの角の線の中点
    const s = [world(heel.map((x, k) => x - c1[k] / 2)), world(heel.map((x, k) => x + c1[k] / 2))];
    const key = s.map(q => q.map(x => x.toFixed(2)).join(',')).sort().join('|');
    if (m.visible && !out.has(key)) out.set(key, s);
  }
  return [...out.values()];
}

/** 鉄塔組立: 既設の鉄塔（角柱をつないだ1つの mesh、1本 = 14頂点で最後の2点が両端）と、組み立てた部材（山形鋼の箱2枚）。 */
function assemblySegments(near) {
  const view = window.assembly.view, line = [], built = [];
  view.scene.updateMatrixWorld(true);
  const apply = (e, p) => [0, 1, 2].map(i => e[i] * p[0] + e[4 + i] * p[1] + e[8 + i] * p[2] + e[12 + i]);
  view.scene.traverse(o => {
    const u = o.userData;
    if (!o.isMesh || !u || u.material !== 'tower_steel' || !o.visible) return;
    const e = o.matrixWorld.elements;
    if (u.kind === 'mesh') {
      const p = o.geometry.attributes.position;
      for (let i = 0; i + 13 < p.count; i += 14) line.push([apply(e, [p.getX(i + 12), p.getY(i + 12), p.getZ(i + 12)]), apply(e, [p.getX(i + 13), p.getY(i + 13), p.getZ(i + 13)])]);
    } else if (u.kind === 'box' && (u.body.startsWith('m_') || /^mid\d$/.test(u.body)) && !o.parent.userData.done) {
      o.parent.userData.done = true; // 1本の部材 = 箱2枚。体（Group）の x 軸が部材の向き、原点が中点
      o.geometry.computeBoundingBox();
      const h = o.geometry.boundingBox.max.x, g = o.parent.matrixWorld.elements;
      const s = [apply(g, [-h, 0, 0]), apply(g, [h, 0, 0])];
      const t = view.tower;
      if (Math.hypot((s[0][0] + s[1][0]) / 2 - t.x, (s[0][1] + s[1][1]) / 2 - t.y) < near) built.push(s);
    }
  });
  view.scene.traverse(o => { if (o.userData) delete o.userData.done; });
  return {line, built};
}

module.exports = {lineViewSegments, assemblySegments};

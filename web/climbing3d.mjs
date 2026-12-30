// 鉄塔の昇降設備の3D（決定54）: ステップボルトと昇塔防止装置。延線・張替で共通に使う（組立の既設の鉄塔は PC版の scenery.py が描く）。
// 形は設計（tower-design.mjs の stepBolts / antiClimb、PC版と同じ）のまま。向きは at(p) で世界へ回す（tower3d.mjs と同じ）。
//   ステップボルト: 主柱材のつばから外へ出る丸棒（ローレットの見た目は省く）。40cm ごとに2枚のつばへ交互。
//   昇塔防止装置: 4本の脚を囲う金網のひさし（外が高い）、脚に締めたバンドと横梁の枠。昇る脚の脇の扉は内側の辺を軸に下へ開く。南京錠。
import * as T from 'three';
import {antiClimb, stepBolts} from './tower-design.mjs';

const v3 = a => new T.Vector3(...a);
const STEEL = 0x8f969c, MESH = 0x5d6a72;

/** 2点の間の丸棒（円柱）の行列。 */
function rodMatrix(a, b, r, m = new T.Matrix4()) {
  const pa = v3(a), pb = v3(b), d = pb.clone().sub(pa), len = d.length();
  const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), d.clone().normalize());
  return m.compose(pa.add(pb).multiplyScalar(.5), q, new T.Vector3(r, len, r));
}

/** 金網の板: 4点の四辺形（網目の線＋薄い板）。 */
function meshPanel(quad, mat, lineMat, cell = .15) {
  const g = new T.Group(), [a, b, c, d] = quad.map(v3);
  const geo = new T.BufferGeometry().setFromPoints([a, b, c, a, c, d]);
  geo.computeVertexNormals();
  g.add(new T.Mesh(geo, mat));
  const pts = [], nu = Math.max(2, Math.round(a.distanceTo(b) / cell)), nv = Math.max(2, Math.round(a.distanceTo(d) / cell));
  const at = (u, v) => a.clone().lerp(b, u).lerp(d.clone().lerp(c, u), v);
  for (let i = 0; i <= nu; i++) pts.push(at(i / nu, 0), at(i / nu, 1));
  for (let j = 0; j <= nv; j++) pts.push(at(0, j / nv), at(1, j / nv));
  g.add(new T.LineSegments(new T.BufferGeometry().setFromPoints(pts), lineMat));
  return g;
}

/**
 * towers: [{at: 設計の点 → 世界の点}]。戻り値: {group, bolts（InstancedMesh、設計のボルトの順に塔ごと）, boltSpecs, setGate(k, 開き 0〜1), gateOpen}。
 */
export function climbingGear(design, towers) {
  const group = new T.Group(), specs = stepBolts(design), ac = antiClimb(design), r = design.climbing.bolt_radius;
  const bolts = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 6), new T.MeshStandardMaterial({color: STEEL, metalness: .6, roughness: .4}), specs.length * towers.length);
  bolts.name = 'stepBolts';
  const m = new T.Matrix4();
  towers.forEach((t, i) => specs.forEach((b, j) => bolts.setMatrixAt(i * specs.length + j, rodMatrix(t.at(b.p1), t.at(b.p2), r, m))));
  bolts.instanceMatrix.needsUpdate = true;
  group.add(bolts);
  const panelMat = new T.MeshLambertMaterial({color: MESH, transparent: true, opacity: .35, side: T.DoubleSide, depthWrite: false});
  const lineMat = new T.LineBasicMaterial({color: 0x39434a});
  const frameMat = new T.MeshStandardMaterial({color: STEEL, metalness: .5, roughness: .5});
  const gates = towers.map(t => device(t, ac, design, panelMat, lineMat, frameMat, group));
  const open = towers.map(() => 0);
  return {
    group, bolts, boltSpecs: specs, device: ac, gates,
    setGate(k, f) { open[k] = f; for (const g of gates[k]) g.pivot.setRotationFromAxisAngle(g.axis, -f * Math.PI * .55); },
    gateOpen: k => open[k]
  };
}

// 1基ぶんの昇塔防止装置。扉（ピボットのグループ）の一覧を返す。
function device(t, ac, d, panelMat, lineMat, frameMat, group) {
  const gw = ac.gate_width, tower = new T.Group();
  tower.name = 'antiClimb';
  group.add(tower);
  const rod = (a, b, rad) => { const mesh = new T.Mesh(new T.CylinderGeometry(1, 1, 1, 6), frameMat); rodMatrix(a, b, rad).decompose(mesh.position, mesh.quaternion, mesh.scale); return mesh; };
  const gates = [];
  for (let f = 0; f < 4; f++) {
    const n = (f + 1) % 4, i0 = ac.inner[f], i1 = ac.inner[n], o0 = ac.outer[f], o1 = ac.outer[n];
    // 枠: 内側の横梁（脚と脚の間）と外側の横梁、脚のバンド
    tower.add(rod(t.at(i0), t.at(i1), .03), rod(t.at(o0), t.at(o1), .025), rod(t.at(i0), t.at(o0), .025));
    // この面の扉: 昇る脚の脇（その脚が面の始まり f か終わり n）
    const gateAt = ac.gates.filter(g => g.face === f).map(g => g.leg === f ? 0 : 1);
    const lerp = (a, b, s) => a.map((v, k) => v + (b[k] - v) * s), len = Math.hypot(i1[0] - i0[0], i1[1] - i0[1]), s = gw / len;
    const cuts = [0, ...(gateAt.includes(0) ? [s] : []), ...(gateAt.includes(1) ? [1 - s] : []), 1];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const [s0, s1] = [cuts[c], cuts[c + 1]], quad = [lerp(i0, i1, s0), lerp(i0, i1, s1), lerp(o0, o1, s1), lerp(o0, o1, s0)].map(t.at);
      const isGate = (s0 === 0 && gateAt.includes(0)) || (s1 === 1 && gateAt.includes(1));
      if (!isGate) { tower.add(meshPanel(quad, panelMat, lineMat)); continue; }
      // 扉: 内側の辺（脚の横梁）を軸に、外の辺が下がるように開く
      const a = v3(quad[0]), b = v3(quad[1]), pivot = new T.Group();
      pivot.position.copy(a);
      const local = quad.map(p => v3(p).sub(a).toArray());
      const leaf = meshPanel(local, panelMat.clone(), new T.LineBasicMaterial({color: 0xd23b2b}));
      leaf.name = 'gate';
      pivot.add(leaf);
      // 南京錠: 扉の外の角
      const lock = new T.Mesh(new T.BoxGeometry(.07, .03, .09), new T.MeshStandardMaterial({color: 0xc9a227, metalness: .8, roughness: .3}));
      lock.position.copy(v3(local[s1 === 1 ? 3 : 2]).lerp(v3(local[s1 === 1 ? 0 : 1]), .3));
      pivot.add(lock);
      tower.add(pivot);
      gates.push({pivot, axis: b.clone().sub(a).normalize(), face: f});
    }
  }
  return gates;
}

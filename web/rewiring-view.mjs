// 張替の現場の3D表示。延線の表示（stringing-view.mjs）を流用し、1L・2L の電線、接地線、作業員、吊金車、
// 延線金車、振れ止めロープを足す。見た目だけ。結果は rewiring-model.mjs のルールで決まる。
import * as T from 'three';
import {StringingView} from './stringing-view.mjs';

const LOOK = {live: [0x4a3a3a, .3], dead: [0x3a3f46, .3], target: [0x2f7bff, .36], earth: [0x37c46a, .12], sway: [0xff8a2a, .12]};
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);

export class RewiringView extends StringingView {
  constructor(canvas, line) {
    super(canvas, line.site);
    this.line = line;
    const rodGeo = new T.CylinderGeometry(1, 1, 1, 5);
    for (const [id, [color, r]] of Object.entries(LOOK)) {
      const mesh = new T.InstancedMesh(rodGeo, new T.MeshLambertMaterial({color}), 600);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.rods[id] = {mesh, r};
    }
    for (const s of this.sheaves) s.visible = false;
    const mat = c => new T.MeshLambertMaterial({color: c});
    const wheel = new T.TorusGeometry(.7, .18, 6, 14).rotateY(Math.PI / 2);
    this.hanger = new T.Group(); // 吊金車（吊金工法）
    const hw = new T.Mesh(wheel, mat(0xffce54)), hook = new T.Mesh(new T.BoxGeometry(.2, .2, 1.4), mat(0xdde3ea));
    hook.position.z = 1;
    this.hanger.add(hw, hook);
    this.worker = this.person.clone();
    this.worker2 = this.person.clone();
    this.worker.scale.setScalar(1.2);
    this.worker2.scale.setScalar(1.2);
    this.overview();
  }

  overview() { this.focus({target: [150, 0, 30], dist: 420, az: -55, el: 22}); }

  /** 塔 No.1 の腕金を正面から（線の方向から）見る。 */
  front() { this.focus({target: [0, 0, 38], dist: 70, az: 180, el: 6}); }

  /** 作業している 1L上相の付け根。 */
  work() { this.focus({target: [0, 6, 42], dist: 34, az: -140, el: 14}); }

  /** 径間の中央を、線の方向から（2L への振れが見える向き）。 */
  span() { this.focus({target: [150, 0, 28], dist: 140, az: 180, el: 8}); }

  /** 1径間のたるんだ電線。tension と風速 v で、たるみと横の振れが決まる。 */
  catenary(cid, pid, mount, tension, v, factor = 1, n = 16) {
    const a = this.line.point(0, cid, pid, mount), b = this.line.point(1, cid, pid, mount);
    const [sw, dn] = this.line.blowout(tension, v), toward = this.line.stage.wind.toward;
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, k = 4 * t * (1 - t);
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + toward * sw * factor * k, a[2] + (b[2] - a[2]) * t - dn * k]);
    }
    return pts;
  }

  /** 張替の様子を描く。s: Job の状態を見た目に直したもの。 */
  draw(s) {
    const segs = [], c = this.line.c, tgt = this.line.stage.target;
    const poly = (pts, id) => { for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1], id]); };
    for (const circ of this.line.stage.circuits) for (const ph of this.line.stage.phases) {
      const isTarget = circ.id === tgt.circuit && ph.id === tgt.phase;
      const tension = isTarget ? s.tension : c.hold_tension;
      const mount = isTarget && s.mount ? s.mount : 'arm_tip';
      poly(this.catenary(circ.id, ph.id, mount, tension, s.wind, isTarget ? s.factor : 1), circ.live ? 'live' : isTarget ? 'target' : 'dead');
    }
    // 接地線: 掛かる点から塔の脚へ
    for (const key of s.grounded) {
      const [cid, pid] = key.split('|');
      const p = this.line.point(0, cid, pid);
      segs.push([p, [0, Math.sign(p[1]) * 2.6, p[2] - 4], 'earth']);
    }
    // 振れ止めロープ: 径間の中央から 1L 側の地面へ
    if (s.sway > 0) {
      const mid = this.catenary(tgt.circuit, tgt.phase, s.mount || 'arm_tip', s.tension, s.wind, s.factor)[8];
      const g = [mid[0], mid[1] + 45, this.site.ground(mid[0], mid[1] + 45) + .5];
      segs.push([g, [g[0] + (mid[0] - g[0]) * s.sway, g[1] + (mid[1] - g[1]) * s.sway, g[2] + (mid[2] - g[2]) * s.sway], 'sway']);
    }
    this.setLines(segs);
    // 作業員: 電線の上（No.1 の近く）と、腕金の上
    const near = this.catenary(tgt.circuit, tgt.phase, s.mount || 'arm_tip', s.tension, s.wind, s.factor, 60)[1];
    this.show(this.worker, s.onLine ? [near[0], near[1], near[2] + .3] : null);
    const p0 = this.line.point(0, tgt.circuit, tgt.phase);
    this.show(this.worker2, s.crew ? [p0[0], p0[1] - 1.2, p0[2] + 1.4] : null);
    // 吊金車（吊金工法のときだけ）。反転すると逆さになる
    if (s.hanger) {
      const at = this.catenary(tgt.circuit, tgt.phase, 'arm_tip', s.tension, s.wind, s.factor, 60)[3];
      this.show(this.hanger, [at[0], at[1], at[2] + .9]);
      this.hanger.rotation.x = s.flipped ? Math.PI * .9 : 0;
    } else this.show(this.hanger, null);
    // 延線金車（工程5で置いた場所）
    const sh = this.sheaves[0];
    sh.visible = Boolean(s.mount);
    if (s.mount) sh.position.copy(v3(...this.line.point(0, tgt.circuit, tgt.phase, s.mount)).add(v3(0, 0, .9)));
    sh.material.emissive.setHex(s.inserted ? 0x8a6a00 : 0);
  }
}

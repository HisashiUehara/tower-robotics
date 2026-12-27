// 張替の現場の3D表示（決定36〜40）。延線の表示（stringing-view.mjs）の地形・鉄塔を流用し、
// 道具（ShapeScript → STL、tools3d.mjs）、1L・2L の電線、支持線と吊金車、径間の下の物と防護、作業の動きを足す。
// 見た目だけ。結果は rewiring-model.mjs のルールで決まる。
import * as T from 'three';
import {byId} from './rewiring-model.mjs';
import {StringingView} from './stringing-view.mjs';
import {glow} from './tools3d.mjs';

// 線の見た目: 色と、実物の半径（遠くから見るときは太らせる）。電線＝太い濃灰、ワイヤ＝細い銀、ロープ＝細いオレンジ、曳行ロープ＝黄緑
export const LINE_LOOK = {
  live: {color: 0x8a3b3b, r: .014, name: '2L（送電中）'}, dead: {color: 0x3a3f46, r: .014, name: '1L（停止）'},
  target: {color: 0x2f7bff, r: .016, name: '作業中の電線（1L上相）'}, support: {color: 0xd8dde3, r: .008, name: '支持線（ワイヤ）'},
  tow: {color: 0x9be05a, r: .007, name: '曳行ロープ'}, wire: {color: 0xd8dde3, r: .006, name: 'ワイヤ'},
  rope: {color: 0xff8a2a, r: .009, name: 'ロープ'}, earth: {color: 0x37c46a, r: .008, name: '接地線'}
};
export const ENGINE = [-20, 16]; // 地上のエンジンの位置（No.1 の手前）
export const FLIP_BLOCKS = [3, 4, 5]; // 反転する吊金車（真ん中の3台）
const SLEEVE_AT = 60; // スリーブのある所（No.1 から m）
const Y = new T.Vector3(0, 1, 0);
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = k => Math.max(0, Math.min(1, k));

function rodMatrix(a, b, r, m) {
  const pa = v3(...a), pb = v3(...b), d = pb.clone().sub(pa), len = d.length();
  const q = new T.Quaternion().setFromUnitVectors(Y, len ? d.clone().divideScalar(len) : Y);
  return m.compose(pa.add(pb).multiplyScalar(.5), q, v3(r, len, r));
}

export class RewiringView extends StringingView {
  constructor(canvas, line, tools) {
    super(canvas, line.site);
    this.line = line;
    this.tools = tools;
    for (const s of this.sheaves) s.visible = false;
    const geo = new T.CylinderGeometry(1, 1, 1, 6);
    this.lineRods = Object.fromEntries(Object.entries(LINE_LOOK).map(([id, look]) => {
      const mesh = new T.InstancedMesh(geo, new T.MeshLambertMaterial({color: look.color}), 800);
      mesh.count = 0; mesh.frustumCulled = false;
      this.scene.add(mesh);
      return [id, mesh];
    }));
    this.#props();
    this.under = new T.Group();
    this.scene.add(this.under);
    this.#engine();
    this.overview();
  }

  #props() {
    const t = this.tools;
    this.blocks = Array.from({length: this.line.blocks()}, () => { const b = t.hanger(); this.scene.add(b); b.visible = false; return b; });
    this.detector = t.detector();
    this.lever = t.lever();
    this.clamp = t.clamp();
    this.sleeveClamps = [t.clamp(), t.clamp()];
    this.endSheaves = [t.sheave1(), t.sheave1()];
    this.spareSheave = t.sheave2();
    for (const o of [this.detector, this.lever, this.clamp, ...this.sleeveClamps, ...this.endSheaves, this.spareSheave]) { o.visible = false; this.scene.add(o); }
    this.workers = [this.person.clone(), this.person.clone(), this.person.clone()];
    for (const w of this.workers) { w.scale.setScalar(1); w.visible = false; this.scene.add(w); }
  }

  /** 地上のエンジン（巻き取り・曳行用）。No.1 の手前。 */
  #engine() {
    const g = new T.Group(), z = this.site.ground(ENGINE[0], ENGINE[1]);
    const box = (size, pos, color) => { const m = new T.Mesh(new T.BoxGeometry(...size), new T.MeshLambertMaterial({color})); m.position.set(...pos); g.add(m); };
    box([2.4, 1.4, 1.2], [0, 0, .6], 0xc8322a);
    box([2.6, 1.6, .2], [0, 0, .1], 0x30343a);
    const drum = new T.Mesh(new T.CylinderGeometry(.55, .55, 1.1, 18), new T.MeshLambertMaterial({color: 0x6d7681}));
    drum.position.set(1.8, 0, .75);
    g.add(drum);
    g.position.set(ENGINE[0], ENGINE[1], z);
    this.scene.add(g);
  }

  overview() { this.focus({target: [150, 0, 28], dist: 430, az: -55, el: 22}); }

  /** 右に操作の枠が出ている間は、注視点を画面の左寄りに描く（shift = 画面幅に対する割合）。 */
  render(dt) {
    const c = this.renderer.domElement, w = c.clientWidth, h = c.clientHeight;
    if (this.shift && w && h) this.camera.setViewOffset(w, h, w * this.shift, 0, w, h);
    else if (this.camera.view?.enabled) this.camera.clearViewOffset();
    super.render(dt);
  }

  get viewDist() { return this.cam.dist * this.user.zoom; }

  /** 遠くから見るときに道具を大きく見せる倍率。 */
  get toolScale() { return Math.max(1, Math.min(5, this.viewDist / 30)); }

  // ---------------------------------------------------------------- 径間の下の物
  setPlace(place, protect) {
    this.under.clear();
    const mat = c => new T.MeshLambertMaterial({color: c}), g = (x, y) => this.site.ground(x, y);
    for (const u of byId(this.line.stage.places, place).under) {
      const x = u.at, y0 = 7;
      if (u.kind === 'road') this.#box([u.width, 70, .3], [x, 5, g(x, 5) + .15], 0x6d6a64);
      if (u.kind === 'field') this.#box([u.width, 60, .1], [x, 10, g(x, 10) + .05], 0x8fb35a);
      if (u.kind === 'house') {
        this.#box([u.width, 10, u.height - 2.5], [x, y0 + 3, g(x, y0) + (u.height - 2.5) / 2], 0xe9e1d2);
        const roof = new T.Mesh(new T.ConeGeometry(8.4, 2.5, 4).rotateX(Math.PI / 2).rotateZ(Math.PI / 4), mat(0x8a4b3a));
        roof.position.set(x, y0 + 3, g(x, y0) + u.height - 1.25);
        this.under.add(roof);
      }
      if (u.kind === 'line') {
        for (const py of [-14, 26]) this.#box([.35, .35, u.height + 1], [x, py, g(x, py) + (u.height + 1) / 2], 0x9a8f80);
        this.#box([.08, 40, .08], [x, 6, g(x, 6) + u.height], 0x30343a);
      }
      if (protect && u.kind !== 'field') this.#guard(u, x, y0);
    }
  }

  #box(size, pos, color) {
    const m = new T.Mesh(new T.BoxGeometry(...size), new T.MeshLambertMaterial({color}));
    m.position.set(...pos);
    this.under.add(m);
    return m;
  }

  /** 防護（足場・ネット）: 物の両脇に足場、上に網。 */
  #guard(u, x, y0) {
    const top = u.height + 2.5, z0 = this.site.ground(x, y0);
    for (const dx of [-u.width / 2 - 3, u.width / 2 + 3]) for (const dy of [-6, 6])
      this.#box([.15, .15, top], [x + dx, y0 + dy, z0 + top / 2], 0xc9ccd1);
    const net = new T.Mesh(new T.PlaneGeometry(u.width + 6, 12), new T.MeshLambertMaterial({color: 0x6fd36f, transparent: true, opacity: .45, side: T.DoubleSide}));
    net.position.set(x, y0, z0 + top);
    this.under.add(net);
  }

  // ---------------------------------------------------------------- 電線の形
  /** 1径間の電線（放物線）。sag と横の振れ swing。 */
  curve(cid, pid, sag, swing = 0, n = 24) {
    const a = this.line.point(0, cid, pid), b = this.line.point(1, cid, pid), toward = this.line.stage.wind.toward;
    return Array.from({length: n + 1}, (_, i) => {
      const t = i / n, k = 4 * t * (1 - t);
      return [lerp(a[0], b[0], t), lerp(a[1], b[1], t) + toward * swing * k, lerp(a[2], b[2], t) - sag * k];
    });
  }

  blockPos(i, sag, swing) {
    const pts = this.curve('1L', '上相', sag, swing, this.blocks.length + 1);
    const p = pts[i + 1];
    return [p[0], p[1], p[2] + .6];
  }

  /** 状態 s を描く。s: {job, step, k（見せる工程の進み）, flipAngle（吊金車ごとの角度）} */
  draw(s) {
    const j = s.job, segs = [], c = this.line.c, stage = this.line.stage, tgt = stage.target;
    const v = j.wind(), scale = Math.max(1, this.viewDist / 40);
    const poly = (pts, id) => { for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1], id]); };
    const holdSag = this.line.sag(c.hold_tension);
    for (const circ of stage.circuits) for (const ph of stage.phases) {
      if (circ.id === tgt.circuit && ph.id === tgt.phase) continue;
      poly(this.curve(circ.id, ph.id, holdSag, this.line.swing(holdSag, v)), circ.live ? 'live' : 'dead');
    }
    this.#target(s, poly, segs);
    this.#tools(s, segs);
    this.#lines(segs, scale);
  }

  #target(s, poly, segs) {
    const j = s.job, c = this.line.c, slack = !['safety', 'rig', 'deploy', 'release'].includes(j.step);
    const hanging = j.st.method === 'hanging', sag = slack ? j.sag() : this.line.sag(c.hold_tension);
    const swing = this.line.swing(sag, j.wind()) * j.ropeFactor();
    const showBlocks = hanging && (j.step !== 'deploy' || s.k > 0) && j.step !== 'safety' && j.step !== 'rig';
    if (hanging && showBlocks) {
      const supSag = this.line.sag(c.hold_tension), supSwing = this.line.swing(supSag, j.wind()) * j.ropeFactor();
      const sup = this.curve('1L', '上相', supSag, supSwing).map(p => [p[0], p[1], p[2] + .6]);
      poly(sup, 'support');
      if (!slack) poly(this.curve('1L', '上相', supSag, supSwing), 'target');
      else poly(this.#riding(sup, s), 'target');
    } else poly(this.curve('1L', '上相', sag, swing), 'target');
  }

  /** 吊金車に乗った電線: 吊金車の下の滑車を通る。反転した吊金車の所では垂れ下がる。 */
  #riding(sup, s) {
    const n = this.blocks.length, pts = [], a = this.line.point(0, '1L', '上相'), b = this.line.point(1, '1L', '上相');
    const drop = .49 * this.toolScale + .6;
    pts.push(a);
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / (n + 1), p = sup[Math.round(t * (sup.length - 1))], angle = s.flipAngle?.[i] ?? 0;
      pts.push([p[0], p[1], p[2] - drop - 6 * (angle / Math.PI)]);
    }
    pts.push(b);
    return pts;
  }

  #tools(s, segs) {
    const j = s.job, sc = this.toolScale, tip = this.line.point(0, '1L', '上相'), k = s.k ?? 1, step = j.step;
    const put = (o, at, rot = 0) => { o.visible = Boolean(at); if (at) { o.position.set(...at); o.rotation.set(rot, 0, 0); o.scale.setScalar(this.workers.includes(o) ? 1 : sc); } };
    // 検電・接地: 検電器が電線に近づき、先が光る。接地線が付く
    const det = step === 'safety' ? k : 0;
    // 作業員がいるとき（s.crew）は、検電器は作業員の手に付き、接地線は s.earth で付く
    put(this.detector, step === 'safety' && !s.crew ? [tip[0] + 1.2, tip[1] - .4, tip[2] - 3.2 + det * .9] : null);
    if (step === 'safety') this.detector.userData.tip.material.emissive.setHex(det > .5 ? 0x18c040 : 0x0a2a10);
    if (s.crew ? s.earth || step !== 'safety' : step !== 'safety' || k > .6) segs.push([[tip[0] + .5, tip[1], tip[2]], [tip[0] - .4, tip[1] - 3.3, tip[2] - .5], 'earth']);
    if (s.rope) segs.push([s.rope[0], s.rope[1], 'rope']);
    // 簡単な人形（作業員の3Dがないときだけ）: 腕金の上と、電線の上
    const w0 = this.workers[0], w1 = this.workers[1];
    put(w0, s.crew ? null : [tip[0] - .3, tip[1] - 1, tip[2] + 1.3]);
    const onLine = !['safety'].includes(step) && !j.over && !s.crew;
    put(w1, onLine ? [tip[0] + 2.2, tip[1], tip[2] + .1] : null);
    this.workers[2].visible = false;
    // レバーとクランプ（クランプは解体まで）
    const beforeOff = ['safety', 'rig', 'deploy', 'release'].includes(step);
    const leverOn = step !== 'safety' && (beforeOff || step === 'sleeve');
    put(this.lever, leverOn ? [tip[0] + 1.6, tip[1], tip[2] - .35] : null);
    if (leverOn) segs.push([[tip[0] + .2, tip[1], tip[2] + .1], [tip[0] + 1.5, tip[1], tip[2] - .2], 'wire']);
    put(this.clamp, beforeOff ? [tip[0] + .05, tip[1], tip[2]] : null);
    if (this.clamp.visible) this.clamp.rotation.z = Math.PI; // つかむ所を電線の側へ
    // 吊金車: 展開の動き（No.1 から順に滑り出る）、反転の角度
    const hanging = j.st.method === 'hanging', show = hanging && !['safety', 'rig'].includes(step);
    const swing = this.line.swing(this.line.sag(this.line.c.hold_tension), j.wind()) * j.ropeFactor();
    const n = this.blocks.length;
    this.blocks.forEach((b, i) => {
      const reach = step === 'deploy' ? clamp01(k * (n + 2) - (n - 1 - i)) : 1; // 遠くへ行く吊金車から順に滑り出る
      const p = this.blockPos(i, this.line.sag(this.line.c.hold_tension), swing), x = lerp(tip[0], p[0], reach);
      put(b, show && reach > 0 ? [x, p[1], this.#supZ(x)] : null, s.flipAngle?.[i] ?? 0);
    });
    if (step === 'deploy') segs.push([[tip[0], tip[1], tip[2] + .6], [k * this.line.span, tip[1], this.#supZ(k * this.line.span)], 'tow']);
    // スリーブの所: 処理が進むとクランプが両側に入る
    const sp = this.targetAt(SLEEVE_AT, s);
    const sleeveK = step === 'sleeve' ? j.progress : ['mount', 'done'].includes(step) ? 1 : 0;
    put(this.sleeveClamps[0], sleeveK > .3 ? [sp[0] - .5, sp[1], sp[2]] : null);
    put(this.sleeveClamps[1], sleeveK > .7 ? [sp[0] + .5, sp[1], sp[2]] : null);
    if (sleeveK > .7) this.sleeveClamps[1].rotation.z = Math.PI;
    put(this.workers[2], step === 'sleeve' && !j.over && !s.crew ? [sp[0], sp[1], sp[2] + .2] : null);
    // 延線金車（アーム先、両端）
    for (const [n, sh] of this.endSheaves.entries()) {
      const p = this.line.point(n, '1L', '上相');
      put(sh, ['mount', 'done'].includes(step) ? [p[0], p[1], p[2] - .1] : null);
      if (sh.visible) glow(sh, j.inserted ? 0x6a5000 : 0);
    }
    put(this.spareSheave, step === 'rig' ? [tip[0] - .5, tip[1] - 1.2, tip[2] + 1.0] : null);
  }

  #supZ(x) {
    const a = this.line.point(0, '1L', '上相'), b = this.line.point(1, '1L', '上相'), t = x / this.line.span;
    return lerp(a[2], b[2], t) + .6 - 4 * this.line.sag(this.line.c.hold_tension) * t * (1 - t);
  }

  /** 作業中の電線（1L上相）の、No.1 から at m の所の位置。 */
  targetAt(at, s) {
    const j = s.job, t = at / this.line.span, a = this.line.point(0, '1L', '上相'), b = this.line.point(1, '1L', '上相');
    const slack = !['safety', 'rig', 'deploy', 'release'].includes(j.step);
    const sag = slack ? j.sag() : this.line.sag(this.line.c.hold_tension);
    const sw = this.line.swing(sag, j.wind()) * j.ropeFactor() * 4 * t * (1 - t) * this.line.stage.wind.toward;
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t) + sw, lerp(a[2], b[2], t) - 4 * sag * t * (1 - t)];
  }

  #lines(segs, scale) {
    const m = new T.Matrix4();
    for (const mesh of Object.values(this.lineRods)) mesh.count = 0;
    for (const [a, b, id] of segs) {
      const mesh = this.lineRods[id];
      if (mesh.count >= 800) continue;
      mesh.setMatrixAt(mesh.count++, rodMatrix(a, b, LINE_LOOK[id].r * scale * (id === 'live' || id === 'dead' || id === 'target' ? 1.4 : 1), m));
    }
    for (const mesh of Object.values(this.lineRods)) mesh.instanceMatrix.needsUpdate = true;
  }

  /** ラベルを出す場所。 */
  anchor(id) {
    const tip = this.line.point(0, '1L', '上相');
    const at = {detector: this.detector, lever: this.lever, clamp: this.clamp, hanger: this.blocks[4], sheave1: this.endSheaves[0], earth: null};
    if (id === 'earth') return [tip[0], tip[1] - 2, tip[2] - .3];
    const o = at[id];
    return o ? [o.position.x, o.position.y, o.position.z + .8 * this.toolScale] : tip;
  }
}

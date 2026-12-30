// 張替の現場の3D表示（決定36〜40）。延線の表示（stringing-view.mjs）の地形・鉄塔を流用し、
// 道具（ShapeScript → GLB、tools3d.mjs）、1L・2L の電線、耐張碍子装置とジャンパ線、吊金車とロープ、電線梯子・宙乗り機・自走機、
// 径間の下の物と防護、作業の動きを足す。
// 見た目だけ。結果は rewiring-model.mjs のルールで決まる。
import * as T from 'three';
import {legCorner} from './tower-design.mjs';
import {byId} from './rewiring-model.mjs';
import {StringingView} from './stringing-view.mjs';
import {LADDER_HOOK, TENSION_LEN, glow} from './tools3d.mjs';

// 線の見た目: 色と、実物の半径（遠くから見るときは太らせる）。電線＝太い濃灰、ワイヤ＝細い銀、ロープ＝細いオレンジ、曳行ロープ＝黄緑
export const LINE_LOOK = {
  live: {color: 0x8a3b3b, r: .014, name: '2L（送電中）'}, dead: {color: 0x3a3f46, r: .014, name: '1L（停止）'},
  target: {color: 0x2f7bff, r: .016, name: '作業中の電線（1L上相）'}, messenger: {color: 0xf2f2ee, r: .008, name: 'メッセンジャロープ'},
  tow: {color: 0x9be05a, r: .007, name: '曳行ロープ'}, pilot: {color: 0xffd23a, r: .005, name: 'パイロットロープ（ケプラー）'},
  wire: {color: 0xd8dde3, r: .006, name: 'ワイヤ'}, lanyard: {color: 0xff4fa0, r: .006, name: 'ランヤード（安全帯）'},
  rope: {color: 0xff8a2a, r: .009, name: 'ロープ'}, moveRope: {color: 0x7fc8ff, r: .009, name: '移動用ロープ'}, earth: {color: 0x37c46a, r: .008, name: '接地線'}
};
export const ENGINE = [-20, 16]; // 地上のエンジンの位置（No.1 の手前）
const SLEEVE_AT = 60; // スリーブのある所（No.1 から m）
export const LEVER_AT = 6.5; // 3tレバーのある所（No.1 から m、電線梯子の先の少し先）
const FACE = .15; // 腕金の先から耐張碍子装置の取付金具まで（腕金の面）
const JUMPER_AT = 2.45, JUMPER_DROP = 2.0; // ジャンパの端子の位置（取付金具から）と、垂れ（仮決め）
const LADDER_BASE = .9; // 電線梯子の根元: 腕金の先から鉄塔へ寄った所（m、仮決め: 先端寄り）
const Y = new T.Vector3(0, 1, 0);
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const lerp = (a, b, k) => a + (b - a) * k;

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
    this.#tensionTowers();
    this.#barriers();
    this.overview();
  }

  // ---------------------------------------------------------------- 遮断板（決定53）と回線標識板（決定55）
  /** 活線側の腕金の付け根と頂部の遮断棒（赤白）と危険旗（ルールの barrierSpots）。塔体の遮断ネットは外した（決定55）。 */
  #barriers() {
    const d = this.line.site.design, s = this.line.liveCircuit.side, rods = {red: [], white: []}, flags = [];
    this.barrierAt = {};
    this.line.site.towers.forEach((t, k) => {
      const g0 = this.ground(t.x, t.y), at = ([x, y, z]) => [t.x - y, t.y + x, g0 + z];
      for (const b of this.line.barrierSpots()) {
        this.#bar(b, at, d, s, rods, flags);
        if (k === 0 && b.z0 === d.arm_levels[0]) this.barrierAt.bar = at([b.x, 0, b.z0 + 1.2]);
      }
    });
    const m = new T.Matrix4(), rod = new T.CylinderGeometry(1, 1, 1, 6), g = new T.Group();
    for (const [color, list] of [[0xd8282a, rods.red], [0xf2f2ee, rods.white]]) {
      const mesh = new T.InstancedMesh(rod, new T.MeshLambertMaterial({color}), list.length);
      list.forEach(([a, b, r], i) => mesh.setMatrixAt(i, rodMatrix(a, b, r, m)));
      g.add(mesh);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(flags.flat(), 3));
    g.add(new T.Mesh(geo, new T.MeshLambertMaterial({color: 0xe01818, side: T.DoubleSide})));
    for (const o of g.children) o.frustumCulled = false;
    this.barriers = g;
    this.scene.add(g);
    this.#signs();
  }

  /** 回線標識板（ルールの signs）: 回線の色の板に「1L」「2L」。停電作業中の回線の板の下にはタブレット（作業確認票）。 */
  #signs() {
    const g = new T.Group(), spec = this.line.stage.signs, look = {赤: ['#c81e1e', '#fff'], 青: ['#1f4fb8', '#fff']};
    const tex = (text, [bg, fg], w = 256, h = 170) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, w, h); x.strokeStyle = fg; x.lineWidth = 10; x.strokeRect(8, 8, w - 16, h - 16);
      x.fillStyle = fg; x.font = `bold ${text.length > 3 ? 40 : 96}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, w / 2, h / 2 + 4);
      const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t;
    };
    const mats = {};
    const mat = (text, colors) => (mats[text] ??= new T.MeshBasicMaterial({map: tex(text, colors), side: T.DoubleSide}));
    this.line.site.towers.forEach((t, k) => {
      const g0 = this.ground(t.x, t.y), at = ([x, y, z]) => new T.Vector3(t.x - y, t.y + x, g0 + z);
      for (const sg of this.line.signs()) {
        // 板の向き: 腕金の下の標識板は面に沿って外（設計の x の向き）、昇塔部は角から外（対角の向き）
        const n = sg.kind === 'climb_sign' ? [Math.sign(sg.x), Math.sign(sg.y), 0] : [Math.sign(sg.x), 0, 0];
        const len = Math.hypot(n[0], n[1]), off = .06 / len, p = [sg.x + n[0] * off, sg.y + n[1] * off, sg.z];
        const board = new T.Mesh(new T.PlaneGeometry(spec.width, spec.height), mat(sg.circuit, look[sg.color]));
        board.up.set(0, 0, 1);
        board.position.copy(at(p));
        board.lookAt(at([p[0] + n[0], p[1] + n[1], p[2]]));
        board.userData.noPick = true;
        board.name = sg.kind;
        g.add(board);
        if (sg.tablet) {
          const tab = new T.Mesh(new T.PlaneGeometry(spec.width, spec.height * .7), mat('停電作業中', ['#f4f1e6', '#222']));
          tab.position.copy(at([p[0], p[1], p[2] - spec.height * .9]));
          tab.quaternion.copy(board.quaternion);
          tab.userData.noPick = true;
          tab.name = 'tablet';
          g.add(tab);
        }
        if (k === 0 && sg.kind === 'climb_sign' && sg.tablet) this.barrierAt.sign = at(p).toArray();
      }
    });
    this.signBoards = g;
    this.scene.add(g);
    // 見学のラベル: 昇塔防止装置の扉と、ステップボルト（No.1 の昇る脚）
    const ac = this.gear.device, leg = this.line.climbLeg(), d = this.line.site.design, t0 = this.line.site.towers[0];
    const at0 = ([x, y, z]) => [t0.x - y, t0.y + x, this.ground(t0.x, t0.y) + z];
    const c = legCorner(d, leg, ac.top);
    this.barrierAt.gate = at0([c[0] * 1.15, c[1] * 1.15, ac.top]);
    this.barrierAt.bolt = at0(legCorner(d, leg, 8));
  }

  /** 遮断棒（赤白の縞）と赤い危険旗。腕金の付け根では吊材の高さと主材の少し上に2本、頂部では縦に1本。 */
  #bar(b, at, d, s, rods, flags) {
    const striped = (a, z, n = 6) => { for (let i = 0; i < n; i++) (i % 2 ? rods.white : rods.red).push([at(a.map((v, k) => v + (z[k] - v) * i / n)), at(a.map((v, k) => v + (z[k] - v) * (i + 1) / n)), .04]); };
    const flag = (p, wide = .55, tall = .4) => { const q = [p, [p[0], p[1] + wide, p[2]], [p[0], p[1] + wide, p[2] - tall], [p[0], p[1], p[2] - tall]].map(at); flags.push(q[0], q[1], q[2], q[0], q[2], q[3]); };
    if (b.z1 > b.z0) { // 頂部
      striped([b.x, 0, b.z0], [b.x, 0, b.z1 - .3], 8);
      flag([b.x, 0, b.z1 - .3]);
      return;
    }
    const hanger = d.members.find(m => m.kind === 'arm' && m.p1[1] === 0 && m.p2[1] === 0 && Math.sign(m.p2[0]) === s && Math.abs(m.p2[2] - b.z0) < .01 && Math.abs(m.p2[0]) > Math.abs(m.p1[0]) + 1);
    const [top, tip] = hanger.p1[2] > hanger.p2[2] ? [hanger.p1, hanger.p2] : [hanger.p2, hanger.p1];
    const zH = top[2] + (tip[2] - top[2]) * (Math.abs(b.x) - Math.abs(top[0])) / (Math.abs(tip[0]) - Math.abs(top[0]));
    const h = d.halfWidth(b.z0), L = Math.abs(tip[0]), yc = h * (L - Math.abs(b.x)) / (L - h) + .25;
    striped([b.x, -yc, zH], [b.x, yc, zH]);
    striped([b.x, -yc, b.z0 + .45], [b.x, yc, b.z0 + .45]);
    for (const y of [-yc, yc]) rods.red.push([at([b.x, y, b.z0 + .45]), at([b.x, y, zH]), .03]);
    flag([b.x, -yc / 2 - .27, zH - .05]);
    flag([b.x, yc / 2 - .27, zH - .05]);
  }

  #props() {
    const t = this.tools;
    this.blocks = Array.from({length: this.line.blocks()}, () => { const b = t.hanger(); this.scene.add(b); b.visible = false; return b; });
    this.detector = t.detector();
    this.lever = t.lever();
    this.clamp = t.clamp();
    this.sleeveClamps = [t.special(), t.special()];
    this.ladder = t.ladder();
    this.ride = t.ride();
    this.selfprop = t.selfprop();
    this.endSheaves = [t.sheave1(), t.sheave1()];
    this.spareSheave = t.sheave2();
    for (const o of [this.detector, this.lever, this.clamp, ...this.sleeveClamps, ...this.endSheaves, this.spareSheave, this.ladder, this.ride, this.selfprop]) { o.visible = false; this.scene.add(o); }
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

  get viewDist() { return this.rig.distance; }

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
  /** 耐張鉄塔（決定50）: 電線の端は、腕金の先から水平に張った耐張碍子装置の先（見た目だけ。ルールの位置は Line.point）。 */
  end(k, cid, pid, out = false) {
    const p = this.line.point(k, cid, pid), inward = (k === 0 ? 1 : -1) * (out ? -1 : 1);
    return [p[0] + inward * (FACE + TENSION_LEN), p[1], p[2] + this.line.c.drop];
  }

  /** 1径間の電線（放物線）。sag と横の振れ swing。 */
  curve(cid, pid, sag, swing = 0, n = 24) {
    const a = this.end(0, cid, pid), b = this.end(1, cid, pid), toward = this.line.stage.wind.toward;
    return Array.from({length: n + 1}, (_, i) => {
      const t = i / n, k = 4 * t * (1 - t);
      return [lerp(a[0], b[0], t), lerp(a[1], b[1], t) + toward * swing * k, lerp(a[2], b[2], t) - sag * k];
    });
  }

  /** 吊金車 i の置き場所（No.1 から m）。 */
  blockAt(i) { return (i + 1) / (this.blocks.length + 1) * this.line.span; }

  /** 吊金車 i の位置（上の滑車が電線に乗る所）。 */
  blockPos(i, s) { return this.targetAt(this.blockAt(i), s); }

  /** 状態 s を描く。s: {job, k（見せる工程の進み）, flipAngle, placed, deployed, cart, lanyards} */
  draw(s) {
    const j = s.job, segs = [], c = this.line.c, stage = this.line.stage, tgt = stage.target;
    const v = j.wind(), scale = Math.max(1, this.viewDist / 40);
    const poly = (pts, id) => { for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1], id]); };
    const holdSag = this.line.sag(c.hold_tension);
    for (const circ of stage.circuits) for (const ph of stage.phases) {
      if (circ.id === tgt.circuit && ph.id === tgt.phase) continue;
      poly(this.curve(circ.id, ph.id, holdSag, this.line.swing(holdSag, v)), circ.live ? 'live' : 'dead');
    }
    poly(this.#targetPts(s), 'target');
    this.#tools(s, segs, poly);
    for (const [a, b] of s.lanyards ?? []) segs.push([a, b, 'lanyard']);
    for (const [a, b] of s.moveRopes ?? []) segs.push([a, b, 'moveRope']);
    this.#lines(segs, scale);
  }

  #targetPts(s) {
    const j = s.job, sag = this.#sag(j), swing = this.line.swing(sag, j.wind()) * j.ropeFactor();
    return this.curve(...this.tgt, sag, swing);
  }

  #sag(j) { return ['safety', 'pilot', 'deploy', 'rig', 'release'].includes(j.step) ? this.line.sag(this.line.c.hold_tension) : j.sag(); }

  #tools(s, segs, poly) {
    const j = s.job, sc = this.toolScale, tip = this.end(0, ...this.tgt), k = s.k ?? 1, step = j.step;
    const put = (o, at, rot = 0, size = sc) => { o.visible = Boolean(at); if (at) { o.position.set(...at); o.rotation.set(rot, 0, 0); o.scale.setScalar(size); } };
    const hanging = j.st.method === 'hanging', n = this.blocks.length;
    // 接地線（腕金から電線へ）とロープ
    if (s.earth || step !== 'safety') segs.push([[tip[0] - .3, tip[1], tip[2] + .1], this.#armRoot(.5), 'earth']);
    if (s.rope) segs.push([s.rope[0], s.rope[1], 'rope']);
    for (const w of this.workers) w.visible = false;
    // 電線梯子（決定48）: 根元のロープは腕金主材に巻き付け、先のフックは電線に上から掛ける
    const ladderOn = !['safety', 'pilot'].includes(step) && !(step === 'deploy' && !hanging);
    this.#ladder(ladderOn, s, segs);
    // レバーとクランプ（クランプは解体まで）
    const beforeOff = ['safety', 'pilot', 'deploy', 'rig', 'release'].includes(step);
    const leverOn = !['safety', 'pilot', 'deploy'].includes(step) && (beforeOff || step === 'sleeve');
    const grip = this.targetAt(LEVER_AT + 1.2, s), lev = this.targetAt(LEVER_AT, s);
    put(this.lever, leverOn ? [lev[0], lev[1], lev[2] - .35] : null);
    if (leverOn) segs.push([[tip[0] - .9, tip[1], tip[2] + .05], [lev[0] - .3, lev[1], lev[2] - .3], 'wire']);
    put(this.clamp, leverOn && beforeOff ? grip : null);
    if (this.clamp.visible) this.clamp.rotation.z = Math.PI; // つかむ所を鉄塔の側へ
    // 自走機（パイロットロープ）
    const selfAt = step === 'pilot' ? k * (this.line.span - 2 * (FACE + TENSION_LEN)) : null;
    if (selfAt !== null) {
      const p = this.targetAt(selfAt, s);
      put(this.selfprop, [p[0], p[1], p[2] + .02], 0, Math.min(sc, 2.5));
      segs.push([[tip[0], tip[1], tip[2] + .12], [p[0] - .3, p[1], p[2] + .12], 'pilot']);
    } else put(this.selfprop, null);
    // 吊金車（決定46）: 上の滑車が電線に乗り、下の滑車にメッセンジャロープを通す。曳行ロープが吊金車をつなぐ
    const placed = step === 'deploy' ? s.placed ?? 0 : ['safety', 'pilot'].includes(step) ? 0 : n;
    const cartX = step === 'deploy' ? (s.deployed ?? 0) * this.line.span : null;
    const showBlocks = hanging && !['safety', 'pilot'].includes(step);
    const lows = [], tows = [];
    this.blocks.forEach((b, i) => {
      const on = showBlocks && i < placed, p = on ? this.blockPos(i, s) : null, a = s.flipAngle?.[i] ?? 0;
      put(b, p, a);
      if (!p) return;
      const down = Math.cos(a);
      lows.push([p[0], p[1], p[2] - .49 * sc * down]);
      tows.push([p[0], p[1] + .12 * sc, p[2] - .3 * sc * down]);
    });
    if (showBlocks) {
      const end = cartX === null ? this.end(1, ...this.tgt) : this.targetAt(cartX, s);
      const low = z => [z[0], z[1], z[2] - .49 * sc];
      poly([low(tip), ...lows, low(end)], 'messenger');
      poly([[tip[0], tip[1] + .12 * sc, tip[2] - .3 * sc], ...tows, [end[0], end[1] + .12 * sc, end[2] - .3 * sc]], 'tow');
    }
    // 宙乗り機（Q15: 1L上相の電線そのものに掛ける）。B が電線にいる間は B の所、展開中は先頭
    const rideX = s.cart ?? (step === 'deploy' ? this.ladderEnds(s).x : null); // B が乗るまでは電線梯子の先で待つ
    if (rideX !== null && rideX !== undefined) {
      const p = this.targetAt(rideX, s);
      put(this.ride, [p[0], p[1], p[2]], 0, 1);
      if (step === 'deploy') { // 宙乗り機を引く綱: 前は隣の鉄塔へ、後ろは No.1 の腕金へ
        segs.push([[p[0] + .36, p[1], p[2] + .2], [...this.end(1, ...this.tgt).slice(0, 2), this.end(1, ...this.tgt)[2] + .3], 'rope']);
        segs.push([[p[0] - .36, p[1], p[2] + .2], [tip[0], tip[1], tip[2] + .3], 'rope']);
      }
    } else put(this.ride, null);
    // スリーブの所: 専用クランプ（仮決め）を両側に付け、連繋ワイヤでつなぐ
    const sp = this.targetAt(SLEEVE_AT, s);
    const sleeveK = step === 'sleeve' ? j.progress : ['mount', 'done'].includes(step) ? 1 : 0;
    put(this.sleeveClamps[0], sleeveK > .3 ? [sp[0] - .8, sp[1], sp[2]] : null, 0, Math.min(sc, 2));
    put(this.sleeveClamps[1], sleeveK > .7 ? [sp[0] + .8, sp[1], sp[2]] : null, 0, Math.min(sc, 2));
    if (this.sleeveClamps[0].visible) this.sleeveClamps[0].rotation.z = 0;
    if (this.sleeveClamps[1].visible) this.sleeveClamps[1].rotation.z = Math.PI;
    if (sleeveK > .7) segs.push([[sp[0] - .2, sp[1], sp[2]], [sp[0] + .2, sp[1], sp[2]], 'wire']);
    // 延線金車（アーム先、両端）
    for (const [m, sh] of this.endSheaves.entries()) {
      const p = this.end(m, ...this.tgt);
      put(sh, ['mount', 'done'].includes(step) ? [p[0], p[1], p[2] - .1] : null);
      if (sh.visible) glow(sh, j.inserted ? 0x6a5000 : 0);
    }
    put(this.spareSheave, step === 'rig' ? [tip[0] - 1.5, tip[1] - 1.2, tip[2] + 1.0] : null);
  }

  /** 作業する電線 [回線, 相]（ステージの target。どちらの回線を活線にするかで変わる）。 */
  get tgt() { const t = this.line.stage.target; return [t.circuit, t.phase]; }

  /** 腕金主材（下の水平な材）の上の点: 腕金の先から d m 鉄塔へ寄った所（No.1、1L上相の腕金）。 */
  #armRoot(d, k = 0) {
    const p = this.line.point(k, ...this.tgt), t = this.line.site.towers[k], arm = this.#arm();
    const out = Math.sign(p[1] - t.y) || 1, inward = k === 0 ? 1 : -1, off = arm.half * d / (arm.len - arm.root);
    return [p[0] + inward * off, p[1] - out * d, p[2] + this.line.c.drop + .04];
  }

  /** 腕金主材の形（設計の部材から）: 先の x、付け根の x と横幅の半分。 */
  #arm() {
    if (this.armShape) return this.armShape;
    const chords = this.line.site.design.members.filter(m => m.kind === 'arm' && m.p1[2] === m.p2[2] && m.p1[1] !== 0);
    const c = chords[0], len = Math.max(c.p1[0], c.p2[0]), root = Math.min(c.p1[0], c.p2[0]), half = Math.max(Math.abs(c.p1[1]), Math.abs(c.p2[1]));
    return (this.armShape = {len, root, half});
  }

  /** 電線梯子の両端: base = 根元（腕金主材の上）、hook = フックが掛かる電線の点、x = その点の No.1 からの m。 */
  ladderEnds(s) {
    const base = this.#armRoot(LADDER_BASE), [len, hookZ] = LADDER_HOOK, e = this.end(0, ...this.tgt);
    const at = x => s ? this.targetAt(x, s) : [e[0] + x, e[1], e[2]];
    let x = 1, p = at(x);
    for (let i = 0; i < 20; i++) {
      p = at(x);
      x += len - Math.hypot(p[0] - base[0], p[1] - base[1], p[2] - hookZ - base[2]);
    }
    return {base, hook: p, x};
  }

  /** 電線梯子: 根元を腕金主材の先寄りに、先のフックを耐張クランプの先の電線へ。 */
  #ladder(on, s, segs) {
    const L = this.ladder;
    L.visible = on;
    if (!on) return;
    const {base, hook} = this.ladderEnds(s), hookZ = LADDER_HOOK[1];
    const top = new T.Vector3(hook[0], hook[1], hook[2] - hookZ), b = new T.Vector3(...base), dir = top.clone().sub(b).normalize();
    L.position.copy(b);
    L.quaternion.setFromUnitVectors(new T.Vector3(1, 0, 0), dir);
    L.scale.setScalar(1);
    this.ladderTop = hook;
    // 根元のロープ: 腕金主材に2回巻き付ける（仮決め: 巻く所は梯子の根元）
    const c = [base[0], base[1], base[2] - .06], r = .11, loop = [];
    for (let i = 0; i <= 16; i++) { const a = i / 8 * Math.PI; loop.push([c[0] + Math.cos(a) * r, c[1] + (i / 16 - .5) * .12, c[2] + Math.sin(a) * r]); }
    for (let i = 0; i < loop.length - 1; i++) segs.push([loop[i], loop[i + 1], 'rope']);
    segs.push([[base[0], base[1], base[2]], loop[0], 'rope']);
  }

  /** 作業中の電線（1L上相）の、No.1 から at m の所の位置。 */
  targetAt(at, s) {
    const j = s.job, t = at / this.line.span, a = this.end(0, ...this.tgt), b = this.end(1, ...this.tgt);
    const sag = this.#sag(j);
    const sw = this.line.swing(sag, j.wind()) * j.ropeFactor() * 4 * t * (1 - t) * this.line.stage.wind.toward;
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t) + sw, lerp(a[2], b[2], t) - 4 * sag * t * (1 - t)];
  }

  // ---------------------------------------------------------------- 耐張鉄塔（決定50）
  /** 腕金ごとに、両面の耐張碍子装置・ジャンパ線・隣の径間の電線（見た目だけ、動かない）。 */
  #tensionTowers() {
    const stage = this.line.stage, segs = [], drop = this.line.c.drop;
    for (const circ of stage.circuits) for (const ph of stage.phases) for (const k of [0, 1]) {
      const p = this.line.point(k, circ.id, ph.id), inward = k === 0 ? 1 : -1, z = p[2] + drop;
      for (const side of [1, -1]) {
        const g = this.tools.tension();
        g.position.set(p[0] + inward * side * FACE, p[1], z);
        g.rotation.z = inward * side > 0 ? 0 : Math.PI;
        this.scene.add(g);
      }
      // ジャンパ線: 両面の耐張クランプの端子（下向き）から垂れて、腕金の下を通る（垂れ 2.0m は仮決め）
      const ja = [p[0] + inward * (FACE + JUMPER_AT), p[1], z - .18], jb = [p[0] - inward * (FACE + JUMPER_AT), p[1], z - .18];
      const pts = Array.from({length: 13}, (_, i) => { const t = i / 12; return [lerp(ja[0], jb[0], t), p[1], z - .18 - JUMPER_DROP * Math.sin(Math.PI * t)]; });
      for (let i = 0; i < 12; i++) segs.push([pts[i], pts[i + 1]]);
      // 隣の径間（外側）の電線: 半径間ぶんだけ描く
      const o = this.end(k, circ.id, ph.id, true), dir = -inward, sag = this.line.sag(this.line.c.hold_tension);
      for (let i = 0; i < 12; i++) {
        const f = (u) => { const t = u / 24; return [o[0] + dir * t * this.line.span, o[1], o[2] - 4 * sag * t * (1 - t)]; };
        segs.push([f(i), f(i + 1)]);
      }
    }
    const m = new T.Matrix4(), mesh = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 6), new T.MeshLambertMaterial({color: LINE_LOOK.dead.color}), segs.length);
    segs.forEach(([a, b], i) => mesh.setMatrixAt(i, rodMatrix(a, b, .016, m)));
    mesh.frustumCulled = false;
    this.scene.add(mesh);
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
    const tip = this.end(0, ...this.tgt);
    const flipped = this.blocks.find((b, i) => b.visible && Math.abs(b.rotation.x) > .5) ?? this.blocks.find(b => b.visible);
    const at = {detector: this.detector, lever: this.lever, clamp: this.clamp, hanger: this.blocks.find(b => b.visible) ?? this.blocks[4], flipped,
      sheave1: this.endSheaves[0], earth: null, ladder: this.ladder, ride: this.ride, selfprop: this.selfprop, special: this.sleeveClamps[0]};
    if (id === 'earth') return [tip[0] - .5, tip[1] - 1, tip[2] + .3];
    if (id === 'tension') return [tip[0] - 1.5, tip[1], tip[2] + .5];
    if (id === 'jumper') return [tip[0] - 3, tip[1], tip[2] - 2];
    if (['bar', 'sign', 'gate', 'bolt'].includes(id)) return this.barrierAt[id];
    if (id === 'ladder' && this.ladderTop) return [this.ladderTop[0] - 2, this.ladderTop[1], this.ladderTop[2] + .6];
    const o = at[id];
    return o ? [o.position.x, o.position.y, o.position.z + .8 * this.toolScale] : tip;
  }
}

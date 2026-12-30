// 3つの画面（張替・延線・鉄塔組立）で共通のカメラ操作。作業中も見学モードでも使える。
//   左ドラッグ・指1本 = 回す（真上・真横・下からも。地面の下には入らない）
//   ホイール・指2本でつまむ = マウス（指）の指している所へ向かって拡大・縮小
//   右ドラッグ・Shift+ドラッグ・指2本で動かす = 視点を平行に動かす
//   ダブルクリック = その所を画面の中心にする
//   follow(関数) = 作業員の手元を追いかける。reset() = 元の視点（V）
// 画面のプログラムが決める視点（goal: 注視点・距離・方位・仰角）に、利用者の操作（user）を重ねる。
import * as T from 'three';

const rad = T.MathUtils.degToRad;
const clamp = T.MathUtils.clamp;
const v = p => (p.isVector3 ? p.clone() : new T.Vector3(...p));
const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], ...[[1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1], [-1, 1, 1], [-1, 1, -1], [-1, -1, 1], [-1, -1, -1]]]
  .map(d => new T.Vector3(...d).normalize());
export const MIN_DIST = .3;
const NEAR_CHECK = 25; // これより遠いカメラは部品の当たりを調べない（重さを抑える） // これより寄らない（m）。作業員の手元に 0.5m まで寄れる
const EL_MAX = 89;

export class OrbitRig {
  /**
   * camera: three の PerspectiveCamera。scene: 当たり判定に使う。
   * ground(x, y): 地面の高さ。pickable(obj): 当たり判定の対象か（空・目印などを除く）。
   * up: 'z'（このゲームの世界は z が上）。
   */
  constructor(camera, scene, {ground = () => -Infinity, pickable = () => true, maxDist = 4000, clearance = .25} = {}) {
    Object.assign(this, {camera, scene, ground, pickable, maxDist, clearance});
    this.cam = {target: new T.Vector3(), dist: 50, az: 0, el: 20};
    this.goal = {target: new T.Vector3(), dist: 50, az: 0, el: 20};
    this.user = {az: 0, el: 0, zoom: 1, pan: new T.Vector3()};
    this.followFn = null;
    this.ray = new T.Raycaster();
    this.eye = new T.Vector3(); this.look = new T.Vector3();
  }

  /** 画面のプログラムが決める視点。省いた値は今のまま。 */
  setGoal({target, dist, az, el}) {
    if (target) this.goal.target.set(...target);
    for (const [k, v] of Object.entries({dist, az, el})) if (v !== undefined) this.goal[k] = v;
  }
  /** 今すぐその視点にする（なめらかに寄せない）。 */
  jump() { this.cam.target.copy(this.goal.target); Object.assign(this.cam, {dist: this.goal.dist, az: this.goal.az, el: this.goal.el}); }

  /** 作業員の手元を追いかける（fn は世界の点 [x, y, z] か null を返す）。null で止める。 */
  follow(fn, dist) {
    if (fn && !this.followFn) this.saved = {target: this.goal.target.clone(), dist: this.goal.dist}; // V で戻す視点
    this.followFn = fn;
    this.followAge = 0;
    if (fn) { this.user.pan.set(0, 0, 0); this.user.zoom = 1; if (dist) this.goal.dist = dist; }
  }
  reset() {
    Object.assign(this.user, {az: 0, el: 0, zoom: 1});
    this.user.pan.set(0, 0, 0);
    if (this.followFn && this.saved) { this.goal.target.copy(this.saved.target); this.goal.dist = this.saved.dist; }
    this.followFn = null; this.saved = null;
  }

  /** 毎フレーム: 決めた視点へなめらかに寄せ、カメラを置く。distScale は画面の縦長の補正（組立）。 */
  update(dt, distScale = 1) {
    const f = this.followFn?.();
    if (f) this.goal.target.set(...f);
    const k = 1 - Math.exp(-dt * (f ? 8 : 2.5)), c = this.cam, g = this.goal;
    if (f) this.followAge += dt;
    // 追いかけ: 寄るまではなめらかに、寄ったら手元にぴったり付けていく（速く動いても画面の中央から外れない）
    if (f && this.followAge > .8) c.target.copy(g.target);
    else c.target.lerp(g.target, k);
    c.dist += (g.dist - c.dist) * k;
    c.az += (T.MathUtils.euclideanModulo(g.az - c.az + 180, 360) - 180) * k;
    c.el += (g.el - c.el) * k;
    this.place(distScale);
  }

  /** 注視点（利用者が動かした分を足したもの）。 */
  get target() { return this.look.copy(this.cam.target).add(this.user.pan); }
  get distance() { return clamp(this.cam.dist * this.user.zoom * (this.scale ?? 1), MIN_DIST, this.maxDist); }
  get elevation() { return clamp(this.cam.el + this.user.el, -EL_MAX, EL_MAX); }

  /** カメラを置く: 注視点から距離・方位・仰角の所。地面の下に入らず、部品にめり込まない（間に部品があれば手前に止まる）。 */
  place(distScale = this.scale ?? 1) {
    this.scale = distScale;
    const t = this.target, az = rad(this.cam.az + this.user.az), el = rad(this.elevation);
    const dir = new T.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
    let d = this.distance;
    // 部品にめり込まない: カメラのまわり clearance m に部品の面があれば、注視点の方へ少しずつ寄せる（間にある部品は見えてよい）
    for (let i = 0; i < 12 && d > .05 && d < NEAR_CHECK && this.#nearPart(this.eye.copy(t).addScaledVector(dir, d)); i++) d = Math.max(.05, d - this.clearance);
    this.eye.copy(t).addScaledVector(dir, d);
    const floor = this.ground(this.eye.x, this.eye.y) + .4;
    if (this.eye.z < floor) this.eye.z = floor;
    const cam = this.camera;
    cam.up.set(0, 0, 1);
    cam.position.copy(this.eye);
    cam.lookAt(t);
    // 寄ったら前の切り口を近づけて、手元の部品が欠けて見えないようにする
    const near = clamp(d * .02, .01, 1);
    if (Math.abs(cam.near - near) > 1e-4) { cam.near = near; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }

  /** 点 p のまわり clearance m の中に部品があるか（中に入っている場合も）。 */
  #nearPart(p) { return this.gap(p, this.clearance) < this.clearance; }

  /**
   * 点 p から、いちばん近い部品（鉄塔の部材・道具などの箱）までの距離（m）。中に入っていれば 0。
   * 部品ごとに形の箱（boundingBox）を世界へ置いて、いちばん近い点を求める。within より遠い部品は細かく見ない。
   * 作業員の体（骨で動く人形）は部品に数えない（手元まで寄れるように）。
   */
  gap(p, within = Infinity) {
    const q = v(p), local = new T.Vector3(), inv = new T.Matrix4(), mw = new T.Matrix4(), near = new T.Vector3();
    let best = Infinity;
    const big = [];
    const box = (geo, m) => {
      inv.copy(m).invert();
      local.copy(q).applyMatrix4(inv);
      near.copy(local).clamp(geo.boundingBox.min, geo.boundingBox.max).applyMatrix4(m);
      best = Math.min(best, near.distanceTo(q));
    };
    this.scene.traverseVisible(o => {
      if (!(o.isMesh || o.isInstancedMesh) || o.isSkinnedMesh || !this.pickable(o) || o.userData.crew || o.userData.ground) return;
      const geo = o.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (!o.isInstancedMesh && geo.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis() > 3) { big.push(o); return; } // 大きな1枚の形（まとめた鉄塔など）は面までの距離で
      if (o.isInstancedMesh) {
        if (!o.boundingSphere) o.computeBoundingSphere();
        const sph = o.boundingSphere.clone().applyMatrix4(o.matrixWorld);
        if (sph.distanceToPoint(q) > Math.min(within, best)) return;
        for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, mw); box(geo, mw.premultiply(o.matrixWorld)); }
        return;
      }
      const sph = geo.boundingSphere.clone().applyMatrix4(o.matrixWorld);
      if (sph.distanceToPoint(q) > Math.min(within, best)) return;
      box(geo, o.matrixWorld);
    });
    for (const dir of DIRS) { // 大きな形: 14方向の光線で、いちばん近い面
      this.ray.set(q, dir);
      this.ray.near = 0; this.ray.far = Math.min(within, best, 5);
      const h = this.ray.intersectObjects(big, false)[0];
      if (h) best = Math.min(best, h.distance);
    }
    return best;
  }

  #cast() {
    const objs = [];
    this.scene.traverseVisible(o => { if ((o.isMesh || o.isInstancedMesh) && this.pickable(o)) objs.push(o); });
    return this.ray.intersectObjects(objs, false);
  }

  /** 画面の点（-1〜1 の座標）の先にある物の点。何もなければ、注視点を通る画面に平行な面の上の点。 */
  pick(ndc) {
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(new T.Vector2(ndc.x, ndc.y), this.camera);
    this.ray.near = 0; this.ray.far = Infinity;
    const h = this.#cast()[0];
    if (h) return h.point.clone();
    const n = this.camera.getWorldDirection(new T.Vector3()), plane = new T.Plane().setFromNormalAndCoplanarPoint(n, this.target);
    return this.ray.ray.intersectPlane(plane, new T.Vector3()) ?? this.target.clone();
  }

  // ---------------------------------------------------------------- 操作
  rotate(dx, dy) {
    this.user.az -= dx * .3;
    this.user.el = clamp(this.user.el + dy * .3, -EL_MAX - this.cam.el, EL_MAX - this.cam.el);
    this.place();
  }

  /** 画面上で dx, dy（px）だけ、見ている面に沿って平行に動かす。h = 画面の高さ（px）。 */
  pan(dx, dy, h) {
    const cam = this.camera, d = this.camera.position.distanceTo(this.target);
    const per = 2 * d * Math.tan(rad(cam.fov) / 2) / Math.max(1, h);
    const right = new T.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new T.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    this.user.pan.addScaledVector(right, -dx * per).addScaledVector(up, dy * per);
    this.followFn = null;
    this.place();
  }

  /** 画面の点 ndc の先の物へ向かって、距離を f 倍にする（f < 1 で拡大）。指していた点は画面の上で動かない。 */
  zoomAt(ndc, f) {
    const w = this.pick(ndc), t = this.target, d = this.distance;
    const f2 = clamp(d * f, MIN_DIST, this.maxDist) / d;
    if (Math.abs(f2 - 1) < 1e-6) return;
    // 指している点 w を中心に、注視点とカメラを f2 倍に縮める（カメラから w への向きは変わらない）
    const nt = w.clone().add(t.clone().sub(w).multiplyScalar(f2));
    if (!this.followFn) this.user.pan.add(nt.sub(t));
    this.user.zoom *= f2;
    this.place();
  }

  /** 画面の点 ndc の先の物を、画面の中心にする。 */
  centerAt(ndc) {
    const w = this.pick(ndc);
    this.followFn = null;
    this.user.pan.add(w.sub(this.target));
    this.place();
  }

  /** 画面の点（px）→ -1〜1 の座標。 */
  ndc(canvas, x, y) {
    const r = canvas.getBoundingClientRect();
    return {x: (x - r.left) / r.width * 2 - 1, y: -((y - r.top) / r.height) * 2 + 1};
  }

  /** マウスと指の操作をつなぐ。 */
  attach(canvas) {
    const pts = new Map();
    let pinch = null;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => {
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 合成の操作（テスト）では捕まえられない */ }
      pts.set(e.pointerId, {x: e.clientX, y: e.clientY, mode: e.button === 2 || e.shiftKey ? 'pan' : 'rotate'});
      if (pts.size === 2) pinch = this.#twoFingers(pts);
    });
    canvas.addEventListener('pointermove', e => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      Object.assign(p, {x: e.clientX, y: e.clientY});
      if (pts.size >= 2) {
        const now = this.#twoFingers(pts);
        if (pinch) {
          this.zoomAt(this.ndc(canvas, now.x, now.y), pinch.spread / Math.max(1, now.spread));
          this.pan(now.x - pinch.x, now.y - pinch.y, canvas.clientHeight);
        }
        pinch = now;
      } else if (p.mode === 'pan') this.pan(dx, dy, canvas.clientHeight);
      else this.rotate(dx, dy);
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      this.zoomAt(this.ndc(canvas, e.clientX, e.clientY), Math.exp(clamp(e.deltaY, -120, 120) * .0015));
    }, {passive: false});
    canvas.addEventListener('dblclick', e => { e.preventDefault(); this.centerAt(this.ndc(canvas, e.clientX, e.clientY)); });
  }

  #twoFingers(pts) {
    const [a, b] = [...pts.values()];
    return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y)};
  }
}

/** 数字キーで作業員を選ぶ: その画面が今その数字を使っていなければ、または Shift を押していれば作業員を選ぶ。 */
export function crewKey(e) {
  const m = /^Digit([1-9])$/.exec(e.code ?? '');
  return m ? Number(m[1]) : 0;
}

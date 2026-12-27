// 延線の現場の3D表示（three.js、z が上）。地形・地物・鉄塔4基・線・機械・人・ドローンを描く。
// 見た目だけ。結果は stringing-model.mjs のルールで決まる。
import * as T from 'three';
import {pointInPoly} from './stringing-model.mjs';

const Y = new T.Vector3(0, 1, 0);
const COLORS = {grass: 0x6f8f4a, field: 0xb7c46c, forest: 0x2f5a2c, cliff: 0x8a7f72};
const LINE_LOOK = {rope6: [0xff8a2a, .16], wire10: [0xa8b0ba, .22], conductor: [0x3a3f46, .34]};
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const lerp = (a, b, k) => a + (b - a) * k;

/** 単位円柱（y 方向、長さ1）を a→b に置く行列。 */
function rodMatrix(a, b, r, m = new T.Matrix4()) {
  const pa = v3(...a), pb = v3(...b), d = pb.clone().sub(pa), len = d.length();
  const q = new T.Quaternion().setFromUnitVectors(Y, len ? d.clone().divideScalar(len) : Y);
  return m.compose(pa.add(pb).multiplyScalar(.5), q, v3(r, len, r));
}

function ribbon(points, width, z, color) {
  const pos = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1], len = Math.hypot(bx - ax, by - ay), n = Math.ceil(len / 6);
    for (let k = 0; k < n; k++) {
      const t0 = k / n, t1 = (k + 1) / n, nx = -(by - ay) / len * width / 2, ny = (bx - ax) / len * width / 2;
      const p = t => [ax + (bx - ax) * t, ay + (by - ay) * t];
      const [x0, y0] = p(t0), [x1, y1] = p(t1), z0 = z(x0, y0), z1 = z(x1, y1);
      pos.push(x0 + nx, y0 + ny, z0, x0 - nx, y0 - ny, z0, x1 + nx, y1 + ny, z1, x1 + nx, y1 + ny, z1, x0 - nx, y0 - ny, z0, x1 - nx, y1 - ny, z1);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return new T.Mesh(g, new T.MeshLambertMaterial({color, side: T.DoubleSide}));
}

export class StringingView {
  constructor(canvas, site) {
    this.site = site;
    this.renderer = new T.WebGLRenderer({canvas, antialias: true});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new T.Scene();
    this.scene.background = new T.Color(0xc9d9ea);
    this.scene.fog = new T.Fog(0xc9d9ea, 700, 2200);
    this.camera = new T.PerspectiveCamera(45, 1, 1, 5000);
    this.camera.up.set(0, 0, 1);
    this.scene.add(new T.HemisphereLight(0xe8f0ff, 0x4a5a3a, 1.6));
    const sun = new T.DirectionalLight(0xfff4e0, 1.8);
    sun.position.set(-400, -600, 900);
    this.scene.add(sun);
    this.cam = {target: v3(390, 0, 20), dist: 900, az: -60, el: 32};
    this.goal = {...this.cam, target: this.cam.target.clone()};
    this.user = {az: 0, el: 0, zoom: 1};
    this.#ground();
    this.#features();
    this.#towers();
    this.#lines();
    this.#props();
    this.resize();
    addEventListener('resize', () => this.resize());
    this.#drag(canvas);
  }

  ground = (x, y) => this.site.ground(x, y);

  #ground() {
    const [x0, x1] = this.site.stage.map.x, [y0, y1] = this.site.stage.map.y, step = 5;
    const g = new T.PlaneGeometry(x1 - x0, y1 - y0, Math.round((x1 - x0) / step), Math.round((y1 - y0) / step));
    const pos = g.attributes.position, col = [], c = new T.Color();
    const kinds = ['field', 'forest', 'cliff'].map(k => [k, this.site.ofType(k)]);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + (x0 + x1) / 2, y = pos.getY(i) + (y0 + y1) / 2;
      pos.setXYZ(i, x, y, this.ground(x, y));
      const kind = kinds.find(([, fs]) => fs.some(f => pointInPoly([x, y], f.points)))?.[0] ?? 'grass';
      c.setHex(COLORS[kind]).offsetHSL(0, 0, ((Math.sin(x * .13) * Math.cos(y * .11)) * .03));
      col.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    this.scene.add(new T.Mesh(g, new T.MeshLambertMaterial({vertexColors: true})));
    const around = new T.Mesh(new T.PlaneGeometry(8000, 8000), new T.MeshLambertMaterial({color: COLORS.grass}));
    around.position.set((x0 + x1) / 2, (y0 + y1) / 2, -.4); // 地図の外も地面が続いて見えるように
    this.scene.add(around);
  }

  #features() {
    const z = (lift) => (x, y) => this.ground(x, y) + lift;
    for (const f of this.site.ofType('road')) this.scene.add(ribbon(f.points, f.width, z(.25), 0x77736c));
    for (const f of this.site.ofType('river')) {
      this.scene.add(ribbon(f.points, f.width, z(.15), 0x3f72aa));
      for (const c of f.crossings ?? []) {
        const look = c.name === '橋' ? [0x8a6a4a, 6, 22] : [0x9cc4e4, 10, 16];
        const deck = new T.Mesh(new T.BoxGeometry(look[2], look[1], .6), new T.MeshLambertMaterial({color: look[0]}));
        deck.position.set(c.x, c.y, this.ground(c.x, c.y) + .5);
        this.scene.add(deck);
      }
    }
    const trees = [];
    for (const f of this.site.ofType('forest')) {
      const xs = f.points.map(p => p[0]), ys = f.points.map(p => p[1]);
      for (let x = Math.min(...xs); x < Math.max(...xs); x += 9)
        for (let y = Math.min(...ys); y < Math.max(...ys); y += 9) {
          const jx = x + 4 * Math.sin(x * 12.9898 + y * 78.233), jy = y + 4 * Math.cos(x * 39.3468 + y * 11.135);
          if (pointInPoly([jx, jy], f.points)) trees.push([jx, jy, f.height * (.8 + .2 * Math.sin(jx * jy))]);
        }
    }
    const cone = new T.ConeGeometry(1, 1, 7).rotateX(Math.PI / 2).translate(0, 0, .5);
    const mesh = new T.InstancedMesh(cone, new T.MeshLambertMaterial({color: 0x24461f}), trees.length), m = new T.Matrix4();
    trees.forEach(([x, y, h], i) => mesh.setMatrixAt(i, m.compose(v3(x, y, this.ground(x, y)), new T.Quaternion(), v3(h * .28, h * .28, h))));
    this.scene.add(mesh);
  }

  #towers() {
    const members = this.site.design.members, n = members.length * this.site.towers.length;
    const mesh = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 6), new T.MeshLambertMaterial({color: 0x9aa3ad}), n);
    const m = new T.Matrix4();
    let i = 0;
    for (const t of this.site.towers) {
      const z0 = this.ground(t.x, t.y), at = p => [t.x - p[1], t.y + p[0], z0 + p[2]]; // 90°回して腕金を線に直角へ
      for (const mm of members) mesh.setMatrixAt(i++, rodMatrix(at(mm.p1), at(mm.p2), Math.max(mm.radius * 1.8, .16), m)); // 遠くからも見えるよう太めに
    }
    this.scene.add(mesh);
    const wheel = new T.TorusGeometry(.7, .18, 6, 14).rotateY(Math.PI / 2);
    this.sheaves = this.site.towers.map((_, k) => {
      const s = new T.Mesh(wheel, new T.MeshLambertMaterial({color: 0xffce54, emissive: 0x000000}));
      s.position.set(...this.site.sheave(k));
      this.scene.add(s);
      return s;
    });
  }

  #lines() {
    this.rods = Object.fromEntries(Object.entries(LINE_LOOK).map(([id, [color, r]]) => {
      const mesh = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 5), new T.MeshLambertMaterial({color}), 900);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return [id, {mesh, r}];
    }));
    this.pathLine = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({color: 0xffffff}));
    this.scene.add(this.pathLine);
  }

  #props() {
    const mat = c => new T.MeshLambertMaterial({color: c});
    const person = new T.Group();
    const body = new T.Mesh(new T.CylinderGeometry(.35, .35, 1.2, 8).rotateX(Math.PI / 2), mat(0xff7a1a));
    body.position.z = 1;
    const head = new T.Mesh(new T.SphereGeometry(.28, 8, 6), mat(0xf4f4f4));
    head.position.z = 1.85;
    person.add(body, head);
    person.scale.setScalar(2.2); // 遠くからでも見えるように大きめ
    this.person = person;
    const drone = new T.Group();
    drone.add(new T.Mesh(new T.BoxGeometry(1.6, 1.6, .5), mat(0x222831)));
    for (const [x, y] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      const rotor = new T.Mesh(new T.CylinderGeometry(.6, .6, .08, 10).rotateX(Math.PI / 2), mat(0xdde3ea));
      rotor.position.set(x, y, .3);
      drone.add(rotor);
    }
    drone.scale.setScalar(2);
    this.drone = drone;
    this.markers = {};
    for (const end of ['west', 'east']) for (const c of this.site.stage.sites[end]) {
      const g = new T.Group(), z = this.ground(c.x, c.y);
      const pole = new T.Mesh(new T.CylinderGeometry(.25, .25, 8, 6).rotateX(Math.PI / 2), mat(0xf5f7fa));
      pole.position.z = 4;
      const flag = new T.Mesh(new T.BoxGeometry(4, .2, 2.4), mat(0x6eaaff));
      flag.position.set(2, 0, 7);
      g.add(pole, flag);
      g.position.set(c.x, c.y, z);
      this.markers[c.id] = {g, flag};
      this.scene.add(g);
    }
    const engine = new T.Group(), base = new T.Mesh(new T.BoxGeometry(7, 3.2, 3), mat(0xf2c230));
    base.position.z = 1.5;
    const drum1 = new T.Mesh(new T.CylinderGeometry(1, 1, 2.6, 14), mat(0x50555c));
    drum1.position.set(-1.6, 0, 3.6);
    engine.add(base, drum1);
    const drum = new T.Group(), trailer = new T.Mesh(new T.BoxGeometry(6, 3, 1), mat(0x50555c));
    trailer.position.z = .5;
    const reel = new T.Mesh(new T.CylinderGeometry(2, 2, 1.8, 18), mat(0xb07a3a));
    reel.position.z = 3;
    drum.add(trailer, reel);
    this.engine = engine; this.drum = drum; this.reel = reel;
  }

  /** 候補地の旗の色（選んだ役目）。roles: {id: 'engine' | 'drum'} */
  markSites(roles) {
    for (const [id, {flag}] of Object.entries(this.markers))
      flag.material.color.setHex(roles[id] === 'engine' ? 0xf2c230 : roles[id] === 'drum' ? 0xb07a3a : 0x6eaaff);
  }

  placeMachines(drumId, engineId) {
    const put = (obj, id, toward) => {
      const c = this.site.site(id);
      obj.position.set(c.x, c.y, this.ground(c.x, c.y));
      obj.rotation.z = Math.atan2(toward[1] - c.y, toward[0] - c.x);
      this.scene.add(obj);
    };
    const tower = id => this.site.towers[this.site.site(id).end === 'west' ? 0 : this.site.towers.length - 1];
    const td = tower(drumId), te = tower(engineId);
    put(this.drum, drumId, [td.x, td.y]);
    put(this.engine, engineId, [te.x, te.y]);
    for (const {g} of Object.values(this.markers)) g.visible = false;
  }

  /** 線を描く。segs: [a, b, 線の種類] の並び（a, b は3D点）。 */
  setLines(segs) {
    const m = new T.Matrix4();
    for (const rod of Object.values(this.rods)) rod.mesh.count = 0;
    for (const [a, b, id] of segs) {
      const rod = this.rods[id];
      if (rod.mesh.count >= 900) continue;
      rod.mesh.setMatrixAt(rod.mesh.count++, rodMatrix(a, b, rod.r, m));
    }
    for (const rod of Object.values(this.rods)) rod.mesh.instanceMatrix.needsUpdate = true;
  }

  /** 地面の上の道（白い線）。points: [[x, y], ...] */
  setPath(points) {
    const pos = points.flatMap(([x, y]) => [x, y, this.ground(x, y) + 1.2]);
    this.pathLine.geometry.dispose();
    this.pathLine.geometry = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  }

  show(obj, at) {
    if (!at) { this.scene.remove(obj); return; }
    obj.position.set(...at);
    this.scene.add(obj);
  }

  glowSheave(k, on) { this.sheaves[k].material.emissive.setHex(on ? 0x8a6a00 : 0); }

  focus({target, dist, az, el}) {
    if (target) this.goal.target = v3(...target);
    Object.assign(this.goal, Object.fromEntries(Object.entries({dist, az, el}).filter(([, v]) => v !== undefined)));
  }

  overview() { this.focus({target: [390, 0, 25], dist: 900, az: -60, el: 32}); }

  resetUser() { Object.assign(this.user, {az: 0, el: 0, zoom: 1}); }

  #drag(canvas) {
    const pointers = new Map();
    canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, {x: e.clientX, y: e.clientY}); });
    canvas.addEventListener('pointermove', e => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      this.user.az -= (e.clientX - p.x) * .3;
      this.user.el = Math.max(-25, Math.min(50, this.user.el + (e.clientY - p.y) * .25));
      Object.assign(p, {x: e.clientX, y: e.clientY});
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, e => pointers.delete(e.pointerId));
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      this.user.zoom = Math.max(.25, Math.min(3, this.user.zoom * Math.exp(Math.max(-120, Math.min(120, e.deltaY)) * .0012)));
    }, {passive: false});
  }

  resize() {
    const c = this.renderer.domElement, w = c.clientWidth || innerWidth, h = c.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(dt) {
    const k = 1 - Math.exp(-dt * 2.5), c = this.cam, g = this.goal;
    c.target.lerp(g.target, k);
    c.dist = lerp(c.dist, g.dist, k); c.az = lerp(c.az, g.az, k); c.el = lerp(c.el, g.el, k);
    const az = (c.az + this.user.az) * Math.PI / 180, el = Math.max(4, Math.min(85, c.el + this.user.el)) * Math.PI / 180;
    const d = c.dist * this.user.zoom;
    this.camera.position.set(c.target.x + d * Math.cos(el) * Math.cos(az), c.target.y + d * Math.cos(el) * Math.sin(az), c.target.z + d * Math.sin(el));
    this.camera.lookAt(c.target);
    this.reel.rotation.y += dt * 2 * (this.spin ?? 0);
    this.renderer.render(this.scene, this.camera);
  }
}

/** 地面すれすれの道筋を、線の部品に分ける。 */
export function groundSegs(site, points, id, upto = Infinity) {
  const out = [];
  let done = 0;
  for (let i = 0; i < points.length - 1 && done < upto; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1], len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(len / 15));
    for (let k = 0; k < n && done < upto; k++) {
      const t0 = k / n, t1 = Math.min(1, (k + 1) / n, t0 + (upto - done) / len);
      const p = t => [ax + (bx - ax) * t, ay + (by - ay) * t];
      const [x0, y0] = p(t0), [x1, y1] = p(t1);
      out.push([[x0, y0, site.ground(x0, y0) + .5], [x1, y1, site.ground(x1, y1) + .5], id]);
      done += (t1 - t0) * len;
    }
  }
  return out;
}

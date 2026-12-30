// 鉄塔請負 基礎＋1段目。towersim/site/game.py の進行を async 関数に移したもの。
// どの工程も「await this.tick() で1フレーム進め、押されたキーを受け取る」形で書いてある。
import * as T from 'three';
import * as M from './model.mjs';
import {loadSiteView, yawQuat} from './site-view.mjs';
import {Hud} from './hud.mjs';
import {Sfx} from './sound.mjs';

const PHASES = [['found', '基礎の据付'], ['haul', '資材の自動運搬'], ['erect', '1段目の組立'], ['bolt', '本締め'],
  ['marks', '合いマーク点検'], ['inspect', '完了検査']];
const SLING = 1.4, SAFE_Z = 8;
const SWING_T = 1.7, SWING_LIMIT = 14, SWING_DONE = 2.5;
const AIM_CAPTURE_MM = 5, TORQUE_P = 1.5;
const ARROWS = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]};
const STORE = 'tower-contract';

class Abort extends Error {} // 一時停止の画面から工事をやめた
const {smooth, clamp} = M;
const deg = T.MathUtils.radToDeg, rad = T.MathUtils.degToRad;
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const up = z => v3(0, 0, z);

/** x軸を d に向け、z軸をなるべく上に保つ姿勢（scene.py の quat_x_along）。 */
function quatAlong(d) {
  const x = d.clone().normalize();
  const y = (Math.abs(x.z) < .95 ? v3(0, 0, 1) : v3(1, 0, 0)).cross(x).normalize();
  return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, x.clone().cross(y)));
}

const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } };
const save = patch => { try { localStorage.setItem(STORE, JSON.stringify({...load(), ...patch})); } catch { /* 保存できなくても遊べる */ } };

// ---------------------------------------------------------------- 入力
class Input {
  constructor(canvas) {
    this.queue = [];
    this.held = new Set();
    this.user = {az: 0, el: 0, zoom: 1};
    addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (!/^(Enter|Escape|Backspace|Arrow\w+|[ sxfcm123])$/.test(key)) return;
      // Tab で選んだボタンの Enter / Space は、ブラウザのクリックに任せる
      if ((key === 'Enter' || key === ' ') && document.activeElement?.matches('button:focus-visible')) return;
      e.preventDefault();
      if (key in ARROWS) this.held.add(key);
      if (!e.repeat) this.press(key);
    });
    addEventListener('keyup', e => this.held.delete(e.key));
    addEventListener('blur', () => this.held.clear());

    const pointers = new Map();
    const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, {x: e.clientX, y: e.clientY}); });
    canvas.addEventListener('pointermove', e => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      const before = pointers.size === 2 ? spread() : 0, dx = e.clientX - p.x, dy = e.clientY - p.y;
      Object.assign(p, {x: e.clientX, y: e.clientY});
      if (before) this.zoom(before / Math.max(1, spread()));
      else {
        this.user.az -= dx * .3;
        this.user.el = clamp(this.user.el - dy * .3, -50, 30);
      }
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, e => pointers.delete(e.pointerId));
    canvas.addEventListener('wheel', e => { e.preventDefault(); this.zoom(Math.exp(clamp(e.deltaY, -120, 120) * .0011)); }, {passive: false});
  }
  press(key) { this.queue.push(key); }
  take() { return this.queue.splice(0); }
  zoom(k) { this.user.zoom = clamp(this.user.zoom * k, .35, 2.5); }
  resetView() { Object.assign(this.user, {az: 0, el: 0, zoom: 1}); }
}

// ---------------------------------------------------------------- 本体
class SiteGame {
  constructor(view, hud, input, sfx) {
    Object.assign(this, {view, hud, input, sfx, last: performance.now(), dt: 0, wall: 0, fast: false});
    this.shot = [[11, 3, 5], 46, 200, -16];
    window.assembly = this; // ブラウザ通しテストが画面の部材を数える
  }

  async run() {
    for (;;) {
      await this.menu();
      try {
        await this.playSite();
      } catch (e) {
        if (!(e instanceof Abort)) throw e;
      }
    }
  }

  async menu() {
    this.newSite(true);
    const {ranks = []} = load();
    this.show('menu', {best: 'SABCD'.split('').find(r => ranks.includes(r)), count: ranks.length});
    this.hints = [['Enter', '工事を始める']];
    for (let t = 0; ; t += this.wall) {
      this.shot = [[11, 3, 5], 46, 200 + 5 * t, -16];
      if ((await this.frame()).includes('Enter')) return this.sfx.play('clunk');
    }
  }

  async playSite() {
    this.newSite();
    this.phase = 'tutorial';
    await this.tutorial();
    this.clockOn = true;
    this.phase = 'found';
    await this.foundation();
    this.phase = 'haul';
    await this.haul();
    this.phase = 'erect';
    await this.erect();
    this.phase = 'bolt';
    await this.bolting();
    this.phase = 'marks';
    await this.marks();
    this.phase = 'inspect';
    await this.inspection();
    await this.result();
  }

  /** 中マス材（仮決め K1、見た目だけ）: 水平材4本が取り付いたら出す（scene.py の midpanel_pose と同じ）。 */
  showMidpanel() {
    const on = this.view.horizontals.every(id => this.where.get(id) === 'installed');
    for (let k = 0; k < 4; k++) on ? this.view.put(`mid${k}`, ...this.view.midpanel(k)) : this.view.hide(`mid${k}`);
  }

  /** 現場を初期状態に戻す。done なら1段目が完成した姿（タイトル用）。 */
  newSite(done = false) {
    const site = this.site = new M.Site(), {view} = this;
    Object.assign(this, {phase: 'title', clockOn: false, ff: false, fast: false, load: null, calmSince: null, cursor: null, hints: []});
    this.input.take();
    this.input.resetView();
    this.where = new Map(site.parts.map(p => [p.id, done ? 'installed' : 'stock']));
    for (let k = 0; k < 4; k++) {
      const c = this.corner(k);
      view.put(`pit${k}`, c);
      if (done) { view.hide(`pit${k}`); view.put(`stub${k}`, ...view.stub(k)); } else view.hide(`stub${k}`);
      view.put(`footing${k}`, c.setZ(done ? 0 : -.4));
    }
    for (const p of site.parts) view.put(`m_${p.id}`, ...(done ? view.final(p.id) : view.stock(p.id)));
    this.showMidpanel();
    this.parkRobots();
    this.setHook(view.tower.clone().setZ(view.tip().z - 12));
    this.placeVehicles(new M.Logistics([]));
    this.hud.reset();
  }
  corner(k) { const [x, y] = M.corner(k); return v3(x, y).add(this.view.tower); }
  parkRobots() { for (let i = 0; i < 2; i++) this.view.put(`robot${i}`, v3(6.6, 1.6 - i, .3), yawQuat(0)); }

  // ---------------------------------------------------------------- 1フレーム
  show(mode, mg = {}) { this.mode = mode; this.mg = mg; this.hud.show(this); }
  toast(text, tone = 'ink', sec = 2) { this.hud.toast(text, tone, sec); }

  async nextFrame() {
    const now = await new Promise(done => requestAnimationFrame(done));
    this.wall = clamp((now - this.last) / 1000, 0, .1);
    this.last = now;
  }
  /** 画面だけを1枚進めてキーを返す。現場の時計は動かさない。 */
  async frame() {
    await this.nextFrame();
    this.dt = this.wall;
    this.draw();
    return this.input.take();
  }
  /** 現場の時計も含めて1フレーム進める。 */
  async tick() {
    await this.nextFrame();
    const keys = [];
    for (const key of this.input.take()) {
      if (key === 'Escape') await this.pause();
      else if (key === 'f') this.toggleSpeed();
      else if (key === 's' && this.site.working) this.toggleWork();
      else if (key === 'c') this.input.resetView();
      else keys.push(key);
    }
    this.dt = this.wall * (this.ff && this.fast ? 3 : 1);
    if (this.clockOn) {
      for (const msg of this.site.advance(this.dt)) {
        if (msg[0] === '!') { this.toast(msg.slice(1), 'bad', 3); this.sfx.play('alarm', .6); } else this.toast(msg, 'ink2');
      }
      this.updateBundles();
      const calm = this.site.stopped && this.site.windSpeed < M.STOP_WIND;
      this.calmSince = calm ? this.calmSince ?? this.site.time : null;
    }
    this.draw();
    return keys;
  }
  toggleSpeed() {
    this.fast = !this.fast;
    this.toast(this.fast ? '早送り ×3' : '通常の速さ', 'ink2', 1);
  }
  toggleWork() {
    const {site} = this, resume = site.stopped;
    this.toast(resume ? site.resumeWork() : site.stopWork(), resume ? 'ok' : 'warn', 2.5);
    this.sfx.play('clunk', .6);
  }
  async pause() {
    const {mode, mg, hints} = this;
    this.show('pause');
    this.hints = [['Escape', '続ける'], ['Enter', '工事をやめてタイトルへ']];
    for (;;) {
      const keys = await this.frame();
      if (keys.includes('Escape')) break;
      if (keys.includes('Enter')) throw new Abort();
    }
    this.show(mode, mg);
    this.hints = hints;
  }

  draw() {
    const {view} = this;
    view.follow(this.shot, this.input.user, this.dt);
    view.wire(view.tip(), this.hook.clone().add(up(.42)), .03, 'rope');
    if (this.load) { // 玉掛けワイヤー
      const p = this.site.part(this.load), c = view.pos(`m_${p.id}`), x = v3(1).applyQuaternion(view.quat(`m_${p.id}`));
      for (const s of [-.3, .3]) view.wire(this.hook.clone().add(up(-.5)), c.clone().addScaledVector(x, p.length * s), .018, 'sling');
    }
    for (const p of this.site.parts) { // 仮控え
      if (p.kind !== M.LEG || !this.site.guyed.has(p.face) || this.where.get(p.id) !== 'installed') continue;
      const [x, y] = M.corner(p.face);
      view.wire(v3(...p.b).add(view.tower), v3(x * 2.1, y * 2.1).add(view.tower), .012, 'guy');
    }
    view.mark(this.cursor);
    this.hud.frame(this);
    view.render(this.wall, this.hud.inset);
  }

  // ---------------------------------------------------------------- 待つ・動かす
  async waitKey(...wanted) {
    for (;;) for (const key of await this.tick()) if (wanted.includes(key)) return key;
  }
  /** dur 秒かけて fn(0→1) を呼ぶ。作業中止のあいだは止まる。 */
  async anim(dur, fn = () => {}, ff = true) {
    this.ff = ff;
    fn(0);
    for (let u = 0; u < 1;) {
      await this.tick();
      if (this.site.stopped) continue;
      u = Math.min(1, u + this.dt / dur);
      fn(u);
    }
    this.ff = false;
  }
  hangHeight(id, q) { return SLING + Math.abs(v3(1).applyQuaternion(q).z) * this.site.part(id).length / 2; }
  setHook(h) {
    this.hook = h.clone();
    this.view.craneTo(h);
    this.view.put('hook', h);
  }
  /** フックの道筋: 巻き上げ → クレーンを中心に旋回 → 巻き下げ。 */
  path(a, b, u, safe) {
    const c = this.view.crane0, rise = Math.max(safe - a.z, 0), drop = Math.max(safe - b.z, 0);
    const aa = Math.atan2(a.y - c.y, a.x - c.x), ab = Math.atan2(b.y - c.y, b.x - c.x);
    const da = T.MathUtils.euclideanModulo(ab - aa + Math.PI, 2 * Math.PI) - Math.PI;
    const la = Math.hypot(a.x - c.x, a.y - c.y), lb = Math.hypot(b.x - c.x, b.y - c.y);
    const slew = Math.abs(da) * (la + lb) / 2 + Math.abs(lb - la) + 1e-6;
    let s = smooth(u) * (rise + slew + drop);
    if (s <= rise) return a.clone().add(up(s));
    s -= rise;
    const za = Math.max(a.z, safe), zb = Math.max(b.z, safe);
    if (s <= slew) {
      const k = s / slew, r = la + (lb - la) * k;
      return v3(c.x + r * Math.cos(aa + da * k), c.y + r * Math.sin(aa + da * k), za + (zb - za) * k);
    }
    return v3(b.x, b.y, zb - (s - slew));
  }
  async hookTo(b, dur) {
    const a = this.hook.clone(), near = Math.hypot(a.x - b.x, a.y - b.y) < .5, safe = Math.max(a.z, b.z) + (near ? 0 : 1);
    await this.anim(dur, u => this.setHook(this.path(a, b, u, safe)));
  }
  async pick(id, dur = 1.5) {
    const p = this.view.pos(`m_${id}`), q = this.view.quat(`m_${id}`);
    await this.hookTo(p.add(up(this.hangHeight(id, q))), dur);
    this.load = id;
    this.where.set(id, 'crane');
    this.sfx.play('clunk', .5);
  }
  async carry(id, centre, qTo, dur, safe = SAFE_Z) {
    const {view} = this, name = `m_${id}`, q0 = view.quat(name);
    const a = view.pos(name).add(up(this.hangHeight(id, q0))), b = centre.clone().add(up(this.hangHeight(id, qTo)));
    await this.anim(dur, u => {
      const q = q0.clone().slerp(qTo, smooth((u - .1) / .7)), h = this.path(a, b, u, safe);
      this.setHook(h);
      view.put(name, h.clone().add(up(-this.hangHeight(id, q))), q);
    });
  }
  async release() {
    this.load = null;
    await this.hookTo(this.hook.clone().add(up(2)), .6);
  }
  robotTo(i, world) {
    const out = world.clone().sub(this.view.tower).setZ(0).normalize().multiplyScalar(.45);
    this.view.put(`robot${i}`, world.clone().add(out).add(up(.05)), yawQuat(Math.atan2(-out.y, -out.x)));
  }
  end(p, i) { return v3(...(i ? p.b : p.a)).add(this.view.tower); }
  jointWorld(g) { return this.end(this.site.part(g.part), g.end); }

  placeVehicles(lg) {
    lg.vehicles.forEach((v, i) => { const [x, y, yaw] = lg.pose(v); this.view.put(`agv${i}`, v3(x, y), yawQuat(yaw)); });
  }
  updateBundles() {
    const lg = this.site.logistics;
    if (!lg) return;
    this.placeVehicles(lg);
    for (const kind of M.BUNDLES) {
      const carrier = lg.vehicles.find(v => v.load === kind && v.state !== 'loading');
      this.site.parts.filter(p => p.kind === kind).forEach((p, i) => {
        if (!['stock', 'agv'].includes(this.where.get(p.id))) return;
        if (carrier) { this.view.put(`m_${p.id}`, ...this.view.onAgv(lg.pose(carrier), i)); this.where.set(p.id, 'agv'); }
        else if (lg.ready(kind)) { this.view.put(`m_${p.id}`, ...this.view.yard(p.id)); this.where.set(p.id, 'yard'); }
      });
    }
  }
  /** 脚 k を塔の内側から外へ見る向き。 */
  inward(k) { const [x, y] = M.corner(k); return deg(Math.atan2(-y, -x)); }

  // ================================================================ 説明
  async tutorial() {
    this.hints = [['Enter', '次へ'], ['Escape', '説明をとばす']];
    let t = 0;
    for (let page = 0; page < this.hud.pages; page++) {
      this.show('tutorial', {page});
      for (;;) {
        this.shot = [[14, 3, 4], 40, 215 + 4 * (t += this.wall), -18];
        const keys = await this.frame();
        if (keys.includes('Escape')) return;
        if (keys.includes('Enter') || keys.includes(' ')) { this.sfx.play('coin', .4); break; }
      }
    }
  }

  // ================================================================ ① 基礎
  async foundation() {
    const {site, view} = this;
    this.toast('掘削・床付けはロボットが完了。基礎材（主脚材）を据え付けます', 'ink', 3);
    for (const f of site.footings) {
      const c = this.corner(f.k), [pos, q] = view.stub(f.k);
      this.shot = [[c.x, c.y, .4], 9, this.inward(f.k) + 25, -32];
      this.show('idle');
      this.hints = [['', '基礎材を吊り込み中…'], ['f', '早送り']];
      await this.hookTo(pos.clone().add(up(4)), 1.2);
      await this.anim(1, u => {
        const h = 3 * (1 - smooth(u));
        view.put(`stub${f.k}`, pos.clone().add(up(h)), q);
        this.setHook(pos.clone().add(up(1.2 + h)));
      });
      await this.adjustFooting(f);
      await this.hookTo(pos.clone().add(up(6)), .5);
    }
    this.show('found_check', {rep: M.foundationReport(site.errs)});
    this.shot = [[view.tower.x, view.tower.y, .5], 20, 225, -45];
    this.hints = [['Enter', '打設へ進む']];
    await this.waitKey('Enter', ' ');
    await this.pour();
  }
  async adjustFooting(f) {
    const cmd = [...f.err], mg = {f, shown: [...f.err]};
    this.show('found', mg);
    this.hints = [['arrows', '位置を調整（1mm・長押しで速く）'], ['Enter', 'この位置で固定']];
    let held = 0, confirmed = false;
    const error = () => Math.hypot(...f.err);
    for (;;) {
      const keys = await this.tick();
      for (const key of keys) if (key in ARROWS) { ARROWS[key].forEach((d, i) => cmd[i] += d); confirmed = false; }
      const d = [0, 0];
      for (const key of this.input.held) ARROWS[key]?.forEach((v, i) => d[i] += v);
      held = d[0] || d[1] ? held + this.dt : 0;
      if (held > .35) d.forEach((v, i) => cmd[i] += v * 12 * this.dt);
      for (const i of [0, 1]) {
        cmd[i] = clamp(cmd[i], -25, 25);
        f.err[i] += (cmd[i] - f.err[i]) * Math.min(1, this.dt / .25); // ロボットは少し遅れて動く
        mg.shown[i] = f.err[i] + this.site.normal(.12); // 測定値の細かい揺れ
      }
      if (!keys.includes('Enter')) continue;
      if (error() > M.FOOT_TOL_MM && !confirmed) {
        confirmed = true;
        this.sfx.play('buzz', .5);
        this.toast(`誤差 ${error().toFixed(1)}mm は許容5mmを超えています。もう一度 Enter でそのまま固定`, 'warn', 3);
        continue;
      }
      f.err = cmd;
      f.locked = true;
      const e = error();
      this.sfx.play('clunk', .9);
      this.toast(`脚${f.k + 1} 固定: 誤差 ${e.toFixed(1)}mm${e <= M.FOOT_GOOD_MM ? '（優）' : e <= M.FOOT_TOL_MM ? '（可）' : '（許容外）'}`,
        e <= M.FOOT_TOL_MM ? 'ok' : 'bad');
      return this.show('idle');
    }
  }
  async pour() {
    const {site, view} = this;
    this.show('banner', {text: 'コンクリート打設'});
    this.hints = [['f', '早送り']];
    for (const f of site.footings) f.err = f.err.map(v => v + site.normal(M.SETTLE_MM)); // 打設で少し動く
    await this.anim(2, u => { for (let k = 0; k < 4; k++) view.put(`footing${k}`, this.corner(k).setZ(-.4 * (1 - smooth(u)))); });
    this.clockOn = false; // 養生の待ち時間は工期に入れない
    this.show('banner', {text: '養生 28日 → 待ち時間はスキップ'});
    await this.anim(1.6, undefined, false);
    this.clockOn = true;
    this.show('banner', {text: '埋戻し'});
    await this.anim(1);
    for (let k = 0; k < 4; k++) view.hide(`pit${k}`);
    const {outside} = M.foundationReport(site.errs);
    this.toast(`基礎完了: 根開き・対角の許容外 ${outside}箇所`, outside ? 'warn' : 'ok', 3);
  }

  // ================================================================ ② 運搬
  async haul() {
    const order = [], {site} = this;
    this.shot = [[-6, 7, .5], 26, 290, -38];
    this.show('order', {order});
    this.hints = [['', '運ぶ順に選ぶ（1 2 3）'], ['Backspace', 'やり直し']];
    while (order.length < 3) for (const key of await this.tick()) {
      const kind = '123'.indexOf(key);
      if (kind >= 0 && !order.includes(kind)) { order.push(kind); this.sfx.play('coin', .5); }
      else if (key === 'Backspace') order.length = 0;
    }
    await this.anim(.6);
    const lg = site.logistics = new M.Logistics(order);
    this.show('idle');
    this.hints = [['', '自動運転車両が運搬中（一車線の仮設橋ではすれ違い待ち）'], ['f', '早送り']];
    this.ff = true;
    while (!lg.arrived.size) {
      const [x, y] = lg.pose(lg.vehicles[0]);
      this.shot = [[x, y, .5], 24, 285, -36];
      await this.tick();
    }
    this.ff = false;
    await this.anim(1);
  }

  // ================================================================ ③ 組立
  async erect() {
    const {site} = this;
    site.working = true;
    site.scheduleGusts(site.time);
    for (const p of site.parts) {
      await this.awaitMaterial(p);
      while (site.stopped) await this.tick();
      await (p.kind === M.LEG ? this.erectLeg(p) : this.erectAuto(p));
      p.installed = true;
      for (const g of site.groupsOf(p.id)) g.state = 'temp';
    }
  }
  async awaitMaterial(p) {
    const {site} = this, lg = site.logistics, name = M.BUNDLE_NAME[p.kind];
    if (lg.ready(p.kind)) return;
    this.show('idle');
    this.hints = [['', `資材待ち: ${name}の到着を待っています`], ['f', '早送り']];
    this.toast(`資材待ち: ${name}がまだ届いていません`, 'warn', 2.5);
    this.ff = true;
    while (!lg.ready(p.kind)) {
      const t = site.time;
      await this.tick();
      site.stats.waitMaterial += site.time - t;
    }
    this.ff = false;
  }
  towerShot(z = 2.5, dist = 24, az = 215, el = -18) { this.shot = [[this.view.tower.x - 2, this.view.tower.y - 1, z], dist, az, el]; }

  async erectAuto(p) {
    const {site, sfx} = this, st = site.stats, stop = ['s', '作業中止'], ff = ['f', '早送り'];
    this.towerShot();
    this.show('idle');
    this.hints = [['', `クレーンが ${p.name} を玉掛け中`], stop, ff];
    await this.pick(p.id);
    const hooked = site.wrongPlan.has(p.id) ? M.mirrorId(p.id) : p.id;
    this.show('check', {part: p, hooked});
    this.hints = [['Enter', '吊り上げ許可'], ['x', '差し戻し（番号が違う）'], stop];
    sfx.play('chime', .25);
    const key = await this.waitKey('Enter', 'x');
    this.show('idle');
    this.hints = [['', `${p.name} を吊り上げ・取付け中`], stop, ff];
    if (key === 'x' && hooked !== p.id) {
      st.wrongCaught++;
      this.toast(`差し戻し: ${hooked} → 正しい ${p.id} に掛け替えます`, 'ok', 2.5);
      sfx.play('coin', .6);
      await this.hookTo(this.hook.clone().add(up(.8)), .6);
      await this.hookTo(this.hook.clone().add(up(-.8)), .9);
    } else if (key === 'x') {
      st.falseRejects++;
      this.toast('照合し直した結果、図面どおりの部材でした（時間のロス）', 'warn', 2.5);
      await this.anim(1.5);
    } else p.wrong = hooked !== p.id;
    await this.carry(p.id, ...this.view.final(p.id), 3);
    this.where.set(p.id, 'installed');
    this.showMidpanel();
    const misfit = site.misfit(p);
    if (misfit > M.FIT_MM) {
      st.reworkHoles++;
      this.toast(`孔ずれ ${misfit.toFixed(1)}mm（基礎の誤差）: リーマ通しで手戻り`, 'warn', 2.5);
      sfx.play('buzz', .5);
      await this.anim(2.5);
    }
    for (const i of [0, 1]) this.robotTo(i, this.end(p, i));
    sfx.play('wrench', .4);
    await this.anim(.8);
    await this.release();
  }

  // -- 要所: 主柱の吊り込み
  async erectLeg(p) {
    const {view} = this, name = `m_${p.id}`, c = this.corner(p.face), stop = ['s', '作業中止'];
    this.show('idle');
    this.hints = [['', `クレーンが ${p.name} を玉掛け中`], stop, ['f', '早送り']];
    this.shot = [[2, 3.6, 2], 16, 250, -18];
    await this.pick(p.id);
    const [centre, qFinal] = view.final(p.id);
    this.hints = [['', '吊り起こし・地切り'], stop];
    await this.carry(p.id, view.pos(name).add(up(1.2 + p.length / 2)), quatAlong(v3(.001, .001, 1.001)), 1.6, 0);
    await this.swing(p);
    this.shot = [[c.x, c.y, 1.5], 11, this.inward(p.face) + 30, -15];
    this.hints = [['', `${p.name} を基礎材の上へ`], stop];
    await this.carry(p.id, centre.clone().add(up(.35)), qFinal, 2.4);
    await this.aim(p);
    await this.anim(.6, u => {
      const at = centre.clone().add(up(.35 * (1 - u)));
      view.put(name, at, qFinal);
      this.setHook(at.add(up(this.hangHeight(p.id, qFinal))));
    });
    this.where.set(p.id, 'installed');
    this.showMidpanel();
    this.robotTo(0, this.end(p, 0));
    this.sfx.play('clang', .7);
    this.toast('シノ打込み → 仮ボルト', 'ok', 1.5);
    this.sfx.play('wrench', .4);
    await this.anim(.8);
    await this.release();
  }

  /** 介錯: 振れの端でロープを引く。 */
  async swing(p) {
    const {site, view, sfx} = this, name = `m_${p.id}`;
    const mg = {part: p, A: 5 + .5 * site.windSpeed, theta: 0, limit: SWING_LIMIT, done: SWING_DONE};
    this.show('swing', mg);
    this.hints = [['Enter', '緑の範囲で介錯ロープを引く'], ['s', '作業中止']];
    const hook = this.hook.clone(), q = view.quat(name), h = this.hangHeight(p.id, q);
    const axis = v3(-(hook.y - view.crane0.y), hook.x - view.crane0.x).normalize();
    for (let t = 0, cool = 0; ;) {
      const keys = await this.tick();
      if (site.stopped) continue;
      t += this.dt;
      cool = Math.max(0, cool - this.dt);
      mg.A += (.35 + .1 * site.windSpeed) * this.dt;
      if (t > 25) mg.A = Math.max(0, mg.A - 1.5 * this.dt); // 長引いたらロボットが介錯を代わる
      mg.theta = mg.A * Math.sin(2 * Math.PI * t / SWING_T);
      if (keys.includes('Enter')) {
        if (Math.abs(mg.theta) >= .65 * mg.A) { mg.A *= .42; this.toast('介錯OK', 'ok', .8); sfx.play('coin', .4); }
        else { mg.A *= 1.25; this.toast('逆効果！ 緑の範囲で引こう', 'warn', 1.2); sfx.play('buzz', .35); }
      }
      if (mg.A > SWING_LIMIT && !cool) {
        site.stats.swingHits++;
        mg.A = 5;
        cool = 1;
        this.toast('吊り荷が接触！（点検・補修）', 'bad');
        sfx.play('clang', .9);
      }
      const done = mg.A < SWING_DONE, r = new T.Quaternion().setFromAxisAngle(axis, done ? 0 : rad(mg.theta));
      view.put(name, up(-h).applyQuaternion(r).add(hook), r.multiply(q));
      if (done) { this.toast('振れ止まり', 'ok', 1); return this.show('idle'); }
    }
  }

  /** 建て込み: 主柱の足元が孔に合った瞬間に下ろす。 */
  async aim(p) {
    const {site, sfx} = this, mg = {part: p, off: [0, 0], capture: AIM_CAPTURE_MM};
    const ph = [site.uniform(0, 6.28), site.uniform(0, 6.28)];
    this.show('aim', mg);
    this.hints = [['Enter', '孔が合った瞬間に下ろす（緑の円の中）'], ['s', '作業中止']];
    for (let t = 0, tries = 0; ;) {
      const keys = await this.tick();
      if (site.stopped) continue;
      const v = site.windSpeed, amp = (16 + v) * .8 ** tries; // 外すたびに少し揺れが収まる
      t += this.dt;
      mg.off = [amp * Math.sin(2 * t + ph[0]), .5 * amp * Math.sin(4 * t + 2 * ph[0]) + .3 * v * Math.sin(.3 * t + ph[1])];
      if (!keys.includes('Enter')) continue;
      const d = Math.hypot(...mg.off);
      if (d <= AIM_CAPTURE_MM) { sfx.play('clang', .8); return this.show('idle'); }
      tries++;
      site.stats.reworkHoles++;
      this.toast(`孔が合わない（${d.toFixed(0)}mm）── 吊り直し`, 'warn', 1.5);
      sfx.play('buzz', .5);
    }
  }

  // ================================================================ ④ 本締め
  async bolting() {
    const {site} = this;
    this.towerShot(2.5, 18, 230, -14);
    this.show('idle');
    this.hints = [['', 'ロボットが水平材・筋交いを本締め中'], ['s', '作業中止'], ['f', '早送り']];
    for (const [i, g] of site.bolts.filter(g => !g.byPlayer).entries()) {
      while (site.stopped) await this.tick();
      this.robotTo(i % 2, this.jointWorld(g));
      this.sfx.play('wrench', .25);
      await this.anim(.3);
      g.state = site.skipPlan.has(g.id) ? 'skipped' : 'tight';
    }
    this.toast('ロボット: 本締め完了と報告（合いマーク済み）', 'ink', 2.5);
    for (const g of site.bolts.filter(g => g.byPlayer)) await this.torque(g);
  }
  async torque(g) {
    const {site, sfx} = this, p = site.part(g.part), at = this.end(p, 0);
    this.shot = [[at.x, at.y, .7], 5.5, this.inward(p.face) + 20, -12];
    this.robotTo(0, this.jointWorld(g));
    let ok = true;
    for (let bolt = 0; bolt < g.bolts;) {
      const mg = {group: g, bolt, val: 0};
      this.show('torque', mg);
      this.hints = [['Enter', 'メーターが緑の帯に入った瞬間に止める'], ['s', '作業中止']];
      for (let t = 0; ;) {
        const keys = await this.tick();
        if (site.stopped) continue;
        t += this.dt;
        mg.val = 1.5 * (t % TORQUE_P) / TORQUE_P;
        if (keys.includes('Enter')) break;
      }
      const pct = `${(mg.val * 100).toFixed(0)}%`;
      if (mg.val > 1 + M.TORQUE_BAND) {
        site.stats.boltsReplaced++;
        this.toast(`過締め ${pct} ── ボルトを交換してやり直し`, 'bad');
        sfx.play('buzz', .6);
        await this.anim(1.5);
        continue;
      }
      const good = mg.val >= 1 - M.TORQUE_BAND;
      ok &&= good;
      sfx.play('wrench', .6);
      this.toast(`ボルト${++bolt}: ${pct}${good ? '' : '（締付不足）'}`, good ? 'ok' : 'warn', 1.2);
      await this.anim(.3);
    }
    g.state = ok ? 'tight' : 'under';
    this.show('idle');
  }

  // ================================================================ ⑤ 合いマーク点検
  async marks() {
    const {site} = this;
    const cols = [1, 2, 3, 4].map(k => [`P${k} 継手`, `H${k}-左`, `H${k}-右`, `D${k}-a-下`, `D${k}-a-上`, `D${k}-b-下`, `D${k}-b-上`]
      .map(id => site.bolts.find(g => g.id === id)));
    const mg = {cols, c: 0, r: 0};
    this.towerShot(2.5, 17, 225, -12);
    const open = () => {
      this.show('marks', mg);
      this.hints = [['arrows', 'ボルトを選ぶ'], ['Enter', 'マークのないボルトを締め直す'], [' ', '点検を終えて完了検査へ']];
    };
    open();
    for (;;) {
      const keys = await this.tick();
      this.cursor = this.jointWorld(cols[mg.c][mg.r]);
      for (const key of keys) {
        if (key in ARROWS) {
          mg.c = (mg.c + ARROWS[key][0] + 4) % 4;
          mg.r = (mg.r - ARROWS[key][1] + 7) % 7;
        } else if (key === 'Enter') { await this.fixMark(cols[mg.c][mg.r]); open(); }
        else if (key === ' ') { this.cursor = null; return; }
      }
    }
  }
  async fixMark(g) {
    this.cursor = this.jointWorld(g);
    if (M.marked(g)) {
      this.toast(`${g.id}: 合いマークあり（問題なし）`, 'ink2', 1);
      return this.anim(.4);
    }
    this.robotTo(1, this.jointWorld(g));
    this.sfx.play('wrench', .6);
    await this.anim(1.2);
    g.state = 'tight';
    this.site.stats.marksFixed++;
    this.toast(`${g.id}: 締め直して合いマーク`, 'ok', 1.2);
  }

  // ================================================================ ⑥ 完了検査・精算
  async inspection() {
    const {site, view} = this;
    site.working = site.stopped = this.clockOn = false;
    site.stats.elapsed = site.time;
    this.parkRobots();
    const rows = site.inspect(), mg = {rows, shown: 0};
    this.show('inspect', mg);
    this.hints = [['', '検査ロボットが測定中…']];
    for (let t = 0; mg.shown < rows.length;) {
      this.shot = [[view.tower.x, view.tower.y, 3], 22, 200 + 8 * t, -15];
      await this.tick();
      t += this.dt;
      if (Math.floor(t / .6) > mg.shown) this.sfx.play(rows[mg.shown++][2] ? 'coin' : 'buzz', .5);
    }
    this.hints = [['Enter', '精算へ']];
    await this.waitKey('Enter', ' ');
  }
  async result() {
    const bill = M.settle(this.site.stats), reveal = .4 + .3 * bill.lines.length, mg = {...bill, reveal, t: 0, shown: 0};
    save({ranks: [...(load().ranks ?? []), bill.rank].slice(-200)});
    this.show('result', mg);
    this.hints = [['Enter', 'タイトルへ']];
    this.sfx.play('chime', .5);
    for (let stamped = false; ;) {
      const keys = await this.frame();
      mg.t += this.wall;
      this.shot[2] += 5 * this.wall;
      if (keys.some(k => ['Enter', ' ', 'Escape'].includes(k))) {
        if (mg.t >= reveal + 1.2) return;
        mg.t = reveal + 1.2;
      }
      const n = Math.min(bill.lines.length, Math.floor(Math.max(0, mg.t - .4) / .3) + 1);
      if (n > mg.shown) { mg.shown = n; this.sfx.play('coin', .4); }
      if (!stamped && mg.t > reveal + .9) { stamped = true; this.sfx.play('clunk', .9); }
    }
  }
}

// ---------------------------------------------------------------- 起動
const canvas = document.getElementById('scene');
const input = new Input(canvas), sfx = new Sfx(load().muted ?? false);
const hud = new Hud(document.getElementById('stage'), {
  phases: PHASES,
  press: key => input.press(key),
  hold: (key, on) => on ? input.held.add(key) : input.held.delete(key),
  muted: () => sfx.muted,
  mute() { sfx.muted = !sfx.muted; save({muted: sfx.muted}); }
});
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => sfx.unlock(), {capture: true});
addEventListener('keydown', e => { if (e.key.toLowerCase() === 'm' && !e.repeat && !e.ctrlKey && !e.metaKey) hud.toggleMute(); });
try {
  await new SiteGame(await loadSiteView(canvas), hud, input, sfx).run();
} catch (e) {
  console.error(e);
  hud.fail();
}

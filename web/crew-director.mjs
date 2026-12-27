// 作業員の段取り（D-12）。作業員ごとに「仕事」の列を持ち、順に片付ける。張替・延線で共通に使う。
// 仕事: {move: 'walk'|'climb'|'ride', to: 場所, say} … 場所まで動く（昇るは途中を早送り）
//       {act, sec, say, at: 場所}                  … その場で動きを sec 秒（sec なしなら1回分、hold なら次の仕事まで）
// 場所は resolve(名前) で {p: [x, y, z], face: [dx, dy], line: bool} に直す（電線の上の場所は毎フレーム解き直す）。
// 決まり: 高い所で動く前には必ず安全帯を掛け替える（掛け替えの仕事を自動で入れる）。
import * as T from 'three';
import {ACTIONS, CREW} from './crew3d.mjs';

const HOOK_SEC = 1.6, SKIP_RISE = 2, ALOFT = 3; // 昇るとき実際に見せる高さ（下と上で各2m）・高い所とみなす高さ
const SPEED = {walk: ACTIONS.walk.speed * 2, climb: ACTIONS.climb.speed * 4, ride: 1.6};
const RATE = {walk: 2, climb: 4, ride: 1};
const RIDE_MAX = 5; // 電線の上の移動は長くても5秒で見せる

export class Crew {
  constructor(scene, factory, resolve, ground, layer) {
    this.scene = scene; this.resolve = resolve; this.ground = ground; this.layer = layer;
    this.members = {};
    this.factory = factory;
    this.time = 0;
  }

  add(id, place) {
    const w = this.factory.make(id), m = {id, w, queue: [], task: null, pos: new T.Vector3(), say: '', tag: document.createElement('p')};
    m.tag.className = 'crewtag';
    m.tag.style.setProperty('--c', `#${CREW[id].color.toString(16).padStart(6, '0')}`);
    this.layer.append(m.tag);
    this.scene.add(w.root);
    this.members[id] = m;
    this.put(id, place);
    return m;
  }

  remove(id) {
    const m = this.members[id];
    if (!m) return;
    this.scene.remove(m.w.root); m.tag.remove();
    delete this.members[id];
  }

  clear() { for (const id of Object.keys(this.members)) this.remove(id); }

  /** すぐにその場所へ置く（仕事は消す）。 */
  put(id, place, act = 'idle', say = '') {
    const m = this.members[id], at = this.resolve(place);
    m.pos.set(...at.p); m.place = place; m.queue = []; m.task = null; m.say = say;
    this.#face(m, at.face);
    m.w.play(act, {fade: 0});
  }

  /** 仕事の列を差し替える。 */
  plan(id, tasks) {
    const m = this.members[id];
    if (!m) return;
    m.queue = this.#withHooks(m, tasks); m.task = null;
  }

  /** 仕事の列の最後に足す。 */
  then(id, tasks) { const m = this.members[id]; if (m) m.queue.push(...this.#withHooks(m, tasks, m.queue.at(-1)?.to ?? m.place)); }

  /** その場で動き続ける（次の仕事が来るまで）。同じなら何もしない。 */
  hold(id, act, say = '') {
    const m = this.members[id];
    if (!m || (m.task?.hold && m.task.act === act && m.say === say && !m.queue.length)) return;
    m.queue = []; m.task = {act, hold: true, say, t: 0}; m.say = say;
    m.w.play(act);
  }

  busy(id) { const m = this.members[id]; return Boolean(m && (m.queue.length || (m.task && !m.task.hold))); }

  /** 全員の仕事が終わるまでの残り秒（目安）。 */
  get remaining() {
    return Math.max(0, ...Object.values(this.members).map(m => [m.task, ...m.queue].filter(t => t && !t.hold).reduce((s, t) => s + this.#length(m, t), 0)));
  }

  #aloft(place) { const at = this.resolve(place); return at.p[2] - this.ground(at.p[0], at.p[1]) > ALOFT; }

  #withHooks(m, tasks, from = m.place) {
    const out = [];
    for (const t of tasks) {
      if (t.move && (this.#aloft(from) || this.#aloft(t.to)) && !t.noHook) out.push({act: 'hook', sec: HOOK_SEC, say: '安全帯を掛け替える'});
      out.push({...t});
      if (t.move) from = t.to;
    }
    return out;
  }

  #length(m, t) {
    if (!t.move) return t.sec ?? 2;
    const a = this.resolve(t.from ?? m.place).p, b = this.resolve(t.to).p, d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (t.move === 'climb') return Math.min(d, 2 * SKIP_RISE) / SPEED.climb + .6;
    if (t.move === 'ride') return Math.min(RIDE_MAX, Math.max(1.2, d / SPEED.ride)); // 長い宙乗りは早送り
    return d / SPEED[t.move];
  }

  #face(m, f) { if (f) m.w.face(f[0], f[1]); }

  #start(m, t) {
    t.t = 0;
    t.from = m.place;
    t.len = this.#length(m, t);
    m.say = t.say ?? m.say;
    if (t.move) m.w.play(t.move, {rate: RATE[t.move]});
    else {
      if (t.at) { const at = this.resolve(t.at); m.pos.set(...at.p); m.place = t.at; this.#face(m, at.face); }
      m.w.play(t.act, {restart: !ACTIONS[t.act]?.loop});
    }
  }

  #step(m, dt) {
    if (!m.task && m.queue.length) this.#start(m, m.task = m.queue.shift());
    const t = m.task;
    if (!t) { const at = this.resolve(m.place); if (at.line) m.pos.set(...at.p); return; }
    t.t += dt;
    if (t.move) this.#move(m, t);
    else if (t.at && this.resolve(t.at).line) m.pos.set(...this.resolve(t.at).p);
    else if (!t.move && this.resolve(m.place).line) m.pos.set(...this.resolve(m.place).p);
    if (!t.hold && t.t >= t.len) {
      if (t.move) { m.place = t.to; m.w.root.visible = true; this.#face(m, this.resolve(t.to).face); }
      m.task = null;
      if (!m.queue.length) { const rest = this.resolve(m.place).line ? 'ride' : 'idle'; m.w.play(rest); m.task = {act: rest, hold: true, t: 0}; t.done?.(); }
      else t.done?.();
    }
  }

  #move(m, t) {
    const a = this.resolve(t.from).p, b = this.resolve(t.to).p, k = Math.min(1, t.t / t.len);
    if (t.move === 'climb') {
      // 下と上の2mだけ見せ、その間は早送り（一瞬消える）
      const up = b[2] > a[2], span = Math.abs(b[2] - a[2]), show = Math.min(span / 2, SKIP_RISE), firstEnd = show / span;
      const half = (t.len - .6) / 2, tt = t.t;
      let f;
      if (tt < half) f = firstEnd * tt / half;
      else if (tt < half + .6) { f = firstEnd + (1 - 2 * firstEnd) * (tt - half) / .6; }
      else f = 1 - firstEnd + firstEnd * Math.min(1, (tt - half - .6) / half);
      m.w.root.visible = !(tt > half && tt < half + .6);
      m.pos.set(...lerp3(a, b, f));
      m.w.play('climb', {rate: up ? RATE.climb : -RATE.climb});
      this.#face(m, this.resolve(t.to).face ?? this.resolve(t.from).face);
      return;
    }
    m.w.root.visible = true;
    m.pos.set(...lerp3(a, b, k));
    if (b[0] !== a[0] || b[1] !== a[1]) m.w.face(b[0] - a[0], b[1] - a[1]);
  }

  update(dt, camera) {
    this.time += dt;
    for (const m of Object.values(this.members)) {
      this.#step(m, dt);
      m.w.root.position.copy(m.pos);
      m.w.update(dt);
    }
    this.#tags(camera);
  }

  /** 頭の上の一言（近くの人だけ）。 */
  #tags(camera) {
    const v = new T.Vector3();
    for (const m of Object.values(this.members)) {
      v.copy(m.pos); v.z += 2.15;
      const far = v.distanceTo(camera.position) > 90;
      v.project(camera);
      m.tag.hidden = !m.say || far || v.z > 1 || !m.w.root.visible;
      if (m.tag.hidden) continue;
      const text = `${m.id} ${CREW[m.id].name}: ${m.say}`;
      if (m.tag.textContent !== text) m.tag.textContent = text;
      m.tag.style.left = `${(v.x + 1) / 2 * 100}%`;
      m.tag.style.top = `${(1 - v.y) / 2 * 100}%`;
    }
  }

  pos(id) { return this.members[id]?.pos; }
}

const lerp3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

// 作業員（D-12、決定41・43）。人形は rig humanoid（assets/shapescript/crew/worker.shape）、
// 動きは1つの動き＝1つの GLB（assets/shapescript/crew/actions/*.shape、骨の動きだけ）。tools/glb/export.mjs で書き出す。
// ゲームは GLTFLoader で読み、AnimationMixer で動きを再生する。張替・延線で共通に使う。
// 人形の向き: GLB は y が上・+x が前・+z が右。ゲーム（z が上）へは x 軸まわりに 90° 回すので、前 = +x、右 = -y。
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneSkinned} from 'three/addons/utils/SkeletonUtils.js';
import workerUrl from '../assets/models/crew/worker.glb?url';

const ACTION_URLS = import.meta.glob('../assets/models/crew/actions/*.glb', {query: '?url', import: 'default', eager: true});

/** 宙乗り: 宙乗り機の座板（電線の 0.78m 下）に座る。座る動きの腰は人形の原点から 0.72m なので、電線は原点の 1.48m 上。 */
const SEAT = 1.48;

/** 動きの一覧。loop = 繰り返す、drop = 体を下げる高さ（足首を上げて作った動き）、seat = 電線が通る高さ（宙乗り）。 */
export const ACTIONS = {
  idle: {name: '立って待つ', loop: true},
  walk: {name: '歩く', loop: true, speed: .9},
  climb: {name: '昇る', loop: true, speed: .4 / 1.2},
  hook: {name: '安全帯を掛け替える', loop: false},
  detect: {name: '検電器を当てる', loop: false},
  earth: {name: '接地線を付ける', loop: true},
  lever: {name: 'レバーを巻く', loop: true},
  ridelever: {name: '電線の上でレバーを巻く', loop: true, seat: SEAT},
  unclamp: {name: 'クランプを外す', loop: false},
  radio: {name: '無線で話す', loop: true},
  crouch: {name: 'しゃがんで待つ', loop: true, drop: .45},
  ride: {name: '電線に乗る', loop: true, seat: SEAT},
  work: {name: '電線の上で作業', loop: true, seat: SEAT},
  lift: {name: '吊金車を起こす', loop: false, seat: SEAT},
  pull: {name: 'ロープを引く', loop: true},
  flag: {name: '旗を上げる', loop: true},
  ok: {name: '手で丸', loop: false}
};

/** 班の5人（決定41）。color は背中の印。 */
export const CREW = {
  A: {name: '塔上', color: 0xe23b2e}, B: {name: '宙乗り', color: 0x2f7bff}, C: {name: '地上', color: 0x37c46a},
  D: {name: '監視員', color: 0xff9a1f}, E: {name: '隣塔', color: 0x9b59d0}
};

export async function loadCrew() {
  const loader = new GLTFLoader(), body = await loader.loadAsync(workerUrl), clips = {};
  await Promise.all(Object.entries(ACTION_URLS).map(async ([path, url]) => {
    const id = path.match(/([a-z]+)\.glb$/)[1], clip = (await loader.loadAsync(url)).animations[0];
    clip.name = id;
    clips[id] = clip;
  }));
  return {clips, make: id => new Worker(body.scene, clips, id)};
}

export class Worker {
  constructor(src, clips, id) {
    this.id = id;
    this.root = new T.Group();
    this.body = cloneSkinned(src);
    this.body.rotation.x = Math.PI / 2;
    this.root.add(this.body);
    this.body.traverse(o => {
      if (!o.isMesh) return;
      o.material = o.material.clone();
      o.frustumCulled = false;
      if (o.name === 'mark' || o.parent?.name === 'mark') o.material.color.setHex(CREW[id]?.color ?? 0xffffff);
    });
    this.mixer = new T.AnimationMixer(this.body);
    this.actions = Object.fromEntries(Object.entries(clips).map(([k, clip]) => {
      const a = this.mixer.clipAction(clip);
      a.setLoop(ACTIONS[k]?.loop === false ? T.LoopOnce : T.LoopRepeat);
      a.clampWhenFinished = true;
      return [k, a];
    }));
    this.head = this.body.getObjectByName('head');
    this.shake = 0;
    this.play('idle', {fade: 0});
  }

  /** 動きを切り替える。同じ動きなら何もしない（restart で最初から）。 */
  play(name, {fade = .25, rate = 1, restart = false} = {}) {
    const next = this.actions[name];
    if (!next) throw new Error(`動きがない: ${name}`);
    next.timeScale = rate;
    if (this.current === next && !restart) return;
    next.reset().play();
    if (this.current && this.current !== next) this.current.crossFadeTo(next, fade, false);
    else next.fadeIn(fade);
    this.current = next;
    this.action = name;
  }

  /** 体を下げる高さ（しゃがむ・宙乗り）。 */
  get lift() {
    const a = ACTIONS[this.action] ?? {};
    return a.seat !== undefined ? -a.seat : -(a.drop ?? 0);
  }

  /** 首を振る（不安そうに）。sec 秒。 */
  shakeHead(sec = 1.5) { this.shake = sec; }

  update(dt) {
    this.mixer.update(dt);
    this.body.position.z = T.MathUtils.lerp(this.body.position.z, this.lift, Math.min(1, dt * 8));
    if (this.shake > 0 && this.head) {
      this.shake -= dt;
      this.head.rotation.y += Math.sin(this.shake * 14) * .45;
    }
  }

  /** 骨（"hand right" など）の、場面の中の位置。 */
  boneWorld(name, out = new T.Vector3()) {
    const b = this.body.getObjectByName(name.replaceAll(' ', '_'));
    return b ? b.getWorldPosition(out) : this.root.getWorldPosition(out);
  }

  /** 物を骨に付ける（検電器を右手に、など）。 */
  attach(name, obj) {
    const b = this.body.getObjectByName(name.replaceAll(' ', '_'));
    (b ?? this.body).add(obj);
    return obj;
  }

  /** 向き: 前を (dx, dy) へ向ける。 */
  face(dx, dy) { this.root.rotation.z = Math.atan2(dy, dx); }
}

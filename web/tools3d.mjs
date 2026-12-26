// 道具の3Dモデル（決定42）。形は assets/shapescript/tools/*.shape に Mulmo3DScript で書き、
// tools/glb/export.mjs で GLB（色つき）に書き出して読み込む。張替・延線で共通に使う。
// GLB は y が上なので、ゲーム（z が上）へは x 軸まわりに 90° 回す: Mulmo3D の (x, y, z) → ゲームの (x, -z, y)。
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import clampBody from '../assets/models/tools/clamp_body.glb?url';
import clampGrip from '../assets/models/tools/clamp_grip.glb?url';
import detector from '../assets/models/tools/detector.glb?url';
import hangerFrame from '../assets/models/tools/hanger_frame.glb?url';
import hangerWheels from '../assets/models/tools/hanger_wheels.glb?url';
import lever from '../assets/models/tools/lever.glb?url';
import sheaveDouble from '../assets/models/tools/sheave_double.glb?url';
import sheaveDoubleWheel from '../assets/models/tools/sheave_double_wheel.glb?url';
import sheaveSingle from '../assets/models/tools/sheave_single.glb?url';
import sheaveSingleWheel from '../assets/models/tools/sheave_single_wheel.glb?url';

const FILES = {clampBody, clampGrip, detector, hangerFrame, hangerWheels, lever, sheaveDouble, sheaveDoubleWheel, sheaveSingle, sheaveSingleWheel};

/** 道具の名前（ラベル用）。 */
export const TOOL_NAMES = {hanger: '吊金車（二輪）', sheave1: '一輪金車', sheave2: '二輪金車', clamp: '引留クランプ', lever: '3tレバー',
  detector: '検電器', earth: '接地線'};

/** GLB の場面を、z が上のゲームの向きにした Group にする。材質は1つずつ複製する（光らせる・塗るため）。 */
export function upright(scene) {
  const g = new T.Group(), inner = scene.clone(true);
  inner.rotation.x = Math.PI / 2;
  inner.traverse(o => { if (o.isMesh) o.material = o.material.clone(); });
  g.add(inner);
  return g;
}

/** 物の中の材質すべてを光らせる（hex = 0 で消す）。 */
export function glow(obj, hex) { obj.traverse(o => { if (o.isMesh && o.material.emissive) o.material.emissive.setHex(hex); }); }

export async function loadTools() {
  const loader = new GLTFLoader(), scenes = {};
  await Promise.all(Object.entries(FILES).map(async ([k, url]) => { scenes[k] = (await loader.loadAsync(url)).scene; }));
  const group = (...keys) => { const g = new T.Group(); g.add(...keys.map(k => upright(scenes[k]))); return g; };
  return {
    /** 二輪吊金車。原点 = 支持線、電線は z = -0.49 で下の滑車に乗る。 */
    hanger: () => group('hangerFrame', 'hangerWheels'),
    /** 一輪金車・二輪金車。原点 = 電線が乗る溝の上。 */
    sheave1: () => group('sheaveSingle', 'sheaveSingleWheel'),
    sheave2: () => group('sheaveDouble', 'sheaveDoubleWheel'),
    /** 引留クランプ。原点 = 電線の中心、+x が鉄塔側。つかむ所はオレンジ。 */
    clamp: () => group('clampBody', 'clampGrip'),
    lever: () => group('lever'),
    /** 検電器。原点 = 持ち手の下端、+z が棒の向き。先の光る球は userData.tip。 */
    detector: () => {
      const g = group('detector');
      const tip = new T.Mesh(new T.SphereGeometry(.06, 10, 8), new T.MeshLambertMaterial({color: 0x30ff60, emissive: 0x0a4a1a}));
      tip.position.z = 2.48;
      g.add(tip);
      g.userData.tip = tip;
      return g;
    }
  };
}

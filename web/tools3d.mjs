// 道具の3Dモデル（決定40）。形は assets/shapescript/tools/*.shape に ShapeScript で書き、STL に書き出して読み込む（鉄塔と同じ流れ）。
// 張替・延線で共通に使う。STL の座標: x = 線の方向、y = 横、z = 上。書き出しで一番下が z = 0 になるので、
// どの形にも入れてある原点合わせの点（ShapeScript の y = -1）を使って原点に戻す。
import * as T from 'three';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import clampBody from '../assets/meshes/tools/clamp_body.stl?url';
import clampGrip from '../assets/meshes/tools/clamp_grip.stl?url';
import detector from '../assets/meshes/tools/detector.stl?url';
import hangerFrame from '../assets/meshes/tools/hanger_frame.stl?url';
import hangerWheels from '../assets/meshes/tools/hanger_wheels.stl?url';
import lever from '../assets/meshes/tools/lever.stl?url';
import sheaveDouble from '../assets/meshes/tools/sheave_double.stl?url';
import sheaveDoubleWheel from '../assets/meshes/tools/sheave_double_wheel.stl?url';
import sheaveSingle from '../assets/meshes/tools/sheave_single.stl?url';
import sheaveSingleWheel from '../assets/meshes/tools/sheave_single_wheel.stl?url';

const ORIGIN_LIFT = 1.001; // 原点合わせの点（y = -1、大きさ 0.002）の下の面
const FILES = {clampBody, clampGrip, detector, hangerFrame, hangerWheels, lever, sheaveDouble, sheaveDoubleWheel, sheaveSingle, sheaveSingleWheel};
export const TOOL_COLORS = {frame: 0x9aa1aa, wheel: 0xffc626, darkWheel: 0x3a3f46, clamp: 0xb8bcc2, grip: 0xff7319, lever: 0xd92a20, detector: 0xf28c1a};

/** 道具の名前（ラベル用）。 */
export const TOOL_NAMES = {hanger: '吊金車（二輪）', sheave1: '一輪金車', sheave2: '二輪金車', clamp: '引留クランプ', lever: '3tレバー',
  detector: '検電器', earth: '接地線'};

export async function loadTools() {
  const loader = new STLLoader(), geo = {};
  await Promise.all(Object.entries(FILES).map(async ([k, url]) => {
    const g = await loader.loadAsync(url);
    g.translate(0, 0, -ORIGIN_LIFT);
    g.computeVertexNormals();
    geo[k] = g;
  }));
  const mesh = (k, color) => new T.Mesh(geo[k], new T.MeshLambertMaterial({color}));
  const group = (...parts) => { const g = new T.Group(); g.add(...parts); return g; };
  return {
    /** 二輪吊金車。原点 = 支持線、電線は z = -0.49 で下の滑車に乗る。 */
    hanger: () => group(mesh('hangerFrame', TOOL_COLORS.frame), mesh('hangerWheels', TOOL_COLORS.wheel)),
    /** 一輪金車・二輪金車。原点 = 電線が乗る溝の上。 */
    sheave1: () => group(mesh('sheaveSingle', TOOL_COLORS.wheel), mesh('sheaveSingleWheel', TOOL_COLORS.darkWheel)),
    sheave2: () => group(mesh('sheaveDouble', TOOL_COLORS.wheel), mesh('sheaveDoubleWheel', TOOL_COLORS.darkWheel)),
    /** 引留クランプ。原点 = 電線の中心、+x が鉄塔側。つかむ所はオレンジ。 */
    clamp: () => group(mesh('clampBody', TOOL_COLORS.clamp), mesh('clampGrip', TOOL_COLORS.grip)),
    lever: () => group(mesh('lever', TOOL_COLORS.lever)),
    /** 検電器。原点 = 持ち手の下端、+z が棒の向き。先は光る球を足す。 */
    detector: () => {
      const tip = new T.Mesh(new T.SphereGeometry(.06, 10, 8), new T.MeshLambertMaterial({color: 0x30ff60, emissive: 0x0a4a1a}));
      tip.position.z = 2.48;
      return group(mesh('detector', TOOL_COLORS.detector), tip);
    }
  };
}

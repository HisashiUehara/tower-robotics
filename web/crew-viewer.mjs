// 作業員の動き一覧（crew.html）。全部の動きを並べて再生する。?a=climb でその動きを大きく。
// キー: ← → で選ぶ、Space で一時停止、R で最初から、ドラッグで回す、ホイールで寄る。
import * as T from 'three';
import {ACTIONS, loadCrew} from './crew3d.mjs';

const canvas = document.getElementById('scene'), tags = document.getElementById('tags'), help = document.getElementById('help');
const renderer = new T.WebGLRenderer({canvas, antialias: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new T.Scene();
scene.background = new T.Color(0xc9d9ea);
const camera = new T.PerspectiveCamera(35, 1, .05, 200);
camera.up.set(0, 0, 1);
scene.add(new T.HemisphereLight(0xe8f0ff, 0x4a5a3a, 1.6));
const sun = new T.DirectionalLight(0xfff4e0, 2);
sun.position.set(4, -6, 9);
scene.add(sun);
const ground = new T.Mesh(new T.PlaneGeometry(60, 60), new T.MeshLambertMaterial({color: 0x6f8f4a}));
scene.add(ground);

const crew = await loadCrew(), ids = Object.keys(ACTIONS), cols = 4, gap = 2.2;
const people = ids.map((id, i) => {
  const w = crew.make(['A', 'B', 'C', 'D', 'E'][i % 5]);
  w.root.position.set((i % cols - (cols - 1) / 2) * gap, -Math.floor(i / cols) * gap, 0);
  w.face(0, -1); // カメラの方を向く
  w.play(id, {fade: 0});
  scene.add(w.root);
  // 宙乗りの動きには電線を、昇る動きには鉄材を描く
  if (ACTIONS[id].seat !== undefined) {
    const line = new T.Mesh(new T.CylinderGeometry(.015, .015, 1.6, 8), new T.MeshLambertMaterial({color: 0x3a3f46}));
    line.position.set(0, 0, 0);
    line.rotation.z = Math.PI / 2;
    const holder = new T.Group();
    holder.add(line);
    holder.position.copy(w.root.position);
    holder.rotation.z = w.root.rotation.z;
    scene.add(holder);
    w.root.position.z = .9; // 電線の高さ（地面から 0.9m）
    holder.position.z = .9;
  }
  const tag = document.createElement('p');
  tag.textContent = `${id}: ${ACTIONS[id].name}`;
  tags.append(tag);
  return {w, id, tag};
});

let pick = Math.max(0, ids.indexOf(new URLSearchParams(location.search).get('a'))), paused = false;
const view = {az: -90, el: 14, zoom: 1};
const focus = () => people[pick].w.root.position;
addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') pick = (pick + 1) % ids.length;
  if (e.key === 'ArrowLeft') pick = (pick + ids.length - 1) % ids.length;
  if (e.key === ' ') { paused = !paused; e.preventDefault(); }
  if (e.key === 'r') for (const p of people) p.w.play(p.id, {restart: true, fade: 0});
  if (e.key === 'Escape') view.zoom = 1;
});
let drag = null;
canvas.addEventListener('pointerdown', e => { drag = {x: e.clientX, y: e.clientY}; });
addEventListener('pointerup', () => { drag = null; });
addEventListener('pointermove', e => {
  if (!drag) return;
  view.az -= (e.clientX - drag.x) * .4; view.el = Math.max(-5, Math.min(70, view.el + (e.clientY - drag.y) * .3));
  drag = {x: e.clientX, y: e.clientY};
});
canvas.addEventListener('wheel', e => { view.zoom = Math.max(.3, Math.min(3, view.zoom * Math.exp(e.deltaY * .001))); e.preventDefault(); }, {passive: false});

const v = new T.Vector3();
let last = performance.now();
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000);
  last = now;
  const w = innerWidth, h = innerHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio())) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
  if (!paused) for (const p of people) {
    p.w.update(dt);
    // 昇る・歩くは、体も動かして見せる（一覧では行って戻る）
    const a = ACTIONS[p.id];
    if (p.id === 'climb') p.w.root.position.z = (now / 1000 * a.speed) % 1.2;
  }
  const f = focus(), d = 4.2 * view.zoom, az = view.az * Math.PI / 180, el = view.el * Math.PI / 180;
  camera.position.set(f.x + d * Math.cos(el) * Math.cos(az), f.y + d * Math.cos(el) * Math.sin(az), 1 + d * Math.sin(el));
  camera.lookAt(f.x, f.y, 1);
  renderer.render(scene, camera);
  people.forEach((p, i) => {
    v.copy(p.w.root.position).setZ(p.w.root.position.z + 2.05).project(camera);
    p.tag.hidden = v.z > 1;
    p.tag.style.left = `${(v.x + 1) / 2 * 100}%`; p.tag.style.top = `${(1 - v.y) / 2 * 100}%`;
    p.tag.classList.toggle('on', i === pick);
  });
  help.textContent = `作業員の動き一覧（${pick + 1}/${ids.length}: ${ids[pick]} ${ACTIONS[ids[pick]].name}） ← → 選ぶ ・ Space 一時停止 ・ R 最初から ・ ドラッグ 回す ・ ホイール 寄る`;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.crewViewer = {people, select: i => { pick = i; }, view};

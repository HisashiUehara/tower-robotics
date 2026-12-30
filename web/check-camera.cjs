// カメラの操作（orbit-camera.mjs）を、3つの画面（張替・延線・鉄塔組立）でブラウザで確かめる。
//   ・どの作業員の手元にも 0.5m まで寄れる ・寄ったときにカメラが部品にめり込まない（部品から 5cm 以上、前の切り口は手前 5cm 以内）
//   ・追いかけ表示で、作業員が注視点（画面の見えている所の中央）の近くに映り続ける
//   ・ホイールで拡大したとき、マウスの指していた点が画面の上でほぼ動かない（2px 以内）
//   ・真上・真下まで回せて、地面の下には入らない ・ダブルクリックした所が中心になる ・右ドラッグで平行に動く
// 使い方: npm run build && npm run preview のあと、別のターミナルで npm run test:camera
const assert = require('node:assert/strict');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');
const {harness} = require('./check.cjs');

const until = (p, cond, arg) => p.evaluate(async ([cond, arg]) => {
  const ok = new Function('arg', `return (${cond})`), end = performance.now() + 60000;
  while (!ok(arg) && performance.now() < end) await pulse(1);
  if (!ok(arg)) throw new Error(`待ちきれない: ${cond}`);
}, [cond, arg]);

/** ページ側: 作業員 n の手元に 0.5m まで寄せて、追いかける。測った値を返す。 */
async function approach([hook, n]) {
  const app = window[hook], rig = app.view.rig, cam = rig.camera;
  if (!app.crewHand(n)) return null;
  app.followCrew(n);
  await pulse(60);
  rig.user.zoom = .5 / (rig.cam.dist * (rig.scale ?? 1)); // ホイールで寄るのと同じ（距離を 0.5m に縮める）
  await pulse(30);
  const hand = new cam.position.constructor(...app.crewHand(n));
  const out = {n, dist: cam.position.distanceTo(hand), gap: rig.gap(cam.position, 1), near: cam.near, off: 0};
  for (let i = 0; i < 6; i++) { // 追いかけ: 手元と注視点の、画面の上の差（-1〜1 の座標）
    await pulse(10);
    const h = new cam.position.constructor(...app.crewHand(n)).project(cam), t = rig.target.clone().project(cam);
    out.off = Math.max(out.off, Math.hypot(h.x - t.x, h.y - t.y));
  }
  return out;
}

/** ページ側: ホイール・回す・ダブルクリック・平行に動かす。 */
async function controls(hook) {
  const app = window[hook], rig = app.view.rig, cam = rig.camera, canvas = document.getElementById('scene');
  rig.reset(); await pulse(200); rig.jump?.(); await pulse(5);
  const r = canvas.getBoundingClientRect(), px = (w) => { const p = w.clone().project(cam); return [(p.x + 1) / 2 * r.width + r.left, (1 - p.y) / 2 * r.height + r.top]; };
  // 画面の中ほど（少しずらした所）を指してホイール
  const at = [r.left + r.width * .42, r.top + r.height * .55], ndc = rig.ndc(canvas, ...at), w = rig.pick(ndc);
  const moved = [];
  for (const dy of [-120, -120, -120, 120]) {
    canvas.dispatchEvent(new WheelEvent('wheel', {deltaY: dy, clientX: at[0], clientY: at[1], bubbles: true, cancelable: true}));
    await pulse(1);
    const [x, y] = px(w); moved.push(Math.hypot(x - at[0], y - at[1]));
  }
  // 回す: 真上へ、真下へ
  rig.rotate(0, 2000); await pulse(2);
  const top = rig.elevation;
  rig.rotate(0, -4000); await pulse(2);
  const bottom = rig.elevation, e = cam.position, floor = rig.ground(e.x, e.y);
  rig.reset(); await pulse(120);
  // ダブルクリック: その所が注視点になる
  const at2 = [r.left + r.width * .6, r.top + r.height * .45], w2 = rig.pick(rig.ndc(canvas, ...at2));
  canvas.dispatchEvent(new MouseEvent('dblclick', {clientX: at2[0], clientY: at2[1], bubbles: true}));
  await pulse(1);
  const centred = rig.target.distanceTo(w2);
  // 右ドラッグ: 注視点が平行に動く
  const t0 = rig.target.clone();
  const ev = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {pointerId: 9, button: 2, buttons: 2, clientX: x, clientY: y, bubbles: true}));
  ev('pointerdown', 500, 400); ev('pointermove', 560, 430); ev('pointerup', 560, 430);
  await pulse(1);
  return {moved, top, bottom, eyeZ: e.z, floor, centred, panned: rig.target.distanceTo(t0)};
}

async function open(browser, url, ready, errors) {
  const p = await browser.newPage({viewport: {width: 1280, height: 720}});
  p.setDefaultTimeout(90000);
  p.on('pageerror', e => errors.push(String(e)));
  await p.addInitScript(harness, 11);
  await p.goto(origin + url);
  await until(p, ready);
  return p;
}

function judge(name, hands, c) {
  assert.ok(hands.length, `${name}: 作業員がいない`);
  for (const h of hands) {
    assert.ok(h.dist <= .55, `${name}: 作業員 ${h.n} の手元に 0.5m まで寄れない（${h.dist.toFixed(2)}m）`);
    assert.ok(h.gap >= .05, `${name}: 作業員 ${h.n} に寄ったら、カメラが部品にめり込んだ（部品まで ${h.gap.toFixed(3)}m）`);
    assert.ok(h.near <= .05, `${name}: 前の切り口が遠すぎて、手元の部品が欠ける（${h.near}m）`);
    assert.ok(h.off < .15, `${name}: 追いかけ表示で、作業員 ${h.n} が画面の中央から外れた（${h.off.toFixed(2)}）`);
  }
  assert.ok(Math.max(...c.moved) < 2, `${name}: ホイールで、指していた点が動いた（${c.moved.map(v => v.toFixed(1))}px）`);
  assert.ok(c.top > 85 && c.bottom < -85, `${name}: 真上・真下まで回らない（${c.top} / ${c.bottom}）`);
  assert.ok(c.eyeZ >= c.floor - 1e-6, `${name}: 下から見たとき、カメラが地面の下に入った`);
  assert.ok(c.centred < .05, `${name}: ダブルクリックした所が中心にならない（${c.centred.toFixed(3)}m）`);
  assert.ok(c.panned > .1, `${name}: 右ドラッグで視点が動かない`);
}

async function main() {
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM, args: ['--use-gl=angle', '--use-angle=swiftshader']});
  const errors = [], report = [];
  try {
    // 張替: 見学の「検電・接地」で A・B が昇る。E は No.2 の腕金の先、C は地上
    let p = await open(browser, '/rewiring.html?see=safety', 'window.rewiring?.rc?.crew?.members?.A', errors);
    await until(p, 'window.rewiring.crewHand(1) && window.rewiring.crewHand(1)[2] - window.rewiring.view.ground(0, 0) > 12');
    const hands = [];
    for (const n of [1, 2, 3, 4, 5]) { const h = await p.evaluate(approach, ['rewiring', n]); if (h) hands.push(h); }
    const c = await p.evaluate(controls, 'rewiring');
    judge('張替', hands, c); report.push(['張替', hands, c]);
    await p.close();
    // 延線: ロープを運ぶ人を、No.2 のステップボルトの脚の途中に立たせて確かめる
    p = await open(browser, '/stringing.html', 'window.stringing?.view?.rig', errors);
    await p.evaluate(() => { const v = window.stringing.view; v.show(v.person, v.climbLegPoint(1, 12, 1)); });
    const sh = [await p.evaluate(approach, ['stringing', 1])].filter(Boolean);
    const sc = await p.evaluate(controls, 'stringing');
    judge('延線', sh, sc); report.push(['延線', sh, sc]);
    await p.close();
    // 鉄塔組立: ボルト締めロボット 2台
    p = await open(browser, '/', 'window.assembly?.view?.rig', errors);
    const ah = [];
    for (const n of [1, 2]) { const h = await p.evaluate(approach, ['assembly', n]); if (h) ah.push(h); }
    const ac = await p.evaluate(controls, 'assembly');
    judge('鉄塔組立', ah, ac); report.push(['鉄塔組立', ah, ac]);
    await p.close();
    assert.deepEqual(errors, []);
    for (const [name, hs, c] of report) {
      console.log(`${name}: ` + hs.map(h => `作業員${h.n} 距離 ${h.dist.toFixed(2)}m・部品まで ${h.gap.toFixed(2)}m・ずれ ${h.off.toFixed(3)}`).join(' / '));
      console.log(`  ホイールのずれ 最大 ${Math.max(...c.moved).toFixed(2)}px、仰角 ${c.top.toFixed(0)}° 〜 ${c.bottom.toFixed(0)}°、ダブルクリック ${c.centred.toFixed(3)}m、平行移動 ${c.panned.toFixed(2)}m`);
    }
    console.log('camera OK');
  } finally { await browser.close(); }
}

main().catch(e => { console.error(e); process.exit(1); });

// 張替のルールのテスト。PC版（towersim/rewiring/model.py）を同じ条件で動かした結果との一致を確かめる。
// 比較データの更新: ルートから PYTHONPATH=. .venv/bin/python web/rewiring_parity.py > web/rewiring-parity.json
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Line, drive, gust} from './rewiring-model.mjs';

const json = async rel => JSON.parse(await readFile(new URL(rel, import.meta.url), 'utf8'));
const stage = await json('../assets/stages/rewiring/one_span.json');
const tower = await json('../assets/stages/towers/standard_50m.json');
const native = await json('./rewiring-parity.json');
const line = new Line(stage, tower);

function same(got, want, where = '') {
  if (want === null) return assert.ok(got === null || got === Infinity, `${where}: ${got}`);
  if (typeof want === 'number') {
    const tol = 1e-6 * Math.max(1, Math.abs(want));
    return assert.ok(typeof got === 'number' && Math.abs(got - want) <= tol, `${where}: ${got} ≠ ${want}`);
  }
  if (Array.isArray(want)) {
    assert.ok(Array.isArray(got) && got.length === want.length, `${where}: 長さ ${got?.length} ≠ ${want.length}`);
    return want.forEach((w, i) => same(got[i], w, `${where}[${i}]`));
  }
  if (want && typeof want === 'object') {
    for (const k of Object.keys(want)) same(got[k], want[k], `${where}.${k}`);
    return;
  }
  assert.equal(got, want, where);
}

test('PC版と一致: 電線の掛かる点・たるみ（吊金工法と生延線）', () => {
  const pts = [];
  for (const t of [0, 1]) for (const c of ['1L', '2L']) for (const p of ['上相', '中相', '下相']) pts.push(line.point(t, c, p));
  same(pts, native.points, 'points');
  same(native.sag.map(([m, T]) => [m, T, line.workSag(m, T)]), native.sag, 'sag');
});

test('PC版と一致: 2L との横の間隔・径間の下の物・突風', () => {
  same(native.clearance.map(([s, v, f]) => [s, v, f, line.liveClearance(s, v, f)]), native.clearance, 'clearance');
  same(native.under.map(([p, s]) => [p, s, line.underMargins(p, s)]), native.under, 'under');
  same(native.gust.map(([n, s]) => [n, s, gust(stage.gusts[n], stage.wind.base, s)]), native.gust, 'gust');
});

test('PC版と一致: 工程1〜5を決まった遊び方で通す（工法・防ぎ方・判断と操作の失敗・無線の聞き違え）', () => {
  for (const r of native.runs) {
    const j = drive(line, r.plan, r.draws), where = JSON.stringify(r.plan) + JSON.stringify(r.draws);
    same(j.st, r.stats, `${where} stats`);
    same(j.log, r.log, `${where} log`);
    same(j.settle(), r.result, `${where} result`);
    same([j.step, j.neighbor, j.tension], [r.step, r.neighbor, r.tension], where);
  }
});

test('比較データに、完了と事故（垂れ込み・地絡・専用クランプ・切断・走る）がそろっている', () => {
  const acc = native.runs.map(r => r.stats.accident).join(' ');
  for (const w of ['民家', '地絡', '専用クランプ', '切れた', '走った']) assert.ok(acc.includes(w), w);
  assert.ok(native.runs.some(r => r.result.outcome === '完了'));
});

test('PC版と一致: 活線側の区域・遮断板の位置・活線側に入ったときの事故（決定53）', async () => {
  const {Job, withLive} = await import('./rewiring-model.mjs');
  same(native.zone.map(([p]) => [p, line.inLiveZone(p)]), native.zone, 'zone');
  same(line.barrierSpots(), native.spots, 'spots');
  same(new Line(withLive(stage, '1L'), tower).barrierSpots(), native.spots_1L, 'spots_1L');
  same(withLive(stage, '1L').target, native.target_1L, 'target_1L');
  const j = new Job(line);
  same([j.trespass('A'), j.trespass('B'), j.log, j.st.accident], native.trespass, 'trespass');
  same(line.signs(), native.signs, 'signs');
  same(new Line(withLive(stage, '1L'), tower).signs(), native.signs_1L, 'signs_1L');
  same([line.climbLeg(), new Line(withLive(stage, '1L'), tower).climbLeg()], native.climb_leg, 'climb_leg');
  const k = new Job(line);
  same([k.climb(0, 2, 'A'), k.climb(0, 6, 'A'), k.unlock(0, 'A') ?? null, k.climb(0, 6, 'A'), k.relock(1, 'E') ?? null, k.climb(1, 40, 'E'),
    {...k.anti_climb}, k.log], native.lock, 'lock');
});

test('作業側の腕金にはどこでも行けて、活線側の腕金はどこも区域の中（どちらの回線を活線にしても）', async () => {
  const {withLive} = await import('./rewiring-model.mjs');
  for (const live of ['2L', '1L']) {
    const l = new Line(withLive(stage, live), tower), d = l.site.design, s = l.liveCircuit.side;
    const pts = d.members.filter(m => m.kind === 'arm' || m.kind === 'arm_web')
      .flatMap(m => Array.from({length: 12}, (_, i) => m.p1.map((v, k) => v + (m.p2[k] - v) * i / 11)))
      .filter(p => Math.abs(p[0]) > d.halfWidth(p[2]) + .05);
    const work = pts.filter(p => Math.sign(p[0]) === -s), hot = pts.filter(p => Math.sign(p[0]) === s);
    assert.ok(work.length > 200 && hot.length > 200);
    assert.ok(work.every(p => !l.inLiveZone(p)), `${live}: 作業側の腕金に区域の点がある`);
    assert.ok(hot.every(p => l.inLiveZone(p)), `${live}: 活線側の腕金に区域の外の点がある`);
    assert.ok(l.barrierSpots().every(b => b.x * s > 0), `${live}: 遮断板が作業側にある`);
  }
});

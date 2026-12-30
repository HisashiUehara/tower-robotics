// 延線のルールのテスト。PC版（towersim/stringing/model.py）を同じ条件で動かした結果との一致を確かめる。
// 比較データの更新: ルートから PYTHONPATH=. .venv/bin/python web/stringing_parity.py > web/stringing-parity.json
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {stepBolts, antiClimb} from './tower-design.mjs';
import {Job, Site, backTension, engineTension, makeRoute, pyRound, roadUnderLine, routeFactor, siteEval, spanClearance,
  walkEval, windAt, droneWait} from './stringing-model.mjs';

const json = async rel => JSON.parse(await readFile(new URL(rel, import.meta.url), 'utf8'));
const stage = await json('../assets/stages/stringing/three_span.json');
const tower = await json('../assets/stages/towers/standard_50m.json');
const native = await json('./stringing-parity.json');
const site = new Site(stage, tower);

/** 数は 1e-6 の相対誤差まで、それ以外はそのまま比べる。 */
function same(got, want, where = '') {
  if (typeof want === 'number') {
    if (!Number.isFinite(want)) return assert.equal(got, want, where);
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

test('pyRound は Python の round と同じ（偶数への丸め）', () => {
  assert.deepEqual([.5, 1.5, 2.5, 2.4, 2.6, -0.5].map(pyRound), [0, 2, 2, 2, 3, 0]);
});

test('PC版と一致: 鉄塔の部材（腕金6つ）・金車・地面', () => {
  same(site.design.members.map(m => [...m.p1, ...m.p2, m.radius, m.kind, m.level]), native.members, 'members');
  assert.equal(site.design.members.filter(m => m.kind === 'arm').length, 24);
  same(stepBolts(site.design).map(b => [b.leg, b.z, b.flange, ...b.p1, ...b.p2]), native.step_bolts, 'step_bolts');
  const ac = antiClimb(site.design);
  same([ac.z, ac.top, ...ac.inner.flat(), ...ac.outer.flat()], [native.anti_climb.z, native.anti_climb.top, ...native.anti_climb.inner.flat(), ...native.anti_climb.outer.flat()], 'anti_climb');
  assert.deepEqual(ac.gates, native.anti_climb.gates);
  same(site.towers.map((_, i) => site.sheave(i)), native.sheaves, 'sheaves');
  for (const [x, y, g, sl, need, name] of native.ground) {
    same([site.ground(x, y), site.slope(x, y), ...site.spanObstacle(x, y)], [g, sl, need, name], `ground(${x},${y})`);
  }
});

test('PC版と一致: 歩く道の評価', () => {
  for (const {span, waypoints, expected} of native.walks) same(walkEval(site, span, waypoints), expected, `walk ${span} ${JSON.stringify(waypoints)}`);
});

test('PC版と一致: エンジン場・ドラム場、ルート、張力、離隔', () => {
  for (const want of native.sites) same(siteEval(site, want.id, want.role), want, `site ${want.id} ${want.role}`);
  same(roadUnderLine(site), native.road_under_line);
  for (const r of native.routes) {
    const route = makeRoute(site, r.drum, r.engine);
    same(route, {points: r.points, s: r.s, towers: r.towers, deflections: r.deflections}, `route ${r.drum}-${r.engine}`);
    same(routeFactor(site, route), r.factor);
    for (const [line, v, te, tb, clear] of r.tension) {
      same([engineTension(site, route, line, v), backTension(site, line, v)], [te, tb], `${line} v=${v}`);
      same([0, 1, 2].map(k => spanClearance(site, route, k, site.lines[line].w, tb)), clear, `clear ${line} v=${v}`);
    }
  }
});

test('PC版と一致: 風とドローンの待ち', () => {
  for (const [t, w, wait] of native.wind) same([windAt(stage, t), droneWait(stage, t)], [w, wait], `t=${t}`);
});

test('PC版と一致: 工事を最後まで（呼び線・金車通し・据付・2回の引き・精算）', () => {
  const walks = [[[20, -70], [170, -70]], [[330, -110], [420, -110]], [[560, 110], [740, 110]]];
  for (const c of native.jobs) {
    const j = new Job(site), e = c.expected, name = `${c.method} ${c.drum}-${c.engine}`;
    same(c.method === 'drone' ? j.ropeByDrone(c.draws) : j.ropeByWalk(walks, [c.watch, c.watch, c.watch], c.draws), e.rope, `${name} rope`);
    same(j.thread(), e.thread, `${name} thread`);
    same(j.setSites(c.drum, c.engine, c.protect), e.sites, `${name} sites`);
    c.cruise.forEach((v, n) => {
      const p = j.startPull(), pp = stage.pull, trace = [];
      while (!p.done && p.t < 600) {
        let near = false;
        for (let k = 1; k < p.route.points.length - 1; k++) {
          const d = p.route.s[k] - p.s;
          if (!p.passed.includes(k) && -2 * pp.snag_window - 10 < d && d < 15) near = true;
        }
        p.step(c.careful && near ? pp.snag_speed - 5 : v, .25);
        if (Math.round(p.t * 4) % 16 === 0) trace.push([p.t, p.s, p.hold, p.tension, p.margins.map(m => m[0])]);
      }
      j.finishPull(p);
      same({trace, events: p.events, passed: p.passed}, e.pulls[n], `${name} pull ${n}`);
    });
    same(j.finish(), e.result, `${name} result`);
    same(j.log, e.log, `${name} log`);
    same(j.stats, e.stats, `${name} stats`);
  }
});

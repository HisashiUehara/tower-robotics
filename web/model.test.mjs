import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as M from './model.mjs';

const native = JSON.parse(await readFile(new URL('./native-parity.json', import.meta.url), 'utf8'));
const seeded = seed => () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
const near = (a, b, eps, msg) => assert(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} ≠ ${b}`);
const zero = () => [0, 1, 2, 3].map(() => [0, 0]);

test('1段目は主柱4・水平材4・筋交い8の16本で、ボルトは28箇所', () => {
  const parts = M.newParts();
  assert.deepEqual(M.BUNDLES.map(kind => parts.filter(p => p.kind === kind).length), [4, 4, 8]);
  assert.equal(new Set(parts.map(p => p.id)).size, 16);
  assert.equal(M.boltGroups(parts).length, 28);
});

test('基礎の検査は根開き・対角・平均ずれを見る', () => {
  assert.deepEqual(M.foundationReport(zero()), {sides: [0, 0, 0, 0], diags: [0, 0], worst: 0, outside: 0, tilt: 0});
  const wrong = M.foundationReport([[20, 0], [0, 0], [0, 0], [0, 0]]);
  assert(wrong.outside > 0);
  assert.equal(wrong.tilt, 5);
});

test('4脚とも「優」なら、組み合わせによらず基礎検査に通る', () => {
  const good = [];
  for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) if (Math.hypot(x, y) <= M.FOOT_GOOD_MM) good.push([x, y]);
  for (const a of good) for (const b of good) for (const c of good) for (const d of good) {
    const {outside, tilt} = M.foundationReport([a, b, c, d]);
    assert.equal(outside, 0);
    assert(tilt <= M.TILT_TOL_MM);
  }
});

test('AGVはどの順番でも全部運び、一車線の橋ですれ違わない', () => {
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const lg = new M.Logistics(order);
    let waited = false;
    for (let i = 0; i < 2400 && !lg.done; i++) {
      lg.step(.05);
      waited ||= lg.vehicles.some(v => v.waiting);
      const on = lg.vehicles.filter(v => M.inNarrow(v.s) && ['out', 'back'].includes(v.state));
      assert(new Set(on.map(M.headingOut)).size <= 1);
    }
    assert.deepEqual([...lg.arrived.keys()], order);
    assert(waited);
  }
});

test('強風で作業を続けると違反と変形、中止すればどちらもつかない', () => {
  for (const stop of [false, true]) {
    const site = new M.Site(seeded(1));
    for (const p of site.parts.slice(0, 2)) p.installed = true;
    site.wind.gusts.push({t0: 5, peak: 13});
    site.working = true;
    while (site.time < 40) {
      if (stop && !site.stopped && site.windSpeed >= M.STOP_WIND) site.stopWork();
      site.advance(.05);
    }
    assert.equal(site.stats.windViolations, stop ? 0 : 1);
    assert.equal(site.stats.deformed, stop ? 0 : 1);
    assert.equal(site.guyed.size, stop ? 2 : 0);
  }
});

test('新しい現場: 基礎は必ず許容外から始まり、取り違えと締め忘れが1〜2件ある', () => {
  for (let seed = 1; seed < 200; seed++) {
    const site = new M.Site(seeded(seed));
    for (const f of site.footings) assert(Math.hypot(...f.err) > M.FOOT_TOL_MM);
    assert([1, 2].includes(site.wrongPlan.size) && [1, 2].includes(site.skipPlan.size));
    for (const id of site.wrongPlan) assert.notEqual(M.mirrorId(id), id);
  }
});

test('PC版と一致: 完了検査の文言と合否、精算の明細・支払額・ランク', () => {
  for (const c of native.settlements) {
    const site = new M.Site(seeded(1));
    site.footings.forEach((f, k) => f.err = c.foot[k]);
    for (const p of site.parts.slice(0, c.placed)) p.installed = true;
    if (c.wrong) site.parts[4].wrong = true;
    for (const b of site.bolts.slice(c.unmarked)) b.state = 'tight';
    if (c.guys) site.guyed = new Set([0, 1, 2, 3]);
    Object.assign(site.stats, {elapsed: c.elapsed, windViolations: c.violations});
    assert.deepEqual(site.inspect(), c.expected.checks);
    const {lines, total, rank} = M.settle(site.stats);
    assert.deepEqual({lines, total, rank}, {lines: c.expected.lines, total: c.expected.total, rank: c.expected.rank});
    near(site.stats.finalDeflection, c.expected.deflection, 1e-6);
  }
});

test('PC版と一致: AGVの位置・状態・待つ理由・到着時刻', () => {
  for (const {order, arrived, trace} of native.hauls) {
    const lg = new M.Logistics(order);
    for (let i = 0; i < 1200; i++) {
      lg.step(.05);
      if (i % 20 === 0) lg.vehicles.forEach((v, k) => {
        const [x, y, yaw, state, waiting] = trace[i / 20][k], pose = lg.pose(v);
        [x, y, yaw].forEach((want, j) => near(pose[j], want, 1e-5, `${order} ${i} ${v.name}`));
        assert.deepEqual([v.state, v.waiting], [state, waiting]);
      });
    }
    order.forEach((kind, i) => near(lg.arrived.get(kind), arrived[i], 1e-5));
  }
});

test('PC版と一致: 風速', () => {
  const wind = new M.Wind(Math.random);
  wind.ph = native.wind.ph;
  wind.gusts = [{t0: 20, peak: 13}, {t0: 60, peak: 8.5, ramp: 5, hold: 8}];
  native.wind.speed.forEach((want, t) => near(wind.speed(t), want, 1e-8, `t=${t}`));
});

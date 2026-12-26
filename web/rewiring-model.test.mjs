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

test('PC版と一致: 電線の掛かる点（1L は +y、2L は −y）', () => {
  const got = [];
  for (const t of [0, 1]) for (const c of ['1L', '2L']) for (const p of ['上相', '中相', '下相'])
    for (const m of ['arm_tip', 'post_base']) got.push(line.point(t, c, p, m));
  same(got, native.points, 'points');
});

test('PC版と一致: 2L との横の間隔と突風', () => {
  same(native.clearance.map(([T, v, m, rope]) => [T, v, m, rope, ...line.liveClearance(T, v, m, rope)]), native.clearance, 'clearance');
  same(native.gust.map(([n, s]) => [n, s, gust(stage.gusts[n], stage.wind.base, s)]), native.gust, 'gust');
});

test('PC版と一致: 工程1〜5を決まった手順で通す（防ぎ方・失敗・無線の聞き違え）', () => {
  for (const r of native.runs) {
    const j = drive(line, r.plan, r.draws), where = JSON.stringify(r.plan) + JSON.stringify(r.draws);
    same(j.st, r.stats, `${where} stats`);
    same(j.log, r.log, `${where} log`);
    same(j.settle(), r.result, `${where} result`);
    same([j.step, j.neighbor, j.tension], [r.step, r.neighbor, r.tension], where);
  }
});

test('事故・完了がひととおり出ている（比較データの中身の確かめ）', () => {
  const outcomes = new Set(native.runs.map(r => r.result.outcome));
  assert.ok(outcomes.has('完了') && outcomes.has('事故'));
  assert.ok(native.runs.some(r => r.stats.accident.includes('地絡')) && native.runs.some(r => r.stats.accident.includes('感電')));
});

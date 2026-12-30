// 電線梯子のフック（決定56）: ハンガーのように電線の上から掛かる。内側のいちばん上が電線の中心より上、口は下を向く。
import test from 'node:test';
import assert from 'node:assert/strict';
import {HOOK, HOOK_RISE, hookPath, hookShape, wireCenter} from './ladder-hook.mjs';

test('フックの内側のいちばん上が、電線の中心より上にある', () => {
  const s = hookShape(hookPath(), wireCenter(), HOOK.rod);
  assert.ok(s.innerTop > wireCenter()[2], `${s.innerTop} > ${wireCenter()[2]}`);
  assert.ok(s.holds, '電線が内側に収まる');
});

test('フックの口は下を向いている（電線の上から掛けて、梯子の重さが電線に掛かる）', () => {
  const s = hookShape(hookPath(), wireCenter(), HOOK.rod);
  assert.ok(s.mouth[1] < -.9, `口の向き ${s.mouth}`);
  assert.ok(s.gapWidth > HOOK.conductor * 2, '口から電線が入る');
  // 電線は梯子の先（連結棒）より上: 梯子は電線から下がる
  assert.ok(wireCenter()[2] > 0 && HOOK_RISE === wireCenter()[2]);
});

test('昔の形（輪が梯子の先から下に垂れて、電線を下からすくう）は判定で落ちる', () => {
  // 下に垂れた輪: 連結棒から下へ、電線の下を回って上へ戻る（口が上）
  const old = hookPath().map(([x, y, z]) => [x, y, -z]);
  const s = hookShape(old, [HOOK.x, 0, -wireCenter()[2]], HOOK.rod);
  assert.ok(!(s.mouth[1] < -.9));
});

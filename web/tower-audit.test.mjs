// 鉄塔の塔体: 脚から頂部まで、すべての段のすべての面に、主柱材・水平材・斜材・中マス材が1本以上ある。
// 数え方は部材の種類名を見ず、形だけから（tower-audit.mjs。画面の部品を数える check-towers.cjs と同じ）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {towerDesign} from './tower-design.mjs';
import {auditTower, missingMembers, towersFromWorld} from './tower-audit.mjs';

const spec = JSON.parse(await readFile(new URL('../assets/stages/towers/standard_50m.json', import.meta.url), 'utf8'));
const design = towerDesign(spec), segs = design.members.map(m => [m.p1, m.p2]);

test('すべての段のすべての面に、水平材・斜材・中マス材がある（くびれより上も）', () => {
  const audit = auditTower(segs);
  assert.equal(audit.bands.length, design.panels + design.top_panel_heights.length);
  assert.equal(audit.bands.at(-1)[1], design.top_leg_height);
  assert.deepEqual(missingMembers(audit), []);
  assert.equal(audit.other.unknown, 0);
});

test('斜材を1段ぶん抜くと、その段の4面とも落ちる', () => {
  const top = design.top_panel_heights.at(-1);
  const audit = auditTower(design.members.filter(m => !(m.kind === 'brace' && Math.max(m.p1[2], m.p2[2]) === top)).map(m => [m.p1, m.p2]));
  assert.equal(missingMembers(audit).length, 4);
});

test('世界に置いて回した鉄塔も、同じように数えられる', () => {
  const place = ([x, y, z]) => [120 - y, 40 + x, 9 + z]; // 延線・張替と同じ 90° 回し
  const towers = towersFromWorld([...segs, ...segs.map(([a, b]) => [[a[0] + 300, a[1], a[2]], [b[0] + 300, b[1], b[2]]])].map(([a, b]) => [place(a), place(b)]));
  assert.equal(towers.length, 2);
  for (const t of towers) assert.deepEqual(missingMembers(auditTower(t.segs)), []);
});

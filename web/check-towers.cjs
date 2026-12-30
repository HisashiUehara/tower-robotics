// 鉄塔の塔体の部材を、3つの画面（延線・張替・鉄塔組立）に出ている部品から直接数える。
// すべての段のすべての面に、主柱材・水平材・斜材・中マス材が1本以上なければ落ちる。
// 使い方: npm run build && npm run preview のあと、別のターミナルで npm run test:towers
// TOWER_AUDIT_OUT=ファイル で、数えた表（Markdown）を書き出す。
const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');
const {harness, playUntil} = require('./check.cjs');
const {lineViewSegments, assemblySegments, lineViewBolts, assemblyBolts} = require('./tower-screen.cjs');

/** ページの時計を進めながら、cond（ページ側の式）が真になるのを待つ。 */
const until = (p, cond, arg) => p.evaluate(async ([cond, arg]) => {
  const ok = new Function('arg', `return (${cond})`), end = performance.now() + 30000;
  while (!ok(arg) && performance.now() < end) await pulse(1);
  if (!ok(arg)) throw new Error(`待ちきれない: ${cond}`);
}, [cond, arg]);

async function page(browser, url, errors) {
  const p = await browser.newPage({viewport: {width: 1280, height: 720}});
  p.setDefaultTimeout(30000);
  p.on('pageerror', e => errors.push(String(e)));
  await p.addInitScript(harness, 7);
  await p.goto(origin + url);
  return p;
}

async function screens(browser) {
  const errors = [], out = [];
  for (const [name, url, hook] of [['延線', '/stringing.html', 'stringing'], ['張替', '/rewiring.html', 'rewiring']]) {
    const p = await page(browser, url, errors);
    await until(p, 'window[arg]?.view?.towerMesh', hook);
    out.push({name, towers: await p.evaluate(lineViewSegments), bolts: await p.evaluate(lineViewBolts)});
    await p.close();
  }
  const p = await page(browser, '/', errors);
  await until(p, 'window.assembly?.view');
  const before = await p.evaluate(assemblySegments, 6);
  out.push({name: '鉄塔組立（既設の鉄塔）', towers: before.line, bolts: await p.evaluate(assemblyBolts)});
  assert.ok(await p.evaluate(playUntil, {until: 'result', touch: false, frames: 12000, careful: true}), '組立が精算まで進まない');
  out.push({name: '鉄塔組立（組み立てた1段目）', towers: (await p.evaluate(assemblySegments, 6)).built});
  await p.close();
  assert.deepEqual(errors, []);
  return out;
}

/** ステップボルト（世界の座標の [つば側, 先]）を脚ごとにまとめて、間隔・交互・範囲を判定する。 */
function stepBoltAudit(bolts) {
  const legs = [];
  for (const [a, b] of bolts) {
    const leg = legs.find(l => Math.hypot(l.x - a[0], l.y - a[1]) < 1.2 + Math.abs(l.z - a[2]) * .2 && Math.abs(l.z - a[2]) < 1);
    if (leg) { leg.bolts.push([a, b]); Object.assign(leg, {x: a[0], y: a[1], z: a[2]}); } else legs.push({x: a[0], y: a[1], z: a[2], bolts: [[a, b]]});
  }
  const lines = [], bad = [];
  for (const l of legs) {
    const bs = l.bolts.sort((p, q) => p[0][2] - q[0][2]);
    const zs = bs.map(([a]) => a[2]), gaps = zs.slice(1).map((z, i) => z - zs[i]);
    const dirs = bs.map(([a, b]) => Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 'x' : 'y');
    const alt = dirs.every((d, i) => !i || d !== dirs[i - 1]);
    const ground = zs[0] - .4; // 最初のボルトは地面から 0.4m（脚の根元の高さは地形で違うので、間隔と本数で見る）
    lines.push(`- 脚（${l.x.toFixed(1)}, ${l.y.toFixed(1)}）: ${bs.length}本、間隔 ${Math.min(...gaps).toFixed(3)}〜${Math.max(...gaps).toFixed(3)}m、つば ${alt ? '交互' : '交互でない'}、高さ ${(zs[0] - ground).toFixed(1)}〜${(zs.at(-1) - ground).toFixed(1)}m`);
    if (gaps.some(g => Math.abs(g - .4) > .01)) bad.push(`ステップボルトの間隔が 40cm でない（${Math.min(...gaps).toFixed(3)}〜${Math.max(...gaps).toFixed(3)}m）`);
    if (!alt) bad.push('ステップボルトが2枚のつばに交互でない');
    if (zs.at(-1) - zs[0] < 49) bad.push(`ステップボルトが頂部まで届かない（${(zs.at(-1) - zs[0]).toFixed(1)}m）`);
  }
  return {lines, bad, legs: legs.length};
}

(async () => {
  const {auditTower, auditTable, missingMembers, towersFromWorld, auditArms, missingArmMembers} = await import('./tower-audit.mjs');
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  const report = [], missing = [];
  try {
    for (const {name, towers, bolts} of await screens(browser)) {
      const local = towersFromWorld(towers);
      if (bolts) { // 昇降設備（決定54）: 鉄塔ごとに、ステップボルトの脚 2本、40cm 間隔で2枚のつばに交互、地上 0.5m 以下から頂部の 0.5m 下まで
        const b = stepBoltAudit(bolts);
        report.push(`#### ${name} のステップボルト`, '', ...b.lines, '');
        missing.push(...b.bad.map(l => `${name}: ${l}`));
        console.log(`${name}: ステップボルト ${bolts.length}本、${b.lines.length}脚`);
      }
      assert.ok(local.length > 0, `${name}: 鉄塔が見つからない`);
      local.forEach((t, i) => {
        const audit = auditTower(t.segs), lack = [...missingMembers(audit), ...missingArmMembers(auditArms(t.segs))];
        if (!name.includes('1段目')) assert.ok(audit.bands.at(-1)[1] >= 49.9, `${name}: 頂部（〜50m）の段が数えられていない`);
        report.push(`#### ${name} ${i + 1}基目の腕金`, '', '| 腕 | 高さ | 向き | 主材 | 水平材 | 斜材 |', '|---|---|---|---|---|---|', ...auditArms(t.segs).map(a => `| ${a.name} | ${a.z} | ${a.side} | ${a.chords} | ${a.struts} | ${a.diagonals} |`), '');
        report.push(`### ${name} ${i + 1}基目（部材 ${t.segs.length}本、脚の根元 ${t.corners}点、塔体の外の部材: 腕金 ${audit.other.arm}・頂部 ${audit.other.peak}・不明 ${audit.other.unknown}）`, '', auditTable(audit), '');
        missing.push(...lack.map(l => `${name} ${i + 1}基目: ${l}`));
        console.log(`${name} ${i + 1}基目: ${audit.bands.length}段、欠け ${lack.length}`);
      });
    }
  } finally { await browser.close(); }
  if (process.env.TOWER_AUDIT_OUT) writeFileSync(process.env.TOWER_AUDIT_OUT, report.join('\n'));
  assert.deepEqual(missing, [], '部材が欠けている段がある');
  console.log('towers: すべての段のすべての面に、主柱材・水平材・斜材・中マス材がある OK');
})().catch(e => { console.error(e.message.split('\n').slice(0, 20).join('\n')); process.exitCode = 1; });

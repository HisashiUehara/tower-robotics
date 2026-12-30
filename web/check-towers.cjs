// 鉄塔の塔体の部材を、3つの画面（延線・張替・鉄塔組立）に出ている部品から直接数える。
// すべての段のすべての面に、主柱材・水平材・斜材・中マス材が1本以上なければ落ちる。
// 使い方: npm run build && npm run preview のあと、別のターミナルで npm run test:towers
// TOWER_AUDIT_OUT=ファイル で、数えた表（Markdown）を書き出す。
const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');
const {harness, playUntil} = require('./check.cjs');
const {lineViewSegments, assemblySegments} = require('./tower-screen.cjs');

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
    out.push({name, towers: await p.evaluate(lineViewSegments)});
    await p.close();
  }
  const p = await page(browser, '/', errors);
  await until(p, 'window.assembly?.view');
  const before = await p.evaluate(assemblySegments, 6);
  out.push({name: '鉄塔組立（既設の鉄塔）', towers: before.line});
  assert.ok(await p.evaluate(playUntil, {until: 'result', touch: false, frames: 12000, careful: true}), '組立が精算まで進まない');
  out.push({name: '鉄塔組立（組み立てた1段目）', towers: (await p.evaluate(assemblySegments, 6)).built});
  await p.close();
  assert.deepEqual(errors, []);
  return out;
}

(async () => {
  const {auditTower, auditTable, missingMembers, towersFromWorld} = await import('./tower-audit.mjs');
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  const report = [], missing = [];
  try {
    for (const {name, towers} of await screens(browser)) {
      const local = towersFromWorld(towers);
      assert.ok(local.length > 0, `${name}: 鉄塔が見つからない`);
      local.forEach((t, i) => {
        const audit = auditTower(t.segs), lack = missingMembers(audit);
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

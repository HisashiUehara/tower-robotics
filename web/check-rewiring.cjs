// 張替のブラウザ通しテスト。画面の文字とボタンだけで、タイトルから精算まで遊ぶ。
// 使い方: npm run build && npm run preview のあと、別のターミナルで npm run test:rewiring
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const shots = process.env.TOWER_SCREENSHOTS;
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');

/** ページ側: 時計を手で進め、描画は撮影のときだけ行う（延線の通しテストと同じ）。 */
function harness(seed) {
  let x = seed;
  Math.random = () => ((x = (Math.imul(x, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  let queue = [], now = 0;
  window.requestAnimationFrame = cb => queue.push(cb);
  const {port1, port2} = new MessageChannel(), waiting = [];
  port1.onmessage = () => waiting.shift()();
  window.pulse = async (n, ms = 50) => {
    for (now = Math.max(now, performance.now()); n > 0; n--) {
      now += ms;
      for (const cb of queue.splice(0)) cb(now);
      await new Promise(done => { waiting.push(done); port2.postMessage(0); });
    }
  };
  window.paint = false;
  for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
    const draw = WebGL2RenderingContext.prototype[name];
    WebGL2RenderingContext.prototype[name] = function (...a) { if (window.paint) draw.apply(this, a); };
  }
}

/** ページ側: plan のとおりに遊ぶ。読むのは画面（「次にやること」・計器・カード）だけ。 */
async function play({plan, touch, until, frames}) {
  const $ = s => document.querySelector(s), stage = $('#stage'), log = window.playLog ??= {modes: [], hidden: [], did: {}, fixes: 0, held: 0};
  const text = s => $(s)?.textContent ?? '';
  const tap = el => {
    if (!el) throw new Error(`操作ボタンが見つからない: ${stage.dataset.mode} ${stage.dataset.phase}`);
    el.scrollIntoView({block: 'nearest'});
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!el.contains(hit)) log.hidden.push(`${stage.dataset.mode}: ${el.textContent}`);
    el.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1}));
  };
  const press = key => touch
    ? tap([...document.querySelectorAll('#decide button, #panel button, #hints button')].find(b => b.dataset.key === key && !b.disabled))
    : dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}));
  const holdBtn = () => $('button.hold');
  const hold = on => {
    if (touch) { const b = holdBtn(); if (on) tap(b); b.dispatchEvent(new PointerEvent(on ? 'pointerdown' : 'pointerup', {bubbles: true, cancelable: true})); }
    else dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', {key: 'ArrowUp', cancelable: true}));
  };
  const next = () => text('#next b');
  const radioOn = () => { const b = $('#panel .radiobtn button'); return b && !b.disabled ? b.textContent : ''; };
  const deciding = () => !$('#decide').hidden;
  for (let i = 0, cool = 0, seen = ''; i < frames; i++) {
    const mode = stage.dataset.mode, head = text('#panel h2');
    if (mode !== seen) {
      seen = mode; cool = 3;
      if (log.modes.at(-1) !== mode) log.modes.push(mode);
      if (log.holding) { hold(false); log.holding = false; }
    }
    if (mode === until) return true;
    if (cool > 0) { cool--; await pulse(1); continue; }
    if (mode === 'title') { press(plan.place === 'town' ? '1' : '2'); cool = 3; }
    else if (mode === 'choose' && /工法/.test(head)) { press(plan.method === 'hanging' ? '1' : '2'); cool = 3; }
    else if (mode === 'choose' && /防護/.test(head)) { press(plan.protect ? '1' : '2'); cool = 3; }
    else if (mode === 'choose' && /監視員/.test(head)) { press(plan.monitor ? '1' : '2'); cool = 3; }
    else if (mode === 'show') { if (plan.skip) { press('Enter'); cool = 3; } }
    else if (mode === 'deploy') { // 吊金車の展開: 「進める」を押し続け、反転したら風の合間に戻す（決定46・47）
      const flipped = !$('.fix').hidden, ready = $('.fix .choice')?.classList.contains('ready');
      const want = !flipped || plan.fix === 'never';
      if (want !== Boolean(log.holding)) { hold(want); log.holding = want; if (want) log.held++; }
      if (flipped && plan.fix !== 'never' && (plan.fix === 'spam' || ready)) { press('f'); log.fixes++; cool = 2; }
    } else if (mode === 'release') {
      const tone = $('.meter')?.dataset.tone, n = next();
      if (/「巻く」を押して/.test(n)) {
        const want = plan.wind === 'hold' ? true : tone === 'ok';
        if (want !== Boolean(log.holding)) { hold(want); log.holding = want; if (want) log.held++; }
      } else if (log.holding) { hold(false); log.holding = false; }
      if (/無線で|もう一度/.test(n) && radioOn()) { press('r'); cool = 2; }
    } else if (mode === 'sleeve') {
      if (deciding()) { press(plan.windCall === 'go' ? '2' : '1'); log.windCall = plan.windCall ?? 'stop'; cool = 2; }
    } else if (mode === 'mount') {
      const n = next();
      if (deciding()) { if (plan.counter !== 'late') press({rope: '1', wind_up: '2', stop: '3', none: '4'}[plan.counter]); cool = 2; }
      else if (/よし/.test(radioOn())) { if (plan.okEarly || /金車に入った|もう一度/.test(n)) press('r'); }
      else if (/無線で|もう一度/.test(n) && radioOn()) { press('r'); cool = 2; }
    }
    await pulse(1, 50);
  }
  return false;
}

async function run(browser, name, plan, {width = 1280, height = 720, touch = false} = {}) {
  const page = await browser.newPage({viewport: {width, height}, hasTouch: touch, isMobile: touch}), errors = [], external = [];
  page.setDefaultTimeout(120000);
  page.on('request', r => { if (!r.url().startsWith(origin) && !/^(data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(harness, plan.seed ?? 20261226);
  const snap = async label => {
    if (!shots) return;
    await page.evaluate(async () => { window.paint = true; await pulse(1, 16); window.paint = false; });
    await page.screenshot({path: `${shots}/${name}-${label}.png`});
  };
  await page.goto(`${origin}/rewiring.html`);
  await page.evaluate(async () => { for (let i = 0; i < 200 && document.querySelector('#stage').dataset.mode !== 'title'; i++) await pulse(1); });
  await snap('0-title');
  for (const [i, mode] of plan.stops.entries()) {
    const ok = await page.evaluate(play, {plan, touch, until: mode, frames: 30000});
    assert.ok(ok, `${name}: ${mode} に着かない（${await page.evaluate(() => {
      const j = window.rewiring.job;
      return `${document.querySelector('#stage').dataset.mode} / ${document.querySelector('#next b')?.textContent} / step=${j?.step} neighbor=${j?.neighbor} pending=${j?.pending.length} counter=${j?.st.counter} gust=${j?.gust_name} inserted=${j?.inserted} decision=${j?.decision}`;
    })}）`);
    await page.evaluate(() => pulse(12));
    await snap(`${i + 1}-${mode}`);
  }
  const result = await page.evaluate(() => ({
    rank: document.querySelector('.stamp')?.textContent, text: document.querySelector('#panel').textContent, log: window.playLog,
    locks: window.rewiring.job ? {...window.rewiring.job.anti_climb} : null, done: window.rewiring.job?.st.done,
    hook: (() => { // 電線梯子のフック（決定56）: 3D の形で、内側のいちばん上が電線の中心より上、口が下向き
      const v = window.rewiring.view, mesh = v.ladder?.getObjectByName('ladderHook');
      if (!mesh || !v.ladderTop) return null;
      v.ladder.updateMatrixWorld(true);
      const pos = mesh.geometry.attributes.position, p = new mesh.position.constructor();
      let top = -Infinity;
      for (let i = 0; i < pos.count; i++) { p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld); top = Math.max(top, p.z); }
      return {top, wire: v.ladderTop[2]};
    })()
  }));
  if (result.hook) assert.ok(result.hook.top - 2 * .012 > result.hook.wire, `${name}: フックの内側のいちばん上が電線の中心より下 ${JSON.stringify(result.hook)}`);
  if (result.done) assert.deepEqual(result.locks, {0: 'locked', 1: 'locked'}, `${name}: 作業後に昇塔防止装置を元に戻していない`);
  assert.deepEqual(errors, [], `${name}: エラー`);
  assert.deepEqual(external, [], `${name}: 外部への通信はしない`);
  assert.deepEqual(result.log.hidden, [], `${name}: 隠れた操作`);
  await page.close();
  return result;
}

/** 作業員の動き一覧（crew.html）と、見学モード（?see=工程）が動くこと。 */
async function smoke(browser) {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}}), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  // 動き一覧は公開ビルドに入れない（TOWER_CREW=1 npm run build のときだけある）
  const crew = await page.goto(`${origin}/crew.html`);
  let n = '公開ビルドには無いので見ない';
  if (crew.ok() && /crew-viewer|crewViewer|動き一覧/.test(await page.content())) {
    await page.waitForFunction(() => window.crewViewer, null, {timeout: 60000});
    n = await page.evaluate(() => window.crewViewer.people.length);
    assert.ok(n >= 17, `動きが全部ある（${n}）`);
    n = `${n}種類`;
  }
  await page.goto(`${origin}/rewiring.html?see=safety`);
  const seen = [];
  const members = () => page.evaluate(() => `${window.rewiring.phase}:${Object.keys(window.rewiring.rc.crew.members).join('')}`);
  for (const id of ['safety', 'pilot', 'deploy', 'rig']) {
    await page.waitForFunction(want => window.rewiring?.mode === want, id === 'deploy' ? 'deploy' : 'show', {timeout: 60000});
    seen.push(await members());
    if (id === 'deploy') { // 展開は「進める」を押し続ける。反転したら風の合間に戻す
      await page.keyboard.down('ArrowUp');
      await page.waitForFunction(() => {
        const r = window.rewiring, j = r.job;
        if (j.flipped && j.wind() <= j.stage.gusts.deploy.fix_max_wind) dispatchEvent(new KeyboardEvent('keydown', {key: 'f'}));
        return r.mode === 'seemenu';
      }, null, {timeout: 480000, polling: 100});
      await page.keyboard.up('ArrowUp');
    } else {
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.rewiring.mode === 'seemenu', null, {timeout: 60000});
    }
    await page.keyboard.press('n');
  }
  assert.deepEqual(seen, ['safety:ABCED', 'pilot:ABCED', 'deploy:ABCED', 'rig:ABCED'], '見学: 工程ごとに5人が出る');
  await page.waitForFunction(() => window.rewiring?.mode === 'release', null, {timeout: 60000});
  assert.deepEqual(errors, [], '一覧・見学: エラー');
  await page.close();
  console.log(`smoke: 動き一覧 ${n}、見学モード ${seen.join(' → ')} → release`);
}

/** 遮断板（決定53）: 見学で見られること。どちらの回線を活線にしても、作業員が活線側に入ったら必ず警報と事故になる。 */
async function barrier(browser) {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}}), errors = [], out = [];
  page.on('pageerror', e => errors.push(String(e)));
  for (const live of ['2L', '1L']) {
    await page.goto(`${origin}/rewiring.html?see=barrier&live=${live}`);
    await page.waitForFunction(() => window.rewiring?.mode === 'show' && window.rewiring.view.barriers, null, {timeout: 60000});
    const before = await page.evaluate(() => ({live: window.rewiring.liveId, target: window.rewiring.line.stage.target.circuit, parts: window.rewiring.view.barriers.children.length, accident: window.rewiring.job.st.accident}));
    assert.equal(before.live, live);
    assert.notEqual(before.target, live, '作業する回線は活線でない方');
    assert.equal(before.accident, '', '見ているだけでは事故にならない');
    // 決定55: 塔体の遮断ネットはない。回線標識板（腕金の下 6・昇塔部 2）×2基、止めている回線の板にタブレット
    const marks = await page.evaluate(() => {
      const v = window.rewiring.view, names = v.signBoards.children.map(o => o.name), count = n => names.filter(x => x === n).length;
      return {circuit: count('circuit_sign'), climb: count('climb_sign'), tablet: count('tablet'), nets: v.barriers.children.filter(o => o.material?.color?.getHex() === 0xff6a2a).length,
        bolts: v.gear.bolts.count, gates: v.gear.gates.map(g => g.length)};
    });
    assert.deepEqual([marks.circuit, marks.climb, marks.tablet, marks.nets], [12, 4, 8, 0], JSON.stringify(marks));
    assert.equal(marks.bolts, 248 * 2);
    // 決定54: 鍵を開けずに昇ろうとすると、昇塔防止装置の下で止まる
    await page.keyboard.press('u');
    await page.waitForFunction(() => window.rewiring.job.log.some(l => l[1] === 'blocked'), null, {timeout: 90000});
    await page.waitForTimeout(1500);
    const held = await page.evaluate(() => {
      const r = window.rewiring, m = r.rc.crew.members.A, t = r.line.site.towers[0];
      return {z: m.pos.z - r.view.ground(t.x, t.y), device: r.view.gear.device.z, open: r.view.gear.gateOpen(0), lock: r.job.anti_climb[0]};
    });
    assert.ok(held.z < held.device && held.lock === 'locked' && held.open === 0, `鍵を開けずに昇れてしまった ${JSON.stringify(held)}`);
    await page.keyboard.press('t');
    await page.waitForFunction(() => window.rewiring.mode === 'accident', null, {timeout: 90000});
    const after = await page.evaluate(() => ({accident: window.rewiring.job.st.accident, kinds: window.rewiring.job.log.slice(-2).map(l => l[1]), who: window.rewiring.trespasser}));
    assert.match(after.accident, /遮断板を越えて活線側に入った/);
    assert.deepEqual(after.kinds, ['alarm', 'accident'], '警報のあと事故');
    assert.equal(await page.evaluate(() => window.rewiring.job.anti_climb[0]), 'open', '鍵を開けてから昇った');
    await page.waitForFunction(() => window.rewiring.mode === 'seemenu', null, {timeout: 30000});
    out.push(`活線 ${live}: 鍵なしでは ${held.z.toFixed(1)}m で止まる・鍵を開けて昇った作業員 ${after.who} が入って事故`);
  }
  assert.deepEqual(errors, [], '遮断板: エラー');
  await page.close();
  console.log(`barrier: ${out.join('、')}`);
}

const STOPS = ['release', 'sleeve', 'mount', 'result'];
const careful = {place: 'town', method: 'hanging', monitor: true, counter: 'rope', stops: ['show', ...STOPS]};
const field = {place: 'field', method: 'bare', monitor: false, counter: 'wind_up', skip: true, stops: ['release', 'mount', 'result']};
const guard = {place: 'town', method: 'bare', protect: true, monitor: false, counter: 'stop', skip: true, stops: STOPS};
const snap = {place: 'town', method: 'hanging', monitor: false, counter: 'none', wind: 'hold', skip: true, stops: ['release', 'result']};
const sloppy = {place: 'town', method: 'bare', protect: false, monitor: false, counter: 'none', skip: true, stops: ['release', 'result']};
const rough = {place: 'town', method: 'hanging', monitor: false, counter: 'late', fix: 'spam', windCall: 'go', okEarly: true, skip: true, stops: STOPS};

(async () => {
  if (shots) mkdirSync(shots, {recursive: true});
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  const done = r => assert.match(r.text, /張替の準備 完了/, r.text);
  try {
    await smoke(browser);
    await barrier(browser);
    if (!process.env.SKIP_CAREFUL) {
    const a = await run(browser, 'careful', careful);
    done(a);
    assert.ok('SA'.includes(a.rank), `丁寧に遊べば A 以上（${a.rank}）`);
    assert.ok(a.log.fixes >= 1, `展開中に反転した吊金車を風の合間に戻した（${a.log.fixes}回）`);
    assert.ok(a.log.modes.includes('deploy'), '吊金車の展開を自分で進めた');
    assert.match(a.text, /強風のため作業を止めた/);
    console.log(`careful（住宅地・吊金工法・監視員・振れ止めロープ、見せる工程を最後まで見る）: ランク ${a.rank}、戻した ${a.log.fixes}回`);
    }
    const b = await run(browser, 'field', field, {width: 390, height: 844, touch: true});
    done(b);
    assert.equal(b.rank, 'S', `田園なら生延線が速くて安い（${b.rank}）`);
    console.log(`field（田園・生延線・巻き取り・縦長タッチ）: ランク ${b.rank}`);
    const c = await run(browser, 'guard', guard);
    done(c);
    assert.match(c.text, /防護/);
    console.log(`guard（住宅地・生延線＋防護・作業中止で防ぐ）: ランク ${c.rank}`);
    const d = await run(browser, 'snap', snap);
    assert.match(d.text, /事故で工事中止/); assert.match(d.text, /ワイヤが切れた/);
    console.log(`snap（巻き続けて張力計を振り切る）: ランク ${d.rank}`);
    const e = await run(browser, 'sloppy', sloppy);
    assert.match(e.text, /事故で工事中止/); assert.match(e.text, /垂れ込んだ/);
    console.log(`sloppy（住宅地で防護なしの生延線）: ランク ${e.rank}`);
    const f = await run(browser, 'rough', rough);
    assert.match(f.text, /安全違反/); assert.match(f.text, /手戻り/);
    assert.ok('CD'.includes(f.rank), `雑に遊ぶと C 以下（${f.rank}）`);
    console.log(`rough（強風で続行・戻すを連打・判断が遅れる・早い「よし」）: ランク ${f.rank} ${f.text.includes('事故') ? '（事故）' : ''}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

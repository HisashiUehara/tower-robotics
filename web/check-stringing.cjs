// 延線のブラウザ通しテスト。画面の文字とボタン（地図はタップ）だけで、タイトルから精算まで遊ぶ。
// 使い方: npm run build && npm run preview のあと、別のターミナルで npm run test:stringing
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const shots = process.env.TOWER_SCREENSHOTS;
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');

/** ページ側: 時計を手で進め、描画は撮影のときだけ行う。 */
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

/** ページ側: 初見のプレイヤー。plan のとおりに選び、延線は画面の表示を見て速さを決める。 */
async function play({plan, touch, until, frames}) {
  const $ = s => document.querySelector(s), stage = $('#stage'), log = window.playLog ??= {modes: [], hidden: [], phases: {}};
  const tap = el => {
    if (!el) throw new Error(`操作ボタンが見つからない: ${stage.dataset.mode}`);
    el.scrollIntoView({block: 'nearest'});
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!el.contains(hit)) log.hidden.push(`${stage.dataset.mode}: ${el.textContent}`);
    el.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1}));
  };
  const press = key => touch
    ? tap([...document.querySelectorAll('#hints button, #panel button')].find(b => b.dataset.key === key))
    : dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}));
  const tapMap = ([x, y]) => {
    const map = window.stringing.map, c = map.canvas, r = c.getBoundingClientRect(), [px, py] = map.toScreen([x, y]);
    c.scrollIntoView({block: 'nearest'});
    const hit = document.elementFromPoint(r.left + px, r.top + py);
    if (hit !== c) log.hidden.push(`map (${x}, ${y})`);
    c.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, clientX: r.left + px, clientY: r.top + py}));
  };
  let span = -1, sitesDone = false;
  for (let i = 0, cool = 0, seen = ''; i < frames; i++) {
    const mode = stage.dataset.mode, phase = stage.dataset.phase;
    if (mode !== seen) { seen = mode; cool = 3; if (log.modes.at(-1) !== mode) log.modes.push(mode); }
    if (mode === until) return true;
    if (cool > 0) cool--;
    else if (mode === 'title' || mode === 'card') { press('Enter'); cool = 3; }
    else if (mode === 'choose') { press(plan.method === 'drone' ? '1' : '2'); cool = 3; }
    else if (mode === 'walk') {
      const head = $('#panel h2').textContent;
      if (!log.phases[head]) {
        log.phases[head] = true; span++;
        for (const p of plan.paths[span]) { tapMap(p); await pulse(1); }
        if (plan.watch && $('#hints button[data-key="w"]')) press('w');
        await pulse(2);
      }
      press('Enter'); cool = 3;
    } else if (mode === 'sites' && !sitesDone) {
      sitesDone = true;
      for (const k of plan.sites) { press(k); await pulse(2); }
      press('Enter'); cool = 3;
    } else if (mode === 'pull') {
      const speed = Number($('.pull .big').textContent.match(/\d+/)[0]), near = /以下で通す/.test($('#panel').textContent);
      if (/引っかかった/.test($('#toasts').textContent)) log.snagged = true;
      const rush = plan.rushOnce && !log.snagged; // 1回引っかかるまでは、金車の手前でも減速しない
      const want = near && !rush ? 15 : phase === 'pull2' ? plan.cruise[1] : plan.cruise[0];
      if (speed < want) press('ArrowUp'); else if (speed > want) press('ArrowDown');
    }
    await pulse(1, 50);
  }
  return false;
}

async function run(browser, name, plan, {width = 1280, height = 720, touch = false} = {}) {
  const page = await browser.newPage({viewport: {width, height}, hasTouch: touch, isMobile: touch}), errors = [], external = [];
  page.setDefaultTimeout(60000);
  page.on('request', r => { if (!r.url().startsWith(origin) && !/^(data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(harness, 20261226);
  const snap = async label => {
    if (!shots) return;
    await page.evaluate(async () => { window.paint = true; await pulse(1, 16); window.paint = false; });
    await page.screenshot({path: `${shots}/${name}-${label}.png`});
  };
  await page.goto(`${origin}/stringing.html`);
  await page.evaluate(async () => { for (let i = 0; i < 200 && document.querySelector('#stage').dataset.mode !== 'title'; i++) await pulse(1); });
  await snap('0-title');
  const stops = plan.method === 'walk' ? ['walk', 'run', 'sites', 'pull', 'result'] : ['run', 'sites', 'pull', 'result'];
  for (const [i, mode] of stops.entries()) {
    const ok = await page.evaluate(play, {plan, touch, until: mode, frames: 20000});
    assert.ok(ok, `${name}: ${mode} に着かない（${await page.evaluate(() => document.querySelector('#stage').dataset.mode)}）`);
    await page.evaluate(() => pulse(25));
    await snap(`${i + 1}-${mode}`);
  }
  const result = await page.evaluate(() => ({
    rank: document.querySelector('.stamp')?.textContent, text: document.querySelector('#panel').textContent,
    log: window.playLog
  }));
  assert.deepEqual(errors, [], `${name}: エラー`);
  assert.deepEqual(external, [], `${name}: 外部への通信はしない`);
  assert.deepEqual(result.log.hidden, [], `${name}: 隠れた操作`);
  await page.close();
  return result;
}

const careful = {method: 'walk', watch: true, sites: ['e', '2', 'p'], cruise: [45, 25],
  paths: [[[20, -70], [170, -70]], [[330, -110], [420, -110]], [[560, 110], [740, 110]]]};
const drone = {method: 'drone', sites: ['p'], cruise: [45, 20]};
const sloppy = {method: 'drone', sites: [], cruise: [50, 25], rushOnce: true};

(async () => {
  if (shots) mkdirSync(shots, {recursive: true});
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  try {
    const a = await run(browser, 'careful', careful);
    assert.match(a.text, /延線 完了/);
    assert.ok('SAB'.includes(a.rank), `丁寧に遊べば B 以上（${a.rank}）`);
    console.log(`careful（人力・E1→W2・防護あり）: ランク ${a.rank}`);
    const b = await run(browser, 'drone-phone', drone, {width: 390, height: 844, touch: true});
    assert.match(b.text, /延線 完了/);
    console.log(`drone-phone（ドローン・W1→E1・縦長タッチ）: ランク ${b.rank}`);
    const c = await run(browser, 'sloppy', sloppy);
    assert.match(c.text, /安全違反/);
    assert.match(c.text, /金車に引っかかった/);
    assert.ok('CD'.includes(c.rank) || c.rank === 'B', `雑に遊ぶと下がる（${c.rank}）`);
    console.log(`sloppy（防護なし・速すぎ）: ランク ${c.rank}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

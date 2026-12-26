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

/** ページ側: plan のとおりに遊ぶ。状態は画面の文字から読む。 */
async function play({plan, touch, until, frames}) {
  const $ = s => document.querySelector(s), stage = $('#stage'), log = window.playLog ??= {modes: [], hidden: [], did: {}};
  const text = s => $(s)?.textContent ?? '';
  const tap = el => {
    if (!el) throw new Error(`操作ボタンが見つからない: ${stage.dataset.mode} ${stage.dataset.phase}`);
    el.scrollIntoView({block: 'nearest'});
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!el.contains(hit)) log.hidden.push(`${stage.dataset.mode}: ${el.textContent}`);
    el.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1}));
  };
  const press = key => touch
    ? tap([...document.querySelectorAll('#hints button, #panel button')].find(b => b.dataset.key === key && !b.disabled))
    : dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}));
  const wind = () => Number(text('#wind').match(/[\d.]+/)?.[0] ?? 0);
  const neighbor = () => text('#panel').match(/隣の鉄塔: 「(.+?)」の状態/)?.[1];
  const waiting = () => /返事待ち/.test(text('#panel'));
  const RADIO = {'巻け': 'w', '止め': 'h', '緩め': 'l', 'よし': 'o'};
  /** 無線: 隣がその状態になるまで送り直す（聞き違えに気づいて言い直す）。 */
  const radio = async word => {
    for (let n = 0; n < 6 && neighbor() !== word; n++) {
      press(RADIO[word]);
      for (let i = 0; i < 80 && waiting(); i++) await pulse(1);
      await pulse(2);
      if (neighbor() !== word) log.misheard = (log.misheard ?? 0) + 1;
    }
  };
  const SHOWN = ['clamp_b', 'wire_a', 'cut', 'wire_b', 'clamp_a'];
  for (let i = 0, cool = 0, seen = ''; i < frames; i++) {
    const mode = stage.dataset.mode, phase = stage.dataset.phase, head = text('#panel h2');
    if (mode !== seen) { seen = mode; cool = 3; if (log.modes.at(-1) !== mode) log.modes.push(mode); }
    if (mode === until) return true;
    if (cool > 0) { cool--; await pulse(1); continue; }
    if (mode === 'title' || mode === 'card') { press('Enter'); cool = 3; }
    else if (mode === 'choose' && /工法/.test(head)) { press(plan.method === 'hanging' ? '1' : '2'); cool = 3; }
    else if (mode === 'choose' && /監視員/.test(head)) { press(plan.monitor ? '1' : '2'); cool = 3; }
    else if (mode === 'choose' && phase === 'rig') { press('1'); cool = 3; }
    else if (mode === 'choose' && phase === 'mount') { press(plan.mount); cool = 3; }
    else if (mode === 'safety' && !log.did.safety) {
      log.did.safety = true;
      for (const k of plan.safety) { press(k); await pulse(2); }
      press('Enter'); cool = 3;
    } else if (mode === 'release' && !log.did.release) {
      log.did.release = true;
      if (!plan.noWind) {
        await radio('巻け');
        press('ArrowUp');
        for (let n = 0; n < 600 && !/^0\.0/.test($('#panel .read')?.textContent ?? ''); n++) {
          if (neighbor() !== '巻け' && !waiting()) await radio('巻け');
          await pulse(1);
        }
        press('ArrowUp');
      }
      if (!plan.noStop) await radio('止め');
      press('Enter'); cool = 3;
    } else if (mode === 'sleeve') {
      if (/反転している/.test(text('#panel'))) { if (wind() <= 7) { press('f'); log.fixed = true; await pulse(4); } }
      else if (!log.did.sleeve) {
        log.did.sleeve = true;
        for (const a of plan.sleeve) {
          for (let n = 0; n < 400 && (/反転している/.test(text('#panel')) || wind() > 10); n++) {
            if (/反転している/.test(text('#panel')) && wind() <= 7) { press('f'); log.fixed = true; }
            await pulse(1);
          }
          const before = document.querySelectorAll('#panel ol.done li').length;
          for (let n = 0; n < 400 && document.querySelectorAll('#panel ol.done li').length === before; n++) {
            if (/反転している/.test(text('#panel'))) { if (wind() <= 7) { press('f'); log.fixed = true; } await pulse(1); continue; }
            if (wind() > 10) { await pulse(1); continue; }
            press(String(SHOWN.indexOf(a) + 1));
            await pulse(5);
          }
          await pulse(20);
        }
        log.did.sleeveDone = true;
      } else if (log.did.sleeveDone) { press('Enter'); await pulse(10); }
    } else if (mode === 'mount' && !log.did.mount) {
      log.did.mount = true;
      if (plan.counter === 'rope') { press('r'); await pulse(100); }
      await radio('緩め');
      // 突風がおさまるまで、決めた手段で防ぐ
      let wound = false, stopped = false;
      for (let n = 0; n < 1600 && !/突風がおさまった/.test(text('#toasts')) && stage.dataset.mode === 'mount'; n++) {
        const gusty = /突風/.test(text('#toasts'));
        if (plan.counter === 'wind_up' && gusty && !wound) { press('ArrowUp'); wound = true; }
        if (wound && Number(text('#panel .read').match(/[\d.]+/)?.[0]) >= 9.5 && /巻いています/.test(text('#panel'))) press('ArrowUp');
        if (plan.counter === 'stop' && gusty && !stopped) { press('s'); stopped = true; }
        await pulse(1);
      }
      if (stage.dataset.mode !== 'mount') continue;
      if (stopped) { for (let n = 0; n < 200 && /作業中止中/.test(text('#panel')); n++) { press('s'); await pulse(10); } }
      await radio('緩め');
      press('Enter'); await pulse(30);
      if (!plan.skipOk) await radio('よし');
      press('Enter'); cool = 3;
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
  for (const [i, mode] of (plan.stops ?? ['safety', 'release', 'sleeve', 'mount', 'result']).entries()) {
    const ok = await page.evaluate(play, {plan, touch, until: mode, frames: 30000});
    assert.ok(ok, `${name}: ${mode} に着かない（${await page.evaluate(() => document.querySelector('#stage').dataset.mode)}）`);
    await page.evaluate(() => pulse(12));
    await snap(`${i + 1}-${mode}`);
  }
  const result = await page.evaluate(() => ({
    rank: document.querySelector('.stamp')?.textContent, text: document.querySelector('#panel').textContent, log: window.playLog
  }));
  assert.deepEqual(errors, [], `${name}: エラー`);
  assert.deepEqual(external, [], `${name}: 外部への通信はしない`);
  assert.deepEqual(result.log.hidden, [], `${name}: 隠れた操作`);
  await page.close();
  return result;
}

const ORDER = ['cut', 'clamp_a', 'wire_a', 'clamp_b', 'wire_b'];
const careful = {method: 'hanging', monitor: true, safety: ['1', 'k', 'g'], sleeve: ORDER, mount: '1', counter: 'rope'};
const phone = {method: 'sheave', monitor: false, safety: ['1', 'k', 'g'], sleeve: ORDER, mount: '1', counter: 'stop'};
const windup = {method: 'hanging', monitor: false, safety: ['1', 'k', 'g'], sleeve: ORDER, mount: '1', counter: 'wind_up'};
const sloppy = {method: 'hanging', monitor: false, safety: ['1', 'g'], sleeve: ORDER, mount: '2', counter: 'none',
  stops: ['safety', 'release', 'sleeve', 'mount', 'result']};

(async () => {
  if (shots) mkdirSync(shots, {recursive: true});
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  try {
    const a = await run(browser, 'careful', careful);
    assert.match(a.text, /張替の準備 完了/);
    assert.ok('SA'.includes(a.rank), `丁寧に遊べば A 以上（${a.rank}）${a.text}`);
    assert.ok(a.log.fixed, '吊金車の反転を直した');
    console.log(`careful（吊金工法・監視員・振れ止めロープ）: ランク ${a.rank}、無線の言い直し ${a.log.misheard ?? 0}回`);
    const b = await run(browser, 'phone', phone, {width: 390, height: 844, touch: true});
    assert.match(b.text, /張替の準備 完了/);
    console.log(`phone（延線金車工法・作業中止・縦長タッチ）: ランク ${b.rank}`);
    const c = await run(browser, 'windup', windup);
    assert.match(c.text, /張替の準備 完了/);
    console.log(`windup（巻き取りで防ぐ）: ランク ${c.rank}`);
    const d = await run(browser, 'sloppy', sloppy);
    assert.match(d.text, /事故で工事中止/);
    assert.match(d.text, /地絡/);
    assert.match(d.text, /検電の前に/);
    assert.equal(d.rank, 'D');
    console.log(`sloppy（検電なし・ポスト元・防がない）: ランク ${d.rank}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

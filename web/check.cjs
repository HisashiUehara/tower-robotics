// ブラウザ通しテスト。画面に出ている文字とボタンだけを見て、タイトルから精算まで遊ぶ。
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const origin = process.env.TOWER_URL || 'http://127.0.0.1:4173';
const shots = process.env.TOWER_SCREENSHOTS;
const {chromium} = require(process.env.TOWER_PLAYWRIGHT || 'playwright-core');

/** ページ側: 時計を手で進め、描画は撮影のときだけ行う（ソフトウェアGLでも1分以内に終わる）。 */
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
  for (const name of ['drawElements', 'drawArrays']) {
    const draw = WebGL2RenderingContext.prototype[name];
    WebGL2RenderingContext.prototype[name] = function (...a) { if (window.paint) draw.apply(this, a); };
  }
}

/** ページ側: 注意深い初見プレイヤー。until の工程に入るか、frames を使い切るまで遊ぶ。 */
async function playUntil({until, touch, frames, careful}) {
  const $ = s => document.querySelector(s), stage = $('#stage'), log = window.playLog ??= {modes: [], stopped: 0, resumed: 0, rejected: 0, fixed: 0, hidden: []};
  const tap = el => {
    if (!el) throw new Error(`操作ボタンが見つからない: ${stage.dataset.mode}`);
    el.scrollIntoView({block: 'nearest'}); // 送れば見える位置なら、指で送ったとみなす
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!el.contains(hit)) log.hidden.push(`${stage.dataset.mode}: ${el.textContent}`);
    for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, {bubbles: true}));
    el.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1}));
  };
  const names = {ArrowLeft: '左', ArrowRight: '右', ArrowUp: '上', ArrowDown: '下'};
  const press = key => touch
    ? tap(names[key] ? $(`#hints [aria-label="${names[key]}"]`) : [...document.querySelectorAll('button')].find(b => b.dataset.key === key))
    : ['keydown', 'keyup'].forEach(type => dispatchEvent(new KeyboardEvent(type, {key, cancelable: true})));
  for (let i = 0, cool = 0, seen = ''; i < frames; i++) {
    const mode = stage.dataset.mode, now = !!$('.gauge.now');
    if (mode !== seen) { seen = mode; cool = 4; if (log.modes.at(-1) !== mode) log.modes.push(mode); }
    if (mode === until) return true;
    const alert = $('#alert'), tone = alert.hidden ? '' : alert.dataset.tone;
    if (careful && (tone === 'bad' || tone === 'ok')) { log[tone === 'bad' ? 'stopped' : 'resumed']++; press('s'); await pulse(2); continue; }
    if (cool > 0) cool--;
    else if (['menu', 'tutorial', 'found_check'].includes(mode) ||
      mode === 'inspect' && $('#hints button[data-key="Enter"]')) { press('Enter'); cool = 4; }
    else if (mode === 'found') {
      const [dx, dy] = $('.read').textContent.replaceAll('−', '-').match(/[-+][\d.]+/g).map(v => Math.round(v));
      for (let k = Math.abs(dx); careful && k > 0; k--) press(dx > 0 ? 'ArrowLeft' : 'ArrowRight');
      for (let k = Math.abs(dy); careful && k > 0; k--) press(dy > 0 ? 'ArrowDown' : 'ArrowUp');
      await pulse(30);
      press('Enter'); cool = 4;
    } else if (mode === 'order') { press((careful ? '123' : '312')[document.querySelectorAll('.chosen').length] ?? '1'); cool = 2; }
    else if (mode === 'check') {
      const [want, have] = [...document.querySelectorAll('dd')].map(e => e.textContent), reject = careful && want !== have;
      if (reject) log.rejected++;
      press(reject ? 'x' : 'Enter'); cool = 4;
    } else if (['swing', 'aim', 'torque'].includes(mode)) { if (now || !careful && i % 11 === 0) { press('Enter'); cool = 5; } }
    else if (mode === 'marks') {
      const miss = careful && $('.bolt:not(.marked)');
      if (miss) { tap(miss); log.fixed++; await pulse(40); } else press(' ');
      cool = 4;
    }
    await pulse(1, mode === 'idle' || mode === 'banner' ? 100 : 33);
  }
  return false;
}

async function open(browser, name, options, seed, url = origin) {
  const page = await browser.newPage(options), errors = [], external = [];
  page.setDefaultTimeout(20000);
  page.on('request', r => { if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(harness, seed);
  const snap = async label => {
    if (!shots) return;
    await page.evaluate(async () => {
      window.paint = true;
      await pulse(1, 16);
      const gl = document.querySelector('#scene').getContext('webgl2');
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); // GPU側の描画が終わるのを待つ
      window.paint = false;
    });
    await page.waitForTimeout(100);
    await page.screenshot({path: `${shots}/${name}-${label}.png`});
  };
  const reach = mode => page.evaluate(async mode => {
    const end = performance.now() + 15000, now = () => document.querySelector('#stage').dataset.mode;
    while (now() !== mode && performance.now() < end) await pulse(1);
    if (now() !== mode) throw new Error(`${mode} に着かない（${now()}）`);
  }, mode);
  const boot = async () => { await page.goto(url); await reach('menu'); };
  const close = async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, [], '外部への通信はしない');
    await page.close();
  };
  return {page, snap, boot, reach, close, mode: () => page.evaluate(() => document.querySelector('#stage').dataset.mode)};
}

async function fullRun(browser, name, width, height, touch = true) {
  const options = {viewport: {width, height}, hasTouch: touch, isMobile: touch};
  const t = await open(browser, name, options, 1234567), {page, snap} = t;
  await t.boot();
  const go = (until, frames = 2500) => page.evaluate(playUntil, {until, touch, frames, careful: true}).then(ok => assert(ok, `${name}: ${until} に着かない`));
  const settle = n => page.evaluate(n => pulse(n), n);
  await settle(20);
  await snap('1-title');
  // 工程が変わるたびに、少し進めてから撮る
  for (const mode of ['tutorial', 'found', 'found_check', 'banner', 'order', 'idle', 'swing', 'aim', 'check', 'torque', 'marks', 'inspect', 'result']) {
    await go(mode);
    await settle({idle: 110, inspect: 70, result: 90}[mode] ?? 8);
    await snap(mode);
    const overflow = await page.evaluate(() => [...document.querySelectorAll('#panel:not([hidden]), #hints, #top, #left')].filter(e => {
      const r = e.getBoundingClientRect();
      return r.width && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1);
    }).map(e => e.id));
    assert.deepEqual(overflow, [], `${name} ${mode}: 画面からはみ出し`);
    const covered = await page.evaluate(() => {
      const panel = document.querySelector('#panel:not([hidden])')?.getBoundingClientRect(), hints = document.querySelector('#hints').getBoundingClientRect();
      return panel && hints.height ? Math.round(panel.bottom - hints.top) : 0;
    });
    assert(covered <= 0, `${name} ${mode}: パネルが操作欄に ${covered}px 重なる`);
    if (mode === 'marks') assert(await page.locator('.bolt').last().evaluate(e => {
      e.scrollIntoView({block: 'nearest'});
      const r = e.getBoundingClientRect(), ok = e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      e.closest('#panel').scrollTop = 0;
      return ok;
    }), `${name}: 最後のボルトまで送って押せる`);
  }
  const log = await page.evaluate(() => window.playLog);
  assert(log.stopped > 0 && log.resumed > 0, '強風で作業中止・再開');
  assert(log.rejected > 0, '取り違えた部材を差し戻し');
  assert(log.fixed > 0, '合いマークのないボルトを締め直し');
  assert.deepEqual(log.hidden, [], '他の要素に隠れて押せないボタンがない');
  const bill = await page.locator('table[aria-label=支払明細]').innerText();
  for (const word of ['取付間違い', '締め忘れ', '安全違反', '基礎の是正']) assert(!bill.includes(word), bill);
  assert.match(await page.locator('.stamp').innerText(), /[SA]/);
  await page.evaluate(() => pulse(5));
  if (touch) await page.locator('#hints .primary').tap(); else await page.keyboard.press('Enter');
  await settle(3);
  assert.equal(await t.mode(), 'menu');
  assert.match(await page.locator('.best').innerText(), /最高評価: [SA]（1回完工）/);
  await t.close();
  console.log(`${name}: 通しプレイ OK`);
}

/** 小さいスマホでも、合いマーク点検中の強風を見て中止・再開できる。 */
async function shortPhoneWind(browser) {
  // この試験だけ、点検中の風速を制御する。配布ビルドにはテスト用入口を設けない。
  const {createServer} = await import('vite');
  const server = await createServer({
    root: __dirname, configFile: false, server: {host: '127.0.0.1', port: 0},
    plugins: [{name: 'marks-wind-fixture', enforce: 'pre',
      transform(source, id) {
        if (id !== path.join(__dirname, 'model.mjs')) return;
        return source.replace('  speed(t) {', `  speed(t) {
          if (document.querySelector('#stage')?.dataset.mode === 'marks' && window.testWind !== undefined) return window.testWind;`);
      }}]
  });
  try {
    await server.listen();
    await playShortPhoneWind(browser, server.resolvedUrls.local[0]);
  } finally { await server.close(); }
}

async function playShortPhoneWind(browser, url) {
  const t = await open(browser, 'short-phone', {viewport: {width: 360, height: 600}, hasTouch: true, isMobile: true}, 1234567, url), {page} = t;
  await t.boot();
  assert(await page.evaluate(playUntil, {until: 'marks', touch: true, frames: 4500, careful: true}));
  const wind = tone => page.evaluate(async tone => {
    const alert = document.querySelector('#alert');
    for (let i = 0; i < 1200; i++) {
      if (!alert.hidden && alert.dataset.tone === tone) return;
      await pulse(1, 100);
    }
    throw new Error(`風の表示が変わらない: ${tone}`);
  }, tone);
  const tapAt = async selector => {
    const box = await page.locator(selector).boundingBox();
    assert(box, selector);
    const {x, y, width, height} = box;
    assert(y >= 0 && y + height <= 600 && x >= 0 && x + width <= 360, `${selector}: ${JSON.stringify(box)}`);
    const cx = x + width / 2, cy = y + height / 2;
    assert(await page.evaluate(({selector, cx, cy}) => document.querySelector(selector).contains(document.elementFromPoint(cx, cy)), {selector, cx, cy}), `${selector}: タップできない`);
    await page.touchscreen.tap(cx, cy);
    await page.evaluate(() => pulse(3));
  };
  await page.evaluate(() => { window.testWind = 12; });
  await wind('bad');
  await tapAt('#alert');
  assert(await page.locator('#stopped').isVisible(), '強風で中止');
  await page.evaluate(() => { window.testWind = 4; });
  await wind('ok');
  await tapAt('#alert');
  assert(await page.locator('#stopped').isHidden(), '風が収まったら再開');
  // 実際の指のスワイプで、点検欄の最後のボルトまでたどり着けること。
  const panel = page.locator('#panel');
  const b = await panel.boundingBox();
  assert(b.height > 110);
  const cdp = await page.context().newCDPSession(page);
  const x = b.x + b.width / 2, y = Math.floor(b.y + b.height - 15);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: type === 'touchEnd' ? [] : [{x, y}]});
  for (let i = 0; i < 3; i++) {
    await touch('touchStart', y);
    for (let d = 10; d <= 100; d += 10) {
      await touch('touchMove', y - d);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', y - 100);
    await page.waitForTimeout(280);
  }
  await tapAt('.faces > :last-child .bolt:last-child');
  await page.evaluate(() => pulse(40));
  assert(await page.locator('.faces > :last-child .bolt:last-child').evaluate(e => e.classList.contains('sel')), '最後のボルトを選べる');
  await tapAt('#hints button[data-key=" "]');
  await t.reach('inspect');
  await t.close();
  console.log('short-phone: 強風の中止・再開、最後のボルト、完了検査への遷移 OK');
}

/** 雑に遊ぶと、失敗が請求書に載る。 */
async function sloppyRun(browser) {
  const t = await open(browser, 'sloppy', {viewport: {width: 1024, height: 640}}, 77);
  await t.boot();
  assert(await t.page.evaluate(playUntil, {until: 'result', touch: false, frames: 9000, careful: false}));
  await t.page.evaluate(() => pulse(90));
  await t.snap('result');
  const bill = await t.page.locator('table[aria-label=支払明細]').innerText();
  for (const word of ['基礎の是正', '取付間違い', '締め忘れ', '強風']) assert(bill.includes(word), `${word}: ${bill}`);
  // 明細が長くても、横向きのスマホで支払額が見えていること
  await t.page.setViewportSize({width: 640, height: 360});
  await t.page.evaluate(() => pulse(3));
  await t.snap('result-landscape');
  const [total, hints] = await Promise.all(['.bill tfoot td', '#hints'].map(s => t.page.locator(s).boundingBox()));
  assert(total.y >= 0 && total.y + total.height <= hints.y, `支払額が隠れる: ${JSON.stringify({total, hints})}`);
  await t.close();
  console.log('sloppy: 失敗が精算に反映、横向きでも支払額が見える OK');
}

/** 横向きの小型画面で、最後のボルトと控除後の支払額を読める。 */
async function landscapeRun(browser) {
  const t = await open(browser, 'landscape', {viewport: {width: 667, height: 375}, hasTouch: true, isMobile: true}, 77), {page} = t;
  await t.boot();
  const go = until => page.evaluate(playUntil, {until, touch: false, frames: 9000, careful: false}).then(ok => assert(ok, until));
  const inView = selector => page.evaluate(selector => {
    const el = document.querySelector(selector); if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }, selector);
  const cdp = await page.context().newCDPSession(page);
  const swipe = async down => {
    const b = await page.locator('#panel').boundingBox(), x = Math.round(b.x + b.width / 3);
    const hi = Math.max(0, Math.round(b.y)) + 22, lo = Math.min(285, Math.round(b.y + b.height)) - 18;
    const from = down ? lo : hi, to = down ? hi : lo;
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: type === 'touchEnd' ? [] : [{x, y}]});
    await touch('touchStart', from);
    for (let n = 1; n <= 10; n++) {
      await touch('touchMove', from + (to - from) * n / 10);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', to);
    await page.waitForTimeout(210);
  };
  const reveal = async selector => {
    for (let i = 0; i < 6 && !await inView(selector); i++) await swipe(true);
    assert(await inView(selector), `${selector}: スワイプしても表示されない`);
  };
  const tap = async selector => {
    assert(await inView(selector), `${selector}: タップできない`);
    const b = await page.locator(selector).first().boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await page.evaluate(() => pulse(40));
  };
  await go('marks');
  await page.evaluate(() => pulse(8));
  const last = '.faces > :last-child .bolt:last-child';
  await reveal(last);
  assert.match(await page.locator(last).innerText(), /D4-b-上/);
  await tap(last);
  assert(await page.locator(`${last}.sel`).count(), '最後のボルトを選べる');
  for (let i = 0; i < 6 && !await inView('.bolt:not(.marked)'); i++) await swipe(false);
  const firstMissing = '.bolt:not(.marked)';
  await reveal(firstMissing);
  const missing = await page.locator(firstMissing).first().innerText();
  await tap(firstMissing);
  assert.match(await page.getByRole('button', {name: `${missing} マークあり`, exact: true}).getAttribute('class'), /marked/);
  await go('result');
  await page.evaluate(() => pulse(90));
  const bill = await page.locator('table[aria-label=支払明細]').innerText();
  for (const word of ['基礎の是正', '取付間違い', '締め忘れ', '強風']) assert(bill.includes(word), bill);
  await reveal('.bill tfoot');
  assert.match(await page.locator('.bill tfoot').innerText(), /お支払い\s+[\d,]+ 円/);
  await tap('#hints .primary');
  assert.equal(await t.mode(), 'menu');
  await t.close();
  console.log('landscape: 最後のボルト・締め直し、控除後の合計、タイトルへ戻る OK');
}

/** 実際のマウスとキーで、視点・一時停止・中断・音の切り替えを確かめる。 */
async function controls(browser) {
  const t = await open(browser, 'controls', {viewport: {width: 1440, height: 900}}, 5), {page} = t, settle = n => page.evaluate(n => pulse(n), n);
  // Content-Encoding を付けないサーバー（GitHub Pages など）でも、付けるサーバー（Vite）でも読めること
  const raw = await readFile(path.join(__dirname, 'site.scene.gz'));
  await page.route(/site\.scene.*\.gz/, r => r.fulfill({body: raw, contentType: 'application/gzip'}));
  await t.boot();
  await page.locator('.menu').click();
  await settle(3);
  assert.equal(await t.mode(), 'tutorial');
  await page.keyboard.press('Escape');
  await t.reach('found');
  await page.getByRole('button', {name: '一時停止'}).click();
  await settle(3);
  assert.equal(await t.mode(), 'pause');
  const clock = () => page.locator('#clock').innerText(), before = await clock();
  await settle(60);
  assert.equal(await clock(), before, '一時停止中は時計が止まる');
  await page.getByRole('button', {name: '続ける'}).click();
  await settle(3);
  assert.equal(await t.mode(), 'found');
  const readX = async () => { await settle(40); return parseFloat((await page.locator('.read').innerText()).replace('−', '-').slice(2)); };
  const x0 = await readX();
  await page.getByRole('button', {name: '右', exact: true}).click();
  assert(Math.abs(await readX() - x0 - 1) < .7, 'ボタン1回で1mm');
  await page.mouse.move(700, 450);
  await page.mouse.down();
  await page.mouse.move(400, 380, {steps: 4});
  await page.mouse.up();
  await page.mouse.wheel(0, 300);
  await settle(20);
  await t.snap('orbit');
  await page.keyboard.press('m');
  assert.equal(await page.locator('#mute').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await settle(2);
  await page.keyboard.press('Enter');
  await settle(3);
  assert.equal(await t.mode(), 'menu', '一時停止から工事をやめられる');
  await t.close();
  console.log('controls: 視点・一時停止・中断 OK');
}

module.exports = {harness, playUntil};

if (require.main === module) (async () => {
  if (shots) mkdirSync(shots, {recursive: true});
  const args = process.env.TOWER_SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({executablePath: process.env.TOWER_CHROMIUM || undefined, headless: true, args});
  try {
    const results = await Promise.allSettled(process.env.TOWER_LANDSCAPE_ONLY ? [landscapeRun(browser)] : process.env.TOWER_SHORT_PHONE_ONLY ? [shortPhoneWind(browser)] : [fullRun(browser, 'desktop', 1280, 720, false), fullRun(browser, 'mobile', 390, 844), fullRun(browser, 'mobile-landscape', 640, 360), sloppyRun(browser), controls(browser), shortPhoneWind(browser), landscapeRun(browser)]);
    for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
  } finally { await browser.close(); }
})();

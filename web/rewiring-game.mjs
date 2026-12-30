// 張替の縦切り版（ブラウザ版）── 作り直し（決定34〜40、docs/PLAN.md の D-11）。
// 現場と工法を選ぶ → 見せる工程（検電・接地／仕掛け準備／吊金車の展開）→ ③巻き取り（直接操作）・クランプ解体 →
// ④スリーブの処理（強風の判断・吊金車を戻す直接操作）→ ⑤延線金車（2L 接近の判断・「よし」の合図）→ 精算。
// 画面には「次にやること」を常に1つ大きく出す。ルールは rewiring-model.mjs（PC版と一致）、工程の定義は flow.json。
import flow from '../assets/stages/rewiring/flow.json';
import baseStage from '../assets/stages/rewiring/one_span.json';
import towerSpec from '../assets/stages/towers/standard_50m.json';
import {crewKey} from './orbit-camera.mjs';
import {HoldButton, Labels, NextBanner, decisionCard, h, meter, windStrip} from './flow-ui.mjs';
import {loadCrew} from './crew3d.mjs';
import {RewiringCrew} from './rewiring-crew.mjs';
import {Job, Line, byId, gust, withLive} from './rewiring-model.mjs';
import {LINE_LOOK, RewiringView} from './rewiring-view.mjs';
import {Sfx} from './sound.mjs';
import {TOOL_NAMES, loadTools} from './tools3d.mjs';

const KEYCAP = {Enter: 'Enter', Escape: 'Esc', ' ': 'Space', ArrowUp: '↑'};
const KEYS = /^(Enter|Escape|ArrowUp|[ 1-8rfmqvntu])$/;
const SEE_STEPS = ['safety', 'pilot', 'deploy', 'rig', 'release', 'sleeve', 'mount', 'barrier']; // 見学モード（?see=工程）で選べる工程
// どちらの回線が活線か（決定53）: ステージ JSON の circuits[].live。URL の live=1L|2L で変えられる（作業する回線と風の向きも一緒に移る）
const LIVE = new URLSearchParams(location.search).get('live');
const stage = LIVE && LIVE !== baseStage.circuits.find(c => c.live).id ? withLive(baseStage, LIVE) : baseStage;
const SWAPPED = stage !== baseStage;
/** 画面の文字は 1L を止めて 2L が送電中の形で書いてある。活線を入れ替えたら 1L と 2L を入れ替えて出す。 */
function swapCircuits(root) {
  const done = new WeakMap(), swap = node => {
    if (done.get(node) === node.data || !/[12]L/.test(node.data)) return;
    node.data = node.data.replace(/[12]L/g, m => (m === '1L' ? '2L' : '1L'));
    done.set(node, node.data);
  };
  const walk = el => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) swap(n); };
  walk(root);
  new MutationObserver(list => { for (const m of list) m.type === 'characterData' ? swap(m.target) : m.addedNodes.forEach(n => n.nodeType === 3 ? swap(n) : n.nodeType === 1 && walk(n)); })
    .observe(root, {subtree: true, childList: true, characterData: true});
}
const STORE = 'tower-rewiring2';
const PHASES = [['plan', '現場と工法'], ['safety', '検電・接地'], ['pilot', 'パイロットロープ'], ['deploy', '吊金車の展開'], ['rig', '仕掛け準備'], ['release', '巻き取り・クランプ解体'],
  ['sleeve', 'スリーブの処理'], ['mount', '延線金車に入れる'], ['result', '完了確認・精算']];
const LEGEND = ['target', 'live', 'messenger', 'tow', 'pilot', 'wire', 'rope', 'moveRope', 'lanyard', 'earth'];

class Abort extends Error {}
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } };
const save = patch => { try { localStorage.setItem(STORE, JSON.stringify({...load(), ...patch})); } catch { /* 保存できなくても遊べる */ } };
const yen = n => `${Math.round(n).toLocaleString('ja-JP')}円`;
const clock = min => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const kN = n => `${(n / 1000).toFixed(1)} kN`;
const step = id => flow.steps.find(s => s.id === id);
const choice = (key, label, small) => h('button.choice', {'data-key': key}, h('kbd', KEYCAP[key] ?? key.toUpperCase()), h('span', h('b', label), small ? h('small', small) : null));

class RewiringGame {
  time = 0; paused = false; keyWaiter = null; sleepers = []; update = null; job = null;

  constructor(stageEl, tools, crew) {
    this.line = new Line(stage, towerSpec);
    this.view = new RewiringView(document.getElementById('scene'), this.line, tools);
    this.rc = new RewiringCrew(this.view, crew, tools.detector(), stageEl.querySelector('#crewtags'));
    this.sfx = new Sfx(load().muted ?? false);
    this.$ = Object.fromEntries([...stageEl.querySelectorAll('[id]')].map(el => [el.id, el]));
    this.stageEl = stageEl;
    this.banner = new NextBanner(this.$.next);
    this.labels = new Labels(this.$.labels, this.view.camera, load().labels ?? [], labels => save({labels}));
    this.hold = new HoldButton('巻く', 'ArrowUp');
    this.steps = PHASES.map(([, name]) => h('li', name));
    this.$.steps.append(...this.steps);
    this.$.legend.append(...LEGEND.map(id => h('li', h('i', {style: `background:#${LINE_LOOK[id].color.toString(16).padStart(6, '0')}`}), LINE_LOOK[id].name)));
    this.#input(stageEl);
    if (SWAPPED) swapCircuits(stageEl);
    this.liveId = stage.circuits.find(c => c.live).id;
    window.rewiring = this; // ブラウザ通しテストが状態を読む
  }

  #input(stageEl) {
    // Shift+数字: 作業員（1 = A … 5 = E）の手元を追いかけて映す。V で元の視点（orbit-camera.mjs）
    addEventListener('keydown', e => {
      const n = crewKey(e);
      if (!n || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      this.followCrew(n);
    });
    addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if ((key === 'Enter' || key === ' ') && document.activeElement?.matches('button:focus-visible')) return;
      if (!KEYS.test(key)) return;
      e.preventDefault();
      if (key === 'ArrowUp') { this.hold.on(e); return; }
      if (!e.repeat) this.press(key);
    });
    addEventListener('keyup', e => { if (e.key === 'ArrowUp') this.hold.off(); });
    stageEl.addEventListener('click', e => {
      const b = e.target.closest('button[data-key]');
      if (b && !b.disabled) { this.press(b.dataset.key); if (e.detail) b.blur(); }
    });
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => this.sfx.unlock(), {capture: true});
    this.$.mute.onclick = () => this.toggleMute();
    this.#showMute();
  }

  // ---------------------------------------------------------------- 時間と入力
  frame = now => {
    const dt = clamp((now - (this.last ?? now)) / 1000, 0, .1);
    this.last = now;
    if (!this.paused) {
      this.time += dt;
      this.update?.(dt);
      for (const s of this.sleepers.filter(s => this.time >= s.at)) { this.sleepers.splice(this.sleepers.indexOf(s), 1); s.res(); }
    }
    this.#status();
    this.rc.flipBlock = this.flipBlock;
    this.rc.job = this.job;
    this.#gates(dt);
    const s = this.job ? {...this.look(dt), crew: true, earth: this.rc.flags.earth, rope: this.rc.flags.rope, cart: this.rc.cartAt(),
      lanyards: this.rc.lanyards(), moveRopes: this.rc.moveRopes()} : null;
    this.rc.update(this.paused ? 0 : dt, this.view.camera, s);
    if (!this.paused) this.#watchZone();
    if (this.follow) { const f = this.rc.focusOf(this.follow); if (f) this.view.focus({target: f}); }
    if (s) this.view.draw(s);
    this.view.render(dt);
    this.labels.update();
    requestAnimationFrame(this.frame);
  };

  /** 昇塔防止装置の扉（決定54）: ルールの鍵の状態に合わせて、なめらかに開け閉めする。 */
  #gates(dt) {
    const g = this.view.gear;
    for (const k of [0, 1]) {
      const want = this.job ? (this.job.anti_climb[k] === 'open' ? 1 : 0) : (k === 1 ? 1 : 0), now = g.gateOpen(k);
      if (now !== want) g.setGate(k, now + Math.sign(want - now) * Math.min(Math.abs(want - now), dt * 1.5));
    }
  }

  /** 活線側の区域（決定53）: 塔の上の作業員が遮断板を越えたら、警報を出して事故にする。 */
  #watchZone() {
    const j = this.job;
    if (!j || j.over) return;
    for (const [id, m] of Object.entries(this.rc.crew.members)) {
      if (!m.w.root.visible || !m.pos) continue;
      const towers = this.line.site.towers, t = towers.reduce((a, b) => Math.hypot(b.x - m.pos.x, b.y - m.pos.y) < Math.hypot(a.x - m.pos.x, a.y - m.pos.y) ? b : a);
      const local = [m.pos.y - t.y, t.x - m.pos.x, m.pos.z - this.line.site.ground(t.x, t.y)]; // 鉄塔の座標（x = 腕金の向き）
      if (!this.line.inLiveZone(local)) continue;
      j.trespass(`作業員 ${id}`);
      for (const [, kind, text] of j.log.slice(-2)) this.#event(kind, text);
      this.trespasser = id;
      this.finishWait('accident');
      return;
    }
  }

  /** 作業員 n（1 = A … 5 = E）の手元（右手）。見えていなければ null。 */
  crewHand(n) {
    const m = this.rc.crew.members['ABCDE'[n - 1]];
    if (!m || !m.w.root.visible) return null;
    const p = m.w.boneWorld('hand right');
    return [p.x, p.y, p.z];
  }

  followCrew(n) {
    if (!this.crewHand(n)) return;
    this.view.followCrew(() => this.crewHand(n));
    this.following = n;
  }

  sleep(sec) { return new Promise((res, rej) => this.sleepers.push({at: this.time + sec, res, rej})); }

  press(key) {
    if (key === 'm') return this.toggleMute();
    if (key === 'v') return this.view.resetUser();
    if (key === 'Escape' && !['title', 'result'].includes(this.mode)) return this.togglePause();
    if (this.paused) { if (key === 'q') this.abort(); return; }
    this.onKey?.(key);
    if (this.keyWaiter?.keys.includes(key)) { const w = this.keyWaiter; this.keyWaiter = null; w.res(key); }
  }

  key(keys) { return new Promise((res, rej) => { this.keyWaiter = {keys, res, rej}; }); }

  /** 待っている key() を、画面の外から終わらせる（工程の終わり・事故）。 */
  finishWait(value) { if (this.keyWaiter) { const w = this.keyWaiter; this.keyWaiter = null; w.res(value); } }

  abort() {
    this.paused = false;
    this.$.pausebox.hidden = true;
    this.stageEl.classList.remove('paused');
    const err = new Abort();
    this.keyWaiter?.rej(err); this.keyWaiter = null;
    for (const s of this.sleepers.splice(0)) s.rej(err);
    this.update = null; this.onKey = null;
  }

  togglePause() {
    this.paused = !this.paused;
    this.$.pausebox.hidden = !this.paused;
    this.stageEl.classList.toggle('paused', this.paused);
  }

  toggleMute() { this.sfx.muted = !this.sfx.muted; save({muted: this.sfx.muted}); this.#showMute(); }

  #showMute() {
    this.$.mute.setAttribute('aria-pressed', String(this.sfx.muted));
    this.$.mute.lastChild.textContent = this.sfx.muted ? '音 切' : '音 入';
  }

  // ---------------------------------------------------------------- 画面
  setMode(mode, phase = this.phase) {
    if (['result', 'title'].includes(mode)) this.$.toasts.replaceChildren();
    this.mode = mode; this.phase = phase;
    this.stageEl.dataset.mode = mode;
    this.stageEl.dataset.phase = phase ?? '';
    this.view.shift = ['show', 'deploy', 'release', 'sleeve', 'mount'].includes(mode) && innerWidth > innerHeight ? .17 : 0;
    if (['deploy', 'release', 'sleeve', 'mount', 'result'].includes(mode)) this.labels.clear();
  }

  panel(cls, ...children) {
    const p = this.$.panel;
    p.hidden = !cls;
    p.className = `panel ${cls ?? ''}`;
    p.replaceChildren(...children.flat().filter(Boolean));
    return p;
  }

  hints(list) {
    this.$.hints.replaceChildren(...list.filter(Boolean).map(([key, label]) =>
      h(`button${key === 'Enter' ? '.primary' : ''}`, {'data-key': key}, h('kbd', KEYCAP[key] ?? key.toUpperCase()), label)));
  }

  toast(text, tone = 'ink', sec = 3.5) {
    const el = h('p', {'data-tone': tone}, text);
    this.$.toasts.append(el);
    while (this.$.toasts.children.length > 3) this.$.toasts.firstChild.remove();
    setTimeout(() => el.remove(), sec * 1000);
  }

  decide(card) {
    this.$.decide.replaceChildren(...(card ? [card.el] : []));
    this.$.decide.hidden = !card;
  }

  #status() {
    const playing = this.job && !['title', 'result'].includes(this.mode);
    this.stageEl.classList.toggle('playing', Boolean(playing));
    if (!playing) return;
    const cur = PHASES.findIndex(([id]) => id === this.phase), c = stage.contract, j = this.job;
    this.$.phase.textContent = cur >= 0 ? PHASES[cur][1] : '';
    this.$.clock.textContent = `工期 ${clock(j.st.minutes)} / ${clock(c.deadline_min)}`;
    this.$.clock.dataset.tone = j.st.minutes > c.deadline_min ? 'bad' : 'ink';
    const w = j.wind(), stop = stage.wind.stop;
    this.$.wind.textContent = `風速 ${(Math.ceil(w * 10 - 1e-9) / 10).toFixed(1)} m/s`; // 切り上げ: 表示が 7.0 なら本当に 7 以下
    this.$.windbox.dataset.tone = w > stop ? 'bad' : w > stop - 2 ? 'warn' : 'ok';
    this.$.windbar.style.width = `${Math.min(w, 25) / 25 * 100}%`;
    this.steps.forEach((el, i) => {
      el.className = i === cur ? 'now' : i < cur ? 'done' : '';
      el.hidden = ['pilot', 'deploy'].includes(PHASES[i][0]) && j.st.method !== 'hanging';
    });
  }

  /** 3D表示に渡す、今の様子。吊金車の反転は角度を少しずつ動かす。 */
  look(dt) {
    const j = this.job;
    this.flipAngle ??= this.view.blocks.map(() => 0);
    this.flipAngle.forEach((a, b) => {
      const want = b === this.flipBlock && (j.flipped || j.st.left_flipped) ? Math.PI : 0;
      this.flipAngle[b] += clamp(want - a, -4 * dt, 4 * dt);
    });
    this.leverTurn = (this.leverTurn ?? 0) + j.speed * dt * .0015;
    return {job: j, k: this.showK ?? 1, flipAngle: this.flipAngle, leverTurn: this.leverTurn, placed: j.placed(), deployed: j.deployed};
  }

  // ---------------------------------------------------------------- 流れ
  async run() {
    requestAnimationFrame(this.frame);
    const see = new URLSearchParams(location.search);
    if (see.has('see')) { try { await this.see(see); } catch (e) { if (!(e instanceof Abort)) throw e; } }
    for (;;) {
      await this.title();
      try { await this.play(); } catch (e) { if (!(e instanceof Abort)) throw e; }
    }
  }

  async title() {
    this.job = null; this.flipAngle = null; this.follow = null;
    this.rc.crew.clear();
    this.decide(null);
    this.setMode('title', null);
    this.banner.set('');
    this.view.overview();
    this.view.setLines([]);
    this.view.setPlace('field', false);
    const best = load().best;
    this.panel('title',
      h('h1', '既設線の張替'),
      h('p.sub', '1径間（鉄塔2基）。1L を止めて上相の電線を「延線できる状態」にする。2L は送電中'),
      ...stage.places.map((p, i) => h('button.menu', {'data-key': String(i + 1)}, h('b', `現場 ${i + 1}: ${p.name}`), h('span', p.note))),
      best ? h('p.best', `これまでの最高ランク ${best}`) : null,
      h('p.note.warn', 'これはゲームです。実際の工事や安全の判断には使わないでください'),
      h('p.note', '数値はゲーム用の簡略モデルで、実際の設計値ではありません。'),
      h('p.note', h('a', {href: './stringing.html'}, '新線の延線へ'), ' ・ ', h('a', {href: './index.html'}, '組立（基礎＋1段目）へ')));
    this.hints(stage.places.map((p, i) => [String(i + 1), p.name]));
    const k = await this.key(stage.places.map((_, i) => String(i + 1)));
    this.place = stage.places[Number(k) - 1].id;
  }

  async play() {
    const plan = await this.choosePlan();
    this.begin(plan);
    const crashed = async () => { await this.fail(); return this.result(); };
    for (const id of ['safety', 'pilot']) if (this.job.step === id) { await this.showStep(id); if (this.job.over) return crashed(); }
    if (this.job.step === 'deploy' && !await this.deploy()) return this.result();
    if (this.job.step === 'rig') { await this.showStep('rig'); if (this.job.over) return crashed(); }
    if (await this.release() && await this.sleeve()) await this.mount();
    await this.result();
  }

  begin(plan) {
    this.job = new Job(this.line, {...plan, draws: Array.from({length: 16}, () => Math.random())});
    this.misheard = false; this.flipAngle = null; this.flipBlock = -1;
    this.view.setPlace(plan.place, plan.protect);
    this.rc.start(plan.monitor);
  }

  // ---------------------------------------------------------------- 見学モード（作業員の動きを工程ごとに見る）
  /** rewiring.html?see=safety&place=town&method=hanging&monitor=1（&live=1L で活線を入れ替え）。工程が終わると、もう一度・次・工程を選ぶ。 */
  async see(params) {
    let id = SEE_STEPS.includes(params.get('see')) ? params.get('see') : 'safety';
    const place = params.get('place') === 'field' ? 'field' : 'town', method = params.get('method') === 'bare' ? 'bare' : 'hanging';
    const plan = {place, method, protect: method === 'bare' && place === 'town', monitor: params.get('monitor') !== '0'};
    for (;;) {
      if (method === 'bare' && ['pilot', 'deploy'].includes(id)) id = 'rig';
      this.place = place;
      this.begin(plan);
      this.seeing = id;
      this.#advance(id);
      if (['safety', 'pilot', 'rig'].includes(id)) await this.showStep(id);
      else if (id === 'barrier') await this.barrierTour();
      else if (id === 'deploy') await this.deploy();
      else if (id === 'release') await this.release();
      else if (id === 'sleeve') await this.sleeve();
      else await this.mount();
      if (this.job.st.accident && this.mode !== 'accident') await this.fail();
      const k = await this.#seeMenu(id);
      if (k === 'q') { this.seeing = null; history.replaceState(null, '', location.pathname); return; }
      if (k === 'n') id = SEE_STEPS[(SEE_STEPS.indexOf(id) + 1) % SEE_STEPS.length];
      else if (/^[1-8]$/.test(k)) id = SEE_STEPS[Number(k) - 1];
      history.replaceState(null, '', `?see=${id}&place=${place}&method=${method}&monitor=${plan.monitor ? 1 : 0}${LIVE ? `&live=${LIVE}` : ''}`);
    }
  }

  async #seeMenu(id) {
    this.update = null; this.onKey = null; this.decide(null); this.follow = null;
    this.setMode('seemenu', id);
    this.banner.set(`見学: ${step(id).title} ── もう一度見るか、次の工程へ`);
    this.panel('center', h('h2', `見学: ${step(id).title}`), h('p.note', '作業員の動きを工程ごとに見られます。URL の see= を変えても選べます。'),
      h('div.choices', choice('r', 'もう一度', ''), choice('n', '次の工程', ''), choice('q', '見学をやめてタイトルへ', '')),
      h('div.choices.small', ...SEE_STEPS.map((sid, i) => choice(String(i + 1), step(sid).title, ''))));
    this.hints([['r', 'もう一度'], ['n', '次の工程'], ['q', 'タイトルへ']]);
    return this.key(['r', 'n', 'q', ...SEE_STEPS.map((_, i) => String(i + 1))]);
  }

  /** 見学: その工程の手前まで、ルールどおりに進めておく（作業員も持ち場へ）。 */
  #advance(id) {
    if (id === 'barrier') return; // 遮断板は作業の前から付いている
    const j = this.job, order = SEE_STEPS.indexOf(id), at = s => SEE_STEPS.indexOf(s) < order;
    for (const s of ['safety', 'pilot']) if (j.step === s && at(s)) { this.rc.show(s); this.rc.skip(this.view.camera); j.auto(); }
    if (j.step === 'deploy' && at('deploy')) {
      const g = stage.gusts.deploy;
      for (let i = 0; i < 6000 && j.step === 'deploy'; i++) {
        if (j.flipped && j.wind() <= g.fix_max_wind) j.fix();
        j.tick(.05, !j.flipped);
      }
    }
    if (j.step === 'rig' && at('rig')) { this.rc.show('rig'); this.rc.skip(this.view.camera); j.auto(); }
    if (at('release')) {
      const r = stage.release, hold = this.line.c.hold_tension;
      j.neighbor = '巻け';
      for (let i = 0; i < 4000 && j.clampLoad > r.done_ratio * hold; i++) j.tick(.05, j.meter() < r.green * r.capacity);
      for (let i = 0; i < 40; i++) j.tick(.05, false);
      j.neighbor = '止め';
      j.clampOff();
    }
    if (at('sleeve')) {
      for (let i = 0; i < 6000 && j.step === 'sleeve' && !j.over; i++) {
        j.tick(.05, false);
        if (j.decision === 'wind') j.decideWind(true);
      }
    }
  }

  // ---------------------------------------------------------------- 現場と工法（判断）
  async choosePlan() {
    this.setMode('choose', 'plan');
    this.rc.start(false);
    const place = byId(stage.places, this.place);
    this.view.setPlace(this.place, false);
    this.view.focus({target: [150, 0, 22], dist: 260, az: 180, el: 6});
    const profile = h('canvas.profile', {width: 640, height: 220});
    this.#profile(profile);
    this.banner.set('径間の下を見て、工法を選ぶ');
    this.panel('center plan', h('h2', `${place.name}: 工法を選ぶ`), h('p.note', `径間の下: ${place.under.map(u => u.name).join('・')}。図は横から見た、作業中の電線の垂れ方`), profile,
      h('div.choices', ...stage.methods.map((m, i) => choice(String(i + 1), m.name, m.note))));
    this.hints(stage.methods.map((m, i) => [String(i + 1), m.name]));
    const method = stage.methods[Number(await this.key(['1', '2'])) - 1].id;
    this.sfx.play('clunk', .6);
    let protect = false;
    const sag = this.line.workSag(method, stage.conductor.work_tension), low = Math.min(...this.line.underMargins(this.place, sag).map(m => m[1]));
    if (method === 'bare' && low < 0) {
      protect = await this.ask('防護（足場・ネット）を組むか', [
        ['1', `組む（${yen(stage.protection.yen)}、${stage.protection.minutes}分）`, '下の物の上に足場とネットを組み、垂れ込んだ電線を受ける'],
        ['2', '組まない', '電線が下の物に届くと事故']], '生延線だと、電線が下の物に届きます') === '1';
    }
    const mon = stage.countermeasures.monitor;
    const monitor = await this.ask('監視員を置くか', [
      ['1', `置く（${yen(mon.yen)}）`, `突風が来る ${mon.lead_s}秒前に知らせてくれる（判断の時間が増える）`], ['2', '置かない', '突風は来てから気づく']]) === '1';
    return {place: this.place, method, protect, monitor};
  }

  async ask(title, options, note) {
    this.banner.set(title);
    this.panel('center', h('h2', title), note ? h('p.note', note) : null, h('div.choices', ...options.map(([k, l, s]) => choice(k, l, s))));
    this.hints(options.map(([k, l]) => [k, l.replace(/（.*/, '')]));
    const k = await this.key(options.map(o => o[0]));
    this.sfx.play('clunk', .6);
    return k;
  }

  /** 径間の横からの図: 下の物と、2つの工法の垂れ方。 */
  #profile(c) {
    const g = c.getContext('2d'), W = c.width, H = c.height, span = this.line.span, x = a => 30 + a / span * (W - 60), y = z => H - 24 - z / 50 * (H - 40);
    g.fillStyle = 'rgb(20 26 36)'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#5a6a4a'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(W, y(0)); g.stroke();
    g.strokeStyle = '#9aa3ad';
    for (const a of [0, span]) { g.beginPath(); g.moveTo(x(a), y(0)); g.lineTo(x(a), y(46)); g.stroke(); }
    g.font = '12px system-ui'; g.textAlign = 'center';
    const COLOR = {field: '#6f8f4a', road: '#77736c', house: '#e9e1d2', line: '#c0c4ca'};
    for (const u of byId(stage.places, this.place).under) {
      const x0 = x(u.at - u.width / 2), w = Math.max(3, x(u.width) - x(0)), top = Math.max(u.height, .6);
      g.fillStyle = COLOR[u.kind]; g.fillRect(x0, y(top), w, y(0) - y(top));
      g.fillStyle = '#f5c26b'; g.fillRect(x0, y(u.height + u.margin), w, 2);
      g.fillStyle = '#e8edf3'; g.fillText(u.name, x(u.at), y(u.height + u.margin) - 6);
    }
    for (const [m, color, dash] of [['hanging', '#6eaaff', []], ['bare', '#ff6b5e', [6, 4]]]) {
      const sag = this.line.workSag(m, stage.conductor.work_tension);
      g.strokeStyle = color; g.setLineDash(dash); g.lineWidth = 2.5; g.beginPath();
      for (let a = 0; a <= span; a += 5) g[a ? 'lineTo' : 'moveTo'](x(a), y(this.line.heightAt(a, sag)));
      g.stroke();
    }
    g.setLineDash([]); g.textAlign = 'left';
    g.fillStyle = '#6eaaff'; g.fillText('━ 吊金工法', 12, 16);
    g.fillStyle = '#ff6b5e'; g.fillText('┅ 生延線', 100, 16);
    g.fillStyle = '#f5c26b'; g.fillText('━ 必要な離隔', 180, 16);
  }

  // ---------------------------------------------------------------- 見せる工程
  /** 見学: 遮断板（決定53）。T で、試しに作業員 A が作業側の主柱材から活線側の主柱材へ乗り移る（警報・事故になる）。 */
  async barrierTour() {
    const s = step('barrier'), spots = this.line.barrierSpots(), signs = this.line.signs(), side = this.line.liveCircuit.side;
    const cam = {...s.camera, target: [s.camera.target[0], -side * s.camera.target[1], s.camera.target[2]]}; // 活線側を手前に
    this.setMode('show', 'barrier');
    this.view.focus(cam);
    this.banner.set(s.next);
    const count = kind => spots.filter(b => b.kind === kind).length;
    this.panel('card', h('h2', s.title), h('p.cardtext', s.card), h('p.crewnote', s.crew),
      h('p.note', `鉄塔1基に 遮断棒 ${count('bar')}か所（腕金の付け根 ${count('bar') - 1}・頂部 1）・回線標識板 ${signs.length}枚（腕金の下 ${signs.filter(g => g.kind === 'circuit_sign').length}・昇塔部 ${signs.filter(g => g.kind === 'climb_sign').length}）・ステップボルト ${this.view.gear.boltSpecs.length}本・昇塔防止装置 1基（扉 ${this.view.gear.device.gates.length}枚）`));
    this.hints([['Enter', '見学を終える'], ['u', '試しに鍵を開けずに昇る'], ['t', '試しに活線側へ入る']]);
    this.triedLock = false;
    for (const l of s.labels) this.labels.show(l, TOOL_NAMES[l], () => this.view.anchor(l));
    this.onKey = k => {
      if (k === 'u' && !this.tried && !this.triedLock) { // 試しに、鍵を開けずに昇る: 昇塔防止装置の下で止まる（決定54）
        this.triedLock = true;
        this.rc.crew.plan('A', [{move: 'walk', to: 'leg0:0', say: '鉄塔へ'}, {move: 'climb', to: `leg0:${this.view.gear.device.z - .9}`, say: 'ステップボルトを昇る', noHook: true},
          {move: 'climb', to: 'leg0:30', say: '鍵を開けずに昇ろうとする'}]);
        this.follow = 'A';
        return;
      }
      if (k !== 't' || this.tried) return;
      this.tried = true;
      this.rc.crew.plan('A', [{move: 'walk', to: 'leg0:0', say: '鉄塔へ'},
        {act: 'work', sec: 3, say: '昇塔防止装置の鍵を開け、扉を開く', done: () => this.job.unlock(0, '作業員 A')},
        {move: 'climb', to: 'leg0:30', say: '作業側のステップボルトを昇る'},
        {move: 'climb', to: 'trespass0:30', say: '水平材を伝って活線側へ（してはいけない）'}]);
      this.follow = 'A';
    };
    this.tried = false;
    await this.key(['Enter']);
    this.onKey = null; this.follow = null;
  }

  async showStep(id) {
    const s = step(id);
    this.setMode('show', id);
    this.view.focus(s.camera);
    this.banner.set(s.next);
    this.panel('card', h('h2', s.title), h('p.cardtext', s.card));
    this.hints([['Enter', '先へ（早送り）']]);
    this.showK = 0;
    const t0 = this.time;
    this.rc.show(id);
    this.follow = s.follow ?? null;
    if (s.crew) this.$.panel.append(h('p.crewnote', s.crew));
    this.update = () => {
      this.showK = this.rc.progress(id);
      if (this.time - t0 > 1.5) for (const l of s.labels ?? []) this.labels.show(l, TOOL_NAMES[l], () => this.view.anchor(l));
      if (this.time - t0 > 1 && this.rc.settled) this.finishWait('done');
    };
    const k = await this.key(['Enter', 'done']);
    this.update = null;
    if (k === 'accident') { this.follow = null; return; } // 活線側に入った（#watchZone）
    if (k === 'Enter') this.rc.skip(this.view.camera);
    this.follow = null;
    this.showK = 1;
    this.job.auto();
    this.sfx.play('wrench', .4);
    this.toast(this.job.log.at(-1)[2], 'ok', 2.5);
  }

  // ---------------------------------------------------------------- 出来事
  tickLoop(onFrame, held = () => this.hold.pressed) {
    this.update = dt => {
      const ev = this.job.tick(dt, held());
      for (const [kind, text] of ev) this.#event(kind, text);
      onFrame?.(dt);
      if (this.job.st.accident) this.finishWait('accident');
    };
  }

  #event(kind, text) {
    if (kind === 'reply') { this.rc.reply(text); return this.talk(text, 'ok'); }
    if (kind === 'mishear') { this.talk(text, 'bad'); this.misheard = true; this.sfx.play('buzz', .4); return; }
    const tone = kind === 'accident' || kind === 'alarm' ? 'bad' : ['calm', 'resume', 'inserted', 'step'].includes(kind) ? 'ok' : 'warn';
    this.toast(text, tone, kind === 'accident' ? 6 : 3.5);
    if (['flip', 'gust', 'decide', 'alarm'].includes(kind)) this.sfx.play('alarm', kind === 'alarm' ? .8 : .4);
    if (kind === 'flip' || kind === 'gust') this.eventCard(kind === 'gust' ? 'swing' : 'flip');
  }

  eventCard(id) {
    const seen = load().events ?? [];
    if (seen.includes(id)) return;
    this.toast(`現場のひとこと: ${flow.events[id]}`, 'ink', 7);
    save({events: [...seen, id]});
  }

  radioBox() { return h('div.radio', h('p.note', `無線（${stage.towers[1].id} の班と）`), h('div.radiobtn'), h('ul.talk')); }

  talk(text, tone) {
    const ul = this.$.panel.querySelector('ul.talk');
    if (!ul) return;
    ul.append(h('li', {'data-tone': tone}, text));
    while (ul.children.length > 3) ul.firstChild.remove();
  }

  /** 無線のボタン: 次に送る合図（聞き違えられたら「言い直す」）。 */
  radioButton(word) {
    const box = this.$.panel.querySelector('.radiobtn'), busy = this.job.pending.length > 0;
    const label = word ? `${this.misheard ? '言い直す' : '送る'}「${word}」` : '（待つ）';
    this.radioWord = word;
    if (box.dataset.label === label && box.dataset.busy === String(busy)) return;
    box.dataset.label = label; box.dataset.busy = String(busy);
    box.replaceChildren(h('button.chip', {'data-key': 'r', disabled: !word || busy}, h('kbd', 'R'), label));
  }

  send(word) {
    if (!word || this.job.pending.length) return;
    if (word === 'よし') this.job.sendOk(); else this.job.radio(word);
    this.rc.talk(word);
    this.misheard = false;
    this.talk(`こちら: 「${word}」`, 'ink');
    this.sfx.play('coin', .3);
  }

  async fail() {
    this.sfx.play('alarm', .6);
    this.update = null; this.onKey = null; this.decide(null); this.hold.off();
    this.setMode('accident');
    this.banner.set(`事故: ${this.job.st.accident}`, 'bad');
    await this.sleep(3);
    return false;
  }

  // ---------------------------------------------------------------- ③ 巻き取り（直接操作）・クランプ解体
  async release() {
    const s = step('release'), j = this.job, r = stage.release, hold = this.line.c.hold_tension;
    this.setMode('release', 'release');
    this.view.focus(s.camera);
    const m = meter('張力計（レバーの力＋巻く勢い）'), clampBar = h('div.tension', h('i')), clampText = h('p.read');
    this.panel('side work', h('h2', s.title), h('p.cardtext.small', s.card),
      h('div.opgrid', m.el, h('div', this.hold.el, h('p.note', 'クランプが持っている力'), clampBar, clampText)), this.radioBox(),
      h('p.note', '力が移り、隣が「止めます」と返したら、塔上の A がクランプを外します（見ているだけ）'));
    this.hints([['ArrowUp', '巻く（押している間）'], ['r', '無線']]);
    this.rc.enter('release', j);
    let unclamping = false;
    this.onKey = k => { if (k === 'r' && !unclamping) this.send(this.radioWord); };
    this.tickLoop(dt => {
      this.rc.react('release', j, this.hold.pressed, dt);
      const done = j.clampLoad <= r.done_ratio * hold;
      m.set(j.meter(), r.capacity * 1.1, r.green * r.capacity, r.capacity, `${kN(j.meter())}（能力 ${kN(r.capacity)}）`);
      clampBar.firstChild.style.width = `${j.clampLoad / hold * 100}%`;
      clampBar.dataset.tone = done ? 'ok' : 'warn';
      clampText.textContent = kN(j.clampLoad);
      this.radioButton(unclamping ? '' : done ? (j.neighbor === '止め' ? '' : '止め') : j.neighbor === '巻け' ? '止め' : '巻け');
      this.banner.set(unclamping ? '見ているだけ ── 塔上の A がクランプを外します' : this.#releaseNext(done), this.misheard && !unclamping ? 'bad' : 'ink');
      if (!unclamping && done && j.neighbor === '止め' && !j.pending.length) {
        unclamping = true;
        this.hold.off();
        this.rc.unclamp(() => this.finishWait('unclamped'));
      }
    });
    const k = await this.key(['unclamped', 'accident']);
    this.hold.off();
    this.update = null; this.onKey = null;
    if (k === 'accident' || j.clampOff() === 'accident') return this.fail();
    for (const l of j.log.slice(-3)) if (l[1] === 'violation') this.toast(l[2], 'bad', 4.5);
    this.sfx.play('wrench', .6);
    this.toast('クランプ装置を解体した', 'ok');
    return true;
  }

  #releaseNext(done) {
    const j = this.job;
    if (j.pending.length) return '隣の返事を待つ';
    if (this.misheard) return `聞き違えられた ── もう一度「${this.radioWord}」を送る`;
    if (!done && j.neighbor !== '巻け') return '無線で「巻け」を送る';
    if (!done) return '「巻く」を押して、クランプの力をレバーへ移す（針は緑の帯の中で）';
    if (j.neighbor !== '止め') return '力が移った ── 無線で「止め」を送る';
    return '隣が「止めます」と返した';
  }

  // ---------------------------------------------------------------- 吊金車の展開（直接操作、決定46・47）
  async deploy() {
    const s = step('deploy'), j = this.job, g = stage.gusts.deploy, d = stage.deploy, n = this.line.blocks();
    this.setMode('deploy', 'deploy');
    this.view.focus(s.camera);
    this.hold.label('進める');
    const bar = h('div.tension', h('i')), state = h('p.read'), strip = windStrip(), fixBtn = choice('f', '戻す', '風が線より下のときに押す');
    const wrap = h('div.timer', h('i')), fixBox = h('div.fix', h('p.note', '反転した吊金車を戻す（宙乗り機の B が近づいて直す）'), strip.el, fixBtn,
      h('p.note', '風の中で引き続けると、曳行ロープが電線に巻き付いていく'), wrap);
    fixBox.hidden = true;
    this.panel('side work', h('h2', s.title), h('p.cardtext.small', s.card),
      h('div.opgrid', h('div', this.hold.el), h('div', h('p.note', '並べた吊金車'), bar, state)), fixBox,
      h('p.note', 'クランプは展開が終わるまで外さない（人が電線に乗っているため）'));
    this.hints([['ArrowUp', '曳行を進める（押している間）'], ['f', '反転した吊金車を戻す']]);
    this.rc.enter('deploy', j);
    let focused = false;
    this.onKey = k => { if (k === 'f' && j.flipped) this.#fix(); };
    this.tickLoop(dt => {
      this.rc.react('deploy', j, this.hold.pressed, dt);
      if (j.flipped && this.flipBlock < 0) this.flipBlock = Math.max(0, j.placed() - 1);
      bar.firstChild.style.width = `${j.placed() / n * 100}%`;
      state.textContent = `${j.placed()} / ${n}台（${Math.round(j.deployed * this.line.span)}m）`;
      fixBox.hidden = !j.flipped;
      if (j.flipped) {
        strip.draw(t => gust(g, stage.wind.base, t), j.gust_s, g.fix_max_wind);
        fixBtn.classList.toggle('ready', j.wind() <= g.fix_max_wind);
        wrap.firstChild.style.width = `${Math.min(1, j.wrap_s / d.wrap_s) * 100}%`;
        if (!focused) {
          focused = true;
          this.labels.show('hanger-flip', '反転した吊金車', () => this.view.anchor('flipped'), 5);
        }
      }
      if (!this.rc.atCart() && !j.flipped) { this.banner.set('B が電線梯子で電線に移り、宙乗り機に乗るのを待つ', 'ink'); return; }
      this.banner.set(j.flipped ? (j.wind() > g.fix_max_wind ? '吊金車が反転した ── 曳行を止めて、風が弱まるのを待つ' : '風が弱まった ── 「戻す」（F）')
        : this.hold.pressed ? '曳行中 ── 約30mごとに吊金車が径間へ出ていく' : '「進める」を押して、宙乗り機で曳行ロープを引く', j.flipped ? 'warn' : 'ink');
      if (j.step !== 'deploy') this.finishWait('done');
    }, () => this.hold.pressed && (this.rc.atCart() || j.flipped)); // B が宙乗り機に乗るまで曳行は進まない
    const k = await this.key(['done', 'accident']);
    this.hold.off(); this.hold.label('巻く');
    this.update = null; this.onKey = null;
    if (k === 'accident') return this.fail();
    for (const l of j.log.slice(-2)) if (l[1] === 'flip') this.toast(l[2], 'bad', 4.5);
    this.toast('展開が終わった ── 曳行ロープを鉄塔に固定', 'ok');
    return true;
  }

  // ---------------------------------------------------------------- ④ スリーブの処理（判断・直接操作）
  async sleeve() {
    const s = step('sleeve'), j = this.job;
    this.setMode('sleeve', 'sleeve');
    this.view.focus(s.camera);
    const bar = h('div.tension', h('i')), state = h('p.read');
    this.panel('side work', h('h2', s.title), h('p.cardtext.small', s.card), h('p.note', '班の作業の進み'), bar, state);
    this.hints([]);
    let card = null;
    this.rc.enter('sleeve', j);
    this.onKey = k => {
      if (card && (k === '1' || k === '2')) {
        j.decideWind(k === '1'); this.decide(card = null); this.sfx.play('clunk', .5);
        if (k === '2') this.rc.uneasy();
      }
    };
    this.tickLoop(dt => {
      this.rc.react('sleeve', j, false, dt);
      bar.firstChild.style.width = `${j.progress * 100}%`;
      state.textContent = j.wind_stop ? '強風で作業を止めている（弱まると再開）' : `${Math.round(j.progress * 100)}%`;
      if (j.decision === 'wind' && !card) {
        card = decisionCard('風速が作業中止の基準を超えた', [['1', '作業を止める', '風が弱まるまで待つ（時間がかかる）'], ['2', '続ける', '早く終わるが、安全違反']],
          `いまの風速 ${j.wind().toFixed(1)}m/s（基準 ${stage.wind.stop}m/s）`);
        card.time(0, 0);
        this.decide(card);
      }
      this.banner.set(card ? '強風 ── 作業を止めるか、続けるか決める'
        : j.wind_stop ? '風が弱まるのを待つ' : '班がスリーブを処理中 ── 風に気を配る', card ? 'warn' : 'ink');
      if (j.step === 'mount') this.finishWait('done');
    });
    const k = await this.key(['done', 'accident']);
    this.decide(null);
    this.update = null; this.onKey = null;
    if (k === 'accident') return this.fail();
    this.toast('電線が一本ものになった', 'ok');
    return true;
  }

  #fix() {
    const r = this.job.fix();
    this.rc.fixed(r === 'ok');
    this.toast(r === 'ok' ? `吊金車を戻した（残り ${this.job.flipped}台）` : '風が強くて戻せなかった', r === 'ok' ? 'ok' : 'warn', 2);
    this.sfx.play(r === 'ok' ? 'clunk' : 'buzz', .5);
  }

  // ---------------------------------------------------------------- ⑤ 延線金車に入れる（判断・合図）
  async mount() {
    const s = step('mount'), j = this.job, lim = stage.live, cm = stage.countermeasures;
    this.setMode('mount', 'mount');
    this.view.focus(s.camera);
    for (const l of s.labels ?? []) this.labels.show(l, TOOL_NAMES[l], () => this.view.anchor(l));
    const gap = h('p.big'), gapBar = h('div.tension', h('i'), h('b')), bar = h('div.tension', h('i'));
    this.panel('side work', h('h2', s.title), h('p.cardtext.small', s.card),
      h('p.note', `2L との横の間隔（${lim.clearance.toFixed(1)}m を割ると地絡）`), gap, gapBar, h('p.note', '入れ込みの進み'), bar, this.radioBox());
    gapBar.lastChild.style.left = `${lim.clearance / 16 * 100}%`;
    this.hints([['r', '無線']]);
    let card = null;
    this.rc.enter('mount', j);
    const opts = [['1', 'rope', '振れ止めロープ', `地上からロープで引く（${yen(cm.rope.yen)}、効くまで${cm.rope.rig_s}秒）`],
      ['2', 'wind_up', '巻き取り', `張力を ${kN(cm.wind_up.target)} まで上げてたるみを減らす`], ['3', 'stop', '作業中止', '保持の張力に戻す'], ['4', 'none', '何もしない', '']];
    this.onKey = k => {
      if (k === 'r') this.send(this.radioWord);
      const o = opts.find(([key]) => key === k);
      if (card && o) { j.counter(o[1]); this.decide(card = null); this.toast(`2L への接近を防ぐ: ${o[2]}`, 'ok'); this.sfx.play('clunk', .5); }
    };
    this.tickLoop(dt => {
      this.rc.react('mount', j, false, dt);
      const c = j.clearance();
      gap.textContent = `${c.toFixed(1)} m`;
      gap.dataset.tone = c < lim.clearance ? 'bad' : c < lim.warn ? 'warn' : 'ok';
      gapBar.firstChild.style.width = `${Math.min(1, c / 16) * 100}%`;
      gapBar.dataset.tone = gap.dataset.tone;
      bar.firstChild.style.width = `${j.progress * 100}%`;
      if (j.decision === 'swing' && !card) {
        card = decisionCard('突風！ 2L への接近をどう防ぐか', opts.map(([k, , l, sm]) => [k, l, sm]), j.st.monitor ? '監視員が早めに知らせてくれた' : '');
        this.decide(card);
      }
      card?.time(j.decide_left, cm.decide_s + (j.st.monitor ? cm.monitor.lead_s : 0));
      if (card && j.decision !== 'swing') this.decide(card = null);
      const calm = Boolean(j.st.counter) && !j.gust_name;
      this.radioButton(j.over ? '' : calm ? (j.neighbor === 'よし' ? '' : 'よし') : j.neighbor === '緩め' ? '' : '緩め');
      this.banner.set(this.#mountNext(card, calm), card || this.misheard ? 'bad' : 'ink');
      if (j.over) this.finishWait(j.st.accident ? 'accident' : 'done');
    });
    const k = await this.key(['done', 'accident']);
    this.decide(null);
    this.update = null; this.onKey = null;
    for (const l of j.log.slice(-3)) if (l[1] === 'rework') this.toast(l[2], 'bad', 4.5);
    if (k === 'accident') { await this.fail(); return; }
    this.rc.finish();
    this.banner.set('見ているだけ ── 塔上と隣塔が「よし」の合図');
    const t0 = this.time;
    this.update = () => { this.rc.react('mount', j, false, 0); if (this.time - t0 > 2.6) this.finishWait('done'); };
    await this.key(['done', 'Enter']);
    this.update = null;
  }

  #mountNext(card, calm) {
    const j = this.job;
    if (card) return '突風！ 2L への接近をどう防ぐか、すぐ選ぶ';
    if (j.pending.length) return '隣の返事を待つ';
    if (this.misheard) return `聞き違えられた ── もう一度「${this.radioWord}」を送る`;
    if (!j.st.counter && j.neighbor !== '緩め') return '無線で「緩め」を送り、電線を緩めて金車に入れる';
    if (j.gust_name) return '突風が過ぎるのを待つ ── 2L との間隔を見る';
    if (calm && !j.inserted) return '入れ込み中 ── 入り終わってから「よし」';
    if (j.inserted) return '金車に入った ── 無線で「よし」を送る';
    return '待つ';
  }

  // ---------------------------------------------------------------- 精算
  async result() {
    this.setMode('result', 'result');
    this.update = null; this.onKey = null; this.decide(null); this.labels.clear();
    const j = this.job, r = j.settle(), st = j.st;
    const best = load().best, order = 'SABCD';
    if (r.outcome === '完了' && (!best || order.indexOf(r.rank) < order.indexOf(best))) save({best: r.rank});
    this.banner.set('');
    this.view.overview();
    const trouble = j.log.filter(([, kind]) => ['violation', 'rework', 'accident', 'flip', 'fix', 'stop', 'counter', 'protect'].includes(kind));
    const stamp = h('p.stamp', {'data-rank': r.rank}, r.rank);
    this.panel('result',
      h('p.sub', r.outcome === '完了' ? '張替の準備 完了（延線できる状態）' : r.outcome === '事故' ? '事故で工事中止' : '張替の準備 未完了'),
      h('h2', {'data-tone': r.total < 0 ? 'bad' : 'ink'}, `精算 ${yen(r.total)}`),
      h('div.bill',
        h('table', h('tbody', r.lines.map(([label, v]) => h('tr', h('th', label), h('td', {'data-tone': v < 0 ? 'bad' : 'ink'}, yen(v)))))),
        h('div.grade', stamp, h('small', `${byId(stage.places, st.place).name} / ${byId(stage.methods, st.method).name}${st.protect ? '・防護' : ''} / 監視員${st.monitor ? 'あり' : 'なし'}`))),
      h('h3', '完了確認'),
      h('table.checks', h('tbody', r.checks.map(([a, b, ok]) => h('tr', h('th', a), h('td', {'data-tone': ok ? 'ok' : 'bad'}, `${ok ? '○' : '×'} ${b}`))))),
      h('h3', `起きたこと（${trouble.length}件）`),
      h('ul.log', trouble.length ? trouble.map(([t, , text]) => h('li', `${clock(t)} ${text}`)) : h('li', 'なし')));
    this.hints([['Enter', 'タイトルへ']]);
    this.sfx.play(r.outcome === '完了' ? 'chime' : 'buzz', .7);
    setTimeout(() => stamp.classList.add('on'), 400);
    await this.key(['Enter']);
  }
}

// ---------------------------------------------------------------- 起動
const stageEl = document.getElementById('stage');
try {
  const [tools, crew] = await Promise.all([loadTools(), loadCrew()]);
  await new RewiringGame(stageEl, tools, crew).run();
} catch (e) {
  console.error(e);
  stageEl.dataset.mode = 'error';
  const p = document.getElementById('panel');
  p.hidden = false; p.className = 'panel center';
  p.replaceChildren(h('h2', '3D現場を起動できませんでした'), h('p', 'WebGL 2 が使えるブラウザで、もう一度読み込んでください。'));
}

// 延線の縦切り版（ブラウザ版）。呼び線 → 金車通し → エンジン場・ドラム場 → 6mm→10mm → 10mm→新線 → 精算。
// ルールは stringing-model.mjs（PC版 towersim/stringing/model.py と一致）。ステージは JSON から読む。
import stage from '../assets/stages/stringing/three_span.json';
import towerSpec from '../assets/stages/towers/standard_50m.json';
import {antiClimb} from './tower-design.mjs';
import {crewKey} from './orbit-camera.mjs';
import {Job, Site, engineTension, makeRoute, roadUnderLine, siteEval, spanHeight, walkEval, windAt, backTension} from './stringing-model.mjs';
import {SiteMap} from './stringing-map.mjs';
import {StringingView, groundSegs} from './stringing-view.mjs';
import {Sfx} from './sound.mjs';

const PHASES = [['rope', '呼び線を渡す'], ['thread', '金車に通す'], ['sites', 'エンジン場・ドラム場'], ['pull1', '10mmワイヤを引く'],
  ['pull2', '新線を引く'], ['result', '完了確認・精算']];
const CARDS = {
  rope: '実際の現場では、まず細いロープを1本渡して、それで次の太い線を引っ張ります。',
  thread: '鉄塔に昇ってロープを金車（滑車）に通します。両端の鉄塔では、足元まで下ろして機械に巻き付けます。',
  sites: 'ドラムは重いので、トラックが入れる場所でないとドラム場にできません。',
  pull1: 'エンジン場が巻き取り、ドラム場が送り出します。つなぎ目（よりもどし）が金車を通るときは、ゆっくり引きます。',
  pull2: '電線は地面に触れると傷むので、ドラム側でブレーキをかけながら送り出します。速く引くとブレーキが追いつかず、線がたるみます。'
};
const KEYCAP = {Enter: 'Enter', Escape: 'Esc', Backspace: 'BackSpace', ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓'};
const STORE = 'tower-stringing';
const ROPE_S_PER_MIN = .2; // 呼び線・金車通し・据付の演出: 作業1分を0.2秒で見せる
const PULL_MIN_PER_S = .8; // 延線: 画面の1秒で作業0.8分
const STEP_MIN = .25; // 延線のルールを進める刻み（PC版の比較と同じ）
const ROLE_NAME = {engine: 'エンジン場', drum: 'ドラム場'};

class Abort extends Error {}
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } };
const save = patch => { try { localStorage.setItem(STORE, JSON.stringify({...load(), ...patch})); } catch { /* 保存できなくても遊べる */ } };
const yen = n => `${Math.round(n).toLocaleString('ja-JP')}円`;
const clock = min => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function h(spec, props, ...children) {
  const [tag, ...cls] = spec.split('.'), el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) children.unshift(props);
  else for (const [k, v] of Object.entries(props ?? {})) {
    if (k.startsWith('on')) el[k] = v;
    else if (v !== false && v !== undefined && v !== null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

class StringingGame {
  time = 0; paused = false; keyWaiter = null; sleepers = []; update = null; clock = 0;

  constructor(canvas, stageEl) {
    this.site = new Site(stage, towerSpec);
    this.view = new StringingView(canvas, this.site);
    this.map = new SiteMap(this.site);
    this.sfx = new Sfx(load().muted ?? false);
    this.$ = Object.fromEntries([...stageEl.querySelectorAll('[id]')].map(el => [el.id, el]));
    this.stageEl = stageEl;
    this.steps = PHASES.map(([, name], i) => h('li', `${'①②③④⑤⑥'[i]} ${name}`));
    this.$.steps.append(...this.steps);
    // Shift+1: 作業員（ロープを運ぶ・昇る人）の手元を追いかけて映す。V で元の視点（orbit-camera.mjs）
    addEventListener('keydown', e => {
      if (crewKey(e) !== 1 || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      this.followCrew(1);
    });
    addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if ((key === 'Enter' || key === ' ') && document.activeElement?.matches('button:focus-visible')) return;
      if (!/^(Enter|Escape|Backspace|ArrowUp|ArrowDown|[ 1234wepqmcv])$/.test(key)) return;
      e.preventDefault();
      if (!e.repeat || key.startsWith('Arrow')) this.press(key);
    });
    stageEl.addEventListener('click', e => {
      const b = e.target.closest('button[data-key]');
      if (b) { this.press(b.dataset.key); if (e.detail) b.blur(); }
    });
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => this.sfx.unlock(), {capture: true});
    this.$.mute.onclick = () => this.toggleMute();
    this.#showMute();
    window.stringing = this; // ブラウザ通しテストが地図の座標を読む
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
    this.view.render(dt);
    requestAnimationFrame(this.frame);
  };

  sleep(sec) { return new Promise((res, rej) => this.sleepers.push({at: this.time + sec, res, rej})); }

  /** 作業員の手元（この画面では1人: ロープを運ぶ・昇る人）。見えていなければ null。 */
  crewHand(n) {
    const p = this.view.person;
    if (n !== 1 || !p.parent) return null;
    return [p.position.x, p.position.y, p.position.z + 2.2 * 1.2];
  }

  followCrew(n) { if (this.crewHand(n)) this.view.followCrew(() => this.crewHand(n)); }

  press(key) {
    if (key === 'm') return this.toggleMute();
    if (key === 'c' || key === 'v') return this.view.resetUser();
    if (key === 'Escape' && this.mode !== 'title' && this.mode !== 'result') return this.togglePause();
    if (this.paused) { if (key === 'q') this.abort(); return; }
    this.onKey?.(key);
    if (this.keyWaiter?.keys.includes(key)) { const w = this.keyWaiter; this.keyWaiter = null; w.res(key); }
  }

  key(keys) { return new Promise((res, rej) => { this.keyWaiter = {keys, res, rej}; }); }

  abort() {
    this.paused = false;
    this.$.pausebox.hidden = true;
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

  toggleMute() {
    this.sfx.muted = !this.sfx.muted;
    save({muted: this.sfx.muted});
    this.#showMute();
  }

  #showMute() {
    this.$.mute.setAttribute('aria-pressed', String(this.sfx.muted));
    this.$.mute.lastChild.textContent = this.sfx.muted ? '音 切' : '音 入';
  }

  // ---------------------------------------------------------------- 画面
  setMode(mode, phase = this.phase) {
    if (['walk', 'sites', 'result'].includes(mode)) this.$.toasts.replaceChildren();
    this.mode = mode; this.phase = phase;
    this.stageEl.dataset.mode = mode;
    this.stageEl.dataset.phase = phase ?? '';
  }

  panel(cls, ...children) {
    const p = this.$.panel;
    p.hidden = !cls;
    p.className = `panel ${cls ?? ''}`;
    p.replaceChildren(...children.flat().filter(Boolean));
    return p;
  }

  hints(list) {
    this.$.hints.replaceChildren(...list.filter(Boolean).map(([key, label, opt = {}]) => key
      ? h(`button${key === 'Enter' ? '.primary' : ''}`, {'data-key': key, disabled: opt.disabled}, h('kbd', KEYCAP[key] ?? key.toUpperCase()), label)
      : h('p', label)));
  }

  toast(text, tone = 'ink', sec = 3.5) {
    const el = h('p', {'data-tone': tone}, text);
    this.$.toasts.append(el);
    while (this.$.toasts.children.length > 3) this.$.toasts.firstChild.remove();
    setTimeout(() => el.remove(), sec * 1000);
  }

  #status() {
    const playing = this.job && !['title', 'result'].includes(this.mode);
    this.stageEl.classList.toggle('playing', Boolean(playing));
    if (!playing) return;
    const cur = PHASES.findIndex(([id]) => id === this.phase), c = this.site.stage.contract;
    this.$.phase.textContent = cur >= 0 ? `${'①②③④⑤⑥'[cur]} ${PHASES[cur][1]}` : '';
    this.$.clock.textContent = `工期 ${clock(this.clock)} / ${clock(c.deadline_min)}`;
    this.$.clock.dataset.tone = this.clock > c.deadline_min ? 'bad' : 'ink';
    const w = windAt(stage, this.clock), limit = stage.rope.drone_wind_limit;
    this.$.wind.textContent = `風速 ${w.toFixed(1)} m/s`;
    this.$.windbox.dataset.tone = w > limit ? 'bad' : w > limit - 2 ? 'warn' : 'ok';
    this.$.windbar.style.width = `${Math.min(w, 12) / 12 * 100}%`;
    this.steps.forEach((el, i) => { el.className = i === cur ? 'now' : i < cur ? 'done' : ''; });
  }

  async card(id) {
    const seen = load().cards ?? [];
    if (seen.includes(id)) return;
    this.setMode('card');
    this.panel('call center', h('h2', '現場のひとこと'), h('p.cardtext', CARDS[id]));
    this.hints([['Enter', '分かった']]);
    await this.key(['Enter']);
    save({cards: [...seen, id]});
  }

  // ---------------------------------------------------------------- 流れ
  async run() {
    requestAnimationFrame(this.frame);
    for (;;) {
      await this.title();
      try { await this.play(); } catch (e) { if (!(e instanceof Abort)) throw e; }
    }
  }

  async title() {
    this.job = null;
    this.setMode('title', null);
    this.view.overview();
    this.view.setLines([]); this.view.setPath([]);
    const best = load().best;
    this.panel('title',
      h('h1', '新線の延線'),
      h('p.sub', '3径間（鉄塔4基・高さ50m級）に、新しい電線を1条張る'),
      h('button.menu', {'data-key': 'Enter'}, h('b', '工事を始める'), h('span', '呼び線 → 金車 → エンジン場・ドラム場 → 6mm → 10mm → 新線')),
      best ? h('p.best', `これまでの最高ランク ${best}`) : null,
      h('p.note.warn', 'これはゲームです。実際の工事や安全の判断には使わないでください'),
      h('p.note', '数値はゲーム用の簡略モデルで、実際の設計値ではありません。'),
      h('p.note', h('a', {href: './index.html'}, '組立（基礎＋1段目）へ'), ' ・ ', h('a', {href: './rewiring.html'}, '既設線の張替へ')));
    this.hints([['Enter', '始める']]);
    await this.key(['Enter']);
  }

  async play() {
    this.job = new Job(this.site);
    this.clock = 0;
    this.lines = {spans: [], route: null};
    this.view.markSites({});
    await this.card('rope');
    const method = await this.chooseRope();
    if (method === 'walk') await this.planWalk();
    await this.runRope(method);
    await this.card('thread');
    await this.runThread();
    await this.card('sites');
    await this.chooseSites();
    await this.runSetup();
    for (const n of [0, 1]) {
      await this.card(n ? 'pull2' : 'pull1');
      await this.runPull(n);
    }
    await this.result();
  }

  // ---------------------------------------------------------------- ① 呼び線
  async chooseRope() {
    this.setMode('choose', 'rope');
    const r = stage.rope, forecast = h('canvas.forecast', {width: 520, height: 120});
    this.panel('center',
      h('h2', '呼び線（6mmロープ）をどう渡すか'),
      h('div.choices',
        h('button.choice', {'data-key': '1'}, h('kbd', '1'), h('span', h('b', 'ドローンで飛ばす'), h('small', `速い。${yen(r.drone_yen)}。風速 ${r.drone_wind_limit}m/s を超えると飛べない。落とす位置がずれると塔の上で拾い直し`))),
        h('button.choice', {'data-key': '2'}, h('kbd', '2'), h('span', h('b', '人が歩いて運ぶ'), h('small', `安いが遅い。地図で歩く道を選ぶ。林・遠回りは絡みやすい。道路を横切るなら見張り（${yen(r.watch_yen)}/回）`)))),
      h('p.note', '今日の風の予報（横は作業の経過時間、赤い線がドローンの上限）'), forecast);
    this.#forecast(forecast);
    this.hints([['1', 'ドローン'], ['2', '人力']]);
    const k = await this.key(['1', '2']);
    this.sfx.play('clunk', .6);
    return k === '1' ? 'drone' : 'walk';
  }

  #forecast(c) {
    const g = c.getContext('2d'), W = c.width, H = c.height, T = 240, V = 12, x = t => 30 + t / T * (W - 40), y = v => H - 18 - v / V * (H - 30);
    g.fillStyle = 'rgb(20 26 36)'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#ff6b5e'; g.beginPath(); g.moveTo(x(0), y(stage.rope.drone_wind_limit)); g.lineTo(x(T), y(stage.rope.drone_wind_limit)); g.stroke();
    g.strokeStyle = '#6eaaff'; g.lineWidth = 2; g.beginPath();
    for (let t = 0; t <= T; t += 2) g[t ? 'lineTo' : 'moveTo'](x(t), y(windAt(stage, t)));
    g.stroke();
    g.fillStyle = '#98a0ac'; g.font = '12px system-ui';
    for (let t = 0; t <= T; t += 60) g.fillText(`${t}分`, x(t) - 8, H - 3);
    g.fillText('m/s', 2, 12);
    for (const v of [4, 8]) g.fillText(String(v), 6, y(v) + 4);
  }

  async planWalk() {
    this.setMode('walk', 'rope');
    const n = this.site.towers.length - 1;
    this.walk = {paths: Array.from({length: n}, () => null), watch: Array(n).fill(false)};
    for (let span = 0; span < n; span++) {
      this.walk.paths[span] = [];
      await this.planSpan(span);
    }
    this.onKey = null; this.map.onTap = null;
  }

  async planSpan(span) {
    const w = this.walk, info = h('div.mapinfo'), wrap = h('div.mapbox', this.map.canvas, info);
    this.panel('mapwide', h('h2', `歩く道を選ぶ（${this.job.spanName(span)}）`), wrap);
    this.#fitMap();
    const refresh = () => {
      const e = walkEval(this.site, span, w.paths[span]), r = stage.rope;
      this.map.draw({paths: w.paths, span, bad: e.valid ? null : e.at});
      this.view.setPath([[this.site.towers[span].x, this.site.towers[span].y], ...w.paths[span], [this.site.towers[span + 1].x, this.site.towers[span + 1].y]]);
      const rows = e.valid ? [
        ['道の長さ', `${e.length.toFixed(0)}m`], ['歩く時間', `${e.minutes.toFixed(0)}分`],
        ['林の中', `${e.forest_m.toFixed(0)}m`], ['電線のルートから', `最大 ${e.max_dev.toFixed(0)}m 外れる`],
        ['絡む確率', `${Math.round(e.risk * 100)}%`, e.risk > .2 ? 'warn' : 'ok'],
        ['道路の横断', e.road_crossings ? `${e.road_crossings}回 ── 見張り ${w.watch[span] ? `あり（${yen(r.watch_yen * e.road_crossings)}）` : 'なし（安全違反）'}` : 'なし',
          e.road_crossings && !w.watch[span] ? 'bad' : 'ok']
      ] : [['通れない', e.reason, 'bad']];
      info.replaceChildren(h('table', h('tbody', rows.map(([a, b, tone]) => h('tr', h('th', a), h('td', {'data-tone': tone ?? 'ink'}, b))))),
        h('p.note', '地図をタップすると、そこを通る点を足します。白い点線が最終的な電線のルート。'));
      this.hints([['Enter', 'この道に決める', {disabled: !e.valid}], ['Backspace', '点を1つ戻す'], e.valid && e.road_crossings ? ['w', w.watch[span] ? '見張りをやめる' : '見張りを置く'] : null]);
      return e;
    };
    let e = refresh();
    this.map.onTap = p => { w.paths[span].push(p.map(v => Math.round(v))); this.sfx.play('coin', .3); e = refresh(); };
    for (;;) {
      const k = await this.key(['Enter', 'Backspace', 'w']);
      if (k === 'Backspace') w.paths[span].pop();
      if (k === 'w') w.watch[span] = !w.watch[span];
      if (k === 'Enter') {
        if (e.valid) { this.sfx.play('clunk', .6); return; }
        this.sfx.play('buzz', .5);
      }
      e = refresh();
    }
  }

  #fitMap() {
    const portrait = innerHeight > innerWidth;
    this.map.fit(portrait ? innerWidth - 40 : Math.min(innerWidth - 440, 900), portrait ? innerHeight * .3 : Math.min(innerHeight * .55, 480));
  }

  async animate(minutes, start, onT) {
    const dur = Math.max(.4, minutes * ROPE_S_PER_MIN), t0 = this.time;
    this.update = () => {
      const k = clamp((this.time - t0) / dur, 0, 1);
      this.clock = start + minutes * k;
      onT(k);
    };
    await this.sleep(dur);
    this.update = null;
    onT(1);
  }

  async runRope(method) {
    this.setMode('run', 'rope');
    this.panel(null);
    this.hints([[null, method === 'drone' ? 'ドローンが呼び線を運んでいます' : '作業員が呼び線を運んでいます'], ['c', '視点を戻す']]);
    const draws = this.site.towers.slice(1).map(() => Math.random());
    const steps = method === 'drone' ? this.job.ropeByDrone(draws) : this.job.ropeByWalk(this.walk.paths, this.walk.watch, draws);
    const done = [];
    for (const s of steps) {
      const a = this.site.towers[s.span], b = this.site.towers[s.span + 1];
      const path = method === 'drone' ? [[a.x, a.y], [b.x, b.y]] : [[a.x, a.y], ...this.walk.paths[s.span], [b.x, b.y]];
      this.view.setPath(method === 'drone' ? [] : path);
      const total = path.slice(1).reduce((acc, p, i) => acc + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
      const at = k => {
        let d = k * total;
        for (let i = 0; i < path.length - 1; i++) {
          const len = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
          if (d <= len) return [path[i][0] + (path[i + 1][0] - path[i][0]) * d / len, path[i][1] + (path[i + 1][1] - path[i][1]) * d / len];
          d -= len;
        }
        return path.at(-1);
      };
      if (s.wait) {
        this.toast(`風速 ${windAt(stage, s.start - s.wait).toFixed(1)}m/s ── ドローンは風がおさまるまで待機（${s.wait.toFixed(0)}分）`, 'warn', 4);
        this.sfx.play('buzz', .4);
        await this.animate(s.wait, s.start - s.wait, () => {});
      }
      const work = s.end - s.start, trouble = s.miss || s.tangle;
      const label = method === 'drone' ? (s.miss ? 'ロープが腕金からずれて落ちた ── 塔の上で拾い直し' : null) : (s.tangle ? 'ロープが木に絡んだ ── ほどきに戻る' : null);
      let warned = false;
      this.view.focus({target: [(a.x + b.x) / 2, 0, 20], dist: 330, az: -75, el: 30});
      await this.animate(work, s.start, k => {
        const [x, y] = at(k), z = this.site.ground(x, y);
        if (method === 'drone') {
          const sa = this.site.sheave(s.span), sb = this.site.sheave(s.span + 1), p = [sa[0] + (sb[0] - sa[0]) * k, sa[1] + (sb[1] - sa[1]) * k, Math.max(sa[2], sb[2]) + 12];
          this.view.show(this.view.drone, k < 1 ? p : null);
          this.view.setLines([...done, [sa, p, 'rope6']]);
        } else {
          this.view.show(this.view.person, k < 1 ? [x, y, z] : null);
          this.view.setLines([...done, ...groundSegs(this.site, path, 'rope6', k * total)]);
        }
        if (trouble && !warned && k > .6) { warned = true; this.toast(label, 'warn', 4); this.sfx.play('buzz', .5); }
      });
      if (method === 'drone') done.push(...this.#hang(s.span, 'rope6', 300, 6));
      else done.push(...groundSegs(this.site, path, 'rope6'));
      this.view.setLines(done);
    }
    for (const e of this.job.log.filter(l => l[1] === 'violation')) this.toast(e[2], 'bad', 4);
    this.view.setPath([]);
    this.ropeDone = done;
  }

  /** 金車と金車の間に垂れた線（張力 tension で）。 */
  #hang(span, id, tension, extraSag = 0) {
    const a = this.site.sheave(span), b = this.site.sheave(span + 1), w = this.site.lines[id].w, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sag = w * L * L / (8 * tension) + extraSag, out = [];
    const p = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t)];
    for (let i = 0; i < 20; i++) out.push([p(i / 20), p((i + 1) / 20), id]);
    return out;
  }

  // ---------------------------------------------------------------- ② 金車通し
  async runThread() {
    this.setMode('run', 'thread');
    this.panel(null);
    this.hints([[null, 'ロープを腕金まで上げて金車に通す（昇塔防止装置の鍵を開け、ステップボルトで昇る）'], ['c', '視点を戻す']]);
    const steps = this.job.thread(), n = this.site.towers.length, hung = [];
    for (const s of steps) {
      const t = this.site.towers[s.tower], sh = this.site.sheave(s.tower), foot = [t.x, t.y + 3, this.site.ground(t.x, t.y) + .5];
      this.view.focus({target: [t.x, t.y, 30], dist: 120, az: -70 + s.tower * 10, el: 18});
      this.view.glowSheave(s.tower, true);
      // 昇降設備（決定54）: 昇塔防止装置の鍵を開けて扉を開き、ステップボルトの脚を昇り、腕金を伝って金車へ。降りたら扉を閉めて鍵を掛ける
      const side = Math.sign(sh[1] - t.y) || 1, arm = sh[2] - this.site.ground(t.x, t.y) + .4;
      const base = this.view.climbLegPoint(s.tower, 0, side), top = this.view.climbLegPoint(s.tower, arm, side);
      const gate = antiClimb(this.site.design).z;
      await this.animate(s.end - s.start, s.start, k => {
        const lerp = (a, b, f) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, f)));
        const up = k < .12 ? lerp(foot, base, k / .06) : k < .85 ? lerp(base, top, (k - .12) / .73) : lerp(top, sh, (k - .85) / .15);
        this.view.gear.setGate(s.tower, k < .04 ? 0 : k < .12 ? (k - .04) / .08 : k < .97 ? 1 : 0);
        if (k >= .12 && this.view.gear.gateOpen(s.tower) < 1 && up[2] - base[2] > gate) up[2] = base[2] + gate; // 扉が開いていないと上がれない
        this.view.show(this.view.person, k < 1 ? up : null);
        this.view.setLines([...this.ropeDone, ...hung, [foot, up, 'rope6']]);
      });
      this.view.gear.setGate(s.tower, 0);
      this.view.glowSheave(s.tower, false);
      if (s.tower === 0 || s.tower === n - 1) hung.push([sh, foot, 'rope6']);
      this.sfx.play('clunk', .4);
    }
    this.ropeDone = [];
    const spans = [];
    for (let i = 0; i < n - 1; i++) spans.push(...this.#hang(i, 'rope6', stage.lines[0].back_tension));
    this.view.setLines([...spans, ...hung]);
    this.toast('4基の金車にロープが通りました', 'ok');
    this.sfx.play('chime', .5);
    await this.sleep(.8);
  }

  // ---------------------------------------------------------------- ③ エンジン場・ドラム場
  async chooseSites() {
    this.setMode('sites', 'sites');
    this.view.overview();
    const sel = {west: 'W1', east: 'E1', engine: 'east', protect: false}, info = h('div.mapinfo');
    this.panel('mapwide', h('h2', 'エンジン場とドラム場を決める'), h('div.mapbox', this.map.canvas, info));
    this.#fitMap();
    const ids = () => ({engine: sel[sel.engine], drum: sel[sel.engine === 'east' ? 'west' : 'east']});
    const refresh = () => {
      const {engine, drum} = ids(), d = siteEval(this.site, drum, 'drum'), e = siteEval(this.site, engine, 'engine');
      const route = makeRoute(this.site, drum, engine), cap = stage.pull.capacity;
      this.map.draw({sites: true, roles: {[engine]: 'engine', [drum]: 'drum'}, route: route.points.map(p => [p[0], p[1]])});
      this.view.markSites({[engine]: 'engine', [drum]: 'drum'});
      const roads = roadUnderLine(this.site);
      const col = x => [
        h('td', {'data-tone': x.allowed ? 'ink' : 'bad'}, `${x.id} ${x.name}${x.allowed ? '' : '（不可）'}`),
        h('td', {'data-tone': x.truck ? 'ok' : 'warn'}, x.truck ? '入れる' : 'クローラで運ぶ'),
        h('td', `${x.setup_min.toFixed(0)}分`), h('td', yen(x.haul_yen + x.land_yen)),
        h('td', {'data-tone': x.guy ? 'warn' : 'ok'}, `${x.deflection.toFixed(0)}°${x.guy ? '（仮支線が要る）' : ''}`)];
      const tension = v => {
        const t = engineTension(this.site, route, 'conductor', v);
        return h('span', {'data-tone': t > cap ? 'bad' : t > cap * .9 ? 'warn' : 'ok'}, `${v}m/分で${(t / 1000).toFixed(1)}kN`);
      };
      info.replaceChildren(
        h('table.sites', h('thead', h('tr', ['', '場所', 'トラック', '据付', '運搬＋借地', '振り角'].map(x => h('th', x)))),
          h('tbody', h('tr', h('th', 'ドラム場'), col(d)), h('tr', h('th', 'エンジン場'), col(e)))),
        h('p', `線の長さ ${route.length.toFixed(0)}m。新線を引くときの張力（延線機の能力 ${(cap / 1000).toFixed(0)}kN）: `, tension(20), '・', tension(40)),
        ...[roads.length ? h('p', {'data-tone': sel.protect ? 'ok' : 'warn'}, `${roads.join('・')}の上を線が通ります。防護（ネット）: ${sel.protect ? `あり（${yen(stage.contract.protect_yen)}）` : 'なし ── 線を通すたびに安全違反'}`) : null,
        d.allowed ? null : h('p', {'data-tone': 'bad'}, d.reason)].filter(Boolean));
      this.hints([['Enter', 'この配置で据え付ける', {disabled: !d.allowed}], ['1', '西: W1'], ['2', '西: W2'], ['3', '東: E1'], ['4', '東: E2'],
        ['e', `向きを入れ替える（今: エンジン場が${sel.engine === 'east' ? '東' : '西'}）`], ['p', sel.protect ? '防護をやめる' : '防護を置く']]);
      return d.allowed;
    };
    let ok = refresh();
    const pick = id => { sel[this.site.site(id).end] = id; this.sfx.play('coin', .3); };
    this.map.onTap = p => {
      for (const end of ['west', 'east']) for (const c of stage.sites[end])
        if (Math.hypot(c.x - p[0], c.y - p[1]) < 30) { pick(c.id); ok = refresh(); return; }
    };
    for (;;) {
      const k = await this.key(['Enter', '1', '2', '3', '4', 'e', 'p']);
      if (k in {1: 0, 2: 0, 3: 0, 4: 0}) pick(['W1', 'W2', 'E1', 'E2'][Number(k) - 1]);
      if (k === 'e') sel.engine = sel.engine === 'east' ? 'west' : 'east';
      if (k === 'p') sel.protect = !sel.protect;
      if (k === 'Enter') {
        if (ok) break;
        this.sfx.play('buzz', .5);
      }
      ok = refresh();
    }
    this.map.onTap = null;
    this.sfx.play('clunk', .6);
    this.choice = {...ids(), protect: sel.protect};
  }

  async runSetup() {
    this.setMode('run', 'sites');
    this.panel(null);
    const {drum, engine, protect} = this.choice, r = this.job.setSites(drum, engine, protect);
    this.hints([[null, 'ドラム・延線機を運んで据え付けています'], ['c', '視点を戻す']]);
    this.view.placeMachines(drum, engine);
    if (this.job.stats.guys) this.toast(this.job.log.at(-1)[2], 'warn', 4);
    const half = (r.end - r.start) / 2;
    for (const [i, id] of [drum, engine].entries()) {
      const c = this.site.site(id);
      this.view.focus({target: [c.x, c.y, 8], dist: 140, az: c.end === 'west' ? 200 : -20, el: 25});
      this.sfx.play('wrench', .5);
      await this.animate(half, r.start + half * i, () => {});
    }
    this.lightRope = this.job.route;
    this.drawPull(null);
  }

  // ---------------------------------------------------------------- ④⑤ 延線
  /** 線を描く: ドラム場側から接続部までが heavy、そこからエンジン場までが light。 */
  drawPull(pull) {
    const route = this.job.route, s = pull?.s ?? 0, heavy = pull?.heavy ?? 'rope6', light = pull?.light ?? 'rope6';
    const v = pull ? this.speed : 0, segs = [], pts = route.points;
    const tb = id => backTension(this.site, id, v);
    const piece = (a, b, s0, s1) => {
      if (s1 <= s) return segs.push([a, b, heavy]);
      if (s0 >= s) return segs.push([a, b, light]);
      const k = (s - s0) / (s1 - s0), m = a.map((x, i) => x + (b[i] - x) * k);
      segs.push([a, m, heavy], [m, b, light]);
    };
    piece(pts[0], pts[1], route.s[0], route.s[1]);
    const ten = tb(pull ? heavy : 'rope6'); // ルールと同じく、どの径間もドラム側の張力で垂れる
    for (let k = 0; k < pts.length - 3; k++) {
      const w = pull ? pull.spanWeight(k) : this.site.lines.rope6.w, s0 = route.s[k + 1], s1 = route.s[k + 2], n = 24;
      for (let i = 0; i < n; i++) piece(spanHeight(route, k, w, ten, i / n), spanHeight(route, k, w, ten, (i + 1) / n), s0 + (s1 - s0) * i / n, s0 + (s1 - s0) * (i + 1) / n);
    }
    piece(pts.at(-2), pts.at(-1), route.s.at(-2), route.s.at(-1));
    this.view.setLines(segs);
    // 接続部の位置（カメラが追う）
    let i = 0;
    while (i < route.s.length - 2 && route.s[i + 1] < s) i++;
    const k = clamp((s - route.s[i]) / (route.s[i + 1] - route.s[i]), 0, 1);
    return pts[i].map((x, j) => x + (pts[i + 1][j] - x) * k);
  }

  async runPull(n) {
    const pull = this.job.startPull(), p = stage.pull, title = n ? '10mmワイヤで新線を引く' : '6mmロープで10mmワイヤを引く';
    this.setMode('pull', n ? 'pull2' : 'pull1');
    this.speed = 0;
    const start = this.job.stats.elapsed;
    const speed = h('p.big'), gauge = h('div.tension', h('i'), h('b')), tensionText = h('p.read'), margins = h('table.margins'), next = h('p'), state = h('p');
    const strip = h('canvas.strip', {width: 560, height: 46});
    this.panel('side pull', h('h2', title), h('p.note', '延線速度'), speed, h('p.note', `延線機の張力（能力 ${(p.capacity / 1000).toFixed(0)}kN）`), gauge, tensionText,
      h('p.note', '線の下の余裕（いちばん近づく所）'), margins, next, state, h('p.note', '線の入れ替わり（左がドラム場、右がエンジン場）'), strip);
    this.hints([['ArrowUp', `速く（+${p.speed_step}m/分）`], ['ArrowDown', `遅く（−${p.speed_step}m/分）`], [' ', '止める'], ['c', '視点を戻す']]);
    this.onKey = k => {
      if (k === 'ArrowUp') this.speed = Math.min(p.speed_max, this.speed + p.speed_step);
      if (k === 'ArrowDown') this.speed = Math.max(0, this.speed - p.speed_step);
      if (k === ' ') this.speed = 0;
    };
    let acc = 0, fresh = [];
    const route = this.job.route;
    await new Promise((res, rej) => {
      this.sleepers.push({at: Infinity, res, rej}); // 中断（一時停止→やめる）で止められるように
      const waiter = this.sleepers.at(-1);
      this.update = dt => {
        acc += dt * PULL_MIN_PER_S;
        while (acc >= STEP_MIN && !pull.done) {
          acc -= STEP_MIN;
          fresh = pull.step(this.speed, STEP_MIN);
          for (const [, kind, text] of fresh) {
            const bad = ['snag', 'overload', 'contact', 'damage'].includes(kind);
            this.toast(text, kind === 'pass' ? 'ok' : bad ? 'bad' : 'warn', bad ? 4.5 : 2.5);
            if (bad) { this.speed = 0; this.sfx.play(kind === 'damage' ? 'buzz' : 'alarm', .5); } else this.sfx.play('coin', .3);
          }
        }
        this.clock = start + pull.t;
        const at = this.drawPull(pull);
        this.view.spin = this.speed / 20;
        this.view.focus({target: at, dist: 160, az: -80, el: 16});
        this.#pullPanel(pull, {speed, gauge, tensionText, margins, next, state, strip}, route);
        if (pull.done) { this.update = null; this.sleepers.splice(this.sleepers.indexOf(waiter), 1); res(); }
      };
    });
    this.onKey = null;
    this.view.spin = 0;
    this.job.finishPull(pull);
    for (const e of this.job.log.filter(l => l[1] === 'violation').slice(-1)) if (!this.job.stats.protected) this.toast(e[2], 'bad', 4);
    this.toast(`${this.site.lines[pull.heavy].name}が全区間に通りました`, 'ok');
    this.sfx.play('chime', .5);
    await this.sleep(1);
  }

  #pullPanel(pull, ui, route) {
    const p = stage.pull, t = pull.hold > 0 ? 0 : engineTension(this.site, route, pull.heavy, this.speed);
    ui.speed.textContent = `${this.speed} m/分`;
    ui.speed.dataset.tone = this.speed > p.snag_speed ? 'warn' : 'ink';
    const k = Math.min(1, t / (p.capacity * 1.25));
    ui.gauge.firstChild.style.width = `${k * 100}%`;
    ui.gauge.dataset.tone = t > p.capacity ? 'bad' : t > p.capacity * .9 ? 'warn' : 'ok';
    ui.gauge.lastChild.style.left = `${100 / 1.25}%`;
    ui.tensionText.textContent = pull.hold > 0 ? '停止中' : `${(t / 1000).toFixed(1)} kN`;
    const rows = pull.margins.map(([m, name], k) => {
      const a = this.site.towers[route.towers[k]].id, b = this.site.towers[route.towers[k + 1]].id;
      return h('tr', h('th', `${a}〜${b}`), h('td', {'data-tone': m < 0 ? 'bad' : m < 3 ? 'warn' : 'ok'}, `${m.toFixed(1)}m（${name}）`));
    });
    ui.margins.replaceChildren(h('tbody', rows));
    const ahead = route.s.slice(1, -1).map((s, i) => [s - pull.s, i + 1]).filter(([, k]) => !pull.passed.includes(k));
    if (ahead.length) {
      const [d, k] = ahead[0], name = this.site.towers[route.towers[k - 1]].id;
      ui.next.textContent = `つなぎ目: 次の金車（${name}）まで ${Math.max(0, d).toFixed(0)}m${d < 30 ? ` ── ${p.snag_speed}m/分以下で通す` : ''}`;
      ui.next.dataset.tone = d < 30 && this.speed > p.snag_speed ? 'bad' : d < 30 ? 'warn' : 'ink';
    } else {
      ui.next.textContent = `つなぎ目: エンジン場まで ${(route.length - pull.s).toFixed(0)}m`;
      ui.next.dataset.tone = 'ink';
    }
    ui.state.textContent = pull.hold > 0 ? `手戻りで停止中（あと ${pull.hold.toFixed(1)}分）` : this.speed ? '' : '止まっています ── ↑で巻き取りを始める';
    ui.state.dataset.tone = pull.hold > 0 ? 'bad' : 'warn';
    this.#strip(ui.strip, pull, route);
  }

  #strip(c, pull, route) {
    const g = c.getContext('2d'), W = c.width, H = c.height, x = s => 10 + s / route.length * (W - 20), color = {rope6: '#ff8a2a', wire10: '#a8b0ba', conductor: '#cfd5dc'};
    g.clearRect(0, 0, W, H);
    g.lineCap = 'round';
    g.lineWidth = pull.heavy === 'conductor' ? 9 : 6; g.strokeStyle = color[pull.heavy];
    g.beginPath(); g.moveTo(x(0), H / 2); g.lineTo(x(pull.s), H / 2); g.stroke();
    g.lineWidth = pull.light === 'rope6' ? 3 : 6; g.strokeStyle = color[pull.light];
    g.beginPath(); g.moveTo(x(pull.s), H / 2); g.lineTo(x(route.length), H / 2); g.stroke();
    g.fillStyle = '#f5f7fa'; g.font = '11px system-ui'; g.textAlign = 'center';
    route.s.slice(1, -1).forEach((s, i) => { g.fillRect(x(s) - 1, H / 2 - 12, 2, 24); g.fillText(this.site.towers[route.towers[i]].id, x(s), 11); });
    g.fillStyle = '#ffce54'; g.beginPath(); g.arc(x(pull.s), H / 2, 6, 0, 2 * Math.PI); g.fill();
  }

  // ---------------------------------------------------------------- ⑥ 精算
  async result() {
    this.setMode('result', 'result');
    this.onKey = null;
    const r = this.job.finish(), st = this.job.stats;
    const best = load().best, order = 'SABCD';
    if (!best || order.indexOf(r.rank) < order.indexOf(best)) save({best: r.rank});
    this.view.overview();
    const trouble = this.job.log.filter(([, kind]) => kind !== 'pass');
    const stamp = h('p.stamp', {'data-rank': r.rank}, r.rank);
    this.panel('result',
      h('p.sub', st.completed ? '延線 完了' : '延線 未完了'), h('h2', `精算 ${yen(r.total)}`),
      h('div.bill',
        h('table', h('tbody', r.lines.map(([label, v]) => h('tr', h('th', label), h('td', {'data-tone': v < 0 ? 'bad' : 'ink'}, yen(v)))))),
        h('div.grade', stamp, h('small', `呼び線: ${st.method === 'drone' ? 'ドローン' : '人力'} / ドラム場 ${this.choice.drum}・エンジン場 ${this.choice.engine}`))),
      h('h3', '完了確認'),
      h('table.checks', h('tbody', r.checks.map(([a, b, ok]) => h('tr', h('th', a), h('td', {'data-tone': ok ? 'ok' : 'bad'}, `${ok ? '○' : '×'} ${b}`))))),
      h('h3', `起きたこと（${trouble.length}件）`),
      h('ul.log', trouble.length ? trouble.map(([t, , text]) => h('li', `${clock(t)} ${text}`)) : h('li', 'なし')));
    this.hints([['Enter', 'タイトルへ']]);
    this.sfx.play('chime', .7);
    setTimeout(() => stamp.classList.add('on'), 400);
    await this.key(['Enter']);
  }
}

// ---------------------------------------------------------------- 起動
const stageEl = document.getElementById('stage');
try {
  await new StringingGame(document.getElementById('scene'), stageEl).run();
} catch (e) {
  console.error(e);
  stageEl.dataset.mode = 'error';
  const p = document.getElementById('panel');
  p.hidden = false; p.className = 'panel center';
  p.replaceChildren(h('h2', '3D現場を起動できませんでした'), h('p', 'WebGL 2 が使えるブラウザで、もう一度読み込んでください。'));
}

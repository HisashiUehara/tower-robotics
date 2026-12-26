// 張替の縦切り版（ブラウザ版）。1径間・1L上相・工程1〜5（決定27・31）。
// 工法と監視員 → ①安全の準備 → ②仕掛け準備 → ③巻き取り・クランプ解体 → ④スリーブの処理 → ⑤延線金車に入れる → 精算。
// ルールは rewiring-model.mjs（PC版 towersim/rewiring/model.py と一致）。ステージは JSON から読む。
import stage from '../assets/stages/rewiring/one_span.json';
import towerSpec from '../assets/stages/towers/standard_50m.json';
import {Job, Line, SLEEVE_NAME, STEP_NAME} from './rewiring-model.mjs';
import {RewiringView} from './rewiring-view.mjs';
import {Sfx} from './sound.mjs';

const PHASES = [['safety', STEP_NAME.safety], ['rig', STEP_NAME.rig], ['release', STEP_NAME.release], ['sleeve', STEP_NAME.sleeve],
  ['mount', STEP_NAME.mount], ['result', '完了確認・精算']];
// 一言カード（docs/PLAN.md D-7）
const CARDS = {
  safety: '止めた回線でも、隣の回線が送電していると電気が乗ってきます。だから必ず検電してから、接地線を付けます。',
  rig: '作業員が電線の上に乗って、道具をワイヤで組みます。',
  release: 'クランプを外す前に、少しだけ巻き取って電線の力を道具に移します。隣の鉄塔と無線で声を掛け合いながら進めます。',
  sleeve: 'スリーブ（つなぎ目）は金車を通りません。切ってクランプとワイヤに替え、電線を一本ものにします。',
  mount: '隣の鉄塔が「よし」と返すまで、次へ進みません。片側だけ金車に入っていると、引いたときに外れます。',
  flip: '風で吊金車がひっくり返ることがあります。風の合間を見て、すぐに戻します。',
  swing: '作業中の電線はたるんでいるので、風で隣の回線へ振れます。送電中の線に近づけたら、大停電です。'
};
const KEYCAP = {Enter: 'Enter', Escape: 'Esc', ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓'};
const KEYS = /^(Enter|Escape|ArrowUp|ArrowDown|[ 1-6kgfrsmqwvhlo])$/;
const STORE = 'tower-rewiring';
const RADIO = [['w', '巻け'], ['h', '止め'], ['l', '緩め'], ['o', 'よし']]; // 数字キーは選択肢に使うので、無線は文字キー
const ARMS = [['1', '1L', '上相'], ['2', '1L', '中相'], ['3', '1L', '下相'], ['4', '2L', '上相'], ['5', '2L', '中相'], ['6', '2L', '下相']];
const SLEEVE_SHOWN = ['clamp_b', 'wire_a', 'cut', 'wire_b', 'clamp_a']; // 画面に並べる順（正しい順番はプレイヤーが決める）
const ANIM_S = .9; // 作業1つの演出の秒数

class Abort extends Error {}
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } };
const save = patch => { try { localStorage.setItem(STORE, JSON.stringify({...load(), ...patch})); } catch { /* 保存できなくても遊べる */ } };
const yen = n => `${Math.round(n).toLocaleString('ja-JP')}円`;
const clock = min => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const kN = n => `${(n / 1000).toFixed(1)} kN`;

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

const btn = (key, label, small, opt = {}) =>
  h(`button.choice${opt.cls ? `.${opt.cls}` : ''}`, {'data-key': key, disabled: opt.disabled}, h('kbd', KEYCAP[key] ?? key.toUpperCase()),
    h('span', h('b', label), small ? h('small', small) : null));

class RewiringGame {
  time = 0; paused = false; keyWaiter = null; sleepers = []; update = null;

  constructor(canvas, stageEl) {
    this.line = new Line(stage, towerSpec);
    this.view = new RewiringView(canvas, this.line);
    this.sfx = new Sfx(load().muted ?? false);
    this.$ = Object.fromEntries([...stageEl.querySelectorAll('[id]')].map(el => [el.id, el]));
    this.stageEl = stageEl;
    this.steps = PHASES.map(([, name], i) => h('li', `${'①②③④⑤⑥'[i]} ${name}`));
    this.$.steps.append(...this.steps);
    addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if ((key === 'Enter' || key === ' ') && document.activeElement?.matches('button:focus-visible')) return;
      if (!KEYS.test(key)) return;
      e.preventDefault();
      if (!e.repeat) this.press(key);
    });
    stageEl.addEventListener('click', e => {
      const b = e.target.closest('button[data-key]');
      if (b && !b.disabled) { this.press(b.dataset.key); if (e.detail) b.blur(); }
    });
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => this.sfx.unlock(), {capture: true});
    this.$.mute.onclick = () => this.toggleMute();
    this.#showMute();
    window.rewiring = this; // ブラウザ通しテストが状態を読む
  }

  // ---------------------------------------------------------------- 時間と入力（延線の画面と同じ作り）
  frame = now => {
    const dt = clamp((now - (this.last ?? now)) / 1000, 0, .1);
    this.last = now;
    if (!this.paused) {
      this.time += dt;
      this.update?.(dt);
      for (const s of this.sleepers.filter(s => this.time >= s.at)) { this.sleepers.splice(this.sleepers.indexOf(s), 1); s.res(); }
    }
    this.#status();
    if (this.job) this.view.draw(this.look());
    this.view.render(dt);
    requestAnimationFrame(this.frame);
  };

  sleep(sec) { return new Promise((res, rej) => this.sleepers.push({at: this.time + sec, res, rej})); }

  press(key) {
    if (key === 'm') return this.toggleMute();
    if (key === 'v') return this.view.resetUser();
    if (key === 'Escape' && this.mode !== 'title' && this.mode !== 'result') return this.togglePause();
    if (this.paused) { if (key === 'q') this.abort(); return; }
    this.onKey?.(key);
    if (this.keyWaiter?.keys.includes(key)) { const w = this.keyWaiter; this.keyWaiter = null; w.res(key); }
  }

  key(keys) { return new Promise((res, rej) => { this.keyWaiter = {keys, res, rej}; }); }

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
    if (['result', 'title'].includes(mode)) this.$.toasts.replaceChildren();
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
    const cur = PHASES.findIndex(([id]) => id === this.phase), c = stage.contract, j = this.job;
    this.$.phase.textContent = cur >= 0 ? `${'①②③④⑤⑥'[cur]} ${PHASES[cur][1]}` : '';
    this.$.clock.textContent = `工期 ${clock(j.st.minutes)} / ${clock(c.deadline_min)}`;
    this.$.clock.dataset.tone = j.st.minutes > c.deadline_min ? 'bad' : 'ink';
    const w = j.wind(), stop = stage.wind.stop;
    this.$.wind.textContent = `風速 ${(Math.ceil(w * 10 - 1e-9) / 10).toFixed(1)} m/s`; // 切り上げ: 表示が 7.0 なら本当に 7 以下
    this.$.windbox.dataset.tone = w > stop ? 'bad' : w > stop - 2 ? 'warn' : 'ok';
    this.$.windbar.style.width = `${Math.min(w, 25) / 25 * 100}%`;
    this.steps.forEach((el, i) => { el.className = i === cur ? 'now' : i < cur ? 'done' : ''; });
  }

  /** 3D表示に渡す、今の様子。 */
  look() {
    const j = this.job, rope = stage.countermeasures.rope;
    const sway = j.rope_s < 0 ? 0 : Math.min(1, j.rope_s / rope.rig_s);
    return {
      tension: j.tension, wind: j.wind(), factor: j.ropeReady() ? rope.factor : 1, sway,
      grounded: [...j.grounded], mount: j.mount_id, inserted: j.inserted,
      onLine: ['release', 'sleeve', 'mount'].includes(j.step) || (j.step === 'rig' && this.mode !== 'choose'),
      crew: j.step !== 'safety' || this.mode === 'safety',
      hanger: j.st.method === 'hanging' && ['sleeve', 'mount'].includes(j.step), flipped: j.flipped
    };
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

  /** 突風のときのひとこと（工程の途中なので、時間を止めずに出す）。 */
  cardToast(id) {
    const seen = load().cards ?? [];
    if (seen.includes(id)) return;
    this.toast(`現場のひとこと: ${CARDS[id]}`, 'ink', 7);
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
    this.view.setLines([]);
    const best = load().best;
    this.panel('title',
      h('h1', '既設線の張替'),
      h('p.sub', '1径間（鉄塔2基・高さ50m級）。1L を止めて上相の電線を延線できる状態にする。2L は送電中'),
      h('button.menu', {'data-key': 'Enter'}, h('b', '工事を始める'), h('span', '安全の準備 → 仕掛け準備 → 巻き取り・クランプ解体 → スリーブの処理 → 延線金車')),
      best ? h('p.best', `これまでの最高ランク ${best}`) : null,
      h('p.note', '数値はゲーム用の簡略モデルで、実際の設計値ではありません。'),
      h('p.note', h('a', {href: './stringing.html'}, '新線の延線へ'), ' ・ ', h('a', {href: './index.html'}, '組立（基礎＋1段目）へ')));
    this.hints([['Enter', '始める']]);
    await this.key(['Enter']);
  }

  async play() {
    const {method, monitor} = await this.choosePlan();
    this.job = new Job(this.line, {method, monitor, draws: Array.from({length: 12}, () => Math.random())});
    this.winding = false;
    this.view.front();
    await this.card('safety');
    if (await this.safety()) {
      await this.card('rig');
      await this.rig();
      await this.card('release');
      if (await this.release()) {
        await this.card('sleeve');
        if (await this.sleeveStep()) {
          await this.card('mount');
          await this.mountStep();
        }
      }
    }
    await this.result();
  }

  // ---------------------------------------------------------------- 工法と監視員
  async choosePlan() {
    this.setMode('choose', null);
    const m = Object.fromEntries(stage.methods.map(x => [x.id, x])), mon = stage.countermeasures.monitor;
    this.panel('center',
      h('h2', '工法を選ぶ'),
      h('div.choices',
        btn('1', m.hanging.name, '吊金車で電線を受ける。段取りが早いが、風で吊金車が反転することがある'),
        btn('2', m.sheave.name, `延線金車に載せ替えて受ける。反転しないが、段取りが ${m.sheave.extra_min}分 長い`)));
    this.hints([['1', m.hanging.name], ['2', m.sheave.name]]);
    const method = (await this.key(['1', '2'])) === '1' ? 'hanging' : 'sheave';
    this.sfx.play('clunk', .6);
    this.panel('center',
      h('h2', '監視員を置くか'),
      h('div.choices',
        btn('1', '置く', `${yen(mon.yen)}。突風が来る ${mon.lead_s}秒前に知らせてくれる`),
        btn('2', '置かない', '突風は来てから気づく')));
    this.hints([['1', '置く'], ['2', '置かない']]);
    const monitor = (await this.key(['1', '2'])) === '1';
    this.sfx.play('clunk', .6);
    return {method, monitor};
  }

  // ---------------------------------------------------------------- ① 安全の準備
  async safety() {
    this.setMode('safety', 'safety');
    let arm = null;
    const j = this.job, diagram = h('div.arms'), info = h('p.read');
    const refresh = () => {
      const row = side => ARMS.filter(([, c]) => c === side).map(([key, c, p]) => {
        const k = j.key(c, p), tags = [j.checked.has(k) ? '検電済' : '', j.grounded.has(k) ? '接地済' : ''].filter(Boolean).join('・');
        return h(`button.arm${arm === key ? '.on' : ''}`, {'data-key': key}, h('kbd', key), h('b', `${c} ${p}`), h('small', tags || '—'));
      });
      diagram.replaceChildren(
        h('div.col', h('p.note', '−y 側: 2L（送電中）'), ...row('2L')),
        h('div.mast', h('p.note', `${stage.towers[0].id}`), h('i')),
        h('div.col', h('p.note', '+y 側: 1L（停止・作業する側）'), ...row('1L')));
      info.textContent = arm ? `選んだ腕金: ${ARMS[arm - 1][1]} ${ARMS[arm - 1][2]}` : '腕金を選んでから、検電・接地をする';
    };
    this.panel('side safety', h('h2', '検電と接地線の取り付け'), h('p.note', '腕金の図（線の方向から見た No.1）'), diagram, info,
      h('p.note', `作業するのは ${stage.target.circuit}${stage.target.phase}。`));
    this.hints([['k', '検電する'], ['g', '接地線を付ける'], ['Enter', '電線に乗る']]);
    refresh();
    for (;;) {
      const k = await this.key(['1', '2', '3', '4', '5', '6', 'k', 'g', 'Enter']);
      if (k === 'Enter') break;
      if (/[1-6]/.test(k)) { arm = Number(k); refresh(); continue; }
      if (!arm) { this.toast('先に腕金を選ぶ', 'warn'); continue; }
      const [, c, p] = ARMS[arm - 1], r = k === 'k' ? j.check(c, p) : j.ground(c, p);
      if (r === 'accident') return this.fail();
      this.sfx.play(k === 'k' ? 'coin' : 'wrench', .5);
      this.toast(j.log.at(-1)[2], j.log.at(-1)[1] === 'violation' ? 'bad' : 'ok');
      if (j.log.at(-2)?.[1] === 'violation' && j.log.at(-1)[1] !== 'violation') this.toast(j.log.at(-2)[2], 'bad');
      refresh();
    }
    const before = j.st.violations.length;
    if (j.leaveSafety() === 'accident') return this.fail();
    if (j.st.violations.length > before) this.toast(j.st.violations.at(-1), 'bad', 4);
    return true;
  }

  async fail() {
    this.sfx.play('alarm', .6);
    this.toast(`事故: ${this.job.st.accident}`, 'bad', 6);
    this.update = null; this.onKey = null;
    this.setMode('accident');
    await this.sleep(2.5);
    return false;
  }

  // ---------------------------------------------------------------- ② 仕掛け準備
  async rig() {
    this.setMode('choose', 'rig');
    this.view.work();
    this.panel('center',
      h('h2', '電線に乗って、道具をワイヤで組む'),
      h('div.choices', ...stage.tools.map((t, i) => btn(String(i + 1), t.name))),
      h('p.note', '道具の使い分けは確認中のため、この版ではどれを選んでも結果は同じです。'));
    this.hints(stage.tools.map((t, i) => [String(i + 1), t.name]));
    const k = await this.key(stage.tools.map((_, i) => String(i + 1)));
    this.job.rig(stage.tools[Number(k) - 1].id);
    this.sfx.play('wrench', .5);
    this.toast(this.job.log.at(-1)[2], 'ok');
    await this.sleep(ANIM_S);
  }

  // ---------------------------------------------------------------- 無線と時間（工程3〜5）
  radioPanel() {
    return h('div.radio', h('p.note', `無線（${stage.towers[1].id} の班へ）`),
      h('div.row', ...RADIO.map(([k, w]) => h('button.chip', {'data-key': k}, h('kbd', k), w))), h('ul.talk'));
  }

  talk(text, tone) {
    const ul = this.$.panel.querySelector('ul.talk');
    if (!ul) return;
    ul.append(h('li', {'data-tone': tone}, text));
    while (ul.children.length > 4) ul.firstChild.remove();
  }

  radioKey(k) {
    const w = RADIO.find(([key]) => key === k)?.[1];
    if (!w) return false;
    this.job.radio(w);
    this.talk(`こちら: 「${w}」`, 'ink');
    this.sfx.play('coin', .3);
    return true;
  }

  /** 時間を進める。返り値の出来事を画面に出す。 */
  tickLoop(onEvents, onFrame) {
    this.update = dt => {
      const ev = this.job.tick(dt, this.winding);
      for (const [kind, text] of ev) {
        if (kind === 'reply') { this.talk(text, 'ok'); continue; }
        const tone = kind === 'accident' ? 'bad' : kind === 'calm' ? 'ok' : 'warn';
        this.toast(text, tone, kind === 'accident' ? 6 : 3.5);
        if (kind === 'flip' || kind === 'close' || kind === 'gust') this.sfx.play('alarm', .4);
      }
      onEvents?.(ev);
      onFrame?.();
      if (this.job.st.accident && this.keyWaiter) { const w = this.keyWaiter; this.keyWaiter = null; w.res('Enter'); } // 事故: 待っている操作を終わらせる
    };
  }

  // ---------------------------------------------------------------- ③ 巻き取り・クランプ解体
  async release() {
    this.setMode('release', 'release');
    this.view.work();
    const j = this.job, hold = this.line.c.hold_tension, cap = stage.wind_capacity;
    const clampBar = h('div.tension', h('i')), toolBar = h('div.tension', h('i'), h('b')), clampText = h('p.read'), toolText = h('p.read');
    const state = h('p'), nb = h('p.read');
    this.panel('side work', h('h2', '少し巻き取って、力をクランプから道具へ移す'),
      h('p.note', 'クランプ装置が持っている力'), clampBar, clampText,
      h('p.note', `道具（レバー）が持っている力（能力 ${kN(cap)}）`), toolBar, toolText, nb, state, this.radioPanel());
    toolBar.lastChild.style.left = '100%';
    const frame = () => {
      clampBar.firstChild.style.width = `${j.clamp_load / hold * 100}%`;
      clampBar.dataset.tone = j.clamp_load > stage.release.done_ratio * hold ? 'warn' : 'ok';
      clampText.textContent = kN(j.clamp_load);
      toolBar.firstChild.style.width = `${Math.min(1, j.tool_load / cap) * 100}%`;
      toolBar.dataset.tone = j.tool_load > cap * .9 ? 'bad' : 'ok';
      toolText.textContent = kN(j.tool_load);
      nb.textContent = `隣の鉄塔: ${j.pending.length ? '（返事待ち）' : `「${j.neighbor}」の状態`}`;
      state.textContent = this.winding ? (j.neighbor === '巻け' ? '巻いています' : '巻いているが、隣が巻いていないので力が移らない') : '止まっています ── ↑で巻く';
      state.dataset.tone = this.winding && j.neighbor !== '巻け' ? 'warn' : 'ink';
    };
    this.hints([['ArrowUp', '巻く／止める'], ['Enter', 'クランプ装置を解体']]);
    let done = false;
    this.onKey = k => {
      if (this.radioKey(k)) return;
      if (k === 'ArrowUp') this.winding = !this.winding;
      if (k === 'ArrowDown' || k === ' ') this.winding = false;
    };
    this.tickLoop(null, frame);
    for (;;) {
      await this.key(['Enter']);
      this.winding = false;
      if (j.over) return this.fail();
      const before = j.st.violations.length;
      if (j.clampOff() === 'accident') return this.fail();
      if (j.st.violations.length > before) this.toast(j.st.violations.at(-1), 'bad', 4);
      done = true;
      break;
    }
    this.sfx.play('wrench', .6);
    this.toast('クランプ装置を解体した', 'ok');
    return done;
  }

  // ---------------------------------------------------------------- ④ スリーブの処理
  async sleeveStep() {
    this.setMode('sleeve', 'sleeve');
    const j = this.job, list = h('ol.done'), state = h('p');
    this.panel('side work', h('h2', '直線スリーブの処理 ── 電線を一本ものにする'),
      h('p.note', '作業を正しい順番で選ぶ'),
      h('div.choices.small', ...SLEEVE_SHOWN.map((a, i) => btn(String(i + 1), SLEEVE_NAME[a]))),
      h('p.note', '済んだ作業'), list, state, this.radioPanel());
    this.hints([['f', '吊金車を戻す'], ['Enter', '次へ（延線金車）']]);
    const frame = () => {
      list.replaceChildren(...j.sleeve_done.map(a => h('li', SLEEVE_NAME[a])));
      for (const b of this.$.panel.querySelectorAll('.choices button')) b.disabled = j.sleeve_done.includes(SLEEVE_SHOWN[Number(b.dataset.key) - 1]);
      state.textContent = j.flipped ? `吊金車が反転している！ 風が ${stage.gusts.flip.fix_max_wind}m/s 以下になったら F で戻す` : j.wind() > stage.wind.stop ? `風速 ${stage.wind.stop}m/s 超え ── 作業は待つ` : '';
      state.dataset.tone = j.flipped || j.wind() > stage.wind.stop ? 'bad' : 'ink';
    };
    let busy = false;
    this.onKey = k => {
      if (this.radioKey(k)) return;
      if (k === 'f') {
        const r = j.fixFlip();
        if (r === 'ok') { this.toast('吊金車を戻した', 'ok'); this.sfx.play('clunk', .6); }
        if (r === 'windy') this.toast(j.log.at(-1)[2], 'warn');
      }
      if (/[1-5]/.test(k) && !busy) {
        const a = SLEEVE_SHOWN[Number(k) - 1], before = j.st.violations.length, r = j.sleeve(a);
        if (r === 'order') { this.toast('その作業は、まだ先です（順番が違う）', 'warn'); return; }
        if (r === 'flipped') { this.toast('吊金車が反転している。先に戻す', 'bad'); return; }
        if (j.st.violations.length > before) this.toast(j.st.violations.at(-1), 'bad', 4);
        this.sfx.play('wrench', .5);
        busy = true;
        this.sleep(ANIM_S).then(() => { busy = false; }, () => {});
      }
    };
    this.tickLoop(ev => { if (ev.some(([k]) => k === 'flip')) this.cardToast('flip'); }, frame);
    for (;;) {
      await this.key(['Enter']);
      if (j.over) return this.fail();
      if (j.leaveSleeve() === 'ok') break;
      this.toast(j.flipped ? '吊金車が反転したままです' : '突風がおさまるまで待つ', 'warn');
    }
    if (j.over) return this.fail();
    if (!j.onePiece) this.toast('スリーブの処理が終わっていない（一本ものになっていない）', 'warn', 4);
    return true;
  }

  // ---------------------------------------------------------------- ⑤ 延線金車に入れる
  async mountStep() {
    this.setMode('choose', 'mount');
    this.update = null;
    this.onKey = null;
    const near = id => this.line.liveClearance(this.line.c.work_tension, stage.wind.base, id, false)[0].toFixed(1);
    this.panel('center',
      h('h2', '延線金車をどこに設置するか'),
      h('div.choices', ...stage.mounts.map((m, i) => btn(String(i + 1), m.name, `2L との横の間隔（風が弱いとき）${near(m.id)}m`))),
      h('p.note', '選び方の条件は確認中のため、この版での違いは「線の位置（2L までの間隔）」だけです。'));
    this.hints(stage.mounts.map((m, i) => [String(i + 1), m.name]));
    const k = await this.key(stage.mounts.map((_, i) => String(i + 1)));
    const j = this.job;
    j.chooseMount(stage.mounts[Number(k) - 1].id);
    this.sfx.play('clunk', .6);
    this.setMode('mount', 'mount');
    this.view.span();
    const gap = h('p.big'), bar = h('div.tension', h('i'), h('b')), tension = h('p.read'), nb = h('p.read'), state = h('p'), counters = h('p.note');
    this.panel('side work', h('h2', '無線で確かめながら、延線金車に入れる'),
      h('p.note', `2L との横の間隔（径間の中央。${stage.live.clearance.toFixed(1)}m を割ると地絡）`), gap, bar,
      h('p.note', '作業中の電線の張力'), tension, nb, state, counters, this.radioPanel(),
      h('p.note', '手順: 「緩め」→ 隣の復唱 → 金車に入れる → 「よし」→ 隣の「よし」→ 完了報告'));
    bar.lastChild.style.left = `${stage.live.clearance / 16 * 100}%`;
    const frame = () => {
      const [c] = j.clearance();
      gap.textContent = `${c.toFixed(1)} m`;
      gap.dataset.tone = c < stage.live.clearance ? 'bad' : c < stage.live.warn ? 'warn' : 'ok';
      bar.firstChild.style.width = `${Math.min(1, c / 16) * 100}%`;
      bar.dataset.tone = gap.dataset.tone;
      tension.textContent = `${kN(j.tension)}${this.winding ? ' ── 巻いています' : ''}`;
      nb.textContent = `隣の鉄塔: ${j.pending.length ? '（返事待ち）' : `「${j.neighbor}」の状態`}`;
      state.textContent = j.stopped ? '作業中止中（電線を保持の張力に戻した）── S で再開' : j.inserted ? '金車に入った ── 「よし」を送って、隣の「よし」を待つ' : '';
      state.dataset.tone = j.stopped ? 'warn' : 'ink';
      counters.textContent = `振れ止めロープ: ${j.rope_s < 0 ? 'なし' : j.ropeReady() ? '効いている' : '取り付け中'} ／ 監視員: ${j.st.monitor ? 'あり' : 'なし'}`;
    };
    const keys = () => this.hints([['r', `振れ止めロープ（${yen(stage.countermeasures.rope.yen)}）`, {disabled: j.rope_s >= 0}],
      ['ArrowUp', '巻く／止める'], ['s', j.stopped ? '作業再開' : '作業中止'], ['Enter', j.inserted ? '完了報告' : '金車に入れる']]);
    keys();
    this.onKey = k => {
      if (this.radioKey(k)) return;
      if (k === 'ArrowUp') this.winding = !this.winding;
      if (k === 'ArrowDown' || k === ' ') this.winding = false;
      if (k === 'r' && j.startRope() === 'ok') { this.toast('振れ止めロープを取る', 'ok'); this.sfx.play('clunk', .5); }
      if (k === 's') {
        const r = j.toggleStop();
        this.toast(r === 'stopped' ? '作業中止。電線を保持の張力に戻す' : r === 'resumed' ? '作業再開' : '風が強くて、まだ再開できない', r === 'windy' ? 'warn' : 'ok');
      }
      keys();
    };
    this.tickLoop(ev => { if (ev.some(([k]) => k === 'gust')) this.cardToast('swing'); }, frame);
    for (;;) {
      await this.key(['Enter']);
      if (j.over) break;
      if (!j.inserted) {
        const r = j.insert();
        if (r === 'wind') this.toast('突風の間は金車に入れられない', 'warn');
        else if (r === 'neighbor') this.toast('隣の鉄塔が「緩め」の状態になってから入れる', 'warn');
        else {
          for (const l of j.log.slice(-2)) if (l[1] === 'rework') this.toast(l[2], 'bad', 4.5);
          this.sfx.play('wrench', .6);
          this.toast('延線金車に入れた', 'ok');
          this.view.work();
        }
        keys();
        continue;
      }
      j.finish();
      for (const l of j.log.slice(-2)) if (l[1] === 'rework') this.toast(l[2], 'bad', 4.5);
      break;
    }
    this.update = null; this.onKey = null; this.winding = false;
    if (j.st.accident) await this.fail();
  }

  // ---------------------------------------------------------------- 精算
  async result() {
    this.setMode('result', 'result');
    this.update = null; this.onKey = null;
    const j = this.job, r = j.settle(), st = j.st;
    const best = load().best, order = 'SABCD';
    if (r.outcome === '完了' && (!best || order.indexOf(r.rank) < order.indexOf(best))) save({best: r.rank});
    this.view.overview();
    const trouble = j.log.filter(([, kind]) => ['violation', 'rework', 'accident', 'flip', 'fix', 'stop'].includes(kind));
    const stamp = h('p.stamp', {'data-rank': r.rank}, r.rank);
    const name = (list, id) => list.find(x => x.id === id)?.name ?? '—';
    this.panel('result',
      h('p.sub', r.outcome === '完了' ? '張替の準備 完了（延線できる状態）' : r.outcome === '事故' ? '事故で工事中止' : '張替の準備 未完了'),
      h('h2', {'data-tone': r.total < 0 ? 'bad' : 'ink'}, `精算 ${yen(r.total)}`),
      h('div.bill',
        h('table', h('tbody', r.lines.map(([label, v]) => h('tr', h('th', label), h('td', {'data-tone': v < 0 ? 'bad' : 'ink'}, yen(v)))))),
        h('div.grade', stamp, h('small', `${name(stage.methods, st.method)} / 延線金車: ${name(stage.mounts, st.mount)} / 監視員${st.monitor ? 'あり' : 'なし'}`))),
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
  await new RewiringGame(document.getElementById('scene'), stageEl).run();
} catch (e) {
  console.error(e);
  stageEl.dataset.mode = 'error';
  const p = document.getElementById('panel');
  p.hidden = false; p.className = 'panel center';
  p.replaceChildren(h('h2', '3D現場を起動できませんでした'), h('p', 'WebGL 2 が使えるブラウザで、もう一度読み込んでください。'));
}

// 画面の文字・パネル・計器。並びと配色は towersim/site/game.py の描画部分に合わせてある。
// パネルは DOM、計器（振れ・位置・トルク）は 2D canvas に描く。操作はすべてボタンでもできる。
import {BUNDLES, BUNDLE_NAME, DEADLINE_S, DEFLECT_LIMIT_MM, FOOT_GOOD_MM, FOOT_TOL_MM, KIND_NAME, STOP_WIND, TILT_TOL_MM,
  TORQUE_BAND, VEHICLE_STATE, clamp, marked, maxDeflection, smooth} from './model.mjs';

const C = {ink: '#f5f7fa', ink2: '#c4cbd4', ink3: '#8c94a0', ok: '#48c878', warn: '#f5af32', bad: '#ee5448', accent: '#6eaaff', gold: '#ffce54',
  zone: '#287846', zoneHi: '#2f9a58', track: '#323842'};
const KEYCAP = {Enter: 'Enter', Escape: 'Esc', Backspace: 'BackSpace', ' ': 'Space', s: 'S', x: 'X', f: 'F'};
const CIRCLED = '①②③④⑤⑥';
const TUTORIAL = [
  ['ようこそ、現場監督', ['ここは完全ロボット化された送電鉄塔の現場。人の作業員はいません。',
    'あなたは監督です。ロボット・自動運転クレーン・資材運搬車に指示を出し、要所（基礎の据付・主柱の吊り込み・本締め・合いマーク点検）だけ自分で操作します。']],
  ['今日の工事', ['① 基礎の据付 → ② 資材の自動運搬 → ③ 1段目の組立（主柱・水平材・筋交い）→ ④ 本締め → ⑤ 合いマーク点検 → ⑥ 完了検査 → 精算',
    '実寸の鉄塔です（根開き8m、1段5m）。工期は7分。早く正確なほど報酬が増えます。']],
  ['操作はこれだけ', ['今使える操作は、いつも画面のいちばん下に出ます。キーボードでも、ボタンを押しても操作できます。',
    'ドラッグで視点を回す、ホイールか2本指でズーム（C で元に戻す）', 'F で早送り、Esc で一時停止、M で音を消す']],
  ['現場のルール（守らないと是正費・違約金）', ['● 風速10m/s以上になったら「作業中止」。収まったら再開',
    '● 吊り荷の番号を図面と照合。違っていたら「差し戻し」', '● 本締めのあと合いマーク。マークのないボルトは締め忘れ',
    '● 基礎の据付誤差は ±5mm 以内。上の段まで響きます']]
];

/** h('p.note.ok', {title: '…'}, 子…) で要素を作る。 */
function h(spec, props, ...children) {
  if (props?.constructor !== Object) { children.unshift(props); props = {}; }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k in el) el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter(c => c !== undefined && c !== null && c !== false));
  return el;
}
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const setTone = (el, tone) => { if (el.dataset.tone !== tone) el.dataset.tone = tone; };
const yen = n => n.toLocaleString('ja-JP');
const signed = (n, d = 1) => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(d);

/** 画素密度に合わせた 2D canvas。draw(ctx) は毎フレーム、論理サイズの座標で描く。 */
function gauge(w, ht, label) {
  const el = h('canvas.gauge', {role: 'img', 'aria-label': label}), k = Math.min(3, devicePixelRatio * 1.5);
  el.width = w * k; el.height = ht * k;
  el.style.aspectRatio = `${w} / ${ht}`;
  const g = el.getContext('2d');
  return [el, draw => {
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, ht);
    draw(g);
  }];
}
const line = (g, x0, y0, x1, y1, color, width = 1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.strokeStyle = color; g.lineWidth = width; g.stroke(); };
const circle = (g, x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); };
const cross = (g, x, y, r) => { line(g, x - r, y, x + r, y, C.ink3); line(g, x, y - r, x, y + r, C.ink3); };

// ---------------------------------------------------------------- 工程ごとのパネル
// 返り値 [置き場所, 要素の並び, 毎フレームの更新]
const PANELS = {
  idle: () => null,
  pause: () => ['center', [h('h2', '一時停止中'), h('p', '「続ける」で工事に戻ります。')]],
  banner: ({mg}) => ['banner', [h('h2', mg.text)]],

  menu: ({mg}) => ['title', [
    h('h1', '鉄塔請負'), h('p.sub', 'TOWER CONTRACT ── 完全ロボット化された現場を、監督として率いる'),
    h('button.menu', {'data-key': 'Enter'}, h('b', '新しい工事: 基礎＋1段目を建てる'), h('span', '約6〜8分。監督としてロボットに指示を出し、要所は自分で操作')),
    mg.best && h('p.best', `これまでの最高評価: ${mg.best}（${mg.count}回完工）`),
    h('p.games', 'ほかの工事: ', h('a', {href: './stringing.html'}, '新線の延線'), ' ・ ', h('a', {href: './rewiring.html'}, '既設線の張替')),
    h('p.note', '継手1か所を物理計算で仕上げる「継手の訓練」は、PC版（Python）で遊べます。'),
    h('p.note.warn', 'これはゲームです。実際の工事や安全の判断には使わないでください')
  ]],
  tutorial({mg}) {
    const [title, lines] = TUTORIAL[mg.page];
    return ['wide', [h('small', `説明 ${mg.page + 1}/${TUTORIAL.length}`), h('h2', title), lines.map(t => h('p', t))]];
  },

  found({mg}) {
    const [el, draw] = gauge(340, 280, '基礎材の位置。中央の緑の円が目標'), xy = h('p.read'), big = h('p.big');
    const sc = 6, cx = 170, cy = 140;
    return ['side', [h('h2', `要所: 基礎材の据付（脚${mg.f.k + 1}/4）`), xy, h('small', '緑の円 2mm以内＝優 / 黄の円 5mm以内＝可'), el, big], () => {
      const [x, y] = mg.shown, err = Math.hypot(x, y);
      setText(xy, `X ${signed(x)}mm   Y ${signed(y)}mm`);
      setText(big, `誤差 ${err.toFixed(1)}mm`);
      setTone(big, err <= FOOT_GOOD_MM ? 'ok' : err <= FOOT_TOL_MM ? 'warn' : 'bad');
      draw(g => {
        cross(g, cx, cy, 135);
        for (const [r, color] of [[FOOT_TOL_MM, C.warn], [FOOT_GOOD_MM, C.ok]]) { circle(g, cx, cy, r * sc); g.strokeStyle = color; g.lineWidth = 2; g.stroke(); }
        circle(g, cx + clamp(x, -22, 22) * sc, cy - clamp(y, -22, 22) * sc, 7); g.fillStyle = C.ink; g.fill();
      });
    }];
  },
  found_check({mg: {rep}}) {
    const row = (name, v, max) => h('tr', h('th', {scope: 'row'}, name), h('td', `${signed(v)}mm`),
      h('td', {'data-tone': Math.abs(v) <= max ? 'ok' : 'bad'}, Math.abs(v) <= max ? 'OK' : '許容外'));
    return ['side', [h('h2', '基礎の精度チェック'), h('table', {'aria-label': '基礎寸法'}, h('tbody',
      rep.sides.map((v, k) => row(`根開き 辺${k + 1}`, v, FOOT_TOL_MM)), rep.diags.map((v, k) => row(`対角 ${k + 1}`, v, FOOT_TOL_MM)),
      row('建て入れ（平均ずれ）', rep.tilt, TILT_TOL_MM)))]];
  },

  order({mg, site}) {
    const items = BUNDLES.map(k => h('button.choice', {'data-key': String(k + 1)}, h('kbd', String(k + 1)),
      h('span', `${BUNDLE_NAME[k]}（${site.parts.filter(p => p.kind === k).length}本）`), h('em')));
    return ['center', [h('h2', '指示: 資材の搬入順を決める'), h('p', '自動運転車両2台が、選んだ順にストックヤードから運びます。'),
      h('p', '組立は 主柱 → 水平材 → 筋交い の順。先に要る物から運ぶと待ちがない。'), h('div.choices', items)], () => {
      items.forEach((el, k) => {
        const i = mg.order.indexOf(k);
        setText(el.lastChild, i < 0 ? '' : `→ ${i + 1}番目`);
        el.classList.toggle('chosen', i >= 0);
      });
    }];
  },

  check: ({mg: {part, hooked}}) => ['center.call', [h('h2', '指示: 吊り荷の照合'),
    h('dl.pair', h('div', h('dt', '図面の部材'), h('dd', part.id)), h('div', h('dt', '吊っている部材'), h('dd', hooked))),
    h('p', `${KIND_NAME[part.kind]}  長さ ${part.length.toFixed(2)}m`)]],

  swing({mg}) {
    const [el, draw] = gauge(340, 225, '吊り荷の振れ。緑の範囲でEnter'), read = h('p.read');
    const cx = 170, cy = 6, r = 200, at = a => [cx + r * Math.sin(a * Math.PI / 180), cy + r * Math.cos(a * Math.PI / 180)];
    return ['side', [h('h2', `要所: 介錯（${mg.part.name}）`), el, read], () => {
      const {A, theta, limit, done} = mg, now = Math.abs(theta) >= .65 * A, side = Math.sign(theta) || 1;
      setText(read, `振れ幅 ${A.toFixed(1)}°（${done.toFixed(1)}°未満で振れ止まり）`);
      setTone(read, A < 6 ? 'ok' : A < 10 ? 'warn' : 'bad');
      el.classList.toggle('now', now);
      draw(g => {
        for (const s of [-1, 1]) { // 押す範囲（振れの端）: 明るい緑。いま玉が入っている側はさらに明るく
          g.beginPath(); g.moveTo(cx, cy);
          for (let i = 0; i <= 7; i++) g.lineTo(...at(s * A * (.65 + .35 * i / 7)));
          g.closePath(); g.fillStyle = now && s === side ? C.ok : C.zoneHi; g.fill();
          g.strokeStyle = C.ok; g.lineWidth = 3; g.stroke();
          line(g, cx, cy, ...at(s * limit), C.bad, 2);
        }
        const [x, y] = at(theta);
        line(g, cx, cy, x, y, C.ink, 3);
        circle(g, x, y, 10); g.fillStyle = C.gold; g.fill();
        if (now) { // 押す場所と押す瞬間に、一言だけ
          g.font = '900 28px system-ui, sans-serif'; g.textAlign = 'center'; g.lineWidth = 6; g.strokeStyle = '#0b1119';
          const [tx, ty] = at(side * A * .8);
          g.strokeText('ここでEnter', tx - side * 18, ty - 26); g.fillStyle = C.ink; g.fillText('ここでEnter', tx - side * 18, ty - 26);
          g.textAlign = 'start';
        }
      });
    }];
  },

  aim({mg}) {
    const [el, draw] = gauge(340, 280, '主柱の足元の位置。中央の緑の円が孔'), big = h('p.big'), sc = 4.5, cx = 170, cy = 140;
    return ['side', [h('h2', `要所: 建て込み（${mg.part.name}）`), h('small', '○ が緑の円に入った瞬間に下ろす'), el, big], () => {
      const [x, y] = mg.off, d = Math.hypot(x, y), inside = d <= mg.capture;
      setText(big, `孔ずれ ${d.toFixed(1)}mm`);
      setTone(big, inside ? 'ok' : 'ink');
      el.classList.toggle('now', inside);
      draw(g => {
        cross(g, cx, cy, 138);
        circle(g, cx, cy, 30 * sc); g.strokeStyle = C.ink3; g.lineWidth = 1; g.stroke();
        circle(g, cx, cy, mg.capture * sc); g.fillStyle = C.ok; g.fill();
        circle(g, cx + x * sc, cy - y * sc, 9); g.strokeStyle = inside ? C.gold : C.ink; g.lineWidth = 3; g.stroke();
      });
    }];
  },

  torque({mg}) {
    const [el, draw] = gauge(340, 280, '締付けトルク。緑の帯が規定トルク'), big = h('p.big');
    const x = 140, y = 5, w = 60, ht = 270, at = v => y + ht * (1 - v / 1.5), lo = 1 - TORQUE_BAND, hi = 1 + TORQUE_BAND;
    return ['side', [h('h2', `要所: 本締め（${mg.group.id} ボルト${mg.bolt + 1}/${mg.group.bolts}）`), el, big], () => {
      const v = mg.val, tone = v > hi ? 'bad' : v >= lo ? 'ok' : 'warn';
      setText(big, `トルク ${(v * 100).toFixed(0)}%`);
      setTone(big, tone);
      el.classList.toggle('now', tone === 'ok');
      draw(g => {
        g.fillStyle = C.track; g.beginPath(); g.roundRect(x, y, w, ht, 6); g.fill();
        g.fillStyle = C.zone; g.fillRect(x - 10, at(hi), w + 20, at(lo) - at(hi));
        g.fillStyle = C[tone]; g.beginPath(); g.roundRect(x + 8, at(v), w - 16, y + ht - at(v), 4); g.fill();
        g.fillStyle = C.ink2; g.font = '15px system-ui, sans-serif'; g.fillText('規定トルク', x + w + 18, at(1) + 5);
      });
    }];
  },

  marks({mg}, press) {
    const cells = mg.cols.map((col, c) => col.map((g, r) => h('button.bolt', {
      onclick: () => { Object.assign(mg, {c, r}); press('Enter'); }}, h('span', g.id), h('i'))));
    return ['marks', [h('h2', '要所: 合いマーク点検'), h('p', 'マークのないボルトを探して締め直す'),
      h('div.faces', cells.map((col, c) => h('div', h('h3', `第${c + 1}面`), col))),
      h('small', '赤い線 = 合いマーク（本締め済み）　— = マークなし')], () => {
      cells.forEach((col, c) => col.forEach((el, r) => {
        const g = mg.cols[c][r], on = marked(g);
        el.classList.toggle('marked', on);
        el.classList.toggle('sel', c === mg.c && r === mg.r);
        const label = `${g.id} ${on ? 'マークあり' : 'マークなし'}`;
        if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
      }));
    }];
  },

  inspect({mg}) {
    const rows = mg.rows.map(([name, value, ok]) => h('tr', h('th', {scope: 'row'}, name), h('td', value), h('td', {'data-tone': ok ? 'ok' : 'bad'}, ok ? '合格' : '是正')));
    return ['center', [h('h2', '⑥ 完了検査'), h('table', {'aria-label': '検査結果'}, h('tbody', rows))], () => rows.forEach((el, i) => el.classList.toggle('wait', i >= mg.shown))];
  },

  result({mg, site: {stats: st}}) {
    const rows = mg.lines.map(([label, v], i) => h('tr', h('th', {scope: 'row'}, label), h('td', {'data-tone': v < 0 ? 'bad' : 'ink'}, `${i && v >= 0 ? '+' : ''}${yen(v)} 円`)));
    const total = h('td'), stamp = h('b.stamp', {'data-rank': mg.rank}, mg.rank);
    setTone(total, mg.total < 0 ? 'bad' : 'ink');
    return ['result', [h('p.sub', '基礎＋1段目 ── 精算'), h('h2', '完工'),
      h('div.bill', h('table', {'aria-label': '支払明細'}, h('tbody', rows), h('tfoot', h('tr', h('th', {scope: 'row'}, 'お支払い'), total))),
        h('div.grade', h('small', '評価'), stamp)),
      h('p.note', `工期 ${st.elapsed.toFixed(0)}秒 / ${DEADLINE_S}秒（養生はスキップ）　資材待ち ${st.waitMaterial.toFixed(0)}秒　作業中止 ${st.stop.toFixed(0)}秒`),
      h('p.note', `差し戻しで防いだ取付間違い ${st.wrongCaught}件　合いマーク点検で締め直し ${st.marksFixed}箇所`),
      h('p.note', 'ゲーム用の簡略モデルです。実際の工事・安全・設計の判断には使わないでください。')], () => {
      rows.forEach((el, i) => el.classList.toggle('wait', i >= mg.shown));
      setText(total, `${yen(Math.round(mg.total * smooth((mg.t - mg.reveal) / .8)))} 円`);
      stamp.classList.toggle('on', mg.t > mg.reveal + .6);
    }];
  }
};

export class Hud {
  pages = TUTORIAL.length;
  inset = {top: 0, bottom: 0}; // 縦長の画面で、上下のパネルに隠れている割合
  #update = null; #hints = null; #toasts = []; #now = 0;

  constructor(stage, actions) {
    this.stage = stage;
    this.actions = actions;
    const $ = this.el = Object.fromEntries([...stage.querySelectorAll('[id]')].map(el => [el.id, el]));
    this.steps = actions.phases.map(([, name], i) => h('li', `${CIRCLED[i]} ${name}`));
    $.steps.append(...this.steps);
    this.agvs = [h('p'), h('p')];
    $.agvs.append(...this.agvs);
    stage.addEventListener('click', e => {
      const button = e.target.closest('button');
      if (button?.dataset.key) actions.press(button.dataset.key);
      if (e.detail) button?.blur(); // マウス・指で押したあと、Enter が同じボタンに効き続けないように
    });
    stage.addEventListener('contextmenu', e => { if (e.target.closest('button')) e.preventDefault(); });
    $.mute.onclick = () => this.toggleMute();
    this.#showMute();
    const measure = () => {
      const portrait = matchMedia('(max-aspect-ratio: 1/1)').matches;
      const part = px => portrait ? clamp(px / stage.clientHeight, 0, .6) : 0;
      this.inset = {top: part($.left.offsetTop + $.left.offsetHeight), bottom: part($.dock.offsetHeight)};
    };
    const watch = new ResizeObserver(measure);
    watch.observe($.dock);
    watch.observe($.left);
    watch.observe(stage);
  }
  toggleMute() { this.actions.mute(); this.#showMute(); }
  #showMute() {
    const off = this.actions.muted();
    this.el.mute.setAttribute('aria-pressed', String(off));
    this.el.mute.lastChild.textContent = off ? '音 切' : '音 入';
  }
  fail() {
    this.stage.dataset.mode = 'error';
    this.el.panel.className = 'panel center';
    this.el.panel.hidden = false;
    this.el.panel.replaceChildren(h('h2', '3D現場を起動できませんでした'),
      h('p', 'WebGL 2 が使えるブラウザで、もう一度読み込んでください。'), h('button.choice', {onclick: () => location.reload()}, 'もう一度読み込む'));
  }
  reset() { this.#toasts = []; this.el.toasts.replaceChildren(); }

  toast(text, tone, sec) {
    const same = this.#toasts.find(t => t.text === text);
    if (same) { same.until = this.#now + sec * 1000; return; }
    const el = h('p', {'data-tone': tone}, text);
    this.#toasts.push({text, el, until: this.#now + sec * 1000});
    this.el.toasts.append(el);
    while (this.#toasts.length > 3) this.#toasts.shift().el.remove();
  }

  /** 工程が変わったときにパネルを作り直す。 */
  show(game) {
    const {panel} = this.el, [place, children, update] = PANELS[game.mode](game, this.actions.press) ?? [];
    this.stage.dataset.mode = game.mode;
    panel.hidden = !place;
    panel.className = `panel ${place?.replace('.', ' ') ?? ''}`;
    panel.replaceChildren(...(children ?? []).flat().filter(Boolean));
    this.#update = update;
    update?.();
  }

  frame(game) {
    this.#update?.();
    this.#now = game.last;
    this.#toasts = this.#toasts.filter(t => t.until > this.#now || t.el.remove());
    if (this.#hints !== game.hints) this.#showHints(this.#hints = game.hints);
    const {site, phase} = game, $ = this.el, playing = !['title', 'tutorial'].includes(phase) && game.mode !== 'result';
    this.stage.classList.toggle('playing', playing);
    if (playing) this.#status(game, site, $);
  }

  #status(game, site, $) {
    const cur = this.actions.phases.findIndex(([id]) => id === game.phase), t = site.time;
    if (this.stage.dataset.phase !== game.phase) this.stage.dataset.phase = game.phase;
    setText($.phase, `${CIRCLED[cur]} ${this.actions.phases[cur][1]}`);
    setText($.clock, `工期 ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} / ${DEADLINE_S / 60}:00`);
    setTone($.clock, t > DEADLINE_S ? 'bad' : 'ink');
    const v = game.clockOn ? site.windSpeed : site.wind.base(0), tone = v >= STOP_WIND ? 'bad' : v >= 8 ? 'warn' : 'ok';
    setText($.wind, `風速 ${v.toFixed(1)} m/s`);
    setTone($.windbox, tone);
    $.windbar.style.width = `${Math.min(v, 15) / 15 * 100}%`;
    $.fast.hidden = !(game.ff && game.fast);
    this.steps.forEach((el, i) => { const s = i === cur ? 'now' : i < cur ? 'done' : 'todo'; if (el.className !== s) el.className = s; });

    const n = site.parts.filter(p => p.installed).length;
    setText($.parts, `部材 ${n}/${site.parts.length} 取付`);
    $.partsbar.style.width = `${n / site.parts.length * 100}%`;
    const [d] = maxDeflection(site.parts, site.guyed, v);
    setText($.deflection, n ? `骨組の変位（今の風）${d.toFixed(2)}mm` : '');
    setTone($.deflection, d <= DEFLECT_LIMIT_MM ? 'ok' : 'bad');
    site.logistics?.vehicles.forEach((a, i) => {
      setText(this.agvs[i], `${a.name} ${a.load === null ? '空車' : BUNDLE_NAME[a.load]} ${VEHICLE_STATE[a.state]}${a.waiting ? `（${a.waiting}）` : ''}`);
      setTone(this.agvs[i], a.waiting ? 'warn' : 'ink2');
    });
    $.agvs.hidden = !site.logistics;
    $.stopped.hidden = !site.stopped;

    const calm = game.calmSince !== null && site.time - game.calmSince > 2;
    const [text, alert] = !site.working || game.mode === 'pause' ? [''] : v >= STOP_WIND && !site.stopped ? [`強風 ${v.toFixed(1)}m/s ── 作業中止！（S）`, 'bad']
      : !site.stopped ? [''] : calm ? ['風が収まりました ── 作業再開（S）', 'ok'] : [`作業中止中（風速 ${v.toFixed(1)}m/s）── 収まるまで待機`, 'warn'];
    $.alert.hidden = !text;
    if (text) { setText($.alert, text); setTone($.alert, alert); }
  }

  #showHints(hints) {
    const {press, hold} = this.actions;
    this.el.hints.replaceChildren(...hints.flatMap(([key, label]) => {
      if (!key) return h('p', label);
      if (key !== 'arrows') return h(`button${key === 'Enter' ? '.primary' : ''}`, {'data-key': key}, h('kbd', KEYCAP[key]), label);
      const pad = [['ArrowLeft', '←', '左'], ['ArrowRight', '→', '右'], ['ArrowUp', '↑', '上'], ['ArrowDown', '↓', '下']].map(([arrow, mark, name]) => {
        const el = h('button.arrow', {'aria-label': name, onclick: e => { if (!e.detail) press(arrow); }}, mark);
        el.addEventListener('pointerdown', () => { press(arrow); hold(arrow, true); });
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(type, () => hold(arrow, false));
        return el;
      });
      return h('div.pad', pad, h('span', label));
    }));
  }
}

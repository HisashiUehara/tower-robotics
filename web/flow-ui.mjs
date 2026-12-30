// 「見せる／判断／直接操作」の画面の部品（決定36）。張替で使い、延線（C）も後でこれに載せ替える。
// どれも DOM の部品だけで、ルールは持たない（ルールは *-model.mjs）。
import * as T from 'three';

export function h(spec, props, ...children) {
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

/** 画面の上に常に1つだけ出す「次にやること」。 */
export class NextBanner {
  constructor(el) { this.el = el; this.text = ''; }
  set(text, tone = 'ink') {
    if (text === this.text && this.el.dataset.tone === tone) return;
    this.text = text;
    this.el.dataset.tone = tone;
    this.el.replaceChildren(h('small', '次にやること'), h('b', text));
    this.el.hidden = !text;
  }
}

/** 3D の点に名前を出すラベル。各道具は最初の1回だけ（seen に覚える）。 */
export class Labels {
  constructor(layer, camera, seen, remember) {
    this.layer = layer; this.camera = camera; this.seen = new Set(seen); this.remember = remember; this.items = [];
  }
  show(id, text, getPos, sec = 6) {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.remember([...this.seen]);
    const el = h('p.label', text);
    this.layer.append(el);
    this.items.push({el, getPos, until: performance.now() + sec * 1000});
  }
  update() {
    const v = new T.Vector3(), now = performance.now();
    for (const it of [...this.items]) {
      if (now > it.until) { it.el.remove(); this.items.splice(this.items.indexOf(it), 1); continue; }
      v.set(...it.getPos()).project(this.camera);
      it.el.hidden = v.z > 1;
      it.el.style.left = `${(v.x + 1) / 2 * 100}%`;
      it.el.style.top = `${(1 - v.y) / 2 * 100}%`;
    }
  }
  clear() { for (const it of this.items) it.el.remove(); this.items = []; }
}

/** 押している間だけ動くボタン（タッチ・マウス・キー）。pressed で今の状態を読む。 */
export class HoldButton {
  constructor(label, key) {
    this.pressed = false;
    this.el = h('button.hold', {'data-hold': key}, h('kbd', key === 'ArrowUp' ? '↑' : key), h('b', label), h('small', '押している間だけ'));
    const on = e => { e.preventDefault(); this.pressed = true; this.el.classList.add('on'); };
    const off = () => { this.pressed = false; this.el.classList.remove('on'); };
    this.el.addEventListener('pointerdown', on);
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) this.el.addEventListener(t, off);
    this.key = key; this.on = on; this.off = off;
  }

  /** ボタンの言葉を変える（工程ごとに「巻く」「進める」など）。 */
  label(text) { this.el.querySelector('b').textContent = text; }
}

/** 縦の張力計（緑の帯・赤い線）。 */
export function meter(label) {
  const fill = h('i'), green = h('span.green'), red = h('span.red'), read = h('p.read');
  const el = h('div.meter', h('p.note', label), h('div.bar', green, fill, red), read);
  return {el, set(value, max, greenTo, redAt, text) {
    fill.style.height = `${Math.min(1, value / max) * 100}%`;
    green.style.height = `${greenTo / max * 100}%`;
    red.style.bottom = `${redAt / max * 100}%`;
    el.dataset.tone = value > redAt * .97 ? 'bad' : value > greenTo ? 'warn' : 'ok';
    read.textContent = text;
  }};
}

/** 風の波形（過去4秒と、この先2秒）。線より下のときだけ操作できることを見せる。 */
export function windStrip(width = 420, height = 90) {
  const c = h('canvas.strip', {width, height}), g = c.getContext('2d');
  return {el: c, draw(windAt, now, limit, vmax = 20) {
    const past = 4, ahead = 2, x = s => (s - (now - past)) / (past + ahead) * width, y = v => height - 6 - v / vmax * (height - 12);
    g.clearRect(0, 0, width, height);
    g.fillStyle = 'rgb(48 200 110 / .18)'; g.fillRect(0, y(limit), width, height - y(limit));
    g.strokeStyle = '#4bd38a'; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(0, y(limit)); g.lineTo(width, y(limit)); g.stroke(); g.setLineDash([]);
    g.strokeStyle = '#6eaaff'; g.lineWidth = 2.5; g.beginPath();
    for (let s = now - past, i = 0; s <= now + ahead; s += .05, i++) g[i ? 'lineTo' : 'moveTo'](x(s), y(windAt(s)));
    g.stroke();
    g.strokeStyle = '#ffce54'; g.lineWidth = 2; g.beginPath(); g.moveTo(x(now), 0); g.lineTo(x(now), height); g.stroke();
    g.fillStyle = '#e8edf3'; g.font = '11px system-ui'; g.fillText(`${limit}m/s 以下で戻せる`, 6, y(limit) - 4); g.fillText('いま', x(now) + 4, 12);
  }};
}

/** 判断のカード（選択肢と、残り時間の棒）。choose(key) で決まる。 */
export function decisionCard(title, options, note) {
  const bar = h('div.timer', h('i'));
  const el = h('section.decide.panel', h('h2', title), note ? h('p.note', note) : null,
    h('div.choices', ...options.map(([key, label, small]) => h('button.choice', {'data-key': key}, h('kbd', key), h('span', h('b', label), small ? h('small', small) : null)))),
    bar);
  return {el, time(left, total) { bar.hidden = total <= 0; bar.firstChild.style.width = `${Math.max(0, left / total) * 100}%`; }};
}

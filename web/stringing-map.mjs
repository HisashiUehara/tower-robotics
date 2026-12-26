// 延線の現場の地図（真上から見た2D）。歩く道を選ぶ・エンジン場とドラム場を選ぶときに使う。
const INK = '#f5f7fa', GOLD = '#ffce54', BAD = '#ff6b5e';
const ROLE = {engine: '#f2c230', drum: '#d08a3c'};

export class SiteMap {
  constructor(site) {
    this.site = site;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map';
    this.g = this.canvas.getContext('2d');
    this.state = {};
    this.canvas.addEventListener('pointerdown', e => {
      const r = this.canvas.getBoundingClientRect();
      this.onTap?.(this.toWorld(e.clientX - r.left, e.clientY - r.top), e);
    });
  }

  /** 表示の大きさを、地図の縦横比を保って決める。 */
  fit(maxW, maxH) {
    const [x0, x1] = this.site.stage.map.x, [y0, y1] = this.site.stage.map.y;
    const k = Math.min(maxW / (x1 - x0), maxH / (y1 - y0)), dpr = Math.min(devicePixelRatio || 1, 2);
    this.w = Math.round((x1 - x0) * k); this.h = Math.round((y1 - y0) * k); this.k = k;
    this.canvas.style.width = `${this.w}px`; this.canvas.style.height = `${this.h}px`;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.base = null;
  }

  toScreen([x, y]) {
    const [x0] = this.site.stage.map.x, [, y1] = this.site.stage.map.y;
    return [(x - x0) * this.k, (y1 - y) * this.k];
  }

  toWorld(px, py) {
    const [x0] = this.site.stage.map.x, [, y1] = this.site.stage.map.y;
    return [x0 + px / this.k, y1 - py / this.k];
  }

  /** 地形と地物（変わらない部分）を一度だけ描いておく。 */
  #drawBase() {
    const c = document.createElement('canvas');
    c.width = this.canvas.width; c.height = this.canvas.height;
    const g = c.getContext('2d'), dpr = this.canvas.width / this.w;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const step = 6;
    for (let px = 0; px < this.w; px += step) for (let py = 0; py < this.h; py += step) {
      const [x, y] = this.toWorld(px + step / 2, py + step / 2), z = this.site.ground(x, y);
      g.fillStyle = `hsl(${95 - z * .6} 30% ${30 + z * .9}%)`;
      g.fillRect(px, py, step, step);
    }
    const poly = (pts, fill, stroke) => {
      g.beginPath();
      pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...this.toScreen(p)));
      g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
    };
    const path = (pts, color, width) => {
      g.beginPath();
      pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...this.toScreen(p)));
      g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke();
    };
    const label = (text, p, color = INK) => {
      const [x, y] = this.toScreen(p);
      g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center';
      g.lineWidth = 3; g.strokeStyle = 'rgb(10 14 20 / .8)'; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y);
    };
    const centre = pts => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    for (const f of this.site.features) {
      if (f.type === 'field') poly(f.points, 'rgb(200 210 110 / .85)', '#e6e08a');
      if (f.type === 'cliff') poly(f.points, 'rgb(120 100 90 / .9)', '#c9a48a');
      if (f.type === 'forest') {
        poly(f.points, 'rgb(25 70 30 / .85)', '#5f9a52');
      }
    }
    for (const f of this.site.ofType('road')) path(f.points, '#9a958c', Math.max(3, f.width * this.k));
    for (const f of this.site.ofType('river')) {
      path(f.points, '#4f86c4', Math.max(5, f.width * this.k));
      for (const c of f.crossings ?? []) {
        const [x, y] = this.toScreen([c.x, c.y]);
        g.fillStyle = c.name === '橋' ? '#b08a5a' : '#bfe0ff';
        g.fillRect(x - 7, y - 4, 14, 8);
        label(c.name, [c.x + 24 / this.k, c.y - 4 / this.k], '#dfefff');
      }
    }
    for (const f of this.site.features) if (['field', 'cliff', 'forest'].includes(f.type)) label(f.name, centre(f.points));
    for (const f of this.site.ofType('road')) label(f.name, f.points[1], '#e8e2d6');
    label(this.site.ofType('river')[0]?.name ?? '', [395, 230], '#dfefff');
    // 最終的な電線のルート
    g.setLineDash([8, 6]);
    path(this.site.towers.map(t => [t.x, t.y]), 'rgb(255 255 255 / .75)', 2);
    g.setLineDash([]);
    for (const t of this.site.towers) {
      const [x, y] = this.toScreen([t.x, t.y]);
      g.fillStyle = INK; g.fillRect(x - 6, y - 6, 12, 12);
      g.strokeStyle = '#14161a'; g.lineWidth = 2; g.strokeRect(x - 6, y - 6, 12, 12);
      label(t.id, [t.x, t.y + 16 / this.k]);
    }
    this.base = c;
  }

  /**
   * state: paths（径間ごとの道）, span（いま選んでいる径間）, bad（通れない所）,
   *        roles（候補地の役目 {id: 'engine'|'drum'}）, sites（候補地を描くか）, route（ルートの点）
   */
  draw(state = this.state) {
    this.state = state;
    if (!this.w) return;
    if (!this.base) this.#drawBase();
    const g = this.g;
    g.clearRect(0, 0, this.w, this.h);
    g.drawImage(this.base, 0, 0, this.w, this.h);
    const line = (pts, color, width, dash = []) => {
      g.beginPath();
      pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...this.toScreen(p)));
      g.setLineDash(dash); g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); g.setLineDash([]);
    };
    (state.paths ?? []).forEach((wps, i) => {
      if (!wps) return;
      const a = this.site.towers[i], b = this.site.towers[i + 1], pts = [[a.x, a.y], ...wps, [b.x, b.y]];
      const now = i === state.span;
      line(pts, now ? GOLD : 'rgb(255 255 255 / .9)', now ? 3.5 : 2.5);
      for (const p of wps) {
        const [x, y] = this.toScreen(p);
        g.beginPath(); g.arc(x, y, now ? 5 : 3.5, 0, 2 * Math.PI); g.fillStyle = now ? GOLD : INK; g.fill();
      }
    });
    if (state.span !== undefined && state.span !== null) {
      for (const k of [state.span, state.span + 1]) {
        const t = this.site.towers[k], [x, y] = this.toScreen([t.x, t.y]);
        g.strokeStyle = GOLD; g.lineWidth = 3; g.strokeRect(x - 10, y - 10, 20, 20);
      }
    }
    if (state.bad) {
      const [x, y] = this.toScreen(state.bad);
      g.strokeStyle = BAD; g.lineWidth = 3.5;
      g.beginPath(); g.moveTo(x - 8, y - 8); g.lineTo(x + 8, y + 8); g.moveTo(x + 8, y - 8); g.lineTo(x - 8, y + 8); g.stroke();
    }
    if (state.route) line(state.route, 'rgb(255 206 84 / .95)', 2.5, [3, 4]);
    if (state.sites) {
      for (const end of ['west', 'east']) for (const c of this.site.stage.sites[end]) {
        const [x, y] = this.toScreen([c.x, c.y]), role = state.roles?.[c.id];
        g.beginPath(); g.arc(x, y, role ? 11 : 8, 0, 2 * Math.PI);
        g.fillStyle = role ? ROLE[role] : 'rgb(110 170 255 / .9)'; g.fill();
        g.strokeStyle = '#14161a'; g.lineWidth = 2; g.stroke();
        g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#14161a';
        g.fillText(c.id, x, y + 4);
        const text = `${c.name}${role ? `（${role === 'engine' ? 'エンジン場' : 'ドラム場'}）` : ''}`;
        g.lineWidth = 3; g.strokeStyle = 'rgb(10 14 20 / .85)'; g.strokeText(text, x, y - 16);
        g.fillStyle = role ? ROLE[role] : INK; g.fillText(text, x, y - 16);
      }
    }
    if (state.walker) {
      const [x, y] = this.toScreen(state.walker);
      g.beginPath(); g.arc(x, y, 6, 0, 2 * Math.PI); g.fillStyle = '#ff7a1a'; g.fill();
      g.strokeStyle = INK; g.lineWidth = 2; g.stroke();
    }
  }
}

"""延線（新線の延線）の縦切り版 ── 現場のルール（描画なし、純粋なPython）。

SIMPLIFIED_MODEL: ゲーム用の簡略モデル。数値はすべてステージ JSON
(assets/stages/stringing/three_span.json) にあり、ここには計算の形だけを書く。
  * 地面: 丘（ガウス形の盛り上がり）の和。地図の地物は多角形と折れ線
  * 呼び線: 人力は歩く道の長さ・地形・林・道路横断から時間と絡みの確率を出す。ドローンは風で待つ
  * エンジン場・ドラム場: 据付時間、運搬費、端の鉄塔での線の曲がり（振り角）
  * 延線: たるみ ≒ 重さ × 径間² ÷ (8 × 張力)。速く引くとドラム側の張力が落ちてたるむ。
    接続部が金車を速く通ると引っかかる。エンジン側の張力が能力を超えると止まる
時間は「実際の作業時間（分）」で数える。画面の演出はこれを縮めて見せる。
ブラウザ版 (web/stringing-model.mjs) はこのファイルを移植したもので、
web/stringing_parity.py の書き出しと突き合わせて一致を確かめる。
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from towersim.scene.tower import build_design, load_spec

STAGES = Path(__file__).resolve().parents[2] / "assets" / "stages"
STAGE_PATH = STAGES / "stringing" / "three_span.json"


@lru_cache(maxsize=None)
def _read(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


def load_stage(path: Path | str = STAGE_PATH) -> dict:
    return json.loads(_read(str(path)))


# ---------------------------------------------------------------- 幾何（2D は (x, y) のタプル）
def point_in_poly(p, poly) -> bool:
    x, y = p
    inside = False
    for i in range(len(poly)):
        (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def dist_to_segment(p, a, b) -> float:
    ax, ay = a
    dx, dy = b[0] - ax, b[1] - ay
    n = dx * dx + dy * dy
    t = 0.0 if n == 0 else max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / n))
    return math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy)


def dist_to_polyline(p, pts) -> float:
    return min(dist_to_segment(p, pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def segments_cross(a, b, c, d) -> bool:
    def side(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0


def polyline_crossings(path, line) -> int:
    return sum(segments_cross(path[i], path[i + 1], line[j], line[j + 1])
               for i in range(len(path) - 1) for j in range(len(line) - 1))


def norm3(v) -> float:
    return math.sqrt(sum(c * c for c in v))


def angle_deg(u, v) -> float:
    c = sum(a * b for a, b in zip(u, v)) / (norm3(u) * norm3(v))
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


# ---------------------------------------------------------------- 現場
class Site:
    """ステージ JSON を読み、地面・鉄塔・金車の位置を出す。"""

    def __init__(self, stage: dict | None = None):
        self.stage = stage or load_stage()
        s = self.stage
        self.tower_spec = load_spec(STAGES / s["tower"])
        self.design = build_design(self.tower_spec)
        self.towers = s["towers"]
        self.features = s["features"]
        self.lines = {ln["id"]: ln for ln in s["lines"]}

    # 地面
    def ground(self, x: float, y: float) -> float:
        return sum(h["h"] * math.exp(-((x - h["x"]) ** 2 + (y - h["y"]) ** 2) / h["r"] ** 2)
                   for h in self.stage["ground"]["hills"])

    def slope(self, x: float, y: float) -> float:
        e = 1.0
        gx = (self.ground(x + e, y) - self.ground(x - e, y)) / (2 * e)
        gy = (self.ground(x, y + e) - self.ground(x, y - e)) / (2 * e)
        return math.hypot(gx, gy)

    def of_type(self, kind: str) -> list[dict]:
        return [f for f in self.features if f["type"] == kind]

    # 鉄塔と金車
    def sheave(self, i: int) -> tuple[float, float, float]:
        """塔 i の金車（線が通る位置）。腕金は線に直角（±y）に向くよう塔を回して建てる。"""
        sh, d = self.stage["sheave"], self.design
        t = self.towers[i]
        reach = d.waist_width / 2 + d.arm_length - sh["tip_inset"]
        z = self.ground(t["x"], t["y"]) + d.arm_levels[sh["arm_index"]] - sh["drop"]
        return (t["x"], t["y"] + sh["side"] * reach, z)

    def site(self, site_id: str) -> dict:
        for end in ("west", "east"):
            for c in self.stage["sites"][end]:
                if c["id"] == site_id:
                    return {**c, "end": end}
        raise KeyError(site_id)

    def site_point(self, site_id: str) -> tuple[float, float, float]:
        c = self.site(site_id)
        return (c["x"], c["y"], self.ground(c["x"], c["y"]) + 1.5)

    def span_obstacle(self, x: float, y: float) -> tuple[float, str]:
        """(x, y) で線が保たなければならない高さ（地面＋地物＋離隔）と、その名前。"""
        cl = self.stage["clearance"]
        g = self.ground(x, y)
        best = (g + cl["ground"], "地面")
        for f in self.features:
            if f["type"] == "forest" and point_in_poly((x, y), f["points"]):
                cand = (g + f["height"] + cl["forest"], f["name"])
            elif f["type"] in ("road", "river") and dist_to_polyline((x, y), f["points"]) <= f["width"] / 2:
                cand = (g + cl[f["type"]], f["name"])
            else:
                continue
            if cand[0] > best[0]:
                best = cand
        return best


# ---------------------------------------------------------------- 呼び線: 人力の道
def walk_eval(site: Site, span: int, waypoints: list) -> dict:
    """塔 span から塔 span+1 まで、waypoints を通って歩くときの評価。"""
    r = site.stage["rope"]
    a, b = site.towers[span], site.towers[span + 1]
    path = [(a["x"], a["y"]), *[tuple(w) for w in waypoints], (b["x"], b["y"])]
    rivers, crossings = site.of_type("river"), [c for f in site.of_type("river") for c in f.get("crossings", [])]
    blocked = site.of_type("field") + site.of_type("cliff")
    forests = site.of_type("forest")
    length = forest_m = minutes = max_dev = 0.0
    used: set[str] = set()
    ax, ay, bx, by = a["x"], a["y"], b["x"], b["y"]
    for i in range(len(path) - 1):
        p, q = path[i], path[i + 1]
        seg = math.hypot(q[0] - p[0], q[1] - p[1])
        n = max(1, math.ceil(seg / r["sample_m"]))
        step = seg / n
        for k in range(n):
            t = (k + 0.5) / n
            pt = (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)
            for f in blocked:
                if point_in_poly(pt, f["points"]):
                    return {"valid": False, "reason": f"{f['name']}は通れません", "at": pt}
            for f in rivers:
                if dist_to_polyline(pt, f["points"]) <= f["width"] / 2:
                    near = [c for c in crossings if math.hypot(pt[0] - c["x"], pt[1] - c["y"]) <= r["crossing_reach"]]
                    if not near:
                        return {"valid": False, "reason": f"{f['name']}は橋か浅瀬でしか渡れません", "at": pt}
                    used.add(near[0]["name"])
            sl = site.slope(*pt)
            if sl > r["max_slope"]:
                return {"valid": False, "reason": "斜面が急すぎて歩けません", "at": pt}
            speed = r["walk_speed"] / (1 + r["slope_factor"] * sl)
            if any(point_in_poly(pt, f["points"]) for f in forests):
                speed *= r["forest_factor"]
                forest_m += step
            minutes += step / speed
            max_dev = max(max_dev, dist_to_segment(pt, (ax, ay), (bx, by)))
        length += seg
    minutes += sum(c["extra_min"] for c in crossings if c["name"] in used)
    roads = [{"name": f["name"], "count": polyline_crossings(path, f["points"])} for f in site.of_type("road")]
    road_crossings = sum(x["count"] for x in roads)
    risk = r["risk_base"] + forest_m * r["risk_per_forest_m"] + max(0.0, max_dev - r["risk_dev_free_m"]) * r["risk_per_dev_m"]
    return {"valid": True, "length": length, "minutes": minutes, "forest_m": forest_m, "max_dev": max_dev,
            "road_crossings": road_crossings, "risk": min(risk, r["risk_max"]), "crossings_used": sorted(used)}


def wind_at(stage: dict, t: float) -> float:
    pts = stage["wind"]
    if t <= pts[0][0]:
        return float(pts[0][1])
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    return float(pts[-1][1])


def drone_wait(stage: dict, t: float) -> float:
    """t 分から、風が上限以下になるまで待つ時間（分）。1分刻みで探す。"""
    limit, w = stage["rope"]["drone_wind_limit"], 0.0
    while wind_at(stage, t + w) > limit:
        w += 1.0
    return w


# ---------------------------------------------------------------- エンジン場・ドラム場
def end_tower(site: Site, end: str) -> tuple[int, int]:
    """端の塔と、その隣の塔の番号。"""
    n = len(site.towers)
    return (0, 1) if end == "west" else (n - 1, n - 2)


def site_eval(site: Site, site_id: str, role: str) -> dict:
    """候補地を role（'engine' か 'drum'）に使うときの評価。"""
    rules = site.stage["site_rules"]
    c = site.site(site_id)
    p = (c["x"], c["y"])
    road = min(dist_to_polyline(p, f["points"]) - f["width"] / 2 for f in site.of_type("road"))
    truck = road <= rules["truck_reach_m"]
    slope = site.slope(*p)
    setup = rules["setup_min"] + rules["setup_min_per_slope"] * slope + (0 if truck else rules["offroad_setup_min"])
    haul = rules["haul_yen"] + rules["haul_yen_per_m"] * max(0.0, road) + (0 if truck else rules["offroad_yen"])
    i, j = end_tower(site, c["end"])
    sh, nb, sp = site.sheave(i), site.sheave(j), site.site_point(site_id)
    incoming = tuple(a - b for a, b in zip(sh, nb))
    outgoing = tuple(a - b for a, b in zip(sp, sh))
    deflection = angle_deg(incoming, outgoing)
    ok_role = truck or role != "drum"
    return {"id": site_id, "name": c["name"], "end": c["end"], "role": role, "truck": truck, "road_m": max(0.0, road),
            "slope": slope, "setup_min": setup, "haul_yen": round(haul), "land_yen": c["land_yen"],
            "deflection": deflection, "guy": deflection > rules["deflection_limit_deg"],
            "lead_m": norm3(outgoing), "allowed": ok_role,
            "reason": "" if ok_role else "トラックが入れないので、ドラム場にできません"}


def road_under_line(site: Site) -> list[str]:
    """線の真下を横切る道路（防護が要る）。"""
    out = []
    line = [(t["x"], t["y"]) for t in site.towers]
    for f in site.of_type("road"):
        if polyline_crossings(line, f["points"]):
            out.append(f["name"])
    return out


@dataclass
class Route:
    """ドラム場 → 金車（塔の順）→ エンジン場。s はドラム場から測った線の長さ。"""

    points: list  # 3D: drum, sheaves..., engine
    s: list  # 各点までの長さ
    towers: list  # 金車の塔の番号（ドラム側から）
    deflections: list  # 各金車での線の曲がり（度）

    @property
    def length(self) -> float:
        return self.s[-1]


def make_route(site: Site, drum_id: str, engine_id: str) -> Route:
    drum, engine = site.site(drum_id), site.site(engine_id)
    if drum["end"] == engine["end"]:
        raise ValueError("エンジン場とドラム場は反対側の端に置く")
    order = list(range(len(site.towers)))
    if drum["end"] == "east":
        order.reverse()
    pts = [site.site_point(drum_id), *[site.sheave(i) for i in order], site.site_point(engine_id)]
    s = [0.0]
    for a, b in zip(pts, pts[1:]):
        s.append(s[-1] + norm3(tuple(x - y for x, y in zip(b, a))))
    defl = []
    for k in range(1, len(pts) - 1):
        u = tuple(a - b for a, b in zip(pts[k], pts[k - 1]))
        v = tuple(a - b for a, b in zip(pts[k + 1], pts[k]))
        defl.append(angle_deg(u, v))
    return Route(pts, s, order, defl)


def route_factor(site: Site, route: Route) -> float:
    """金車ごとの摩擦の掛け算。曲がりが大きい金車ほど効く。"""
    p = site.stage["pull"]
    f = 1.0
    for d in route.deflections:
        f *= 1 + p["sheave_mu"] + p["deflection_mu"] * math.radians(d) ** 2
    return f


def engine_tension(site: Site, route: Route, line_id: str, v: float) -> float:
    p = site.stage["pull"]
    return site.lines[line_id]["back_tension"] * route_factor(site, route) + p["drag"] * v


def back_tension(site: Site, line_id: str, v: float) -> float:
    p = site.stage["pull"]
    return site.lines[line_id]["back_tension"] * max(p["lag_floor"], 1 - p["lag"] * v)


def span_clearance(site: Site, route: Route, k: int, w: float, tension: float, samples: int = 24) -> tuple[float, str]:
    """ルートの k 番目の径間（金車 k → k+1）の、いちばん余裕の少ない所の余裕（m）と、そこにあるもの。"""
    a, b = route.points[k + 1], route.points[k + 2]
    span = math.hypot(b[0] - a[0], b[1] - a[1])
    sag = w * span * span / (8 * tension)
    worst = (math.inf, "")
    for i in range(1, samples):
        t = i / samples
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        z = a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t)
        need, name = site.span_obstacle(x, y)
        if z - need < worst[0]:
            worst = (z - need, name)
    return worst


# ---------------------------------------------------------------- 延線（1回の引き）
@dataclass
class Pull:
    """light（引く側の線）で heavy（引かれる線）を、ドラム場からエンジン場まで通す。"""

    site: Site
    route: Route
    light: str
    heavy: str
    s: float = 0.0  # 接続部の位置（ドラム場から）
    t: float = 0.0  # この引きの経過（分）
    hold: float = 0.0  # 手戻りで止まっている残り時間（分）
    passed: list = field(default_factory=list)  # 通過した金車（ルートの番号）
    touched: set = field(default_factory=set)  # 接触した径間（ルートの番号）
    events: list = field(default_factory=list)  # (分, 種類, 内容)
    tension: float = 0.0
    margins: list = field(default_factory=list)

    @property
    def done(self) -> bool:
        return self.s >= self.route.length

    def span_weight(self, k: int) -> float:
        lo, hi = self.route.s[k + 1], self.route.s[k + 2]
        f = max(0.0, min(1.0, (self.s - lo) / (hi - lo)))
        wl, wh = self.site.lines[self.light]["w"], self.site.lines[self.heavy]["w"]
        return wl + (wh - wl) * f

    def step(self, v: float, dt: float) -> list:
        """v（m/分）で dt 分だけ引く。この間に起きたことを返す。"""
        p, new = self.site.stage["pull"], []
        self.t += dt
        if self.hold > 0:
            self.hold = max(0.0, self.hold - dt)
            self.tension = 0.0
            return new
        v = max(0.0, min(float(p["speed_max"]), v))
        self.tension = engine_tension(self.site, self.route, self.heavy, v)
        if v > 0 and self.tension > p["capacity"]:
            self.hold = p["overload_min"]
            new.append((self.t, "overload", f"張力超過（{self.tension / 1000:.1f}kN）で延線機が停止"))
        else:
            s1 = self.s + v * dt
            for k in range(1, len(self.route.points) - 1):
                sk = self.route.s[k]
                if k in self.passed or not (self.s < sk + p["snag_window"] and s1 >= sk - p["snag_window"]):
                    continue
                if v > p["snag_speed"]:
                    s1 = min(s1, sk - p["snag_window"])
                    self.hold = p["snag_min"]
                    tower = self.site.towers[self.route.towers[k - 1]]["id"]
                    new.append((self.t, "snag", f"接続部が{tower}の金車に引っかかった"))
                    break
                if s1 >= sk + p["snag_window"]:
                    self.passed.append(k)
                    tower = self.site.towers[self.route.towers[k - 1]]["id"]
                    new.append((self.t, "pass", f"接続部が{tower}の金車を通過"))
            self.s = min(s1, self.route.length)
        tb = back_tension(self.site, self.heavy, v)
        self.margins = []
        for k in range(len(self.route.towers) - 1):
            margin, name = span_clearance(self.site, self.route, k, self.span_weight(k), tb)
            self.margins.append((margin, name))
            if margin < 0 and k not in self.touched:
                self.touched.add(k)
                kind = "damage" if self.heavy == "conductor" and self.span_weight(k) > self.site.lines[self.light]["w"] else "contact"
                if kind == "contact":
                    self.hold = max(self.hold, p["contact_min"])
                a, b = (self.site.towers[self.route.towers[i]]["id"] for i in (k, k + 1))
                what = self.site.lines[self.heavy]["name"] if kind == "damage" else "線"
                new.append((self.t, kind, f"{a}〜{b}で{what}が{name}に接触"))
        self.events += new
        return new


# ---------------------------------------------------------------- 精算
@dataclass
class Stats:
    method: str = ""  # drone | walk
    elapsed: float = 0.0  # 分
    drone: bool = False
    watch: int = 0  # 見張りを置いた道路横断
    unwatched: int = 0  # 見張りなしの道路横断（安全違反）
    tangles: int = 0
    drone_misses: int = 0
    wind_wait: float = 0.0
    land_yen: int = 0
    haul_yen: int = 0
    guys: int = 0
    protected: bool = False
    unprotected_passes: int = 0  # 防護なしで道路の上を引いた回数（安全違反）
    snags: int = 0
    overloads: int = 0
    contacts: int = 0
    damages: int = 0
    completed: bool = False


@dataclass
class Result:
    lines: list
    total: int
    rank: str
    checks: list


def settle(stage: dict, st: Stats) -> Result:
    c, r, sr = stage["contract"], stage["rope"], stage["site_rules"]
    p = c["payout"]
    lines = [["請負額", p]]
    over = st.elapsed - c["deadline_min"]
    if over > 0:
        lines.append([f"工期超過 {over:.0f}分", -round(min(c["late_cap"] * p, c["late_yen_per_min"] * over))])
    else:
        lines.append([f"早期完工 {-over:.0f}分", round(min(c["early_cap"] * p, c["early_yen_per_min"] * -over))])
    costs = [
        (st.drone, "ドローン（機材・オペレーター）", r["drone_yen"]),
        (True, f"人件費（班の拘束 {st.elapsed:.0f}分）", round(c["crew_yen_per_min"] * st.elapsed)),
        (st.watch, f"見張り（道路横断 {st.watch}回）", r["watch_yen"] * st.watch),
        (True, "土地の借用（エンジン場・ドラム場）", st.land_yen),
        (True, "延線機・ドラムの運搬", st.haul_yen),
        (st.protected, "防護設備（道路の上）", c["protect_yen"]),
        (st.guys, f"仮支線（端の鉄塔 {st.guys}基）", sr["guy_yen"] * st.guys),
        (st.damages, f"線の補修（傷 {st.damages}箇所）", stage["pull"]["repair_yen"] * st.damages),
    ]
    for on, label, yen in costs:
        if on and yen:
            lines.append([label, -int(yen)])
    violations = st.unwatched + st.unprotected_passes
    if violations:
        lines.append([f"安全違反 {violations}回", -round(p * c["violation_rate"] * violations)])
    if not st.completed:
        lines = [["延線未完了のため支払いなし", 0]]
    total = int(sum(x[1] for x in lines))
    rank = next(name for name, lo in c["rank"] if total / p >= lo) if st.completed else "D"
    checks = [
        ["新線が全区間に張られた", "完了" if st.completed else "未完了", st.completed],
        ["新線の傷", f"{st.damages}箇所", st.damages == 0],
        ["端の鉄塔の振り角", f"仮支線 {st.guys}基", True],
        ["安全（見張り・防護）", f"違反 {violations}回", violations == 0],
        ["工期", f"{st.elapsed:.0f}分（目標 {c['deadline_min']}分）", st.elapsed <= c["deadline_min"]],
    ]
    return Result(lines, total, rank, checks)


# ---------------------------------------------------------------- 工事の進行
PASSES = (("rope6", "wire10"), ("wire10", "conductor"))  # 6mm で 10mm を引き、10mm で新線を引く


class Job:
    """1回の延線工事。画面はこれを順に呼んで進める（時間は実際の作業時間・分）。

    乱数は呼ぶ側が 0〜1 の値で渡す（PC版とブラウザ版で同じ値を渡せば同じ結果になる）。
    """

    def __init__(self, site: Site | None = None):
        self.site = site or Site()
        self.stage = self.site.stage
        self.stats = Stats()
        self.log: list = []  # (分, 種類, 文)
        self.route: Route | None = None
        self.sites: dict = {}
        self.pulls: list[Pull] = []

    def note(self, kind: str, text: str) -> None:
        self.log.append((round(self.stats.elapsed, 6), kind, text))

    def span_name(self, i: int) -> str:
        return f"{self.site.towers[i]['id']}〜{self.site.towers[i + 1]['id']}"

    # 呼び線
    def rope_by_drone(self, draws: list) -> list:
        r, st, out = self.stage["rope"], self.stats, []
        st.method, st.drone = "drone", True
        for i in range(len(self.site.towers) - 1):
            wait = drone_wait(self.stage, st.elapsed)
            if wait:
                self.note("wind", f"風速 {wind_at(self.stage, st.elapsed):.1f}m/s。ドローンは風がおさまるまで待機（{wait:.0f}分）")
                st.wind_wait += wait
                st.elapsed += wait
            start = st.elapsed
            st.elapsed += r["drone_span_min"]
            miss = draws[i] < r["drone_miss_chance"]
            if miss:
                st.drone_misses += 1
                st.elapsed += r["drone_miss_min"]
                self.note("miss", f"{self.span_name(i)}: ロープが腕金からずれて落ち、塔の上で拾い直し")
            out.append({"span": i, "wait": wait, "start": start, "end": st.elapsed, "miss": miss})
        return out

    def rope_by_walk(self, paths: list, watch: list, draws: list) -> list:
        r, st, out = self.stage["rope"], self.stats, []
        evals = [walk_eval(self.site, i, p) for i, p in enumerate(paths)]
        bad = [e for e in evals if not e["valid"]]
        if bad:
            raise ValueError(bad[0]["reason"])
        st.method = "walk"
        for i, e in enumerate(evals):
            start = st.elapsed
            st.elapsed += e["minutes"]
            if e["road_crossings"]:
                if watch[i]:
                    st.watch += e["road_crossings"]
                else:
                    st.unwatched += e["road_crossings"]
                    self.note("violation", f"{self.span_name(i)}: 見張りなしで道路を横断（安全違反）")
            tangle = draws[i] < e["risk"]
            if tangle:
                st.tangles += 1
                st.elapsed += r["tangle_min"]
                self.note("tangle", f"{self.span_name(i)}: ロープが木に絡み、ほどきに戻った")
            out.append({"span": i, "start": start, "end": st.elapsed, "tangle": tangle, "minutes": e["minutes"]})
        return out

    def thread(self) -> list:
        """各塔でロープを腕金まで上げ、金車に通す。両端は足元まで下ろす。"""
        r, st, out, n = self.stage["rope"], self.stats, [], len(self.site.towers)
        for i in range(n):
            start = st.elapsed
            st.elapsed += r["thread_end_min"] if i in (0, n - 1) else r["thread_mid_min"]
            out.append({"tower": i, "start": start, "end": st.elapsed})
        return out

    # エンジン場・ドラム場
    def set_sites(self, drum_id: str, engine_id: str, protect: bool) -> dict:
        st, rules = self.stats, self.stage["site_rules"]
        drum, engine = site_eval(self.site, drum_id, "drum"), site_eval(self.site, engine_id, "engine")
        if not drum["allowed"]:
            raise ValueError(drum["reason"])
        self.route = make_route(self.site, drum_id, engine_id)
        self.sites = {"drum": drum, "engine": engine}
        st.land_yen = drum["land_yen"] + engine["land_yen"]
        st.haul_yen = drum["haul_yen"] + engine["haul_yen"]
        st.guys = int(drum["guy"]) + int(engine["guy"])
        st.protected = bool(protect)
        start = st.elapsed
        st.elapsed += drum["setup_min"] + engine["setup_min"] + rules["guy_min"] * st.guys
        if st.guys:
            self.note("guy", f"端の鉄塔で線が大きく曲がるので、仮支線を{st.guys}基に張った")
        return {"start": start, "end": st.elapsed, **self.sites}

    # 延線
    def start_pull(self) -> Pull:
        light, heavy = PASSES[len(self.pulls)]
        pull = Pull(self.site, self.route, light, heavy)
        self.pulls.append(pull)
        return pull

    def finish_pull(self, pull: Pull) -> None:
        st = self.stats
        for t, kind, text in pull.events:
            self.log.append((round(st.elapsed + t, 6), kind, text))
        st.elapsed += pull.t
        st.snags += sum(e[1] == "snag" for e in pull.events)
        st.overloads += sum(e[1] == "overload" for e in pull.events)
        st.contacts += sum(e[1] == "contact" for e in pull.events)
        st.damages += sum(e[1] == "damage" for e in pull.events)
        if road_under_line(self.site) and not st.protected:
            st.unprotected_passes += 1
            self.note("violation", f"防護なしで道路の上に{self.site.lines[pull.heavy]['name']}を通した（安全違反）")

    def finish(self) -> Result:
        self.stats.completed = len(self.pulls) == len(PASSES) and all(p.done for p in self.pulls)
        return settle(self.stage, self.stats)


def drive(pull: Pull, dt: float = 0.25, cruise: float = 30.0, careful: bool = True) -> None:
    """自動で引き切る（テストと比較用）。careful なら金車の手前で減速する。"""
    p = pull.site.stage["pull"]
    while not pull.done and pull.t < 600:
        near = any(k not in pull.passed and -2 * p["snag_window"] - 10 < pull.route.s[k] - pull.s < 15
                   for k in range(1, len(pull.route.points) - 1))
        pull.step(p["snag_speed"] - 5 if careful and near else cruise, dt)

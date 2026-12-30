"""基礎＋1段目の縦切り版 ── 現場のロジック（描画もシミュレータも使わない、純粋なPython）。

SIMPLIFIED_MODEL: 現場はゲーム用の簡略モデル。部材・車両・クレーンは運動学で動かし、
結果はここの計算で決まる:
  * 基礎材の据付誤差（mm）→ 根開き・対角・建て入れ・孔ずれ
  * 自動運転の資材運搬: 決まったルート、2D、衝突回避（車間と一車線区間のすれ違い待ち）だけ
  * 骨組の簡単な剛性計算: 面ごとの水平剛性と風荷重から変位を出す
  * ボルトの状態: 仮ボルト → 本締め → 合いマーク
実寸: 根開き8m、1段5m（towersim.scene.tower の設計の第1段）。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from towersim.game.scoring import Settlement, rank
from towersim.scene.tower import build_design, load_spec

# ---------------------------------------------------------------- design (tower frame, metres)
STUB_TOP = 0.6  # the footing's stub angle sticks out to here; the first leg splices onto it
BASE = 8.0  # 根開き (design)
DIAG = BASE * np.sqrt(2.0)
KIND_NAME = {"leg": "主柱", "horizontal": "水平材", "brace": "筋交い"}
BUNDLES = tuple(load_spec()["erection_order"])  # also the erection order (stage JSON)
BUNDLE_NAME = {"leg": "主柱材", "horizontal": "水平材", "brace": "筋交い材"}


@dataclass
class Part:
    id: str  # P1 / H1 / D1-a
    kind: str  # leg | horizontal | brace
    face: int  # legs: the corner; others: the face between corner k and k+1
    p1: np.ndarray
    p2: np.ndarray
    width: float  # flange width (m), for drawing
    installed: bool = False
    wrong: bool = False  # the wrong piece went in here (勝手違い)

    @property
    def name(self) -> str:
        return f"{KIND_NAME[self.kind]} {self.id}"

    @property
    def length(self) -> float:
        return float(np.linalg.norm(self.p2 - self.p1))


def level1_parts() -> list[Part]:
    """The 16 members of the first panel, in erection order: 4 legs, 4 horizontals, 8 braces."""
    ms = [m for m in build_design().members if m.level == 0]
    legs, hs, ds = [], [], []
    for k in range(4):
        leg, hor, b1, b2 = ms[4 * k: 4 * k + 4]
        a, b = np.array(leg.p1), np.array(leg.p2)
        start = a + (b - a) * (STUB_TOP / (b[2] - a[2]))
        legs.append(Part(f"P{k + 1}", "leg", k, start, b, 2 * leg.radius))
        hs.append(Part(f"H{k + 1}", "horizontal", k, np.array(hor.p1), np.array(hor.p2), 2 * hor.radius))
        ds.append(Part(f"D{k + 1}-a", "brace", k, np.array(b1.p1), np.array(b1.p2), 2 * b1.radius))
        ds.append(Part(f"D{k + 1}-b", "brace", k, np.array(b2.p1), np.array(b2.p2), 2 * b2.radius))
    return legs + hs + ds


def level1_midpanel() -> list[tuple[np.ndarray, np.ndarray]]:
    """The first panel's 中マス材 (provisional K1, visual only, not a part to erect): the design's
    diamond joining the midpoints of the 4 horizontals. Shown once all 4 horizontals are installed."""
    ms = [m for m in build_design().members if m.level == 0 and m.kind == "midpanel"]
    return [(np.array(m.p1), np.array(m.p2)) for m in ms]


def corner(k: int) -> np.ndarray:
    sx, sy = [(1, 1), (-1, 1), (-1, -1), (1, -1)][k]
    return np.array([sx * BASE / 2, sy * BASE / 2])


def mirror_id(pid: str) -> str:
    """The piece a robot confuses this one with: the opposite-hand brace, or the next horizontal."""
    if pid.startswith("D"):
        return pid[:-1] + ("b" if pid.endswith("a") else "a")
    if pid.startswith("H"):
        return f"H{int(pid[1]) % 4 + 1}"
    return pid


# ---------------------------------------------------------------- 基礎（逆T字）
FOOT_TOL_MM = 5.0  # 根開き・対角の許容差（ゲーム用の値）
FOOT_GOOD_MM = 2.0
TILT_TOL_MM = 3.0  # 1段目頂部の建て入れ（脚の平均ずれ）
FIT_MM = 4.0  # これを超える孔ずれは、リーマ通しの手戻りになる
SETTLE_MM = 0.5  # 打設時の動き（標準偏差）


@dataclass
class Footing:
    k: int
    err: np.ndarray  # stub position error, mm (x, y)
    locked: bool = False
    poured: bool = False

    @property
    def error_mm(self) -> float:
        return float(np.hypot(*self.err))


def new_footings(rng: np.random.Generator) -> list[Footing]:
    out = []
    for k in range(4):
        mag = rng.uniform(7.0, 16.0, 2) * rng.choice([-1.0, 1.0], 2)
        out.append(Footing(k, mag))
    return out


def stub_xy(f: Footing) -> np.ndarray:
    return corner(f.k) + f.err / 1000.0


def foundation_report(fs: list[Footing]) -> dict:
    """Deviation of the four sides (根開き) and two diagonals (対角) from design, mm."""
    p = [stub_xy(f) for f in fs]
    sides = [(np.linalg.norm(p[(k + 1) % 4] - p[k]) - BASE) * 1000 for k in range(4)]
    diags = [(np.linalg.norm(p[k + 2] - p[k]) - DIAG) * 1000 for k in range(2)]
    tilt = float(np.hypot(*np.mean([f.err for f in fs], axis=0)))
    bad = sum(abs(v) > FOOT_TOL_MM for v in sides + diags)
    return {"sides": sides, "diags": diags, "tilt_mm": tilt, "out_of_tol": int(bad)}


def misfit_mm(fs: list[Footing], part: Part) -> float:
    """Hole misalignment a horizontal or brace of face k sees: the change of that face's width."""
    if part.kind == "leg":
        return 0.0
    k = part.face
    return abs(foundation_report(fs)["sides"][k])


# ---------------------------------------------------------------- 自動運転の資材運搬（2D・決まったルート）
LOAD_XY = np.array([-15.0, 9.0])  # stock yard loading spot (world)
ROUTE = np.array([[-15.0, 9.0], [-9.5, 9.0], [-4.0, 9.0], [-1.0, 8.2], [1.5, 8.0]])
NARROW = (4.5, 10.2)  # arc-length span of the single-lane temporary bridge
SPEED = 2.2  # m/s
GAP = 7.0  # following distance on the same lane (m)
LOAD_S, UNLOAD_S = 3.0, 3.0  # loading / unloading + 荷揃え time


def _route_len() -> np.ndarray:
    seg = np.linalg.norm(np.diff(ROUTE, axis=0), axis=1)
    return np.concatenate([[0.0], np.cumsum(seg)])


ROUTE_S = _route_len()
ROUTE_LEN = float(ROUTE_S[-1])


def route_point(s: float) -> tuple[np.ndarray, float]:
    """(x, y) and heading at arc length s along the route."""
    s = float(np.clip(s, 0.0, ROUTE_LEN))
    i = int(np.clip(np.searchsorted(ROUTE_S, s) - 1, 0, len(ROUTE) - 2))
    a, b = ROUTE[i], ROUTE[i + 1]
    t = (s - ROUTE_S[i]) / max(ROUTE_S[i + 1] - ROUTE_S[i], 1e-9)
    d = b - a
    return a + d * t, float(np.arctan2(d[1], d[0]))


@dataclass
class Vehicle:
    name: str
    s: float = 0.0
    state: str = "idle"  # idle | loading | out | unloading | back
    load: str | None = None
    timer: float = 0.0
    waiting: str = ""  # why it is stopped (shown on screen)

    @property
    def heading_out(self) -> bool:
        return self.state in ("loading", "out", "unloading")


class Logistics:
    """Two autonomous vehicles shuttle bundles from the stock yard to the laydown yard."""

    def __init__(self, order: list[str]):
        self.queue = list(order)
        self.vehicles = [Vehicle("AGV-1"), Vehicle("AGV-2", s=-GAP)]  # the second waits behind the first
        self.arrived: dict[str, float] = {}  # bundle -> time it was laid out in the yard
        self.loading_bay_busy = False
        self.time = 0.0

    def ready(self, bundle: str) -> bool:
        return bundle in self.arrived

    @property
    def done(self) -> bool:
        return len(self.arrived) == len(BUNDLES)

    def _in_narrow(self, s: float) -> bool:
        return NARROW[0] <= s <= NARROW[1]

    def _blocked(self, v: Vehicle, ds: float) -> str:
        nxt = v.s + ds
        for o in self.vehicles:
            if o is v:
                continue
            same = o.heading_out == v.heading_out and o.state not in ("idle",)
            ahead = (o.s - v.s) * np.sign(ds) if ds else 0.0
            if same and 0.0 < ahead < GAP:
                return "車間距離を確保"
            entering = not self._in_narrow(v.s) and self._in_narrow(nxt)
            if entering and self._in_narrow(o.s) and o.heading_out != v.heading_out and o.state in ("out", "back"):
                return "一車線: すれ違い待ち"
        return ""

    def step(self, dt: float) -> list[str]:
        """Advance by dt seconds; returns messages for things that happened."""
        self.time += dt
        msgs = []
        for v in self.vehicles:
            v.waiting = ""
            if v.state == "idle":
                if v.s < 0.0:  # creeping up to the loading spot behind the other vehicle
                    if not self.loading_bay_busy and not any(o.state == "loading" for o in self.vehicles):
                        v.s = min(0.0, v.s + SPEED * dt)
                    else:
                        v.waiting = "積込み待ち"
                    continue
                if self.queue and not self.loading_bay_busy:
                    v.load, v.state, v.timer = self.queue.pop(0), "loading", LOAD_S
                    self.loading_bay_busy = True
                    msgs.append(f"{v.name}: {BUNDLE_NAME[v.load]}を積込み")
            elif v.state == "loading":
                v.timer -= dt
                if v.timer <= 0:
                    v.state = "out"
                    self.loading_bay_busy = False
            elif v.state in ("out", "back"):
                ds = (SPEED if v.state == "out" else -SPEED) * dt
                why = self._blocked(v, ds)
                if why:
                    v.waiting = why
                    continue
                if v.state == "back" and v.s + ds < GAP and self._bay_taken(v):
                    v.waiting = "積込み場所の空き待ち" if self.queue else "待機"
                    continue
                v.s = float(np.clip(v.s + ds, 0.0, ROUTE_LEN))
                if v.state == "out" and v.s >= ROUTE_LEN:
                    v.state, v.timer = "unloading", UNLOAD_S
                elif v.state == "back" and v.s <= 0.0:
                    v.state = "idle"
            elif v.state == "unloading":
                v.timer -= dt
                if v.timer <= 0:
                    self.arrived[v.load] = self.time
                    msgs.append(f"{BUNDLE_NAME[v.load]}が到着・荷揃え完了")
                    v.load, v.state = None, "back"
        return msgs

    def _bay_taken(self, v: Vehicle) -> bool:
        return any(o is not v and o.s <= 1.0 and o.state in ("idle", "loading") for o in self.vehicles)

    def pose(self, v: Vehicle) -> tuple[np.ndarray, float]:
        """World (x, y) and heading. Outside the single-lane bridge, each direction keeps to its own lane."""
        if v.s < 0.0:  # waiting beside the loading spot
            return LOAD_XY + np.array([0.0, -3.5]) * (-v.s / GAP), 0.0
        xy, yaw = route_point(v.s)
        lane = 0.0 if self._in_narrow(v.s) else (-1.3 if v.heading_out else 1.3)
        normal = np.array([-np.sin(yaw), np.cos(yaw)])
        return xy + normal * lane, yaw


# ---------------------------------------------------------------- 風
STOP_WIND = 10.0  # m/s: 作業中止
GRACE_S = 3.0  # reaction time allowed before it counts as working in a strong wind


@dataclass
class Gust:
    t0: float
    peak: float
    ramp: float = 6.0
    hold: float = 14.0

    def extra(self, t: float) -> float:
        u = t - self.t0
        if u < 0 or u > 2 * self.ramp + self.hold:
            return 0.0
        if u < self.ramp:
            k = u / self.ramp
        elif u < self.ramp + self.hold:
            k = 1.0
        else:
            k = 1.0 - (u - self.ramp - self.hold) / self.ramp
        return k * k * (3 - 2 * k)

    def end(self) -> float:
        return self.t0 + 2 * self.ramp + self.hold


class Wind:
    def __init__(self, rng: np.random.Generator, mean: float = 4.0):
        self.mean = mean
        self.ph = rng.uniform(0, 2 * np.pi, 3)
        self.gusts: list[Gust] = []

    def base(self, t: float) -> float:
        p = self.ph
        return self.mean + 0.9 * np.sin(0.21 * t + p[0]) + 0.5 * np.sin(0.67 * t + p[1]) + 0.25 * np.sin(1.9 * t + p[2])

    def speed(self, t: float) -> float:
        v = self.base(t)
        for g in self.gusts:
            v = max(v, v + g.extra(t) * (g.peak - self.mean))
        return float(max(0.0, v))


# ---------------------------------------------------------------- 骨組の簡単な剛性計算
E_STEEL = 205e9
AREA = {"leg": 2.2e-3, "horizontal": 1.1e-3, "brace": 0.75e-3}  # m^2 (山形鋼の断面積)
LEG_I = 1.5e-6  # m^4, the leg spliced on its stub works as a short cantilever
GUY_K = 0.8e6  # N/m, one temporary guy (仮控え) on a leg
CD = 2.0  # drag coefficient of an angle member
DEFLECT_LIMIT_MM = 5.0  # 組立途中の許容変位（ゲーム用の値）


def face_parts(parts: list[Part], k: int) -> list[Part]:
    n = (k + 1) % 4
    return [p for p in parts if (p.kind == "leg" and p.face in (k, n)) or (p.kind != "leg" and p.face == k)]


def face_deflection_mm(parts: list[Part], guyed: set[int], k: int, wind: float) -> float:
    """Lateral top displacement of face k under `wind` (m/s), from the members installed so far."""
    mine = [p for p in face_parts(parts, k) if p.installed]
    legs = [p for p in mine if p.kind == "leg"]
    if not legs:
        return 0.0
    h = legs[0].p2[2] - legs[0].p1[2]
    stiff = 0.0
    for p in legs:
        stiff += 3 * E_STEEL * LEG_I / h ** 3 + (GUY_K if p.face in guyed else 0.0)
    if len(legs) == 2:
        for p in mine:
            if p.kind == "brace":
                d = p.p2 - p.p1
                cos2 = (np.hypot(d[0], d[1]) / np.linalg.norm(d)) ** 2
                stiff += E_STEEL * AREA["brace"] / p.length * cos2
    q = 0.5 * 1.225 * wind ** 2
    force = sum(q * CD * p.width * p.length * (0.5 if p.kind == "leg" else 1.0) for p in mine)
    return float(force / stiff * 1000.0)


def max_deflection_mm(parts: list[Part], guyed: set[int], wind: float) -> tuple[float, int]:
    vals = [face_deflection_mm(parts, guyed, k, wind) for k in range(4)]
    k = int(np.argmax(vals))
    return vals[k], k


# ---------------------------------------------------------------- ボルト
TORQUE_BAND = 0.12  # ±12 % of the target torque


@dataclass
class BoltGroup:
    id: str
    part: str
    face: int
    end: int  # 0 = p1 end, 1 = p2 end
    bolts: int
    state: str = "none"  # none | temp | tight | under | skipped
    by_player: bool = False

    @property
    def marked(self) -> bool:
        return self.state == "tight"


def bolt_groups(parts: list[Part]) -> list[BoltGroup]:
    out = []
    for p in parts:
        if p.kind == "leg":
            out.append(BoltGroup(f"{p.id} 継手", p.id, p.face, 0, 2, by_player=True))
        else:
            for end in (0, 1):
                out.append(BoltGroup(f"{p.id}-{'下上'[end] if p.kind == 'brace' else '左右'[end]}", p.id, p.face, end, 1))
    return out


# ---------------------------------------------------------------- state and settlement
PAYOUT = 1_800_000
DEADLINE_S = 420.0  # 工期 7分（現場の時計。養生はスキップ）
LATE_RATE = 0.004  # per second late
EARLY_RATE = 0.0015
EARLY_CAP = 0.15


@dataclass
class SiteStats:
    elapsed_s: float = 0.0
    wait_material_s: float = 0.0
    stop_s: float = 0.0
    rework_holes: int = 0  # 孔合わせのやり直し（建て込み失敗・リーマ通し）
    swing_hits: int = 0
    wrong_installed: int = 0
    wrong_caught: int = 0
    false_rejects: int = 0
    bolts_replaced: int = 0
    unmarked_left: int = 0  # 締め忘れ（合いマークなし）が検査まで残った数
    marks_fixed: int = 0
    wind_violations: int = 0
    deformed: int = 0  # strong wind on unguyed, unbraced legs
    foundation_out: int = 0
    tilt_mm: float = 0.0
    final_deflection_mm: float = 0.0


@dataclass
class Site:
    seed: int = 0
    rng: np.random.Generator = field(init=False)
    parts: list[Part] = field(init=False)
    footings: list[Footing] = field(init=False)
    bolts: list[BoltGroup] = field(init=False)
    wind: Wind = field(init=False)
    logistics: Logistics | None = None
    stats: SiteStats = field(default_factory=SiteStats)
    guyed: set[int] = field(default_factory=set)
    time: float = 0.0
    stopped: bool = False
    working: bool = False  # robots/crane at work (strong-wind rule applies)
    exposure: float = 0.0  # seconds of work in the current strong-wind spell
    spell_counted: bool = False
    spell_deformed: bool = False
    events: list[tuple[float, str]] = field(default_factory=list)
    wrong_plan: set[str] = field(default_factory=set)
    skip_plan: set[str] = field(default_factory=set)

    def __post_init__(self):
        self.rng = np.random.default_rng(self.seed)
        self.parts = level1_parts()
        self.footings = new_footings(self.rng)
        self.bolts = bolt_groups(self.parts)
        self.wind = Wind(self.rng)
        auto = [p.id for p in self.parts if p.kind != "leg"]
        picks = self.rng.choice(len(auto), 2, replace=False)
        self.wrong_plan = {auto[picks[0]]} | ({auto[picks[1]]} if self.rng.random() < 0.35 else set())
        robot = [b.id for b in self.bolts if not b.by_player]
        picks = self.rng.choice(len(robot), 2, replace=False)
        self.skip_plan = {robot[picks[0]]} | ({robot[picks[1]]} if self.rng.random() < 0.3 else set())

    # -- lookups
    def part(self, pid: str) -> Part:
        return next(p for p in self.parts if p.id == pid)

    def groups_of(self, pid: str) -> list[BoltGroup]:
        return [b for b in self.bolts if b.part == pid]

    def log(self, msg: str) -> None:
        self.events.append((round(self.time, 2), msg))

    # -- time
    def schedule_gusts(self, t0: float) -> None:
        """One real gust over the stop limit during erection, and sometimes a near miss below it."""
        first = t0 + self.rng.uniform(28.0, 55.0)
        self.wind.gusts.append(Gust(first, self.rng.uniform(12.0, 14.0)))
        if self.rng.random() < 0.6:
            self.wind.gusts.append(Gust(first + self.rng.uniform(45.0, 80.0), self.rng.uniform(7.5, 9.0), ramp=5.0, hold=8.0))

    def advance(self, dt: float) -> list[str]:
        """Move site time on; applies the strong-wind rule. Returns messages."""
        self.time += dt
        msgs: list[str] = []
        if self.logistics is not None:
            msgs += self.logistics.step(dt)
        v = self.wind.speed(self.time)
        if self.stopped:
            self.stats.stop_s += dt
        if v < STOP_WIND:
            self.exposure, self.spell_counted, self.spell_deformed = 0.0, False, False
            return msgs
        if not self.working or self.stopped:
            return msgs
        self.exposure += dt
        if self.exposure > GRACE_S and not self.spell_counted:
            self.spell_counted = True
            self.stats.wind_violations += 1
            self.log(f"風速{v:.1f}m/sで作業を継続（作業中止違反）")
            msgs.append("!風速10m/s以上で作業を続けています（安全違反）")
        if self.exposure > GRACE_S and not self.spell_deformed:
            d, k = max_deflection_mm(self.parts, self.guyed, v)
            if d > DEFLECT_LIMIT_MM:
                self.spell_deformed = True
                self.stats.deformed += 1
                self.log(f"第{k + 1}面が風で{d:.0f}mm変位（仮控えなし）")
                msgs.append(f"!主柱が風で{d:.0f}mm揺れた（仮控えなし・是正が必要）")
        return msgs

    def stop_work(self) -> list[str]:
        """作業中止: the crane holds, robots guy every standing leg that is not braced yet."""
        self.stopped = True
        new = [p.face for p in self.parts if p.kind == "leg" and p.installed and p.face not in self.guyed]
        self.guyed |= set(new)
        self.log("作業中止" + (f"・仮控え {len(new)}本" if new else ""))
        return [f"作業中止。仮控えを{len(new)}本張りました" if new else "作業中止。クレーンは待機"]

    def resume_work(self) -> list[str]:
        self.stopped = False
        self.log("作業再開")
        return ["作業再開"]

    # -- the end
    def inspect(self) -> list[tuple[str, str, bool]]:
        rep = foundation_report(self.footings)
        st = self.stats
        st.foundation_out = rep["out_of_tol"]
        st.tilt_mm = rep["tilt_mm"]
        st.wrong_installed = sum(p.wrong for p in self.parts)
        st.unmarked_left = sum(not b.marked for b in self.bolts)
        st.final_deflection_mm, _ = max_deflection_mm(self.parts, self.guyed, 15.0)
        worst = max(abs(v) for v in rep["sides"] + rep["diags"])
        return [
            ("基礎: 根開き・対角", f"最大誤差 {worst:.1f}mm（許容±{FOOT_TOL_MM:.0f}mm）", rep["out_of_tol"] == 0),
            ("建て入れ（1段目頂部）", f"{rep['tilt_mm']:.1f}mm（許容{TILT_TOL_MM:.0f}mm）", rep["tilt_mm"] <= TILT_TOL_MM),
            ("部材の照合", f"取付間違い {st.wrong_installed}本", st.wrong_installed == 0),
            ("締付け・合いマーク", f"マークなし {st.unmarked_left}箇所 / {len(self.bolts)}", st.unmarked_left == 0),
            ("骨組の剛性（風速15m/s）", f"変位 {st.final_deflection_mm:.2f}mm（許容{DEFLECT_LIMIT_MM:.0f}mm）",
             st.final_deflection_mm <= DEFLECT_LIMIT_MM),
            ("安全（風速10m/sで作業中止）", f"違反 {st.wind_violations}回", st.wind_violations == 0),
        ]


def settle_site(st: SiteStats) -> Settlement:
    p = PAYOUT
    lines = [("請負額", p)]
    over = st.elapsed_s - DEADLINE_S
    if over > 0:
        lines.append((f"工期超過 {over:.0f}秒", -round(p * min(0.5, LATE_RATE * over))))
    else:
        lines.append((f"早期完工 {-over:.0f}秒", round(p * min(EARLY_CAP, EARLY_RATE * -over))))
    rows = [
        (st.foundation_out, "基礎の是正（根開き・対角の許容差外）{}箇所", 0.05),
        (int(st.tilt_mm > TILT_TOL_MM), "建て入れ不良の是正", 0.08),
        (st.wrong_installed, "取付間違いの取替え {}本", 0.06),
        (st.unmarked_left, "締め忘れ（合いマークなし）の是正 {}箇所", 0.05),
        (st.bolts_replaced, "手戻り: 過締めボルト交換 {}本", 0.01),
        (st.rework_holes, "手戻り: 孔合わせのやり直し {}回", 0.01),
        (st.swing_hits, "吊り荷が接触 {}回（点検・補修）", 0.04),
        (st.deformed, "主柱の変形（仮控えなし）の是正 {}回", 0.08),
        (st.wind_violations, "安全違反: 強風時に作業中止せず {}回", 0.15),
    ]
    for n, label, rate in rows:
        if n:
            lines.append((label.format(n), -round(p * rate * n)))
    total = sum(v for _, v in lines)
    return Settlement("完工", lines, total, rank(total / p))
